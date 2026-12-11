//! 录音保存目录变更后的数据迁移。
//!
//! 用户修改「录音保存位置」后，把旧根目录下已记录的会议文件夹移动到新根目录，
//! 并同步更新 `meetings.folder_path`，避免会议详情找不到录音。
//!
//! 只迁移数据库里记录过、且确实位于旧根目录下的文件夹；旧目录里用户自己放的
//! 其他内容不受影响。目标位置已有同名文件夹时跳过该会议并保留原路径。

use crate::state::AppState;
use log::{info, warn};
use serde::Serialize;
use sqlx::SqlitePool;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};

/// 迁移结果，返回给前端用于提示。
#[derive(Debug, Default, Serialize, Clone, PartialEq, Eq)]
pub struct RecordingMigrationReport {
    /// 成功迁移的会议文件夹数量
    pub moved: usize,
    /// 因目标位置已存在同名文件夹而跳过的目录名
    pub skipped: Vec<String>,
    /// 迁移失败的目录名与原因
    pub failed: Vec<String>,
}

/// 把旧录音根目录下的会议文件夹迁移到新根目录。
pub async fn migrate_recordings_folder<R: Runtime>(
    app: &AppHandle<R>,
    old_root: &Path,
    new_root: &Path,
) -> RecordingMigrationReport {
    if same_folder(old_root, new_root) {
        return RecordingMigrationReport::default();
    }
    if crate::audio::recording_commands::is_recording().await {
        warn!("录音进行中，跳过录音目录迁移");
        return RecordingMigrationReport {
            failed: vec!["录音进行中，已有录音未迁移".to_string()],
            ..RecordingMigrationReport::default()
        };
    }
    let Some(state) = app.try_state::<AppState>() else {
        // 首次启动时数据库尚未初始化，此时也不存在已保存的会议。
        warn!("数据库尚未初始化，跳过录音目录迁移");
        return RecordingMigrationReport::default();
    };
    migrate_recordings_folder_in(state.db_manager.pool(), old_root, new_root).await
}

/// 迁移核心逻辑：不依赖 `AppHandle`，便于测试。
pub async fn migrate_recordings_folder_in(
    pool: &SqlitePool,
    old_root: &Path,
    new_root: &Path,
) -> RecordingMigrationReport {
    let mut report = RecordingMigrationReport::default();

    let old_root_canonical = match old_root.canonicalize() {
        Ok(path) if path.is_dir() => path,
        // 旧目录不存在或不是目录，没有可迁移的数据。
        _ => return report,
    };

    if let Err(e) = fs::create_dir_all(new_root) {
        report
            .failed
            .push(format!("无法创建新录音目录：{}", e));
        return report;
    }

    let rows = match sqlx::query_as::<_, (String, String)>(
        "SELECT id, folder_path FROM meetings WHERE folder_path IS NOT NULL AND folder_path <> ''",
    )
    .fetch_all(pool)
    .await
    {
        Ok(rows) => rows,
        Err(e) => {
            report.failed.push(format!("读取会议目录失败：{}", e));
            return report;
        }
    };

    // 迁移成功后需要清理的旧父目录（使用规范路径，源目录此时已不存在）。
    let mut emptied_parents = Vec::new();

    for (meeting_id, folder_path) in rows {
        let source = PathBuf::from(&folder_path);
        let Some(relative) = relative_to(&source, &old_root_canonical) else {
            // 不在旧根目录下（例如导入到其他位置的会议），保持原样。
            continue;
        };
        let target = new_root.join(&relative);
        let name = display_name(&source);

        if target.exists() {
            info!("跳过迁移，目标目录已存在：{}", target.display());
            report.skipped.push(name);
            continue;
        }

        let source_parent = source.parent().and_then(|parent| parent.canonicalize().ok());

        match move_directory(&source, &target) {
            Ok(()) => {
                let target_string = target.to_string_lossy().to_string();
                if let Err(e) = update_meeting_folder(pool, &meeting_id, &target_string).await {
                    // 数据库更新失败时把目录移回，保持磁盘与数据库一致。
                    if let Err(rollback) = move_directory(&target, &source) {
                        warn!("回滚录音目录失败：{}", rollback);
                    }
                    report
                        .failed
                        .push(format!("{}：更新会议记录失败（{}）", name, e));
                    continue;
                }
                report.moved += 1;
                emptied_parents.extend(source_parent);
            }
            Err(e) => {
                warn!("迁移录音目录失败：{}，{}", source.display(), e);
                report.failed.push(format!("{}：{}", name, e));
            }
        }
    }

    // 只在目录已空时删除，旧目录中用户自有的内容会被保留。
    for parent in emptied_parents {
        prune_empty_dirs(&parent, &old_root_canonical);
    }

    info!(
        "录音目录迁移完成：成功 {}，跳过 {}，失败 {}",
        report.moved,
        report.skipped.len(),
        report.failed.len()
    );
    report
}

/// 判断两个路径是否指向同一目录。
fn same_folder(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    matches!(
        (a.canonicalize(), b.canonicalize()),
        (Ok(a), Ok(b)) if a == b
    )
}

/// 计算会议目录相对于旧根目录的路径；目录不存在或不在旧根目录下时返回 `None`。
fn relative_to(folder: &Path, old_root: &Path) -> Option<PathBuf> {
    let canonical = folder.canonicalize().ok()?;
    if !canonical.is_dir() {
        return None;
    }
    let relative = canonical.strip_prefix(old_root).ok()?;
    if relative.as_os_str().is_empty() {
        return None;
    }
    Some(relative.to_path_buf())
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

async fn update_meeting_folder(
    pool: &SqlitePool,
    meeting_id: &str,
    folder_path: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query("UPDATE meetings SET folder_path = ? WHERE id = ?")
        .bind(folder_path)
        .bind(meeting_id)
        .execute(pool)
        .await
        .map(|_| ())
}

/// 移动目录；跨盘（`EXDEV`）时降级为复制后删除源目录。
fn move_directory(source: &Path, target: &Path) -> io::Result<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    match fs::rename(source, target) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::CrossesDevices => {
            copy_directory(source, target)?;
            fs::remove_dir_all(source)
        }
        Err(e) => Err(e),
    }
}

fn copy_directory(source: &Path, target: &Path) -> io::Result<()> {
    fs::create_dir_all(target)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let destination = target.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_directory(&entry.path(), &destination)?;
        } else {
            fs::copy(entry.path(), &destination)?;
        }
    }
    Ok(())
}

/// 从 `start` 向上删除空目录，直到（并包括）`stop_at`；遇到非空目录即停止。
fn prune_empty_dirs(start: &Path, stop_at: &Path) {
    let Ok(mut dir) = start.canonicalize() else {
        return;
    };
    loop {
        let is_root = dir == stop_at;
        if fs::remove_dir(&dir).is_err() || is_root {
            return;
        }
        match dir.parent() {
            Some(parent) => dir = parent.to_path_buf(),
            None => return,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::SqlitePoolOptions;
    use tempfile::tempdir;

    async fn test_pool() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE meetings (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                folder_path TEXT
            )",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    async fn insert_meeting(pool: &SqlitePool, id: &str, folder: &Path) {
        sqlx::query(
            "INSERT INTO meetings (id, title, created_at, updated_at, folder_path)
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(id)
        .bind("test")
        .bind("2026-01-01T00:00:00Z")
        .bind("2026-01-01T00:00:00Z")
        .bind(folder.to_string_lossy().to_string())
        .execute(pool)
        .await
        .unwrap();
    }

    async fn stored_folder(pool: &SqlitePool, id: &str) -> Option<String> {
        sqlx::query_as::<_, (Option<String>,)>("SELECT folder_path FROM meetings WHERE id = ?")
            .bind(id)
            .fetch_one(pool)
            .await
            .unwrap()
            .0
    }

    #[tokio::test]
    async fn migrates_recorded_folders_and_updates_database() {
        let pool = test_pool().await;
        let root = tempdir().unwrap();
        let old_root = root.path().join("old");
        let new_root = root.path().join("new");
        let meeting_a = old_root.join("Meeting-a");
        let meeting_b = old_root.join("Meeting-b");
        fs::create_dir_all(&meeting_a).unwrap();
        fs::create_dir_all(meeting_b.join(".checkpoints")).unwrap();
        fs::write(meeting_a.join("audio.mp4"), b"a").unwrap();
        fs::write(meeting_b.join(".checkpoints").join("0.mp4"), b"b").unwrap();
        insert_meeting(&pool, "m1", &meeting_a).await;
        insert_meeting(&pool, "m2", &meeting_b).await;

        let report = migrate_recordings_folder_in(&pool, &old_root, &new_root).await;

        assert_eq!(report.moved, 2);
        assert!(report.skipped.is_empty());
        assert!(report.failed.is_empty(), "{:?}", report.failed);
        assert_eq!(
            fs::read(new_root.join("Meeting-a").join("audio.mp4")).unwrap(),
            b"a"
        );
        assert_eq!(
            fs::read(
                new_root
                    .join("Meeting-b")
                    .join(".checkpoints")
                    .join("0.mp4")
            )
            .unwrap(),
            b"b"
        );
        assert!(!meeting_a.exists());
        assert!(!meeting_b.exists());
        assert_eq!(
            stored_folder(&pool, "m1").await.as_deref(),
            Some(new_root.join("Meeting-a").to_string_lossy().as_ref())
        );
        assert_eq!(
            stored_folder(&pool, "m2").await.as_deref(),
            Some(new_root.join("Meeting-b").to_string_lossy().as_ref())
        );
        // 旧根目录搬空后一并删除。
        assert!(!old_root.exists());
    }

    #[tokio::test]
    async fn skips_when_target_folder_already_exists() {
        let pool = test_pool().await;
        let root = tempdir().unwrap();
        let old_root = root.path().join("old");
        let new_root = root.path().join("new");
        let meeting_a = old_root.join("Meeting-a");
        fs::create_dir_all(&meeting_a).unwrap();
        fs::write(meeting_a.join("audio.mp4"), b"a").unwrap();
        fs::create_dir_all(new_root.join("Meeting-a")).unwrap();
        insert_meeting(&pool, "m1", &meeting_a).await;

        let report = migrate_recordings_folder_in(&pool, &old_root, &new_root).await;

        assert_eq!(report.moved, 0);
        assert_eq!(report.skipped, vec!["Meeting-a".to_string()]);
        assert!(report.failed.is_empty(), "{:?}", report.failed);
        assert!(meeting_a.exists());
        assert_eq!(
            stored_folder(&pool, "m1").await.as_deref(),
            Some(meeting_a.to_string_lossy().as_ref())
        );
    }

    #[tokio::test]
    async fn ignores_meetings_outside_the_old_root() {
        let pool = test_pool().await;
        let root = tempdir().unwrap();
        let old_root = root.path().join("old");
        let new_root = root.path().join("new");
        fs::create_dir_all(&old_root).unwrap();
        let imported = root.path().join("elsewhere").join("Imported");
        fs::create_dir_all(&imported).unwrap();
        insert_meeting(&pool, "m1", &imported).await;

        let report = migrate_recordings_folder_in(&pool, &old_root, &new_root).await;

        assert_eq!(report.moved, 0);
        assert!(report.skipped.is_empty());
        assert!(report.failed.is_empty(), "{:?}", report.failed);
        assert!(imported.exists());
        assert_eq!(
            stored_folder(&pool, "m1").await.as_deref(),
            Some(imported.to_string_lossy().as_ref())
        );
    }

    #[tokio::test]
    async fn keeps_unrelated_content_in_the_old_root() {
        let pool = test_pool().await;
        let root = tempdir().unwrap();
        let old_root = root.path().join("old");
        let new_root = root.path().join("new");
        let meeting_a = old_root.join("Meeting-a");
        fs::create_dir_all(&meeting_a).unwrap();
        let keep = old_root.join("notes.txt");
        fs::write(&keep, b"keep").unwrap();
        insert_meeting(&pool, "m1", &meeting_a).await;

        let report = migrate_recordings_folder_in(&pool, &old_root, &new_root).await;

        assert_eq!(report.moved, 1);
        assert!(keep.exists());
        assert!(old_root.exists());
    }
}
