//! Tauri commands for selecting and reading reference documents.

use crate::reference_files::extract::{
    file_display_name, is_supported_reference_file, read_reference_file, ReferenceFileRef,
    ReferenceFileText,
};
use log::info;
use std::path::Path;
use tauri::{AppHandle, Runtime};
use tauri_plugin_dialog::DialogExt;

const REFERENCE_FILTERS: &[(&str, &[&str])] = &[
    (
        "文档",
        &["txt", "md", "markdown", "csv", "tsv", "json", "docx", "xlsx", "xls", "ods", "pdf"],
    ),
    ("所有文件", &["*"]),
];

/// Opens a multi-select file dialog and returns the chosen files.
#[tauri::command]
pub async fn select_reference_files<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<ReferenceFileRef>, String> {
    info!("Opening reference file dialog");

    let app_clone = app.clone();
    let picked = tokio::task::spawn_blocking(move || {
        let mut dialog = app_clone.dialog().file();
        for (label, extensions) in REFERENCE_FILTERS {
            dialog = dialog.add_filter(*label, extensions);
        }
        dialog.blocking_pick_files()
    })
    .await
    .map_err(|error| format!("文件选择失败：{error}"))?;

    let Some(files) = picked else {
        return Ok(Vec::new());
    };

    Ok(files
        .into_iter()
        .filter_map(|file| file.into_path().ok())
        .map(|path| ReferenceFileRef {
            name: file_display_name(&path),
            path: path.to_string_lossy().to_string(),
        })
        .collect())
}

/// Validates and canonicalizes a single path, returning a per-file error entry
/// instead of failing the whole batch.
fn validate_path(raw: &str) -> Result<String, String> {
    let path = Path::new(raw);
    if !path.is_absolute() {
        return Err("需要绝对路径".to_string());
    }
    if path
        .components()
        .any(|part| part == std::path::Component::ParentDir)
    {
        return Err("路径不能包含 ..".to_string());
    }
    let canonical = path
        .canonicalize()
        .map_err(|error| format!("无法读取文件：{error}"))?;
    if !canonical.is_file() {
        return Err("不是文件".to_string());
    }
    if !is_supported_reference_file(&canonical) {
        return Err("暂不支持的文件格式".to_string());
    }
    Ok(canonical.to_string_lossy().into_owned())
}

/// Reads and extracts text from reference files.
///
/// Paths are stored in the meeting notes, so they must remain readable after an
/// app restart; each path is validated strictly and independently. A bad path
/// yields an error entry for that file without discarding the others.
#[tauri::command]
pub async fn read_reference_files(
    paths: Vec<String>,
) -> Result<Vec<ReferenceFileText>, String> {
    let results = paths
        .into_iter()
        .map(|raw| {
            let name = file_display_name(Path::new(&raw));
            match validate_path(&raw) {
                Ok(canonical) => read_reference_file(&canonical),
                Err(error) => ReferenceFileText {
                    path: raw,
                    name,
                    text: String::new(),
                    chars: 0,
                    truncated: false,
                    error: Some(error),
                },
            }
        })
        .collect();
    Ok(results)
}
