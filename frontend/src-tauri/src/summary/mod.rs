/// Summary module - handles all meeting summary generation functionality
///
/// This module contains:
/// - LLM client for communicating with various AI providers (OpenAI, Claude, Groq, Ollama, OpenRouter, CustomOpenAI)
/// - Processor for chunking transcripts and generating summaries
/// - Service layer for orchestrating summary generation
/// - Templates for structured meeting summary generation
/// - Tauri commands for frontend integration

use serde::{Deserialize, Serialize};

fn default_custom_protocol() -> String {
    "openai".to_string()
}

/// Custom LLM endpoint configuration (supports OpenAI and Anthropic protocols)
/// Stored as JSON in the database and used for connecting to custom API servers
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomOpenAIConfig {
    /// API protocol: "openai" (default) or "anthropic"
    #[serde(default = "default_custom_protocol")]
    pub protocol: String,
    /// Base URL of the API endpoint (e.g., "https://api.openai.com/v1" or "https://api.anthropic.com")
    pub endpoint: String,
    /// API key for authentication (optional if server doesn't require it)
    #[serde(rename = "apiKey")]
    pub api_key: Option<String>,
    /// Model identifier to use (e.g., "gpt-4o", "claude-sonnet-4-5-20250929", "deepseek-chat")
    pub model: String,
    /// Candidate models available under this custom service (for quick selection at generation time).
    #[serde(default)]
    pub models: Vec<String>,
    /// Maximum tokens for completion (optional)
    #[serde(rename = "maxTokens")]
    pub max_tokens: Option<i32>,
    /// Temperature parameter (optional)
    pub temperature: Option<f32>,
    /// Top-P sampling parameter (0.0-1.0, optional)
    #[serde(rename = "topP")]
    pub top_p: Option<f32>,
}

impl CustomOpenAIConfig {
    /// Returns a de-duplicated model list that always includes the default `model`.
    pub fn normalized_models(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        let default_model = self.model.trim();
        if !default_model.is_empty() {
            out.push(default_model.to_string());
        }
        for m in &self.models {
            let t = m.trim();
            if !t.is_empty() && !out.iter().any(|existing| existing == t) {
                out.push(t.to_string());
            }
        }
        out
    }
}

pub mod commands;
pub(crate) mod language_detection;
pub mod llm_client;
pub(crate) mod metadata;
pub mod processor;
pub mod service;
pub mod summary_engine;
pub mod template_commands;
pub mod templates;
pub mod terminology_proofread;

// Re-export Tauri commands (with their generated __cmd__ variants)
pub use commands::{
    __cmd__api_cancel_summary, __cmd__api_detect_transcript_summary_language,
    __cmd__api_get_meeting_detected_summary_language, __cmd__api_get_meeting_summary_language,
    __cmd__api_get_summary, __cmd__api_process_transcript,
    __cmd__api_save_meeting_detected_summary_language, __cmd__api_save_meeting_summary,
    __cmd__api_save_meeting_summary_language, __tauri_command_name_api_cancel_summary,
    __tauri_command_name_api_detect_transcript_summary_language,
    __tauri_command_name_api_get_meeting_detected_summary_language,
    __tauri_command_name_api_get_meeting_summary_language,
    __tauri_command_name_api_get_summary, __tauri_command_name_api_process_transcript,
    __tauri_command_name_api_save_meeting_detected_summary_language,
    __tauri_command_name_api_save_meeting_summary,
    __tauri_command_name_api_save_meeting_summary_language, api_cancel_summary,
    api_detect_transcript_summary_language, api_get_meeting_detected_summary_language,
    api_get_meeting_summary_language, api_get_summary, api_process_transcript,
    api_save_meeting_detected_summary_language, api_save_meeting_summary,
    api_save_meeting_summary_language,
};

// Re-export template commands
pub use template_commands::{
    __cmd__api_delete_template, __cmd__api_duplicate_template, __cmd__api_get_template_details,
    __cmd__api_list_templates, __cmd__api_reset_template, __cmd__api_save_template,
    __cmd__api_validate_template, __tauri_command_name_api_delete_template,
    __tauri_command_name_api_duplicate_template, __tauri_command_name_api_get_template_details,
    __tauri_command_name_api_list_templates, __tauri_command_name_api_reset_template,
    __tauri_command_name_api_save_template, __tauri_command_name_api_validate_template,
    api_delete_template, api_duplicate_template, api_get_template_details, api_list_templates,
    api_reset_template, api_save_template, api_validate_template,
};

// Re-export commonly used items
pub use llm_client::LLMProvider;
pub use processor::{chunk_text, extract_meeting_name_from_markdown, rough_token_count};
pub use service::SummaryService;
