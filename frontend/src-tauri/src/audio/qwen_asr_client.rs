//! HTTP client for the local Qwen3-ASR-1.7B context-aware transcription server.
//!
//! Sends 16kHz mono PCM WAV chunks along with free-form meeting context (topic,
//! background, industry glossary, and sliding recent transcript) to a local
//! `services/qwen_asr_server` instance.

use anyhow::{anyhow, Result};
use reqwest::multipart;
use serde::{Deserialize, Serialize};
use std::sync::{LazyLock, RwLock};
use std::time::Duration;
use tauri::{AppHandle, Runtime};
use tauri_plugin_store::StoreExt;

pub const DEFAULT_QWEN_ASR_ENDPOINT: &str = "http://127.0.0.1:8765";

/// Dynamic meeting context (topic, background, industry glossary) synced from the
/// frontend recording workbench for live Qwen3-ASR contextual biasing.
static LIVE_QWEN_ASR_CONTEXT: LazyLock<RwLock<Option<String>>> = LazyLock::new(|| RwLock::new(None));

pub fn get_live_asr_context() -> Option<String> {
    LIVE_QWEN_ASR_CONTEXT
        .read()
        .ok()
        .and_then(|guard| guard.clone())
}

pub fn set_live_asr_context_internal(context: Option<String>) {
    let cleaned = context
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if let Ok(mut guard) = LIVE_QWEN_ASR_CONTEXT.write() {
        *guard = cleaned;
    }
}

/// Resolve the preferred Qwen3-ASR endpoint from `preferences.json`, falling back
/// to the managed runtime's active endpoint or the default loopback URL.
pub fn resolve_qwen_asr_endpoint<R: Runtime>(app: &AppHandle<R>) -> String {
    if let Ok(store) = app.store("preferences.json") {
        if let Some(ep) = store
            .get("qwen_asr_endpoint")
            .and_then(|v| v.as_str().map(str::to_string))
        {
            let trimmed = ep.trim();
            if !trimmed.is_empty() {
                return normalize_endpoint(Some(trimmed));
            }
        }
    }
    super::qwen_asr_manager::active_qwen_asr_endpoint()
}

/// Resolve the preferred Qwen3-ASR model ID from `preferences.json`, falling back
/// to the managed runtime's active model or the default model.
pub fn resolve_qwen_asr_model<R: Runtime>(app: &AppHandle<R>) -> String {
    if let Ok(store) = app.store("preferences.json") {
        if let Some(model) = store
            .get("qwen_asr_model")
            .and_then(|v| v.as_str().map(str::to_string))
        {
            let trimmed = model.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    super::qwen_asr_manager::active_qwen_asr_model()
}

/// Maximum characters kept from user/meeting base context (topic + glossary).
const MAX_BASE_CONTEXT_CHARS: usize = 450;
/// Maximum trailing characters kept from recent transcript for continuity.
const MAX_RECENT_TRANSCRIPT_CHARS: usize = 160;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QwenAsrHealth {
    pub status: String,
    pub ready: bool,
    pub loading: bool,
    pub model: String,
    pub device: String,
    #[serde(default)]
    pub dtype: String,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct QwenAsrTranscribeResponse {
    text: String,
    #[serde(default)]
    #[allow(dead_code)]
    language: String,
    #[serde(default)]
    #[allow(dead_code)]
    duration_ms: u64,
}

pub fn normalize_endpoint(endpoint: Option<&str>) -> String {
    let raw = endpoint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_QWEN_ASR_ENDPOINT);
    raw.trim_end_matches('/').to_string()
}

/// Encode 16kHz mono f32 audio samples into an in-memory 16-bit PCM WAV buffer.
pub fn encode_pcm16_wav(samples_16k: &[f32]) -> Vec<u8> {
    const SAMPLE_RATE: u32 = 16_000;
    const NUM_CHANNELS: u16 = 1;
    const BITS_PER_SAMPLE: u16 = 16;

    let data_bytes = (samples_16k.len() * 2) as u32;
    let riff_size = 36u32.saturating_add(data_bytes);
    let byte_rate = SAMPLE_RATE * NUM_CHANNELS as u32 * (BITS_PER_SAMPLE as u32 / 8);
    let block_align = NUM_CHANNELS * (BITS_PER_SAMPLE / 8);

    let mut buf = Vec::with_capacity(44 + data_bytes as usize);
    buf.extend_from_slice(b"RIFF");
    buf.extend_from_slice(&riff_size.to_le_bytes());
    buf.extend_from_slice(b"WAVE");
    buf.extend_from_slice(b"fmt ");
    buf.extend_from_slice(&16u32.to_le_bytes()); // PCM chunk size
    buf.extend_from_slice(&1u16.to_le_bytes()); // PCM format = 1
    buf.extend_from_slice(&NUM_CHANNELS.to_le_bytes());
    buf.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
    buf.extend_from_slice(&byte_rate.to_le_bytes());
    buf.extend_from_slice(&block_align.to_le_bytes());
    buf.extend_from_slice(&BITS_PER_SAMPLE.to_le_bytes());
    buf.extend_from_slice(b"data");
    buf.extend_from_slice(&data_bytes.to_le_bytes());

    for &sample in samples_16k {
        let clamped = sample.clamp(-1.0, 1.0);
        let pcm = (clamped * 32767.0).round() as i16;
        buf.extend_from_slice(&pcm.to_le_bytes());
    }

    buf
}

fn truncate_head_chars(s: &str, max_chars: usize) -> String {
    let trimmed = s.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    trimmed.chars().take(max_chars).collect()
}

fn truncate_tail_chars(s: &str, max_chars: usize) -> String {
    let trimmed = s.trim();
    let count = trimmed.chars().count();
    if count <= max_chars {
        return trimmed.to_string();
    }
    trimmed.chars().skip(count - max_chars).collect()
}

/// Build the free-form context string passed to Qwen3-ASR for each chunk.
///
/// Combines meeting topic/background/industry terms with the trailing window of
/// recently transcribed text so the model can infer clipped or accented terms
/// from surrounding discourse.
pub fn build_qwen_asr_context(base_context: Option<&str>, recent_transcript: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(base) = base_context {
        let cleaned = truncate_head_chars(base, MAX_BASE_CONTEXT_CHARS);
        if !cleaned.is_empty() {
            parts.push(cleaned);
        }
    }
    let tail = truncate_tail_chars(recent_transcript, MAX_RECENT_TRANSCRIPT_CHARS);
    if !tail.is_empty() {
        parts.push(format!("前文：{}", tail));
    }
    parts.join("\n")
}

pub fn is_loopback_endpoint(endpoint: &str) -> bool {
    let cleaned = endpoint
        .trim()
        .trim_start_matches("http://")
        .trim_start_matches("https://")
        .split('/')
        .next()
        .unwrap_or("");
    let host = if cleaned.starts_with('[') {
        cleaned
            .split(']')
            .next()
            .unwrap_or("")
            .trim_start_matches('[')
    } else {
        cleaned.rsplit_once(':').map(|(h, _)| h).unwrap_or(cleaned)
    };
    matches!(
        host.to_ascii_lowercase().as_str(),
        "127.0.0.1" | "localhost" | "::1"
    )
}

pub fn build_http_client() -> Result<reqwest::Client> {
    build_http_client_for_endpoint(DEFAULT_QWEN_ASR_ENDPOINT)
}

pub fn build_http_client_for_endpoint(endpoint: &str) -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(180));
    if is_loopback_endpoint(endpoint) {
        builder = builder.no_proxy();
    }
    builder
        .build()
        .map_err(|e| anyhow!("创建 Qwen3-ASR HTTP 客户端失败: {}", e))
}

pub async fn check_qwen_asr_health(endpoint: Option<&str>) -> Result<QwenAsrHealth> {
    let base = normalize_endpoint(endpoint);
    let url = format!("{}/health", base);
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(8));
    if is_loopback_endpoint(&base) {
        builder = builder.no_proxy();
    }
    let client = builder
        .build()
        .map_err(|e| anyhow!("创建健康检查客户端失败: {}", e))?;

    let resp = client.get(&url).send().await.map_err(|e| {
        anyhow!(
            "无法连接本地 Qwen3-ASR 服务（{}）。请先在「设置 → 转录」中启动内置 Qwen3-ASR 服务。详情: {}",
            base,
            e
        )
    })?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(anyhow!(
            "Qwen3-ASR 服务健康检查返回 HTTP {}：{}",
            status,
            body.trim()
        ));
    }

    resp.json::<QwenAsrHealth>()
        .await
        .map_err(|e| anyhow!("解析 Qwen3-ASR 健康检查响应失败: {}", e))
}

pub async fn request_qwen_asr_shutdown(endpoint: Option<&str>) -> Result<()> {
    let base = normalize_endpoint(endpoint);
    let url = format!("{}/shutdown", base);
    let mut builder = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(3));
    if is_loopback_endpoint(&base) {
        builder = builder.no_proxy();
    }
    let client = builder
        .build()
        .map_err(|e| anyhow!("创建停止请求客户端失败: {}", e))?;

    let resp = client
        .post(&url)
        .send()
        .await
        .map_err(|e| anyhow!("发送停止请求失败: {}", e))?;

    if !resp.status().is_success() {
        return Err(anyhow!("停止接口返回 HTTP {}", resp.status()));
    }
    Ok(())
}

pub async fn transcribe_chunk_with_qwen_asr(
    client: &reqwest::Client,
    endpoint: &str,
    samples_16k: &[f32],
    context: &str,
    language: Option<&str>,
) -> Result<String> {
    let wav_bytes = encode_pcm16_wav(samples_16k);
    let file_part = multipart::Part::bytes(wav_bytes)
        .file_name("chunk.wav")
        .mime_str("audio/wav")
        .map_err(|e| anyhow!("构造 WAV 表单失败: {}", e))?;

    let mut form = multipart::Form::new()
        .part("file", file_part)
        .text("context", context.to_string());

    if let Some(lang) = language.map(str::trim).filter(|s| !s.is_empty() && *s != "auto") {
        form = form.text("language", lang.to_string());
    }

    let url = format!("{}/transcribe", normalize_endpoint(Some(endpoint)));
    let resp = client.post(&url).multipart(form).send().await.map_err(|e| {
        anyhow!(
            "调用本地 Qwen3-ASR 转录接口失败（{}）：{}",
            url,
            e
        )
    })?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(anyhow!(
            "本地 Qwen3-ASR 服务返回 HTTP {}：{}",
            status,
            body.trim()
        ));
    }

    let parsed = resp
        .json::<QwenAsrTranscribeResponse>()
        .await
        .map_err(|e| anyhow!("解析 Qwen3-ASR 转录响应失败: {}", e))?;

    Ok(parsed.text)
}

#[tauri::command]
pub async fn check_qwen_asr_health_command(
    endpoint: Option<String>,
) -> Result<QwenAsrHealth, String> {
    check_qwen_asr_health(endpoint.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_live_asr_context_command(context: Option<String>) -> Result<(), String> {
    set_live_asr_context_internal(context);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_encode_pcm16_wav_header_and_samples() {
        let samples = vec![0.0f32, 0.5, -0.5, 1.5, -1.5];
        let wav = encode_pcm16_wav(&samples);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[12..16], b"fmt ");
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(wav.len(), 44 + samples.len() * 2);

        let data_size = u32::from_le_bytes([wav[40], wav[41], wav[42], wav[43]]);
        assert_eq!(data_size, (samples.len() * 2) as u32);

        let sample_3 = i16::from_le_bytes([wav[44 + 6], wav[44 + 7]]);
        let sample_4 = i16::from_le_bytes([wav[44 + 8], wav[44 + 9]]);
        assert_eq!(sample_3, 32767);
        assert_eq!(sample_4, -32767);
    }

    #[test]
    fn test_build_qwen_asr_context_combines_and_caps() {
        let base = "会议主题：半导体先进封装 MES 与 FDC 接口评审；术语：MES, FDC, EAP, WaferMap";
        let recent = "刚才确认了 EAP 上报给 MES 的字段";
        let ctx = build_qwen_asr_context(Some(base), recent);
        assert!(ctx.contains("半导体先进封装"));
        assert!(ctx.contains("前文：刚才确认了 EAP 上报给 MES 的字段"));

        let long_recent = "字".repeat(300);
        let ctx2 = build_qwen_asr_context(None, &long_recent);
        assert!(ctx2.starts_with("前文："));
        assert_eq!(ctx2.chars().count(), 3 + MAX_RECENT_TRANSCRIPT_CHARS);
    }

    #[test]
    fn test_normalize_endpoint() {
        assert_eq!(normalize_endpoint(None), DEFAULT_QWEN_ASR_ENDPOINT);
        assert_eq!(normalize_endpoint(Some("  ")), DEFAULT_QWEN_ASR_ENDPOINT);
        assert_eq!(
            normalize_endpoint(Some("http://127.0.0.1:9000/")),
            "http://127.0.0.1:9000"
        );
    }

    #[test]
    fn test_is_loopback_endpoint() {
        assert!(is_loopback_endpoint("http://127.0.0.1:8765"));
        assert!(is_loopback_endpoint("http://localhost:8765/"));
        assert!(is_loopback_endpoint("http://[::1]:8765"));
        assert!(!is_loopback_endpoint("http://192.168.1.10:8765"));
        assert!(!is_loopback_endpoint("https://asr.example.com"));
    }
}
