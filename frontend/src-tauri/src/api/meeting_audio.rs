use crate::audio::{
    constants::AUDIO_EXTENSIONS, recording_preferences::get_default_recordings_folder,
};
use crate::database::repositories::meeting::MeetingsRepository;
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{self, Read},
    path::{Component, Path, PathBuf},
};
use tauri::{Manager, Runtime, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum MeetingAudio {
    Unavailable,
    NeedsPermission,
    Ready { path: String },
}

#[derive(Deserialize)]
struct AudioMetadata {
    audio_file: Option<String>,
}

fn is_audio_filename(name: &str) -> bool {
    name.strip_prefix("audio.")
        .is_some_and(|ext| AUDIO_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
}

fn has_parent_component(path: &Path) -> bool {
    path.components().any(|part| part == Component::ParentDir)
}

fn invalid_recording() -> io::Error {
    io::Error::from(io::ErrorKind::InvalidData)
}

fn read_audio_hint(folder: &Path) -> io::Result<Option<String>> {
    let path = folder.join("metadata.json");
    match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => return Err(invalid_recording()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    }
    if path.canonicalize()? != path {
        return Err(invalid_recording());
    }
    let mut data = Vec::new();
    File::open(path)?.take(64 * 1024).read_to_end(&mut data)?;
    let metadata: AudioMetadata = serde_json::from_slice(&data)?;
    Ok(metadata.audio_file)
}

pub(crate) fn find_meeting_audio(folder: &Path) -> io::Result<Option<PathBuf>> {
    if !folder.is_absolute() || has_parent_component(folder) {
        return Err(invalid_recording());
    }
    let folder = match folder.canonicalize() {
        Ok(folder) => folder,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    if !folder.is_dir() {
        return Ok(None);
    }

    let path = match read_audio_hint(&folder)? {
        Some(name) if name.is_empty() => return Ok(None),
        Some(name) if is_audio_filename(&name) => folder.join(name),
        Some(_) => return Err(invalid_recording()),
        None => {
            let mut candidate = None;
            for entry in fs::read_dir(&folder)? {
                let entry = entry?;
                if entry.file_name().to_str().is_some_and(is_audio_filename)
                    && candidate.replace(entry.path()).is_some()
                {
                    return Err(invalid_recording());
                }
            }
            let Some(path) = candidate else {
                return Ok(None);
            };
            path
        }
    };

    match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() && metadata.len() > 0 => {}
        Ok(_) => return Err(invalid_recording()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    }
    // 拒绝符号链接、junction 等会将文件解析到会议目录之外的重定向。
    let canonical = path.canonicalize()?;
    if canonical.parent() != Some(folder.as_path()) {
        return Err(invalid_recording());
    }
    Ok(Some(canonical))
}

fn is_default_recording(path: &Path, root: &Path) -> bool {
    if !root.is_absolute() || has_parent_component(root) {
        return false;
    }
    let (Some(parent), Some(name)) = (root.parent(), root.file_name()) else {
        return false;
    };
    let (Ok(parent), Ok(root)) = (parent.canonicalize(), root.canonicalize()) else {
        return false;
    };
    // 默认目录本身不能通过链接把自动授权范围指向其他位置。
    root == parent.join(name) && path.parent().and_then(Path::parent) == Some(root.as_path())
}

#[tauri::command]
pub async fn get_meeting_audio<R: Runtime>(
    window: WebviewWindow<R>,
    state: State<'_, AppState>,
    meeting_id: String,
    confirm: bool,
) -> Result<MeetingAudio, String> {
    let meeting = MeetingsRepository::get_meeting_metadata(state.db_manager.pool(), &meeting_id)
        .await
        .map_err(|_| "会议录音信息读取失败".to_string())?;
    let Some(folder) = meeting.and_then(|meeting| meeting.folder_path) else {
        return Ok(MeetingAudio::Unavailable);
    };

    let result = tokio::task::spawn_blocking(move || -> anyhow::Result<MeetingAudio> {
        let folder = Path::new(&folder);
        let Some(path) = find_meeting_audio(folder)? else {
            return Ok(MeetingAudio::Unavailable);
        };
        if !is_default_recording(&path, &get_default_recordings_folder()) {
            if !confirm {
                return Ok(MeetingAudio::NeedsPermission);
            }
            let allowed = window
                .dialog()
                .message(format!(
                    "是否允许 Meetily 播放以下录音？\n\n{}",
                    path.display()
                ))
                .title("允许播放此录音")
                .parent(&window)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "允许播放".into(),
                    "取消".into(),
                ))
                .blocking_show();
            if !allowed {
                return Ok(MeetingAudio::NeedsPermission);
            }
            // 确认框打开期间文件可能已移动；不能改为授权另一个候选文件。
            if find_meeting_audio(folder)?.as_ref() != Some(&path) {
                return Ok(MeetingAudio::Unavailable);
            }
        }
        let source = path.to_str().ok_or_else(invalid_recording)?.to_owned();
        window.asset_protocol_scope().allow_file(&path)?;
        Ok(MeetingAudio::Ready { path: source })
    })
    .await;

    match result {
        Ok(Ok(audio)) => Ok(audio),
        Ok(Err(_)) | Err(_) => {
            log::warn!("Meeting audio lookup or authorization failed");
            Err("无法读取会议录音".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn resolves_recording_and_import_without_metadata() {
        let root = tempdir().unwrap();
        for (name, audio) in [("recorded", "audio.mp4"), ("imported", "audio.WAV")] {
            let folder = root.path().join(name);
            fs::create_dir(&folder).unwrap();
            let path = folder.join(audio);
            fs::write(&path, b"test fixture").unwrap();
            assert_eq!(
                find_meeting_audio(&folder).unwrap(),
                Some(path.canonicalize().unwrap())
            );
        }
    }

    #[test]
    fn respects_metadata_and_rejects_ambiguous_files() {
        let folder = tempdir().unwrap();
        let path = folder.path().join("audio.mp4");
        fs::write(&path, b"test fixture").unwrap();
        fs::write(folder.path().join("audio.mp3"), b"other fixture").unwrap();
        assert!(find_meeting_audio(folder.path()).is_err());

        let metadata = folder.path().join("metadata.json");
        fs::write(&metadata, br#"{"audio_file":"audio.mp4"}"#).unwrap();
        assert_eq!(
            find_meeting_audio(folder.path()).unwrap(),
            Some(path.canonicalize().unwrap())
        );
        fs::write(&metadata, br#"{"audio_file":""}"#).unwrap();
        assert_eq!(find_meeting_audio(folder.path()).unwrap(), None);
        fs::write(&metadata, br#"{"audio_file":"../audio.mp4"}"#).unwrap();
        assert!(find_meeting_audio(folder.path()).is_err());
    }

    #[test]
    fn distinguishes_missing_files_from_invalid_files() {
        let folder = tempdir().unwrap();
        assert_eq!(
            find_meeting_audio(&folder.path().join("gone")).unwrap(),
            None
        );
        assert_eq!(find_meeting_audio(folder.path()).unwrap(), None);
        let path = folder.path().join("audio.mp4");
        fs::write(&path, []).unwrap();
        assert!(find_meeting_audio(folder.path()).is_err());
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        assert!(find_meeting_audio(folder.path()).is_err());
        assert!(find_meeting_audio(Path::new("relative/meeting")).is_err());
    }

    #[test]
    fn automatic_playback_only_covers_direct_meetings_in_default_root() {
        let root = tempdir().unwrap();
        let default = root.path().join("meetily-recordings");
        fs::create_dir(&default).unwrap();
        let canonical = default.canonicalize().unwrap();
        assert!(is_default_recording(
            &canonical.join("meeting/audio.mp4"),
            &default
        ));
        assert!(!is_default_recording(
            &canonical.join("meeting/nested/audio.mp4"),
            &default
        ));
        assert!(!is_default_recording(
            &root.path().join("other/meeting/audio.mp4"),
            &default
        ));
        assert!(!is_default_recording(
            &canonical.join("meeting/audio.mp4"),
            Path::new("meetily-recordings")
        ));
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinked_audio_and_redirected_default_root() {
        use std::os::unix::fs::symlink;

        let root = tempdir().unwrap();
        let default = root.path().join("meetily-recordings");
        let other = root.path().join("other");
        let meeting = other.join("meeting");
        fs::create_dir_all(&meeting).unwrap();
        let outside = root.path().join("audio.mp4");
        fs::write(&outside, b"outside").unwrap();
        symlink(outside, meeting.join("audio.mp4")).unwrap();
        assert!(find_meeting_audio(&meeting).is_err());
        symlink(&other, &default).unwrap();
        assert!(!is_default_recording(
            &meeting.canonicalize().unwrap().join("audio.mp4"),
            &default
        ));
    }
}
