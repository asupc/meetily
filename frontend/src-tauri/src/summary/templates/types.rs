use serde::{Deserialize, Serialize};

/// Represents a single section in a meeting template
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TemplateSection {
    /// Section title (e.g., "Summary", "Action Items")
    pub title: String,

    /// Instruction for the LLM on what to extract/include
    pub instruction: String,

    /// Format type: "paragraph", "list", or "string"
    pub format: String,

    /// Optional markdown formatting hint for list items (e.g., table structure)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item_format: Option<String>,

    /// Alternative formatting hint
    #[serde(skip_serializing_if = "Option::is_none")]
    pub example_item_format: Option<String>,
}

/// Represents a complete meeting template
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Template {
    /// Template display name
    pub name: String,

    /// Brief description of the template's purpose
    pub description: String,

    /// List of sections in the template
    pub sections: Vec<TemplateSection>,
}

impl Template {
    /// Validates the template structure
    pub fn validate(&self) -> Result<(), String> {
        if self.name.trim().is_empty() {
            return Err("模板名称不能为空".to_string());
        }

        if self.description.trim().is_empty() {
            return Err("模板说明不能为空".to_string());
        }

        if self.sections.is_empty() {
            return Err("模板至少需要包含一个章节".to_string());
        }

        for (i, section) in self.sections.iter().enumerate() {
            if section.title.trim().is_empty() {
                return Err(format!("第 {} 个章节标题不能为空", i + 1));
            }

            if section.instruction.trim().is_empty() {
                return Err(format!("章节「{}」的写作指令不能为空", section.title.trim()));
            }

            match section.format.as_str() {
                "paragraph" | "list" | "string" => {},
                other => return Err(format!(
                    "章节「{}」的格式 '{}' 无效，必须是 'paragraph'、'list' 或 'string'",
                    section.title.trim(), other
                )),
            }
        }

        Ok(())
    }

    /// Generates a clean markdown template structure
    pub fn to_markdown_structure(&self) -> String {
        let mut markdown = String::from("# <Add Title here>\n\n");

        for section in &self.sections {
            markdown.push_str(&format!("**{}**\n\n", section.title));
        }

        markdown
    }

    /// Generates a readable markdown framework preview illustrating headings,
    /// section output shapes (paragraph / list / table / single-line field),
    /// and extraction instructions.
    pub fn to_framework_preview(&self) -> String {
        let mut out = String::from("# [AI 自动生成的会议标题]\n\n");

        for section in &self.sections {
            out.push_str(&format!("## {}\n\n", section.title.trim()));

            let item_fmt = section
                .item_format
                .as_deref()
                .or(section.example_item_format.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty());

            if let Some(fmt) = item_fmt {
                if fmt.contains('|') {
                    out.push_str(fmt);
                    out.push('\n');
                    // Append one illustrative placeholder row matching column count
                    if let Some(header_line) = fmt.lines().next() {
                        let cols = header_line
                            .trim()
                            .trim_matches('|')
                            .split('|')
                            .filter(|c| !c.trim().is_empty())
                            .count();
                        if cols > 0 {
                            let row = vec!["示例内容…"; cols].join(" | ");
                            out.push_str(&format!("| {} |\n", row));
                        }
                    }
                    out.push('\n');
                } else {
                    out.push_str(&format!("- {}\n- …\n\n", fmt));
                }
            } else {
                match section.format.as_str() {
                    "list" => {
                        out.push_str("- 要点 1…\n- 要点 2…\n\n");
                    }
                    "paragraph" => {
                        out.push_str("> 段落正文（依据会议内容自动生成完整叙述）\n\n");
                    }
                    _ => {
                        out.push_str("`[单行字段内容]`\n\n");
                    }
                }
            }
        }

        out.trim_end().to_string()
    }

    /// Generates section-specific instructions for the LLM
    pub fn to_section_instructions(&self) -> String {
        let mut instructions = String::from(
            "- **For the main title (`# [AI-Generated Title]`):** Analyze the entire transcript and create a concise, descriptive title for the meeting.\n"
        );

        for section in &self.sections {
            instructions.push_str(&format!(
                "- **For the '{}' section:** {}.\n",
                section.title, section.instruction
            ));

            // Add item format instructions if present
            let item_format = section.item_format.as_ref()
                .or(section.example_item_format.as_ref());

            if let Some(format) = item_format {
                instructions.push_str(&format!(
                    "  - Items in this section should follow the format: `{}`.\n",
                    format
                ));
            }
        }

        instructions
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_validate_valid_template() {
        let template = Template {
            name: "Test Template".to_string(),
            description: "A test template".to_string(),
            sections: vec![
                TemplateSection {
                    title: "Summary".to_string(),
                    instruction: "Provide a summary".to_string(),
                    format: "paragraph".to_string(),
                    item_format: None,
                    example_item_format: None,
                },
            ],
        };

        assert!(template.validate().is_ok());
    }

    #[test]
    fn test_validate_empty_name() {
        let template = Template {
            name: "".to_string(),
            description: "A test template".to_string(),
            sections: vec![],
        };

        assert!(template.validate().is_err());
    }

    #[test]
    fn test_validate_invalid_format() {
        let template = Template {
            name: "Test".to_string(),
            description: "Test".to_string(),
            sections: vec![
                TemplateSection {
                    title: "Test".to_string(),
                    instruction: "Test".to_string(),
                    format: "invalid".to_string(),
                    item_format: None,
                    example_item_format: None,
                },
            ],
        };

        assert!(template.validate().is_err());
    }
}
