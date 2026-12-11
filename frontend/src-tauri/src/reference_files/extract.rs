//! Text extraction from user-selected reference documents.
//!
//! Supports plain text/code, CSV, DOCX, XLSX/XLS/ODS, and PDF. Parsing is
//! dispatched by file extension; an unsupported or unreadable file yields an
//! error entry rather than aborting the whole batch.

use anyhow::{anyhow, Result};
use calamine::{open_workbook_auto, DataType, Reader};
use std::io::Read;
use std::path::Path;

/// Upper bound on a single file read into memory (bytes).
const MAX_FILE_BYTES: u64 = 20 * 1024 * 1024;
/// Per-file character budget for the extracted text.
pub const MAX_FILE_CHARS: usize = 20_000;
/// Total character budget across all files.
pub const MAX_TOTAL_CHARS: usize = 60_000;

const TEXT_EXTENSIONS: &[&str] = &[
    "txt", "md", "markdown", "csv", "tsv", "json", "yaml", "yml", "toml", "log", "xml", "html",
    "htm", "ini", "cfg", "conf", "rs", "ts", "tsx", "js", "jsx", "py", "java", "kt", "go", "c",
    "h", "cpp", "hpp", "cs", "rb", "php", "sh", "ps1", "sql", "css", "scss",
];

/// A file selected by the user, returned by the picker.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ReferenceFileRef {
    pub path: String,
    pub name: String,
}

/// Extracted text for one reference file.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ReferenceFileText {
    pub path: String,
    pub name: String,
    pub text: String,
    pub chars: usize,
    pub truncated: bool,
    pub error: Option<String>,
}

pub fn file_display_name(path: &Path) -> String {
    match path.file_name().and_then(|name| name.to_str()) {
        Some(name) => name.to_string(),
        None => path.to_string_lossy().into_owned(),
    }
}

fn extension_of(path: &Path) -> String {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .unwrap_or_default()
}

/// Decodes bytes as UTF-8, falling back to GB18030 for legacy Chinese files.
fn decode_text(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(text) => text.to_string(),
        Err(_) => {
            let (decoded, _, _) = encoding_rs::GB18030.decode(bytes);
            decoded.into_owned()
        }
    }
}

fn read_text_file(path: &Path) -> Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut bytes = Vec::new();
    file.by_ref().take(MAX_FILE_BYTES).read_to_end(&mut bytes)?;
    Ok(decode_text(&bytes))
}

fn extract_docx(path: &Path) -> Result<String> {
    use docx_rs::{read_docx, DocumentChild, ParagraphChild, RunChild};

    let bytes = std::fs::read(path)?;
    let docx = read_docx(&bytes).map_err(|error| anyhow!("无法解析 DOCX：{error}"))?;
    let mut out = String::new();
    for child in &docx.document.children {
        if let DocumentChild::Paragraph(paragraph) = child {
            let mut line = String::new();
            for item in &paragraph.children {
                if let ParagraphChild::Run(run) = item {
                    for run_child in &run.children {
                        if let RunChild::Text(text) = run_child {
                            line.push_str(&text.text);
                        }
                    }
                }
            }
            out.push_str(line.trim_end());
            out.push('\n');
        }
    }
    Ok(out)
}

fn extract_spreadsheet(path: &Path) -> Result<String> {
    let mut workbook =
        open_workbook_auto(path).map_err(|error| anyhow!("无法打开表格：{error}"))?;
    let sheet_names = workbook.sheet_names().to_owned();
    let mut out = String::new();
    for sheet_name in sheet_names {
        if let Ok(range) = workbook.worksheet_range(&sheet_name) {
            out.push_str(&format!("### {sheet_name}\n"));
            for row in range.rows() {
                let cells: Vec<String> = row
                    .iter()
                    .map(|cell| cell.as_string().unwrap_or_default())
                    .collect();
                let line = cells.join("\t").trim_end().to_string();
                if !line.is_empty() {
                    out.push_str(&line);
                    out.push('\n');
                }
            }
        }
    }
    Ok(out)
}

fn extract_pdf(path: &Path) -> Result<String> {
    pdf_extract::extract_text(path).map_err(|error| anyhow!("无法解析 PDF：{error}"))
}

/// Returns whether the file extension is one this module can extract text from.
pub fn is_supported_reference_file(path: &Path) -> bool {
    let extension = extension_of(path);
    TEXT_EXTENSIONS.contains(&extension.as_str())
        || matches!(
            extension.as_str(),
            "docx" | "xlsx" | "xls" | "xlsm" | "xlsb" | "ods" | "pdf"
        )
}

/// Extracts text from a single file, dispatching on its extension.
pub fn extract_text(path: &Path) -> Result<String> {
    let extension = extension_of(path);
    if TEXT_EXTENSIONS.contains(&extension.as_str()) {
        return read_text_file(path);
    }
    match extension.as_str() {
        "docx" => extract_docx(path),
        "xlsx" | "xls" | "xlsm" | "xlsb" | "ods" => extract_spreadsheet(path),
        "pdf" => extract_pdf(path),
        "" => Err(anyhow!("无法识别文件类型")),
        other => Err(anyhow!("暂不支持的文件格式：.{other}")),
    }
}

/// Truncates text to `max_chars` characters, returning whether it was cut.
pub fn truncate_chars(text: &str, max_chars: usize) -> (String, bool) {
    if text.chars().count() <= max_chars {
        return (text.to_string(), false);
    }
    let cut: String = text.chars().take(max_chars).collect();
    (cut, true)
}

/// Extracts text from one file, applying the per-file character budget.
pub fn read_reference_file(raw_path: &str) -> ReferenceFileText {
    let path = Path::new(raw_path);
    let name = file_display_name(path);

    match extract_text(path) {
        Ok(text) => {
            let (text, truncated) = truncate_chars(&text, MAX_FILE_CHARS);
            let chars = text.chars().count();
            let text = if truncated {
                format!("{text}\n\n（内容过长，已截断）")
            } else {
                text
            };
            let error = if text.trim().is_empty() {
                Some("未提取到文本（扫描件或空文档）".to_string())
            } else {
                None
            };
            ReferenceFileText {
                path: raw_path.to_string(),
                name,
                text,
                chars,
                truncated,
                error,
            }
        }
        Err(error) => ReferenceFileText {
            path: raw_path.to_string(),
            name,
            text: String::new(),
            chars: 0,
            truncated: false,
            error: Some(error.to_string()),
        },
    }
}

/// Reads and extracts a batch of files, applying per-file and total budgets.
pub fn read_reference_files(paths: &[String]) -> Vec<ReferenceFileText> {
    let mut results = Vec::with_capacity(paths.len());
    let mut remaining_total = MAX_TOTAL_CHARS;

    for raw_path in paths {
        if remaining_total == 0 {
            results.push(ReferenceFileText {
                path: raw_path.clone(),
                name: file_display_name(Path::new(raw_path)),
                text: String::new(),
                chars: 0,
                truncated: false,
                error: Some("参考材料总量已达上限，未读取".to_string()),
            });
            continue;
        }

        let mut file = read_reference_file(raw_path);
        if file.error.is_none() && file.chars > remaining_total {
            let (text, _) = truncate_chars(&file.text, remaining_total);
            file.chars = text.chars().count();
            file.text = format!("{text}\n\n（内容过长，已截断）");
            file.truncated = true;
        }
        remaining_total = remaining_total.saturating_sub(file.chars);
        results.push(file);
    }

    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn truncate_keeps_short_text_and_marks_long() {
        assert_eq!(truncate_chars("short", 10), ("short".to_string(), false));
        let (cut, truncated) = truncate_chars("abcdefghij", 4);
        assert_eq!(cut, "abcd");
        assert!(truncated);
    }

    #[test]
    fn truncate_counts_unicode_chars_not_bytes() {
        let (cut, truncated) = truncate_chars("中文测试内容", 3);
        assert_eq!(cut, "中文测");
        assert!(truncated);
    }

    #[test]
    fn decodes_utf8_and_falls_back_to_gb18030() {
        assert_eq!(decode_text("你好".as_bytes()), "你好");
        // "你好" encoded as GB18030
        let (gbk, _, _) = encoding_rs::GB18030.encode("你好");
        assert_eq!(decode_text(&gbk), "你好");
    }

    #[test]
    fn extracts_plain_text_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notes.md");
        std::fs::write(&path, "# 标题\n内容").unwrap();
        assert_eq!(extract_text(&path).unwrap(), "# 标题\n内容");
    }

    #[test]
    fn unsupported_extension_returns_error() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("binary.xyz");
        std::fs::write(&path, [0u8, 1, 2]).unwrap();
        assert!(extract_text(&path).unwrap_err().to_string().contains("暂不支持"));
    }

    #[test]
    fn read_batch_applies_total_budget() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.txt");
        std::fs::write(&a, "a".repeat(MAX_FILE_CHARS + 100)).unwrap();
        let results = read_reference_files(&[a.to_string_lossy().to_string()]);
        assert_eq!(results.len(), 1);
        assert!(results[0].truncated);
        assert_eq!(results[0].chars, MAX_FILE_CHARS);
    }

    #[test]
    fn batch_keeps_good_files_when_one_fails() {
        let dir = tempfile::tempdir().unwrap();
        let good = dir.path().join("good.txt");
        std::fs::write(&good, "内容").unwrap();
        let missing = dir.path().join("missing.txt");

        let results = read_reference_files(&[
            missing.to_string_lossy().to_string(),
            good.to_string_lossy().to_string(),
        ]);

        assert_eq!(results.len(), 2);
        assert!(results[0].error.is_some());
        assert_eq!(results[1].text, "内容");
        assert!(results[1].error.is_none());
    }

    #[test]
    fn is_supported_reference_file_matches_known_extensions() {
        assert!(is_supported_reference_file(Path::new("a.pdf")));
        assert!(is_supported_reference_file(Path::new("a.DOCX")));
        assert!(is_supported_reference_file(Path::new("a.rs")));
        assert!(!is_supported_reference_file(Path::new("a.exe")));
    }

    #[test]
    fn empty_document_reports_error() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("empty.txt");
        std::fs::write(&path, "   \n").unwrap();
        let results = read_reference_files(&[path.to_string_lossy().to_string()]);
        assert!(results[0].error.is_some());
    }

    #[test]
    fn data_cell_string_conversion_compiles() {
        // Guards against calamine API drift in the pinned version.
        use calamine::Data;
        let cell = Data::String("x".to_string());
        assert_eq!(cell.as_string().as_deref(), Some("x"));
    }
}
