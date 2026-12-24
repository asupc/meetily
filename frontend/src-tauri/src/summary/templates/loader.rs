use super::defaults;
use super::types::Template;
use log::{debug, info, warn};
use once_cell::sync::Lazy;
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::{SystemTime, UNIX_EPOCH};

// Global storage for the bundled templates directory path
static BUNDLED_TEMPLATES_DIR: Lazy<RwLock<Option<PathBuf>>> = Lazy::new(|| RwLock::new(None));

/// Metadata summary returned when listing available templates
#[derive(Debug, Clone)]
pub struct TemplateListEntry {
    pub id: String,
    pub name: String,
    pub description: String,
    pub is_builtin: bool,
    pub is_customized: bool,
    pub section_count: usize,
}

/// Set the bundled templates directory path (called once at app startup)
pub fn set_bundled_templates_dir(path: PathBuf) {
    info!("Bundled templates directory set to: {:?}", path);
    if let Ok(mut dir) = BUNDLED_TEMPLATES_DIR.write() {
        *dir = Some(path);
    }
}

/// Get the user's custom templates directory path
///
/// Returns the platform-specific application data directory for custom templates:
/// - macOS: ~/Library/Application Support/Meetily/templates/
/// - Windows: %APPDATA%\Meetily\templates\
/// - Linux: ~/.config/Meetily/templates/
pub fn get_custom_templates_dir() -> Option<PathBuf> {
    let mut path = dirs::data_dir()?;
    path.push("Meetily");
    path.push("templates");
    Some(path)
}

/// Validate and normalize a template identifier so it is safe as a `.json` file stem.
pub fn sanitize_template_id(raw_id: &str) -> Result<String, String> {
    let trimmed = raw_id.trim();
    if trimmed.is_empty() {
        return Err("模板 ID 不能为空".to_string());
    }
    if trimmed.len() > 64 {
        return Err("模板 ID 长度不能超过 64 个字符".to_string());
    }
    if trimmed.contains("..") || trimmed.contains('/') || trimmed.contains('\\') {
        return Err("模板 ID 包含非法路径字符".to_string());
    }
    let valid_chars = trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if !valid_chars {
        return Err("模板 ID 仅支持英文字母、数字、下划线（_）和连字符（-）".to_string());
    }
    if !trimmed.chars().next().is_some_and(|c| c.is_ascii_alphanumeric()) {
        return Err("模板 ID 必须以英文字母或数字开头".to_string());
    }
    Ok(trimmed.to_string())
}

/// Generate a collision-free custom template identifier from an optional human-readable name.
pub fn generate_custom_template_id(name: &str) -> String {
    let existing = list_template_ids();
    generate_custom_template_id_with_existing(name, &existing)
}

fn generate_custom_template_id_with_existing(name: &str, existing: &[String]) -> String {
    let ascii_slug: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect::<String>()
        .split('_')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("_");

    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let base = if ascii_slug.is_empty() {
        format!("custom_{}", timestamp)
    } else {
        let short_slug: String = ascii_slug.chars().take(28).collect();
        format!("custom_{}_{}", short_slug, timestamp % 100000)
    };

    if !existing.iter().any(|id| id == &base) {
        return base;
    }

    for suffix in 2..1000 {
        let candidate = format!("{}_{}", base, suffix);
        if !existing.iter().any(|id| id == &candidate) {
            return candidate;
        }
    }

    format!("custom_{}", timestamp)
}

/// Check whether a template ID exists as a bundled resource file
fn has_bundled_template(template_id: &str) -> bool {
    let Ok(lock) = BUNDLED_TEMPLATES_DIR.read() else {
        return false;
    };
    let Some(bundled_dir) = lock.as_ref() else {
        return false;
    };
    bundled_dir.join(format!("{}.json", template_id)).is_file()
}

/// Returns true if the template ID corresponds to a built-in (embedded) or bundled app template.
pub fn is_builtin_or_bundled_template(template_id: &str) -> bool {
    defaults::get_builtin_template(template_id).is_some() || has_bundled_template(template_id)
}

/// Returns true if a custom JSON file exists in the user's custom templates directory.
pub fn has_custom_override(template_id: &str) -> bool {
    let Some(custom_dir) = get_custom_templates_dir() else {
        return false;
    };
    custom_dir.join(format!("{}.json", template_id)).is_file()
}

/// Load a template from the bundled resources directory
fn load_bundled_template(template_id: &str) -> Option<String> {
    let bundled_dir = BUNDLED_TEMPLATES_DIR.read().ok()?.clone()?;
    let template_path = bundled_dir.join(format!("{}.json", template_id));

    debug!("Checking for bundled template at: {:?}", template_path);

    match std::fs::read_to_string(&template_path) {
        Ok(content) => {
            info!("Loaded bundled template '{}' from {:?}", template_id, template_path);
            Some(content)
        }
        Err(e) => {
            debug!("No bundled template '{}' found: {}", template_id, e);
            None
        }
    }
}

/// Load a template from a specific custom templates directory
fn load_custom_template_from_dir(custom_dir: &Path, template_id: &str) -> Option<String> {
    let template_path = custom_dir.join(format!("{}.json", template_id));

    debug!("Checking for custom template at: {:?}", template_path);

    match std::fs::read_to_string(&template_path) {
        Ok(content) => {
            info!("Loaded custom template '{}' from {:?}", template_id, template_path);
            Some(content)
        }
        Err(e) => {
            debug!("No custom template '{}' found: {}", template_id, e);
            None
        }
    }
}

/// Load a template from the user's custom templates directory
fn load_custom_template(template_id: &str) -> Option<String> {
    let custom_dir = get_custom_templates_dir()?;
    load_custom_template_from_dir(&custom_dir, template_id)
}

/// Load the original bundled or embedded default template (bypassing any user override)
pub fn get_default_template(template_id: &str) -> Result<Template, String> {
    let clean_id = sanitize_template_id(template_id)?;
    let json_content = if let Some(bundled_content) = load_bundled_template(&clean_id) {
        bundled_content
    } else if let Some(builtin_content) = defaults::get_builtin_template(&clean_id) {
        builtin_content.to_string()
    } else {
        return Err(format!("模板 '{}' 不是内置模板，无法恢复默认版本", clean_id));
    };

    validate_and_parse_template(&json_content)
}

/// Load and parse a template by identifier
///
/// Fallback strategy:
/// 1. Check user's custom templates directory
/// 2. Check bundled resources directory (app templates)
/// 3. Fall back to built-in embedded templates
pub fn get_template(template_id: &str) -> Result<Template, String> {
    let clean_id = sanitize_template_id(template_id)?;
    info!("Loading template: {}", clean_id);

    let json_content = if let Some(custom_content) = load_custom_template(&clean_id) {
        debug!("Using custom template for '{}'", clean_id);
        custom_content
    } else if let Some(bundled_content) = load_bundled_template(&clean_id) {
        debug!("Using bundled template for '{}'", clean_id);
        bundled_content
    } else if let Some(builtin_content) = defaults::get_builtin_template(&clean_id) {
        debug!("Using built-in template for '{}'", clean_id);
        builtin_content.to_string()
    } else {
        return Err(format!(
            "Template '{}' not found. Available templates: {}",
            clean_id,
            list_template_ids().join(", ")
        ));
    };

    validate_and_parse_template(&json_content)
}

/// Save a template JSON into a specific directory (atomic write via temp file).
pub(crate) fn save_template_in_dir(
    dir: &Path,
    template_id: &str,
    template: &Template,
) -> Result<String, String> {
    let clean_id = sanitize_template_id(template_id)?;
    template.validate()?;

    std::fs::create_dir_all(dir)
        .map_err(|e| format!("无法创建自定义模板目录 {:?}: {}", dir, e))?;

    let serialized = serde_json::to_string_pretty(template)
        .map_err(|e| format!("序列化模板 JSON 失败: {}", e))?;

    let target_path = dir.join(format!("{}.json", clean_id));
    let tmp_path = dir.join(format!("{}.json.tmp", clean_id));

    std::fs::write(&tmp_path, serialized.as_bytes())
        .map_err(|e| format!("写入临时模板文件失败: {}", e))?;

    if let Err(rename_err) = std::fs::rename(&tmp_path, &target_path) {
        // On Windows, rename over an existing file may fail; fallback to direct write + cleanup.
        let write_res = std::fs::write(&target_path, serialized.as_bytes());
        let _ = std::fs::remove_file(&tmp_path);
        write_res.map_err(|e| format!("保存模板文件失败 ({}): {}", rename_err, e))?;
    }

    info!("Saved template '{}' to {:?}", clean_id, target_path);
    Ok(clean_id)
}

/// Save or override a template in the user's custom templates directory.
pub fn save_template(template_id: &str, template: &Template) -> Result<String, String> {
    let custom_dir = get_custom_templates_dir()
        .ok_or_else(|| "无法解析应用数据目录，无法保存模板".to_string())?;
    save_template_in_dir(&custom_dir, template_id, template)
}

/// Delete a pure custom template JSON file from a specific directory.
pub(crate) fn delete_custom_template_in_dir(
    dir: &Path,
    template_id: &str,
    is_builtin: bool,
) -> Result<(), String> {
    let clean_id = sanitize_template_id(template_id)?;
    if is_builtin {
        return Err("内置模板不支持删除，如需还原请使用“恢复默认”".to_string());
    }

    let target_path = dir.join(format!("{}.json", clean_id));
    if !target_path.exists() {
        return Err(format!("自定义模板 '{}' 不存在", clean_id));
    }

    std::fs::remove_file(&target_path)
        .map_err(|e| format!("删除自定义模板文件失败: {}", e))?;

    info!("Deleted custom template '{}' from {:?}", clean_id, target_path);
    Ok(())
}

/// Delete a custom template from the user's custom templates directory.
pub fn delete_custom_template(template_id: &str) -> Result<(), String> {
    let clean_id = sanitize_template_id(template_id)?;
    let custom_dir = get_custom_templates_dir()
        .ok_or_else(|| "无法解析应用数据目录，无法删除模板".to_string())?;
    delete_custom_template_in_dir(
        &custom_dir,
        &clean_id,
        is_builtin_or_bundled_template(&clean_id),
    )
}

/// Remove the user override file for a built-in/bundled template from a specific directory.
pub(crate) fn reset_template_override_in_dir(
    dir: &Path,
    template_id: &str,
    is_builtin: bool,
) -> Result<(), String> {
    let clean_id = sanitize_template_id(template_id)?;
    if !is_builtin {
        return Err("仅内置模板支持恢复默认".to_string());
    }

    let target_path = dir.join(format!("{}.json", clean_id));
    if target_path.exists() {
        std::fs::remove_file(&target_path)
            .map_err(|e| format!("移除模板自定义覆盖文件失败: {}", e))?;
        info!("Reset template '{}' by removing {:?}", clean_id, target_path);
    }

    Ok(())
}

/// Restore a built-in/bundled template back to its default definition.
pub fn reset_template_to_default(template_id: &str) -> Result<Template, String> {
    let clean_id = sanitize_template_id(template_id)?;
    let is_builtin = is_builtin_or_bundled_template(&clean_id);
    if !is_builtin {
        return Err("仅内置模板支持恢复默认".to_string());
    }

    if let Some(custom_dir) = get_custom_templates_dir() {
        reset_template_override_in_dir(&custom_dir, &clean_id, true)?;
    }

    get_default_template(&clean_id)
}

/// Validate and parse template JSON
pub fn validate_and_parse_template(json_content: &str) -> Result<Template, String> {
    let template: Template = serde_json::from_str(json_content)
        .map_err(|e| format!("Failed to parse template JSON: {}", e))?;

    template.validate()?;

    Ok(template)
}

/// List all available template identifiers
///
/// Returns a combined list of:
/// - Built-in template IDs
/// - Bundled template IDs (from app resources)
/// - Custom template IDs (from user's data directory)
pub fn list_template_ids() -> Vec<String> {
    let mut ids: Vec<String> = defaults::list_builtin_template_ids()
        .into_iter()
        .map(|s| s.to_string())
        .collect();

    // Add bundled templates if directory is set
    if let Ok(bundled_dir_lock) = BUNDLED_TEMPLATES_DIR.read() {
        if let Some(bundled_dir) = bundled_dir_lock.as_ref() {
            if bundled_dir.exists() {
                match std::fs::read_dir(bundled_dir) {
                    Ok(entries) => {
                        for entry in entries.flatten() {
                            if let Some(filename) = entry.file_name().to_str() {
                                if filename.ends_with(".json") {
                                    let id = filename.trim_end_matches(".json").to_string();
                                    if !ids.contains(&id) {
                                        ids.push(id);
                                    }
                                }
                            }
                        }
                    }
                    Err(e) => {
                        warn!("Failed to read bundled templates directory: {}", e);
                    }
                }
            }
        }
    }

    // Add custom templates if directory exists
    if let Some(custom_dir) = get_custom_templates_dir() {
        if custom_dir.exists() {
            match std::fs::read_dir(&custom_dir) {
                Ok(entries) => {
                    for entry in entries.flatten() {
                        if let Some(filename) = entry.file_name().to_str() {
                            if filename.ends_with(".json") {
                                let id = filename.trim_end_matches(".json").to_string();
                                if !ids.contains(&id) {
                                    ids.push(id);
                                }
                            }
                        }
                    }
                }
                Err(e) => {
                    warn!("Failed to read custom templates directory: {}", e);
                }
            }
        }
    }

    ids.sort();
    ids
}

/// List all available templates with their metadata
///
/// Returns a list of (id, name, description) tuples
pub fn list_templates() -> Vec<(String, String, String)> {
    list_templates_with_meta()
        .into_iter()
        .map(|entry| (entry.id, entry.name, entry.description))
        .collect()
}

/// List all available templates with rich source/customization metadata
pub fn list_templates_with_meta() -> Vec<TemplateListEntry> {
    let mut templates = Vec::new();

    for id in list_template_ids() {
        match get_template(&id) {
            Ok(template) => {
                let is_builtin = is_builtin_or_bundled_template(&id);
                let is_customized = has_custom_override(&id);
                templates.push(TemplateListEntry {
                    id,
                    name: template.name,
                    description: template.description,
                    is_builtin,
                    is_customized,
                    section_count: template.sections.len(),
                });
            }
            Err(e) => {
                warn!("Failed to load template '{}': {}", id, e);
            }
        }
    }

    templates
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::summary::templates::types::TemplateSection;

    fn sample_template(name: &str) -> Template {
        Template {
            name: name.to_string(),
            description: "用于单元测试的模板说明".to_string(),
            sections: vec![TemplateSection {
                title: "核心结论".to_string(),
                instruction: "提炼会议的核心结论".to_string(),
                format: "list".to_string(),
                item_format: None,
                example_item_format: None,
            }],
        }
    }

    #[test]
    fn test_get_builtin_template() {
        let template = get_template("daily_standup");
        assert!(template.is_ok());

        let template = template.unwrap();
        assert!(!template.name.is_empty());
        assert!(!template.sections.is_empty());
    }

    #[test]
    fn test_get_nonexistent_template() {
        let result = get_template("nonexistent_template");
        assert!(result.is_err());
    }

    #[test]
    fn test_list_template_ids() {
        let ids = list_template_ids();
        assert!(ids.contains(&"daily_standup".to_string()));
        assert!(ids.contains(&"standard_meeting".to_string()));
    }

    #[test]
    fn test_validate_invalid_json() {
        let result = validate_and_parse_template("invalid json");
        assert!(result.is_err());
    }

    #[test]
    fn test_sanitize_template_id() {
        assert_eq!(sanitize_template_id("custom_weekly-1").unwrap(), "custom_weekly-1");
        assert!(sanitize_template_id("../evil").is_err());
        assert!(sanitize_template_id("a/b").is_err());
        assert!(sanitize_template_id("   ").is_err());
        assert!(sanitize_template_id("-leading").is_err());
        assert!(sanitize_template_id("中文ID").is_err());
    }

    #[test]
    fn test_save_override_reset_and_delete_in_temp_dir() {
        let unique = format!(
            "meetily_tpl_test_{}_{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let temp_dir = std::env::temp_dir().join(unique);

        // Save custom template
        let tpl = sample_template("周报汇总");
        let saved_id = save_template_in_dir(&temp_dir, "custom_weekly", &tpl).unwrap();
        assert_eq!(saved_id, "custom_weekly");
        let loaded_raw = load_custom_template_from_dir(&temp_dir, "custom_weekly").unwrap();
        let parsed = validate_and_parse_template(&loaded_raw).unwrap();
        assert_eq!(parsed.name, "周报汇总");

        // Overwrite existing custom template
        let updated = sample_template("周报汇总 v2");
        save_template_in_dir(&temp_dir, "custom_weekly", &updated).unwrap();
        let loaded_raw_v2 = load_custom_template_from_dir(&temp_dir, "custom_weekly").unwrap();
        assert_eq!(validate_and_parse_template(&loaded_raw_v2).unwrap().name, "周报汇总 v2");

        // Built-in cannot be deleted, but override can be reset
        assert!(delete_custom_template_in_dir(&temp_dir, "standard_meeting", true).is_err());
        save_template_in_dir(&temp_dir, "standard_meeting", &tpl).unwrap();
        assert!(temp_dir.join("standard_meeting.json").exists());
        reset_template_override_in_dir(&temp_dir, "standard_meeting", true).unwrap();
        assert!(!temp_dir.join("standard_meeting.json").exists());

        // Pure custom template can be deleted
        delete_custom_template_in_dir(&temp_dir, "custom_weekly", false).unwrap();
        assert!(!temp_dir.join("custom_weekly.json").exists());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
