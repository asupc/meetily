use reqwest::{header, Client};
use serde::{Deserialize, Serialize};
use std::future::Future;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tokio_util::sync::CancellationToken;
use log::{info, warn};

const REQUEST_TIMEOUT_DURATION: Duration = Duration::from_secs(480);
// SSE headers arrive immediately, so post_chat_request's timeout does not cover body streaming.
// Abort a stream when no bytes (including SSE ping events) arrive for this long.
const STREAM_IDLE_TIMEOUT_DURATION: Duration = Duration::from_secs(120);
// When a provider rejects our reasoning-effort hint, fall back with a generous token budget
// so unthrottled thinking cannot consume the smaller proofread budget and yield empty text.
const EFFORT_FALLBACK_MAX_TOKENS: u32 = 32_768;

async fn await_or_cancel<T>(
    operation: impl Future<Output = T>,
    cancellation_token: Option<&CancellationToken>,
) -> Result<T, String> {
    let Some(token) = cancellation_token else {
        return Ok(operation.await);
    };

    tokio::select! {
        biased;
        _ = token.cancelled() => Err("Summary generation was cancelled".to_string()),
        result = operation => Ok(result),
    }
}

// Generic structure for OpenAI-compatible API chat messages
#[derive(Debug, Serialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

// Generic structure for OpenAI-compatible API chat requests
#[derive(Debug, Serialize)]
pub struct ChatRequest {
    pub model: String,
    pub messages: Vec<ChatMessage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<&'static str>,
}

/// Build OpenAI-compat JSON body.
pub fn build_openai_compat_chat_body(
    provider: &LLMProvider,
    model_name: &str,
    system_prompt: &str,
    user_prompt: &str,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
    top_p: Option<f32>,
) -> serde_json::Value {
    let (max_tokens_val, temperature_val, top_p_val) = if *provider == LLMProvider::CustomOpenAI {
        (max_tokens, temperature, top_p)
    } else {
        (None, None, None)
    };

    serde_json::json!(ChatRequest {
        model: model_name.to_string(),
        messages: vec![
            ChatMessage {
                role: "system".to_string(),
                content: system_prompt.to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: user_prompt.to_string(),
            }
        ],
        max_tokens: max_tokens_val,
        temperature: temperature_val,
        top_p: top_p_val,
        reasoning_effort: (*provider == LLMProvider::Ollama).then_some("none"),
    })
}

// Generic structure for OpenAI-compatible API chat responses
#[derive(Deserialize, Debug)]
pub struct ChatResponse {
    pub choices: Vec<Choice>,
}

#[derive(Deserialize, Debug)]
pub struct Choice {
    pub message: MessageContent,
}

#[derive(Deserialize, Debug)]
pub struct MessageContent {
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub reasoning: Option<String>,
    #[serde(default)]
    pub reasoning_content: Option<String>,
}

// Claude / Anthropic Messages API request structure
#[derive(Debug, Serialize)]
pub struct ClaudeRequest {
    pub model: String,
    pub max_tokens: u32,
    pub system: String,
    pub messages: Vec<ChatMessage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub temperature: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub top_p: Option<f32>,
}

/// Normalize a custom OpenAI-compatible base URL into its chat completions endpoint.
pub fn build_openai_chat_completions_url(endpoint: &str) -> String {
    let trimmed = endpoint.trim().trim_end_matches('/');
    if trimmed.ends_with("/chat/completions") {
        trimmed.to_string()
    } else {
        format!("{}/chat/completions", trimmed)
    }
}

/// Normalize a custom Anthropic-compatible base URL into its Messages API endpoint.
pub fn build_anthropic_messages_url(endpoint: &str) -> String {
    let trimmed = endpoint.trim().trim_end_matches('/');
    if trimmed.ends_with("/messages") {
        trimmed.to_string()
    } else if trimmed.ends_with("/v1") {
        format!("{}/messages", trimmed)
    } else {
        format!("{}/v1/messages", trimmed)
    }
}

/// Build the `/models` list endpoint matching the same protocol root as chat/messages.
pub fn build_models_url(endpoint: &str, protocol: &str) -> String {
    let trimmed = endpoint.trim().trim_end_matches('/');
    if trimmed.ends_with("/models") {
        return trimmed.to_string();
    }
    if protocol.eq_ignore_ascii_case("anthropic") {
        let messages_url = build_anthropic_messages_url(trimmed);
        let base = messages_url.trim_end_matches("/messages");
        format!("{}/models", base)
    } else {
        let chat_url = build_openai_chat_completions_url(trimmed);
        let base = chat_url.trim_end_matches("/chat/completions");
        format!("{}/models", base)
    }
}

/// Shared, thread-safe progress state surfaced to the UI during summary generation.
#[derive(Debug)]
pub(crate) struct SummaryProgressState {
    stage_label: Mutex<String>,
    generated_chars: AtomicUsize,
    thinking_chars: AtomicUsize,
}

impl SummaryProgressState {
    pub(crate) fn new(initial_stage: &str) -> Self {
        Self {
            stage_label: Mutex::new(initial_stage.to_string()),
            generated_chars: AtomicUsize::new(0),
            thinking_chars: AtomicUsize::new(0),
        }
    }

    pub(crate) fn set_stage(&self, stage: impl Into<String>) {
        if let Ok(mut guard) = self.stage_label.lock() {
            *guard = stage.into();
        }
    }

    pub(crate) fn snapshot(&self) -> (String, usize, usize) {
        let label = self
            .stage_label
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        (
            label,
            self.generated_chars.load(Ordering::Relaxed),
            self.thinking_chars.load(Ordering::Relaxed),
        )
    }

    fn add_chars(&self, count: usize) {
        if count > 0 {
            self.generated_chars.fetch_add(count, Ordering::Relaxed);
        }
    }

    fn add_thinking_chars(&self, count: usize) {
        if count > 0 {
            self.thinking_chars.fetch_add(count, Ordering::Relaxed);
        }
    }
}

// Claude-specific response structure
#[derive(Deserialize, Debug)]
pub struct ClaudeChatResponse {
    pub content: Vec<ClaudeChatContent>,
}

#[derive(Deserialize, Debug)]
pub struct ClaudeChatContent {
    #[serde(rename = "type")]
    pub block_type: String,
    pub text: Option<String>,
}

impl ClaudeChatResponse {
    fn completion(&self) -> Option<LlmCompletion> {
        let parts: Vec<&str> = self
            .content
            .iter()
            .filter(|block| block.block_type == "text")
            .filter_map(|block| block.text.as_deref())
            .collect();
        if parts.is_empty() {
            return None;
        }
        let content = parts.join("\n").trim().to_string();
        Some(LlmCompletion {
            content,
            reasoning_stripped: self.content.iter().any(|block| {
                matches!(block.block_type.as_str(), "thinking" | "redacted_thinking")
            }),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LlmCompletion {
    pub content: String,
    pub reasoning_stripped: bool,
}

impl ChatResponse {
    fn completion(&self) -> Result<LlmCompletion, String> {
        let message = &self
            .choices
            .first()
            .ok_or("No content in LLM response")?
            .message;
        Ok(LlmCompletion {
            content: message
                .content
                .as_deref()
                .unwrap_or_default()
                .trim()
                .to_string(),
            reasoning_stripped: [message.reasoning.as_deref(), message.reasoning_content.as_deref()]
                .into_iter()
                .flatten()
                .any(|reasoning| !reasoning.trim().is_empty()),
        })
    }
}

pub(crate) fn ollama_rejects_reasoning_effort(status: reqwest::StatusCode, body: &str) -> bool {
    if !matches!(status.as_u16(), 400 | 422) {
        return false;
    }

    let Ok(value) = serde_json::from_str::<serde_json::Value>(body) else {
        return false;
    };
    let matches_field = |value: Option<&serde_json::Value>| {
        value
            .and_then(serde_json::Value::as_str)
            .is_some_and(|field| field.eq_ignore_ascii_case("reasoning_effort"))
    };
    if matches_field(value.get("param"))
        || matches_field(value.get("field"))
        || matches_field(value.get("error").and_then(|error| error.get("param")))
        || matches_field(value.get("error").and_then(|error| error.get("field")))
    {
        return true;
    }

    let matches_message = [
        value.as_str(),
        value.get("error").and_then(serde_json::Value::as_str),
        value.get("message").and_then(serde_json::Value::as_str),
        value
            .get("error")
            .and_then(|error| error.get("message"))
            .and_then(serde_json::Value::as_str),
    ]
    .into_iter()
    .flatten()
    .any(|message| {
        let message = message.to_ascii_lowercase();
        message.contains("reasoning_effort")
            || (message.contains("think value")
                && message.contains("none")
                && (message.contains("not supported") || message.contains("invalid")))
    });
    matches_message
}
/// LLM Provider enumeration for multi-provider support
#[derive(Debug, Clone, PartialEq)]
pub enum LLMProvider {
    OpenAI,
    Claude,
    Groq,
    Ollama,
    OpenRouter,
    BuiltInAI,
    CustomOpenAI,
    CustomAnthropic,
}

impl LLMProvider {
    /// Parse provider from string (case-insensitive)
    pub fn from_str(s: &str) -> Result<Self, String> {
        match s.to_lowercase().as_str() {
            "openai" => Ok(Self::OpenAI),
            "claude" => Ok(Self::Claude),
            "groq" => Ok(Self::Groq),
            "ollama" => Ok(Self::Ollama),
            "openrouter" => Ok(Self::OpenRouter),
            "builtin-ai" | "local-llama" | "localllama" => Ok(Self::BuiltInAI),
            "custom-openai" => Ok(Self::CustomOpenAI),
            "custom-anthropic" => Ok(Self::CustomAnthropic),
            _ => Err(format!("Unsupported LLM provider: {}", s)),
        }
    }

    /// Returns true if this provider uses the Anthropic Messages protocol.
    pub fn is_anthropic_protocol(&self) -> bool {
        matches!(self, Self::Claude | Self::CustomAnthropic)
    }

    /// Returns true if this provider loads its endpoint and credentials from custom service config.
    pub fn is_custom(&self) -> bool {
        matches!(self, Self::CustomOpenAI | Self::CustomAnthropic)
    }
}

/// Generates a summary using the specified LLM provider
///
/// # Arguments
/// * `client` - Reqwest HTTP client (reused for performance)
/// * `provider` - The LLM provider to use
/// * `model_name` - The specific model to use (e.g., "gpt-4", "claude-3-opus")
/// * `api_key` - API key for the provider (not needed for Ollama)
/// * `system_prompt` - System instructions for the LLM
/// * `user_prompt` - User query/content to process
/// * `ollama_endpoint` - Optional custom Ollama endpoint (defaults to localhost:11434)
/// * `custom_openai_endpoint` - Optional custom OpenAI-compatible endpoint
/// * `max_tokens` - Optional max tokens (for CustomOpenAI provider)
/// * `temperature` - Optional temperature (for CustomOpenAI provider)
/// * `top_p` - Optional top_p (for CustomOpenAI provider)
/// * `app_data_dir` - Optional app data directory (for BuiltInAI provider)
/// * `cancellation_token` - Optional token to cancel the request
///
/// The generated visible content and whether private reasoning was removed.
pub(crate) async fn generate_summary(
    client: &Client,
    provider: &LLMProvider,
    model_name: &str,
    api_key: &str,
    system_prompt: &str,
    user_prompt: &str,
    ollama_endpoint: Option<&str>,
    custom_openai_endpoint: Option<&str>,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
    top_p: Option<f32>,
    app_data_dir: Option<&PathBuf>,
    cancellation_token: Option<&CancellationToken>,
) -> Result<LlmCompletion, String> {
    generate_summary_with_progress(
        client,
        provider,
        model_name,
        api_key,
        system_prompt,
        user_prompt,
        ollama_endpoint,
        custom_openai_endpoint,
        max_tokens,
        temperature,
        top_p,
        app_data_dir,
        cancellation_token,
        None,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn generate_summary_with_progress(
    client: &Client,
    provider: &LLMProvider,
    model_name: &str,
    api_key: &str,
    system_prompt: &str,
    user_prompt: &str,
    ollama_endpoint: Option<&str>,
    custom_openai_endpoint: Option<&str>,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
    top_p: Option<f32>,
    app_data_dir: Option<&PathBuf>,
    cancellation_token: Option<&CancellationToken>,
    progress: Option<&SummaryProgressState>,
) -> Result<LlmCompletion, String> {
    generate_summary_inner(
        client,
        provider,
        model_name,
        api_key,
        system_prompt,
        user_prompt,
        ollama_endpoint,
        custom_openai_endpoint,
        max_tokens,
        temperature,
        top_p,
        app_data_dir,
        cancellation_token,
        progress,
        None,
    )
    .await
}

/// Like `generate_summary_with_progress`, but requests a bounded reasoning effort level
/// (e.g. `"low"`) for short structured tasks such as terminology proofreading.
/// Providers that reject the effort parameter automatically fall back to their default.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn generate_summary_with_effort(
    client: &Client,
    provider: &LLMProvider,
    model_name: &str,
    api_key: &str,
    system_prompt: &str,
    user_prompt: &str,
    ollama_endpoint: Option<&str>,
    custom_openai_endpoint: Option<&str>,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
    top_p: Option<f32>,
    app_data_dir: Option<&PathBuf>,
    cancellation_token: Option<&CancellationToken>,
    progress: Option<&SummaryProgressState>,
    reasoning_effort: &'static str,
) -> Result<LlmCompletion, String> {
    generate_summary_inner(
        client,
        provider,
        model_name,
        api_key,
        system_prompt,
        user_prompt,
        ollama_endpoint,
        custom_openai_endpoint,
        max_tokens,
        temperature,
        top_p,
        app_data_dir,
        cancellation_token,
        progress,
        Some(reasoning_effort),
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn generate_summary_inner(
    client: &Client,
    provider: &LLMProvider,
    model_name: &str,
    api_key: &str,
    system_prompt: &str,
    user_prompt: &str,
    ollama_endpoint: Option<&str>,
    custom_openai_endpoint: Option<&str>,
    max_tokens: Option<u32>,
    temperature: Option<f32>,
    top_p: Option<f32>,
    app_data_dir: Option<&PathBuf>,
    cancellation_token: Option<&CancellationToken>,
    progress: Option<&SummaryProgressState>,
    reasoning_effort: Option<&'static str>,
) -> Result<LlmCompletion, String> {
    // Check if cancelled before starting
    if let Some(token) = cancellation_token {
        if token.is_cancelled() {
            return Err("Summary generation was cancelled".to_string());
        }
    }

    // Handle BuiltInAI provider separately (uses local sidecar, no HTTP API)
    if provider == &LLMProvider::BuiltInAI {
        let app_data_dir = app_data_dir
            .ok_or_else(|| "app_data_dir is required for BuiltInAI provider".to_string())?;

        return crate::summary::summary_engine::generate_with_builtin(
            app_data_dir,
            model_name,
            system_prompt,
            user_prompt,
            cancellation_token,
        )
        .await
        .map(|content| LlmCompletion {
            content,
            reasoning_stripped: false,
        })
        .map_err(|e| e.to_string());
    }

    let (api_url, mut headers) = match provider {
        LLMProvider::OpenAI => (
            "https://api.openai.com/v1/chat/completions".to_string(),
            header::HeaderMap::new(),
        ),
        LLMProvider::Groq => (
            "https://api.groq.com/openai/v1/chat/completions".to_string(),
            header::HeaderMap::new(),
        ),
        LLMProvider::OpenRouter => (
            "https://openrouter.ai/api/v1/chat/completions".to_string(),
            header::HeaderMap::new(),
        ),
        LLMProvider::Ollama => {
            let host = ollama_endpoint
                .map(|s| s.to_string())
                .unwrap_or_else(|| "http://localhost:11434".to_string());
            (
                format!("{}/v1/chat/completions", host),
                header::HeaderMap::new(),
            )
        }
        LLMProvider::CustomOpenAI => {
            let endpoint = custom_openai_endpoint
                .ok_or_else(|| "尚未配置自定义 OpenAI 服务端点".to_string())?;
            (
                build_openai_chat_completions_url(endpoint),
                header::HeaderMap::new(),
            )
        }
        LLMProvider::CustomAnthropic => {
            let endpoint = custom_openai_endpoint
                .ok_or_else(|| "尚未配置自定义 Anthropic 服务端点".to_string())?;
            let mut header_map = header::HeaderMap::new();
            if !api_key.trim().is_empty() {
                header_map.insert(
                    "x-api-key",
                    api_key
                        .trim()
                        .parse()
                        .map_err(|_| "API 密钥格式无效".to_string())?,
                );
            }
            header_map.insert(
                "anthropic-version",
                "2023-06-01"
                    .parse()
                    .map_err(|_| "Invalid anthropic version".to_string())?,
            );
            (build_anthropic_messages_url(endpoint), header_map)
        }
        LLMProvider::Claude => {
            let mut header_map = header::HeaderMap::new();
            header_map.insert(
                "x-api-key",
                api_key
                    .parse()
                    .map_err(|_| "Invalid API key format".to_string())?,
            );
            header_map.insert(
                "anthropic-version",
                "2023-06-01"
                    .parse()
                    .map_err(|_| "Invalid anthropic version".to_string())?,
            );
            ("https://api.anthropic.com/v1/messages".to_string(), header_map)
        }
        LLMProvider::BuiltInAI => {
            // This case is handled earlier with early returns
            unreachable!("BuiltInAI is handled before this match statement")
        }
    };

    // Add authorization header for non-Anthropic providers
    if !provider.is_anthropic_protocol()
        && !(provider == &LLMProvider::CustomOpenAI && api_key.trim().is_empty())
    {
        headers.insert(
            header::AUTHORIZATION,
            format!("Bearer {}", api_key)
                .parse()
                .map_err(|_| "Invalid authorization header".to_string())?,
        );
    }
    headers.insert(
        header::CONTENT_TYPE,
        "application/json"
            .parse()
            .map_err(|_| "Invalid content type".to_string())?,
    );

    // Build request body based on protocol
    let mut request_body = if !provider.is_anthropic_protocol() {
        build_openai_compat_chat_body(
            provider,
            model_name,
            system_prompt,
            user_prompt,
            max_tokens,
            temperature,
            top_p,
        )
    } else {
        let is_custom_anthropic = *provider == LLMProvider::CustomAnthropic;
        serde_json::json!(ClaudeRequest {
            system: system_prompt.to_string(),
            model: model_name.to_string(),
            // Shared budget: on models with thinking enabled by default this
            // covers thinking tokens as well as the answer.
            max_tokens: if is_custom_anthropic {
                max_tokens.unwrap_or(8192)
            } else {
                8192
            },
            messages: vec![ChatMessage {
                role: "user".to_string(),
                content: user_prompt.to_string(),
            }],
            temperature: if is_custom_anthropic { temperature } else { None },
            top_p: if is_custom_anthropic { top_p } else { None },
        })
    };

    let effort_field: Option<&'static str> = match reasoning_effort {
        Some(effort) => {
            let field = if provider.is_anthropic_protocol() {
                Some("output_config")
            } else if *provider == LLMProvider::CustomOpenAI {
                Some("reasoning_effort")
            } else {
                None
            };
            if let (Some(field), Some(obj)) = (field, request_body.as_object_mut()) {
                let value = if field == "output_config" {
                    serde_json::json!({ "effort": effort })
                } else {
                    serde_json::json!(effort)
                };
                obj.insert(field.to_string(), value);
            }
            field
        }
        None => None,
    };

    info!("🐞 LLM Request to {}: model={}", provider_name(provider), model_name);

    // Prefer streaming SSE so long generations stream tokens immediately, avoid gateway idle
    // timeouts, and surface live character progress. Non-SSE responses (e.g. servers that ignore
    // `stream: true`) are parsed as regular JSON transparently.
    let mut stream_body = request_body.clone();
    if let Some(obj) = stream_body.as_object_mut() {
        obj.insert("stream".to_string(), serde_json::Value::Bool(true));
    }

    let mut body_to_send = stream_body;
    let mut ollama_effort_retried = false;
    let mut nonstream_fallback_done = false;
    let mut sampling_param_retried = false;
    let mut effort_param_retried = false;

    let response = loop {
        let resp = post_chat_request(
            client,
            &api_url,
            &headers,
            &body_to_send,
            cancellation_token,
        )
        .await?;
        if resp.status().is_success() {
            break resp;
        }

        let status = resp.status();
        let error_body = read_response_text(resp, cancellation_token).await?;

        if !ollama_effort_retried
            && provider == &LLMProvider::Ollama
            && ollama_rejects_reasoning_effort(status, &error_body)
        {
            ollama_effort_retried = true;
            warn!("Ollama rejected reasoning_effort; retrying once without it");
            if let Some(obj) = body_to_send.as_object_mut() {
                obj.remove("reasoning_effort");
            }
            continue;
        }

        if !nonstream_fallback_done && stream_param_rejected(status, &error_body) {
            nonstream_fallback_done = true;
            info!("Provider rejected stream parameter; falling back to non-streaming request");
            body_to_send = request_body.clone();
            continue;
        }

        if !sampling_param_retried && matches!(status.as_u16(), 400 | 422) {
            if let Some(field) = rejected_sampling_field(&error_body) {
                sampling_param_retried = true;
                warn!("Provider rejected {} value; retrying once without it", field);
                if let Some(obj) = body_to_send.as_object_mut() {
                    obj.remove(field);
                }
                continue;
            }
        }

        if !effort_param_retried {
            if let Some(field) = effort_field {
                if effort_param_rejected(status, &error_body, field) {
                    effort_param_retried = true;
                    warn!("Provider rejected {}; retrying once without reasoning effort limit", field);
                    if let Some(obj) = body_to_send.as_object_mut() {
                        obj.remove(field);
                        obj.insert(
                            "max_tokens".to_string(),
                            serde_json::json!(EFFORT_FALLBACK_MAX_TOKENS),
                        );
                    }
                    continue;
                }
            }
        }

        warn!("{}", llm_http_failure_log_message(provider, status, error_body.len()));
        return Err(format!(
            "大模型 API 请求失败（HTTP {}）：{}",
            status, error_body
        ));
    };

    let is_sse = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|ct| ct.to_ascii_lowercase().contains("text/event-stream"))
        .unwrap_or(false);

    if is_sse {
        parse_sse_stream(response, provider, progress, cancellation_token).await
    } else {
        parse_nonstream_response(response, provider, cancellation_token).await
    }
}

async fn post_chat_request(
    client: &Client,
    api_url: &str,
    headers: &header::HeaderMap,
    body: &serde_json::Value,
    cancellation_token: Option<&CancellationToken>,
) -> Result<reqwest::Response, String> {
    let request_future = client
        .post(api_url.to_string())
        .headers(headers.clone())
        .json(body)
        .timeout(REQUEST_TIMEOUT_DURATION)
        .send();

    await_or_cancel(request_future, cancellation_token)
        .await?
        .map_err(|e| {
            if e.is_timeout() {
                format!("大模型请求在 {} 秒后超时", REQUEST_TIMEOUT_DURATION.as_secs())
            } else {
                format!("向大模型发送请求失败：{}", e)
            }
        })
}

async fn read_response_text(
    response: reqwest::Response,
    cancellation_token: Option<&CancellationToken>,
) -> Result<String, String> {
    await_or_cancel(response.text(), cancellation_token)
        .await?
        .map_err(|error| format!("读取大模型响应失败：{error}"))
}

fn rejected_sampling_field(body: &str) -> Option<&'static str> {
    let lower = body.to_ascii_lowercase();
    if lower.contains("top_p") {
        Some("top_p")
    } else if lower.contains("temperature") {
        Some("temperature")
    } else {
        None
    }
}

fn effort_param_rejected(status: reqwest::StatusCode, body: &str, field: &str) -> bool {
    if !matches!(status.as_u16(), 400 | 422) {
        return false;
    }
    let lower = body.to_ascii_lowercase();
    if field == "output_config" {
        lower.contains("output_config") || lower.contains("effort")
    } else {
        lower.contains(field)
    }
}

fn stream_param_rejected(status: reqwest::StatusCode, body: &str) -> bool {
    if !matches!(status.as_u16(), 400 | 404 | 422) {
        return false;
    }
    let lower = body.to_ascii_lowercase();
    lower.contains("stream")
        && [
            "not support",
            "unsupported",
            "unrecognized",
            "unknown",
            "does not",
            "invalid stream",
        ]
        .iter()
        .any(|kw| lower.contains(kw))
}

async fn parse_nonstream_response(
    response: reqwest::Response,
    provider: &LLMProvider,
    cancellation_token: Option<&CancellationToken>,
) -> Result<LlmCompletion, String> {
    if provider.is_anthropic_protocol() {
        let chat_response = await_or_cancel(
            response.json::<ClaudeChatResponse>(),
            cancellation_token,
        )
        .await?
        .map_err(|e| format!("解析大模型响应失败：{}", e))?;

        info!("🐞 LLM Response received from {}", provider_name(provider));

        chat_response
            .completion()
            .ok_or_else(|| "大模型响应中未包含文本内容".to_string())
    } else {
        let chat_response = await_or_cancel(
            response.json::<ChatResponse>(),
            cancellation_token,
        )
        .await?
        .map_err(|e| format!("解析大模型响应失败：{}", e))?;

        info!("🐞 LLM Response received from {}", provider_name(provider));
        chat_response.completion()
    }
}

fn process_sse_payload(
    payload: &str,
    is_anthropic: bool,
    content: &mut String,
    saw_text_block: &mut bool,
    reasoning_stripped: &mut bool,
    progress: Option<&SummaryProgressState>,
) -> Result<(), String> {
    let trimmed = payload.trim();
    if trimmed.is_empty() || trimmed == "[DONE]" {
        return Ok(());
    }
    let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        return Ok(());
    };

    if is_anthropic {
        match value.get("type").and_then(|v| v.as_str()).unwrap_or("") {
            "content_block_start" => {
                if let Some(block) = value.get("content_block") {
                    match block.get("type").and_then(|v| v.as_str()) {
                        Some("thinking") | Some("redacted_thinking") => *reasoning_stripped = true,
                        Some("text") => {
                            *saw_text_block = true;
                            if let Some(text) = block.get("text").and_then(|v| v.as_str()) {
                                if !text.is_empty() {
                                    content.push_str(text);
                                    if let Some(p) = progress {
                                        p.add_chars(text.chars().count());
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            "content_block_delta" => {
                if let Some(delta) = value.get("delta") {
                    match delta.get("type").and_then(|v| v.as_str()) {
                        Some("text_delta") => {
                            if let Some(text) = delta.get("text").and_then(|v| v.as_str()) {
                                content.push_str(text);
                                if let Some(p) = progress {
                                    p.add_chars(text.chars().count());
                                }
                            }
                        }
                        Some("thinking_delta") => {
                            *reasoning_stripped = true;
                            if let Some(t) = delta.get("thinking").and_then(|v| v.as_str()) {
                                if let Some(p) = progress {
                                    p.add_thinking_chars(t.chars().count());
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            "error" => {
                let raw = value
                    .get("error")
                    .map(|e| e.to_string())
                    .unwrap_or_else(|| value.to_string());
                let short: String = raw.chars().take(300).collect();
                return Err(format!("大模型流式返回错误：{}", short));
            }
            _ => {}
        }
    } else {
        if value.get("error").is_some() && value.get("choices").is_none() {
            let raw = value
                .get("error")
                .map(|e| e.to_string())
                .unwrap_or_default();
            let short: String = raw.chars().take(300).collect();
            return Err(format!("大模型流式返回错误：{}", short));
        }
        if let Some(choice) = value
            .get("choices")
            .and_then(|v| v.as_array())
            .and_then(|arr| arr.first())
        {
            if let Some(delta) = choice.get("delta") {
                let mut delta_chars = 0usize;
                if let Some(text) = delta.get("content").and_then(|v| v.as_str()) {
                    content.push_str(text);
                    delta_chars += text.chars().count();
                }
                let mut think_delta_chars = 0usize;
                for key in ["reasoning_content", "reasoning"] {
                    if let Some(t) = delta.get(key).and_then(|v| v.as_str()) {
                        if !t.trim().is_empty() {
                            *reasoning_stripped = true;
                            think_delta_chars += t.chars().count();
                        }
                    }
                }
                if think_delta_chars > 0 {
                    if let Some(p) = progress {
                        p.add_thinking_chars(think_delta_chars);
                    }
                }
                if delta_chars > 0 {
                    if let Some(p) = progress {
                        p.add_chars(delta_chars);
                    }
                }
            }
        }
    }
    Ok(())
}

async fn parse_sse_stream(
    response: reqwest::Response,
    provider: &LLMProvider,
    progress: Option<&SummaryProgressState>,
    cancellation_token: Option<&CancellationToken>,
) -> Result<LlmCompletion, String> {
    parse_sse_stream_with_idle_timeout(
        response,
        provider,
        progress,
        cancellation_token,
        STREAM_IDLE_TIMEOUT_DURATION,
    )
    .await
}

async fn parse_sse_stream_with_idle_timeout(
    mut response: reqwest::Response,
    provider: &LLMProvider,
    progress: Option<&SummaryProgressState>,
    cancellation_token: Option<&CancellationToken>,
    idle_timeout: Duration,
) -> Result<LlmCompletion, String> {
    let is_anthropic = provider.is_anthropic_protocol();
    let mut buf: Vec<u8> = Vec::with_capacity(8192);
    let mut data_lines: Vec<String> = Vec::new();
    let mut content = String::new();
    let mut saw_text_block = false;
    let mut reasoning_stripped = false;
    let mut saw_any_event = false;

    loop {
        let next_chunk = async {
            if let Some(token) = cancellation_token {
                tokio::select! {
                    biased;
                    _ = token.cancelled() => Err("Summary generation was cancelled".to_string()),
                    c = response.chunk() => c.map_err(|e| format!("读取大模型流式响应失败：{}", e)),
                }
            } else {
                response
                    .chunk()
                    .await
                    .map_err(|e| format!("读取大模型流式响应失败：{}", e))
            }
        };

        let chunk = tokio::time::timeout(idle_timeout, next_chunk)
            .await
            .map_err(|_| {
                format!(
                    "大模型流式响应超过 {} 秒未收到数据，已中止等待",
                    idle_timeout.as_secs().max(1)
                )
            })??;
        let Some(bytes) = chunk else {
            break;
        };
        if bytes.is_empty() {
            continue;
        }
        buf.extend_from_slice(&bytes);

        let mut consumed = 0usize;
        while let Some(rel_pos) = buf[consumed..].iter().position(|b| *b == b'\n') {
            let line_end = consumed + rel_pos;
            let raw_line = &buf[consumed..line_end];
            consumed = line_end + 1;

            let line_lossy = String::from_utf8_lossy(raw_line);
            let line = line_lossy.trim_end_matches('\r');
            if line.is_empty() {
                if !data_lines.is_empty() {
                    let payload = data_lines.join("\n");
                    data_lines.clear();
                    process_sse_payload(
                        &payload,
                        is_anthropic,
                        &mut content,
                        &mut saw_text_block,
                        &mut reasoning_stripped,
                        progress,
                    )?;
                    saw_any_event = true;
                }
            } else if !line.starts_with(':') {
                if let Some(rest) = line.strip_prefix("data:") {
                    data_lines.push(rest.trim_start().to_string());
                }
            }
        }
        if consumed > 0 {
            buf.drain(..consumed);
        }
    }

    if !data_lines.is_empty() {
        let payload = data_lines.join("\n");
        process_sse_payload(
            &payload,
            is_anthropic,
            &mut content,
            &mut saw_text_block,
            &mut reasoning_stripped,
            progress,
        )?;
        saw_any_event = true;
    }

    info!(
        "🐞 LLM Stream response received from {} ({} visible chars, reasoning_stripped={})",
        provider_name(provider),
        content.chars().count(),
        reasoning_stripped
    );

    if !saw_any_event && content.is_empty() {
        return Err("大模型流式响应为空".to_string());
    }
    if is_anthropic && !saw_text_block {
        return Err("大模型响应中未包含文本内容".to_string());
    }

    Ok(LlmCompletion {
        content: content.trim().to_string(),
        reasoning_stripped,
    })
}

fn llm_http_failure_log_message(
    provider: &LLMProvider,
    status: reqwest::StatusCode,
    response_bytes: usize,
) -> String {
    format!(
        "LLM API request failed; provider={}, status={}, response_bytes={}",
        provider_name(provider),
        status,
        response_bytes
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{cell::Cell, task::Poll};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
        sync::oneshot,
        time::{timeout, Duration},
    };

    async fn read_http_request(stream: &mut tokio::net::TcpStream) -> Vec<u8> {
        let mut request = Vec::new();
        let mut buffer = [0_u8; 1024];

        loop {
            let bytes_read = stream.read(&mut buffer).await.unwrap();
            assert_ne!(bytes_read, 0, "connection closed before completing request");
            request.extend_from_slice(&buffer[..bytes_read]);

            let Some(headers_end) = request
                .windows(4)
                .position(|window| window == b"\r\n\r\n")
                .map(|position| position + 4)
            else {
                continue;
            };
            let content_length = std::str::from_utf8(&request[..headers_end])
                .unwrap()
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.trim().parse::<usize>().unwrap())
                })
                .expect("request should have Content-Length");
            if request.len() >= headers_end + content_length {
                return request;
            }
        }
    }

    fn request_json(request: &[u8]) -> serde_json::Value {
        let headers_end = request
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .map(|position| position + 4)
            .expect("request should contain complete headers");
        serde_json::from_slice(&request[headers_end..]).expect("request body should be valid JSON")
    }

    #[test]
    fn only_ollama_disables_reasoning_and_custom_sampling_is_preserved() {
        for provider in [
            LLMProvider::OpenAI,
            LLMProvider::Groq,
            LLMProvider::OpenRouter,
            LLMProvider::CustomOpenAI,
        ] {
            assert!(build_openai_compat_chat_body(&provider, "model", "sys", "user", None, None, None)
                .get("reasoning_effort")
                .is_none());
        }
        let ollama = build_openai_compat_chat_body(
            &LLMProvider::Ollama, "model", "sys", "user", None, None, None,
        );
        assert_eq!(ollama["reasoning_effort"], "none");
        let custom = build_openai_compat_chat_body(
            &LLMProvider::CustomOpenAI, "model", "sys", "user", Some(12), Some(0.3), Some(0.8),
        );
        assert_eq!(custom["max_tokens"], 12);
        assert_eq!(custom["temperature"].as_f64(), Some(0.3_f32 as f64));
        assert_eq!(custom["top_p"].as_f64(), Some(0.8_f32 as f64));
    }

    #[test]
    fn compatible_reasoning_is_separate_from_visible_content() {
        for message in [
            json!({"reasoning_content": "private"}),
            json!({"content": null, "reasoning_content": "private"}),
        ] {
            let response: ChatResponse = serde_json::from_value(json!({
                "choices": [{"message": message}]
            }))
            .unwrap();
            assert_eq!(
                response.completion().unwrap(),
                LlmCompletion {
                    content: String::new(),
                    reasoning_stripped: true,
                }
            );
        }
    }

    #[test]
    fn legacy_ollama_rejection_requires_compatible_error() {
        assert!(ollama_rejects_reasoning_effort(
            reqwest::StatusCode::BAD_REQUEST,
            r#"{"error":{"param":"reasoning_effort"}}"#,
        ));
        assert!(ollama_rejects_reasoning_effort(
            reqwest::StatusCode::UNPROCESSABLE_ENTITY,
            r#"{"message":"Unsupported parameter 'ReAsOnInG_EfFoRt'."}"#,
        ));
        assert!(ollama_rejects_reasoning_effort(
            reqwest::StatusCode::BAD_REQUEST,
            r#"{"error":"think value \"none\" is not supported for this model"}"#,
        ));
        assert!(!ollama_rejects_reasoning_effort(
            reqwest::StatusCode::BAD_REQUEST,
            r#"{"message":"invalid model"}"#,
        ));
        assert!(!ollama_rejects_reasoning_effort(
            reqwest::StatusCode::UNAUTHORIZED,
            r#"{"error":{"param":"reasoning_effort"}}"#,
        ));
        assert!(!ollama_rejects_reasoning_effort(
            reqwest::StatusCode::INTERNAL_SERVER_ERROR,
            r#"{"error":"think value \"none\" is not supported"}"#,
        ));
    }

    #[tokio::test]
    async fn custom_provider_failure_keeps_response_body_out_of_log_message() {
        let response_body = b"REMOTE_BODY_SECRET";
        let safe_message = llm_http_failure_log_message(
            &LLMProvider::CustomOpenAI,
            reqwest::StatusCode::INTERNAL_SERVER_ERROR,
            response_body.len(),
        );
        assert_eq!(
            safe_message,
            "LLM API request failed; provider=Custom OpenAI, status=500 Internal Server Error, response_bytes=18"
        );
        assert!(!safe_message.contains("REMOTE_BODY_SECRET"));

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let _request = read_http_request(&mut stream).await;
            let headers = format!(
                "HTTP/1.1 500 Internal Server Error\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                response_body.len()
            );
            stream.write_all(headers.as_bytes()).await.unwrap();
            stream.write_all(response_body).await.unwrap();
            stream.flush().await.unwrap();
        });

        let endpoint = format!("http://{address}");
        let error = generate_summary(
            &Client::new(),
            &LLMProvider::CustomOpenAI,
            "model",
            "",
            "system",
            "user",
            None,
            Some(&endpoint),
            None,
            None,
            None,
            None,
            None,
        )
        .await
        .expect_err("custom provider failure should preserve its response body");
        server.await.unwrap();

        assert!(error.contains("REMOTE_BODY_SECRET"));
    }

    #[tokio::test]
    async fn cancellation_prevents_compatibility_io_from_being_polled() {
        let cancellation_token = CancellationToken::new();
        cancellation_token.cancel();
        let polled = Cell::new(false);

        let result = await_or_cancel(
            std::future::poll_fn(|_| {
                polled.set(true);
                Poll::<()>::Pending
            }),
            Some(&cancellation_token),
        )
        .await;

        assert_eq!(result, Err("Summary generation was cancelled".to_string()));
        assert!(!polled.get());
    }

    #[tokio::test]
    async fn cancellation_during_failed_legacy_ollama_retry_body_returns_promptly() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (retry_headers_sent, mut retry_headers_ready) = oneshot::channel();
        let (release_retry_body, retry_body_released) = oneshot::channel();

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let request = read_http_request(&mut stream).await;
            let body = request_json(&request);
            assert_eq!(body["reasoning_effort"], "none");

            let rejection_body = br#"{"error":{"param":"reasoning_effort"}}"#;
            let rejection_headers = format!(
                "HTTP/1.1 400 Bad Request\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                rejection_body.len()
            );
            stream.write_all(rejection_headers.as_bytes()).await.unwrap();
            stream.write_all(rejection_body).await.unwrap();
            stream.flush().await.unwrap();
            drop(stream);

            let (mut stream, _) = listener.accept().await.unwrap();
            let request = read_http_request(&mut stream).await;
            let body = request_json(&request);
            assert!(body.get("reasoning_effort").is_none());

            stream
                .write_all(
                    b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 4\r\nConnection: close\r\n\r\n",
                )
                .await
                .unwrap();
            stream.flush().await.unwrap();
            let _ = retry_headers_sent.send(());
            let _ = retry_body_released.await;
            let _ = stream.write_all(b"fail").await;
        });

        let client = Client::new();
        let cancellation_token = CancellationToken::new();
        let endpoint = format!("http://{address}");
        let generation = generate_summary(
            &client,
            &LLMProvider::Ollama,
            "model",
            "",
            "system",
            "user",
            Some(&endpoint),
            None,
            None,
            None,
            None,
            None,
            Some(&cancellation_token),
        );
        tokio::pin!(generation);

        tokio::select! {
            biased;
            result = &mut generation => panic!("generation ended before retry headers: {result:?}"),
            _ = &mut retry_headers_ready => {}
        }

        cancellation_token.cancel();
        let completion = timeout(Duration::from_secs(1), &mut generation).await;
        let _ = release_retry_body.send(());
        let released_completion = if completion.is_err() {
            Some(timeout(Duration::from_secs(1), &mut generation).await)
        } else {
            None
        };
        server.await.unwrap();

        let result = completion.unwrap_or_else(|_| {
            released_completion
                .expect("generation should be awaited after releasing the retry body")
                .expect("generation should finish after releasing the retry body")
        });
        assert_eq!(result, Err("Summary generation was cancelled".to_string()));
    }

    #[tokio::test]
    async fn cancellation_during_successful_legacy_ollama_retry_body_returns_promptly() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (retry_headers_sent, mut retry_headers_ready) = oneshot::channel();
        let (release_retry_body, retry_body_released) = oneshot::channel();

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let request = read_http_request(&mut stream).await;
            let body = request_json(&request);
            assert_eq!(body["reasoning_effort"], "none");

            let rejection_body = br#"{"error":{"param":"reasoning_effort"}}"#;
            let rejection_headers = format!(
                "HTTP/1.1 400 Bad Request\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                rejection_body.len()
            );
            stream.write_all(rejection_headers.as_bytes()).await.unwrap();
            stream.write_all(rejection_body).await.unwrap();
            stream.flush().await.unwrap();
            drop(stream);

            let (mut stream, _) = listener.accept().await.unwrap();
            let request = read_http_request(&mut stream).await;
            let body = request_json(&request);
            assert!(body.get("reasoning_effort").is_none());

            let completion_body =
                br#"{"choices":[{"message":{"content":"Meeting summary."}}]}"#;
            let completion_headers = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                completion_body.len()
            );
            stream.write_all(completion_headers.as_bytes()).await.unwrap();
            stream.flush().await.unwrap();
            tokio::time::sleep(Duration::from_millis(100)).await;
            let _ = retry_headers_sent.send(());
            let _ = retry_body_released.await;
            let _ = stream.write_all(completion_body).await;
        });

        let client = Client::new();
        let cancellation_token = CancellationToken::new();
        let endpoint = format!("http://{address}");
        let generation = generate_summary(
            &client,
            &LLMProvider::Ollama,
            "model",
            "",
            "system",
            "user",
            Some(&endpoint),
            None,
            None,
            None,
            None,
            None,
            Some(&cancellation_token),
        );
        tokio::pin!(generation);

        tokio::select! {
            biased;
            result = &mut generation => panic!("generation ended before retry headers: {result:?}"),
            _ = &mut retry_headers_ready => {}
        }

        cancellation_token.cancel();
        let completion = timeout(Duration::from_secs(1), &mut generation).await;
        let _ = release_retry_body.send(());
        if completion.is_err() {
            let _ = timeout(Duration::from_secs(1), &mut generation).await;
        }
        server.await.unwrap();

        let result =
            completion.expect("generation should observe cancellation before retry body release");
        assert_eq!(result, Err("Summary generation was cancelled".to_string()));
    }

    #[tokio::test]
    async fn legacy_ollama_retry_without_reasoning_effort_returns_completion() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let request = read_http_request(&mut stream).await;
            let body = request_json(&request);
            assert_eq!(body["reasoning_effort"], "none");

            let rejection_body = br#"{"error":{"param":"reasoning_effort"}}"#;
            let rejection_headers = format!(
                "HTTP/1.1 400 Bad Request\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                rejection_body.len()
            );
            stream.write_all(rejection_headers.as_bytes()).await.unwrap();
            stream.write_all(rejection_body).await.unwrap();
            stream.flush().await.unwrap();
            drop(stream);

            let (mut stream, _) = listener.accept().await.unwrap();
            let request = read_http_request(&mut stream).await;
            let body = request_json(&request);
            assert!(body.get("reasoning_effort").is_none());

            let completion_body =
                br#"{"choices":[{"message":{"content":"Meeting summary."}}]}"#;
            let completion_headers = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                completion_body.len()
            );
            stream.write_all(completion_headers.as_bytes()).await.unwrap();
            stream.write_all(completion_body).await.unwrap();
            stream.flush().await.unwrap();
        });

        let client = Client::new();
        let cancellation_token = CancellationToken::new();
        let endpoint = format!("http://{address}");
        let completion = timeout(
            Duration::from_secs(1),
            generate_summary(
                &client,
                &LLMProvider::Ollama,
                "model",
                "",
                "system",
                "user",
                Some(&endpoint),
                None,
                None,
                None,
                None,
                None,
                Some(&cancellation_token),
            ),
        )
        .await;
        server.await.unwrap();

        assert_eq!(
            completion
                .expect("generation should finish after the compatibility retry")
                .unwrap(),
            LlmCompletion {
                content: "Meeting summary.".to_string(),
                reasoning_stripped: false,
            }
        );
    }

    #[test]
    fn claude_response_uses_exact_block_types() {
        let response: ClaudeChatResponse = serde_json::from_value(json!({
            "content": [
                {"type": "analysis", "text": "not visible"},
                {"type": "thinking", "thinking": "private"},
                {"type": "text", "text": "Meeting summary."}
            ]
        }))
        .unwrap();
        assert_eq!(
            response.completion(),
            Some(LlmCompletion {
                content: "Meeting summary.".to_string(),
                reasoning_stripped: true,
            })
        );
    }

    #[test]
    fn custom_endpoint_url_builders_handle_base_and_full_paths() {
        assert_eq!(
            build_openai_chat_completions_url("https://api.example.com/v1/"),
            "https://api.example.com/v1/chat/completions"
        );
        assert_eq!(
            build_openai_chat_completions_url("https://api.example.com/v1/chat/completions"),
            "https://api.example.com/v1/chat/completions"
        );
        assert_eq!(
            build_anthropic_messages_url("https://api.anthropic.com"),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            build_anthropic_messages_url("https://api.anthropic.com/v1/"),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            build_anthropic_messages_url("https://proxy.example.com/v1/messages"),
            "https://proxy.example.com/v1/messages"
        );
    }

    #[tokio::test]
    async fn custom_anthropic_sends_messages_request_and_parses_response() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let request = read_http_request(&mut stream).await;
            let raw_headers = std::str::from_utf8(&request).unwrap();
            assert!(raw_headers.starts_with("POST /v1/messages HTTP/1.1"));
            assert!(raw_headers.to_ascii_lowercase().contains("x-api-key: sk-ant-test"));
            assert!(raw_headers.to_ascii_lowercase().contains("anthropic-version: 2023-06-01"));

            let body = request_json(&request);
            assert_eq!(body["model"], "claude-sonnet-4-5-20250929");
            assert_eq!(body["max_tokens"], 2048);
            assert_eq!(body["system"], "system prompt");
            assert_eq!(body["messages"][0]["role"], "user");
            assert_eq!(body["messages"][0]["content"], "user prompt");
            assert_eq!(body["temperature"].as_f64(), Some(0.5_f32 as f64));

            let response_body = br#"{"content":[{"type":"text","text":"Anthropic summary."}]}"#;
            let headers = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                response_body.len()
            );
            stream.write_all(headers.as_bytes()).await.unwrap();
            stream.write_all(response_body).await.unwrap();
            stream.flush().await.unwrap();
        });

        let endpoint = format!("http://{address}");
        let completion = generate_summary(
            &Client::new(),
            &LLMProvider::CustomAnthropic,
            "claude-sonnet-4-5-20250929",
            "sk-ant-test",
            "system prompt",
            "user prompt",
            None,
            Some(&endpoint),
            Some(2048),
            Some(0.5),
            None,
            None,
            None,
        )
        .await
        .unwrap();
        server.await.unwrap();

        assert_eq!(
            completion,
            LlmCompletion {
                content: "Anthropic summary.".to_string(),
                reasoning_stripped: false,
            }
        );
    }

    #[test]
    fn models_url_matches_chat_or_messages_root() {
        assert_eq!(
            build_models_url("https://api.example.com/v1", "openai"),
            "https://api.example.com/v1/models"
        );
        assert_eq!(
            build_models_url("https://api.example.com/v1/chat/completions", "openai"),
            "https://api.example.com/v1/models"
        );
        assert_eq!(
            build_models_url("https://api.anthropic.com", "anthropic"),
            "https://api.anthropic.com/v1/models"
        );
        assert_eq!(
            build_models_url("https://proxy.example.com/v1/messages", "anthropic"),
            "https://proxy.example.com/v1/models"
        );
    }

    #[test]
    fn stream_rejection_detection_matches_only_parameter_errors() {
        assert!(stream_param_rejected(
            reqwest::StatusCode::BAD_REQUEST,
            r#"{"error":{"message":"Parameter 'stream' is not supported"}}"#
        ));
        assert!(stream_param_rejected(
            reqwest::StatusCode::UNPROCESSABLE_ENTITY,
            r#"{"detail":"Unknown field: stream"}"#
        ));
        assert!(!stream_param_rejected(
            reqwest::StatusCode::INTERNAL_SERVER_ERROR,
            "stream error"
        ));
        assert!(!stream_param_rejected(
            reqwest::StatusCode::BAD_REQUEST,
            r#"{"error":{"message":"invalid model"}}"#
        ));
    }

    #[tokio::test]
    async fn anthropic_sse_stream_excludes_thinking_and_handles_split_utf8() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();

        let sse_body = concat!(
            "data: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"thinking\",\"thinking\":\"\"}}\n\n",
            "data: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"private thought\"}}\n\n",
            "data: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
            "data: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"你好\"}}\n\n",
            "data: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"，世界\"}}\n\n",
            "data: {\"type\":\"content_block_start\",\"index\":2,\"content_block\":{\"type\":\"text\",\"text\":\"\\n第二段\"}}\n\n",
            "data: [DONE]\n\n",
        );

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut stream).await;
            let body = request_json(&req);
            assert_eq!(body["stream"], true);
            let headers = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n"
            );
            stream.write_all(headers.as_bytes()).await.unwrap();
            let raw = sse_body.as_bytes();
            // Split inside the first multi-byte UTF-8 character to verify line buffering
            let split_at = sse_body.find('你').unwrap() + 1;
            stream.write_all(&raw[..split_at]).await.unwrap();
            stream.flush().await.unwrap();
            tokio::time::sleep(Duration::from_millis(30)).await;
            stream.write_all(&raw[split_at..]).await.unwrap();
            stream.flush().await.unwrap();
        });

        let endpoint = format!("http://{address}");
        let progress = SummaryProgressState::new("test");
        let completion = generate_summary_with_progress(
            &Client::new(),
            &LLMProvider::CustomAnthropic,
            "claude-test",
            "sk-test",
            "system",
            "user",
            None,
            Some(&endpoint),
            Some(512),
            None,
            None,
            None,
            None,
            Some(&progress),
        )
        .await
        .unwrap();
        server.await.unwrap();

        assert_eq!(completion.content, "你好，世界\n第二段");
        assert!(completion.reasoning_stripped);
        assert!(!completion.content.contains("private"));
        let (_, generated_chars, _) = progress.snapshot();
        assert_eq!(generated_chars, "你好，世界\n第二段".chars().count());
    }

    #[tokio::test]
    async fn top_p_zero_rejection_retries_once_without_top_p() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut stream).await;
            assert_eq!(request_json(&req)["top_p"].as_f64(), Some(0.0));
            let reject = br#"{"error":{"message":"Invalid top_p value, the valid range of top_p is (0, 1.0]"}}"#;
            let h1 = format!(
                "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                reject.len()
            );
            stream.write_all(h1.as_bytes()).await.unwrap();
            stream.write_all(reject).await.unwrap();
            stream.flush().await.unwrap();
            drop(stream);

            let (mut stream, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut stream).await;
            assert!(request_json(&req).get("top_p").is_none());
            assert_eq!(request_json(&req)["temperature"].as_f64(), Some(0.7_f32 as f64));
            let ok = br#"{"content":[{"type":"text","text":"Retry OK"}]}"#;
            let h2 = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                ok.len()
            );
            stream.write_all(h2.as_bytes()).await.unwrap();
            stream.write_all(ok).await.unwrap();
            stream.flush().await.unwrap();
        });

        let endpoint = format!("http://{address}");
        let completion = generate_summary(
            &Client::new(),
            &LLMProvider::CustomAnthropic,
            "deepseek-flash",
            "sk-test",
            "system",
            "user",
            None,
            Some(&endpoint),
            Some(1024),
            Some(0.7),
            Some(0.0),
            None,
            None,
        )
        .await
        .unwrap();
        server.await.unwrap();
        assert_eq!(completion.content, "Retry OK");
    }

    #[tokio::test]
    async fn stream_param_rejection_falls_back_to_nonstream_json() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut stream).await;
            assert_eq!(request_json(&req)["stream"], true);
            let reject_body = br#"{"error":{"message":"Parameter stream is unsupported"}}"#;
            let h1 = format!(
                "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                reject_body.len()
            );
            stream.write_all(h1.as_bytes()).await.unwrap();
            stream.write_all(reject_body).await.unwrap();
            stream.flush().await.unwrap();
            drop(stream);

            let (mut stream, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut stream).await;
            assert!(request_json(&req).get("stream").is_none());
            let ok_body = br#"{"content":[{"type":"text","text":"Fallback OK"}]}"#;
            let h2 = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                ok_body.len()
            );
            stream.write_all(h2.as_bytes()).await.unwrap();
            stream.write_all(ok_body).await.unwrap();
            stream.flush().await.unwrap();
        });

        let endpoint = format!("http://{address}");
        let completion = generate_summary(
            &Client::new(),
            &LLMProvider::CustomAnthropic,
            "claude-test",
            "sk-test",
            "system",
            "user",
            None,
            Some(&endpoint),
            Some(512),
            None,
            None,
            None,
            None,
        )
        .await
        .unwrap();
        server.await.unwrap();
        assert_eq!(completion.content, "Fallback OK");
    }

    #[test]
    fn effort_rejection_requires_client_error_mentioning_param() {
        assert!(effort_param_rejected(
            reqwest::StatusCode::BAD_REQUEST,
            r#"{"error":{"message":"Extra inputs are not permitted: output_config"}}"#,
            "output_config",
        ));
        assert!(effort_param_rejected(
            reqwest::StatusCode::UNPROCESSABLE_ENTITY,
            r#"{"error":{"message":"invalid effort value"}}"#,
            "output_config",
        ));
        assert!(!effort_param_rejected(
            reqwest::StatusCode::INTERNAL_SERVER_ERROR,
            r#"{"error":{"message":"output_config backend crash"}}"#,
            "output_config",
        ));
        assert!(!effort_param_rejected(
            reqwest::StatusCode::BAD_REQUEST,
            r#"{"error":{"message":"invalid model"}}"#,
            "output_config",
        ));
    }

    #[tokio::test]
    async fn anthropic_effort_rejection_retries_without_output_config_and_with_larger_budget() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut stream).await;
            let body = request_json(&req);
            assert_eq!(body["output_config"]["effort"], "low");
            assert_eq!(body["max_tokens"], 16_384);

            let reject_body = br#"{"error":{"message":"unknown parameter output_config"}}"#;
            let h1 = format!(
                "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                reject_body.len()
            );
            stream.write_all(h1.as_bytes()).await.unwrap();
            stream.write_all(reject_body).await.unwrap();
            stream.flush().await.unwrap();
            drop(stream);

            let (mut stream, _) = listener.accept().await.unwrap();
            let req = read_http_request(&mut stream).await;
            let body = request_json(&req);
            assert!(body.get("output_config").is_none());
            assert_eq!(body["max_tokens"], EFFORT_FALLBACK_MAX_TOKENS);

            let ok_body = br#"{"content":[{"type":"text","text":"[]"}]}"#;
            let h2 = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                ok_body.len()
            );
            stream.write_all(h2.as_bytes()).await.unwrap();
            stream.write_all(ok_body).await.unwrap();
            stream.flush().await.unwrap();
        });

        let endpoint = format!("http://{address}");
        let completion = generate_summary_with_effort(
            &Client::new(),
            &LLMProvider::CustomAnthropic,
            "model",
            "sk-test",
            "system",
            "user",
            None,
            Some(&endpoint),
            Some(16_384),
            Some(0.1),
            None,
            None,
            None,
            None,
            "low",
        )
        .await
        .unwrap();
        server.await.unwrap();
        assert_eq!(completion.content, "[]");
    }

    #[tokio::test]
    async fn sse_idle_timeout_aborts_stalled_stream() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let _req = read_http_request(&mut stream).await;
            stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\nevent: message_start\ndata: {\"type\":\"message_start\"}\n\n",
                )
                .await
                .unwrap();
            stream.flush().await.unwrap();
            tokio::time::sleep(Duration::from_millis(800)).await;
        });

        let response = Client::new()
            .post(format!("http://{address}/v1/messages"))
            .json(&json!({}))
            .send()
            .await
            .unwrap();

        let err = parse_sse_stream_with_idle_timeout(
            response,
            &LLMProvider::CustomAnthropic,
            None,
            None,
            Duration::from_millis(80),
        )
        .await
        .expect_err("silent stream should time out");
        assert!(err.contains("未收到数据"), "unexpected error: {err}");
        server.abort();
    }
}

/// Helper function to get provider name for logging
fn provider_name(provider: &LLMProvider) -> &str {
    match provider {
        LLMProvider::OpenAI => "OpenAI",
        LLMProvider::Claude => "Claude",
        LLMProvider::Groq => "Groq",
        LLMProvider::Ollama => "Ollama",
        LLMProvider::BuiltInAI => "Built-in AI",
        LLMProvider::OpenRouter => "OpenRouter",
        LLMProvider::CustomOpenAI => "Custom OpenAI",
        LLMProvider::CustomAnthropic => "Custom Anthropic",
    }
}
