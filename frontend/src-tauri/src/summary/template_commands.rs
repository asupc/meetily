use crate::summary::templates::{self, Template, TemplateSection};
use log::{info, warn};
use serde::{Deserialize, Serialize};
use tauri::Runtime;

/// Template metadata for UI display
#[derive(Debug, Serialize, Deserialize)]
pub struct TemplateInfo {
    /// Template identifier (e.g., "daily_standup", "standard_meeting")
    pub id: String,

    /// Display name for the template
    pub name: String,

    /// Brief description of the template's purpose
    pub description: String,

    /// Whether this template originates from built-in/bundled templates
    pub is_builtin: bool,

    /// Whether a user custom/override JSON file exists for this template
    pub is_customized: bool,

    /// Number of sections defined in this template
    pub section_count: usize,
}

/// Detailed template structure for preview and editing
#[derive(Debug, Serialize, Deserialize)]
pub struct TemplateDetails {
    /// Template identifier
    pub id: String,

    /// Display name
    pub name: String,

    /// Description
    pub description: String,

    /// List of section titles in order (kept for backward compatibility)
    pub sections: Vec<String>,

    /// Full structured section definitions (title, instruction, format, item_format)
    pub section_items: Vec<TemplateSection>,

    /// Generated markdown outline preview for the template
    pub markdown_preview: String,

    /// Whether this template originates from built-in/bundled templates
    pub is_builtin: bool,

    /// Whether a user custom/override JSON file exists for this template
    pub is_customized: bool,
}

fn build_template_details(template_id: String, template: Template) -> TemplateDetails {
    let section_titles: Vec<String> = template
        .sections
        .iter()
        .map(|section| section.title.clone())
        .collect();
    let markdown_preview = template.to_framework_preview();
    let is_builtin = templates::is_builtin_or_bundled_template(&template_id);
    let is_customized = templates::has_custom_override(&template_id);

    TemplateDetails {
        id: template_id,
        name: template.name,
        description: template.description,
        sections: section_titles,
        section_items: template.sections,
        markdown_preview,
        is_builtin,
        is_customized,
    }
}

/// Lists all available templates
#[tauri::command]
pub async fn api_list_templates<R: Runtime>(
    _app: tauri::AppHandle<R>,
) -> Result<Vec<TemplateInfo>, String> {
    info!("api_list_templates called");

    let entries = templates::list_templates_with_meta();

    let template_infos: Vec<TemplateInfo> = entries
        .into_iter()
        .map(|entry| TemplateInfo {
            id: entry.id,
            name: entry.name,
            description: entry.description,
            is_builtin: entry.is_builtin,
            is_customized: entry.is_customized,
            section_count: entry.section_count,
        })
        .collect();

    info!("Found {} available templates", template_infos.len());

    Ok(template_infos)
}

/// Gets detailed information and section framework for a specific template
#[tauri::command]
pub async fn api_get_template_details<R: Runtime>(
    _app: tauri::AppHandle<R>,
    template_id: String,
) -> Result<TemplateDetails, String> {
    info!("api_get_template_details called for template_id: {}", template_id);

    let clean_id = templates::sanitize_template_id(&template_id)?;
    let template = templates::get_template(&clean_id)?;
    let details = build_template_details(clean_id, template);

    info!("Retrieved template details for '{}'", details.name);

    Ok(details)
}

/// Validates a custom template JSON string
#[tauri::command]
pub async fn api_validate_template<R: Runtime>(
    _app: tauri::AppHandle<R>,
    template_json: String,
) -> Result<String, String> {
    info!("api_validate_template called");

    match templates::validate_and_parse_template(&template_json) {
        Ok(template) => {
            info!("Template '{}' validated successfully", template.name);
            Ok(template.name)
        }
        Err(e) => {
            warn!("Template validation failed: {}", e);
            Err(e)
        }
    }
}

/// Creates a new custom template or saves edits to an existing template
/// (built-in templates are saved as user overrides and can be reset later).
#[tauri::command]
pub async fn api_save_template<R: Runtime>(
    _app: tauri::AppHandle<R>,
    template_id: Option<String>,
    template: Template,
) -> Result<TemplateDetails, String> {
    info!("api_save_template called (template_id={:?})", template_id);

    // Normalize whitespace in fields before validation and persistence
    let normalized = Template {
        name: template.name.trim().to_string(),
        description: template.description.trim().to_string(),
        sections: template
            .sections
            .into_iter()
            .map(|sec| {
                let effective_item_fmt = sec
                    .item_format
                    .or(sec.example_item_format)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                TemplateSection {
                    title: sec.title.trim().to_string(),
                    instruction: sec.instruction.trim().to_string(),
                    format: sec.format.trim().to_string(),
                    item_format: effective_item_fmt,
                    example_item_format: None,
                }
            })
            .collect(),
    };

    normalized.validate()?;

    let target_id = match template_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(existing_id) => templates::sanitize_template_id(existing_id)?,
        None => templates::generate_custom_template_id(&normalized.name),
    };

    let saved_id = templates::save_template(&target_id, &normalized)?;
    let saved_template = templates::get_template(&saved_id)?;
    Ok(build_template_details(saved_id, saved_template))
}

/// Deletes a user-created custom template.
#[tauri::command]
pub async fn api_delete_template<R: Runtime>(
    _app: tauri::AppHandle<R>,
    template_id: String,
) -> Result<String, String> {
    info!("api_delete_template called for template_id: {}", template_id);
    let clean_id = templates::sanitize_template_id(&template_id)?;
    templates::delete_custom_template(&clean_id)?;
    Ok(clean_id)
}

/// Resets an overridden built-in/bundled template back to its default framework.
#[tauri::command]
pub async fn api_reset_template<R: Runtime>(
    _app: tauri::AppHandle<R>,
    template_id: String,
) -> Result<TemplateDetails, String> {
    info!("api_reset_template called for template_id: {}", template_id);
    let clean_id = templates::sanitize_template_id(&template_id)?;
    let restored = templates::reset_template_to_default(&clean_id)?;
    Ok(build_template_details(clean_id, restored))
}

/// Duplicates any template (built-in or custom) into a new custom template.
#[tauri::command]
pub async fn api_duplicate_template<R: Runtime>(
    _app: tauri::AppHandle<R>,
    source_template_id: String,
    new_name: Option<String>,
) -> Result<TemplateDetails, String> {
    info!(
        "api_duplicate_template called for source_template_id: {}",
        source_template_id
    );
    let clean_source = templates::sanitize_template_id(&source_template_id)?;
    let mut cloned = templates::get_template(&clean_source)?;

    let target_name = new_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("{}（副本）", cloned.name));

    cloned.name = target_name;
    let new_id = templates::generate_custom_template_id(&cloned.name);
    let saved_id = templates::save_template(&new_id, &cloned)?;
    let saved_template = templates::get_template(&saved_id)?;
    Ok(build_template_details(saved_id, saved_template))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_validate_template_valid() {
        let valid_json = r#"
        {
            "name": "Test Template",
            "description": "A test template",
            "sections": [
                {
                    "title": "Summary",
                    "instruction": "Provide a summary",
                    "format": "paragraph"
                }
            ]
        }"#;

        let result = templates::validate_and_parse_template(valid_json);
        assert!(result.is_ok());
    }

    #[tokio::test]
    async fn test_validate_template_invalid() {
        let invalid_json = "invalid json";

        let result = templates::validate_and_parse_template(invalid_json);
        assert!(result.is_err());
    }

    #[test]
    fn test_build_template_details_generates_framework_preview() {
        let template = templates::get_template("standard_meeting").unwrap();
        let details = build_template_details("standard_meeting".to_string(), template);
        assert_eq!(details.sections.len(), details.section_items.len());
        assert!(details.markdown_preview.contains("# [AI 自动生成的会议标题]"));
        assert!(details.markdown_preview.contains("## 行动项"));
        assert!(details.markdown_preview.contains("| 负责人 | 待办事项 |"));
        assert!(details.is_builtin);
    }
}
