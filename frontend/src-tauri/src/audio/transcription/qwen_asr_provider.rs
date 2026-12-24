// audio/transcription/qwen_asr_provider.rs
//
// Qwen3-ASR live transcription provider wrapping the local Qwen3-ASR HTTP service
// with dynamic meeting/terminology context and sliding recent transcript history.

use super::provider::{TranscriptionError, TranscriptionProvider, TranscriptResult};
use crate::audio::qwen_asr_client::{
    build_http_client_for_endpoint, build_qwen_asr_context, check_qwen_asr_health,
    get_live_asr_context, normalize_endpoint, transcribe_chunk_with_qwen_asr,
};
use async_trait::async_trait;
use log::debug;
use std::sync::Arc;
use tokio::sync::Mutex;

const MIN_QWEN_ASR_SAMPLES: usize = 1600; // 100ms at 16kHz
const SILENCE_RMS_THRESHOLD: f32 = 0.002;
const SILENCE_PEAK_THRESHOLD: f32 = 0.015;
const MAX_RECENT_HISTORY_CHARS: usize = 400;

fn is_silence_or_near_silence(samples: &[f32]) -> bool {
    if samples.len() < MIN_QWEN_ASR_SAMPLES {
        return true;
    }
    let mut sum_sq = 0.0f64;
    let mut peak = 0.0f32;
    for &sample in samples {
        let abs = sample.abs();
        if abs > peak {
            peak = abs;
        }
        sum_sq += (sample as f64) * (sample as f64);
    }
    let rms = (sum_sq / samples.len() as f64).sqrt() as f32;
    rms < SILENCE_RMS_THRESHOLD && peak < SILENCE_PEAK_THRESHOLD
}

/// Live transcription provider backed by the local Qwen3-ASR HTTP server.
pub struct QwenAsrProvider {
    client: reqwest::Client,
    endpoint: String,
    model_name: String,
    recent_transcript: Arc<Mutex<String>>,
}

impl QwenAsrProvider {
    pub fn new(endpoint: String, model_name: String) -> Result<Self, String> {
        let normalized = normalize_endpoint(Some(&endpoint));
        let client =
            build_http_client_for_endpoint(&normalized).map_err(|e| e.to_string())?;
        Ok(Self {
            client,
            endpoint: normalized,
            model_name,
            recent_transcript: Arc::new(Mutex::new(String::new())),
        })
    }
}

#[async_trait]
impl TranscriptionProvider for QwenAsrProvider {
    async fn transcribe(
        &self,
        audio: Vec<f32>,
        language: Option<String>,
    ) -> std::result::Result<TranscriptResult, TranscriptionError> {
        if audio.len() < MIN_QWEN_ASR_SAMPLES {
            return Err(TranscriptionError::AudioTooShort {
                samples: audio.len(),
                minimum: MIN_QWEN_ASR_SAMPLES,
            });
        }

        if is_silence_or_near_silence(&audio) {
            return Ok(TranscriptResult {
                text: String::new(),
                confidence: None,
                is_partial: false,
            });
        }

        let base_context = get_live_asr_context();
        let recent_snapshot = {
            let guard = self.recent_transcript.lock().await;
            guard.clone()
        };
        let context = build_qwen_asr_context(base_context.as_deref(), &recent_snapshot);

        // Normalize Whisper's `auto-translate` or `auto` so Qwen3-ASR auto-detects cleanly.
        let lang_hint = language.as_deref().and_then(|lang| {
            let trimmed = lang.trim();
            if trimmed.is_empty() || trimmed == "auto" || trimmed == "auto-translate" {
                None
            } else {
                Some(trimmed)
            }
        });

        let text = transcribe_chunk_with_qwen_asr(
            &self.client,
            &self.endpoint,
            &audio,
            &context,
            lang_hint,
        )
        .await
        .map_err(|e| TranscriptionError::EngineFailed(e.to_string()))?;

        let cleaned = text.trim().to_string();
        if !cleaned.is_empty() {
            let mut guard = self.recent_transcript.lock().await;
            if !guard.is_empty() {
                guard.push(' ');
            }
            guard.push_str(&cleaned);
            let char_count = guard.chars().count();
            if char_count > MAX_RECENT_HISTORY_CHARS {
                let tail: String = guard
                    .chars()
                    .skip(char_count - MAX_RECENT_HISTORY_CHARS)
                    .collect();
                *guard = tail;
            }
            debug!(
                "Qwen3-ASR live chunk transcribed ({} chars, context={} chars)",
                cleaned.chars().count(),
                context.chars().count()
            );
        }

        Ok(TranscriptResult {
            text: cleaned,
            confidence: None,
            is_partial: false,
        })
    }

    async fn is_model_loaded(&self) -> bool {
        // Optimistically assume ready once validated at startup; individual chunk
        // errors are surfaced by `transcribe` without adding a per-chunk /health RTT.
        true
    }

    async fn get_current_model(&self) -> Option<String> {
        Some(self.model_name.clone())
    }

    fn provider_name(&self) -> &'static str {
        "Qwen3-ASR"
    }
}

/// Validate that the local Qwen3-ASR server is reachable and its model is loaded.
pub async fn validate_qwen_asr_ready(endpoint: &str) -> Result<String, String> {
    let health = check_qwen_asr_health(Some(endpoint))
        .await
        .map_err(|e| e.to_string())?;
    if health.loading {
        return Err("本地 Qwen3-ASR 模型正在加载到显存中，请稍候片刻后再试。".to_string());
    }
    if !health.ready {
        let detail = health
            .error
            .unwrap_or_else(|| "模型尚未就绪".to_string());
        return Err(format!("本地 Qwen3-ASR 服务未就绪：{}", detail));
    }
    Ok(health.model)
}
