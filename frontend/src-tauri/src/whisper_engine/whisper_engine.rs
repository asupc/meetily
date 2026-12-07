// Commit name to recover the serial whisper engine processing for smaller meetings [Slower processing but dooes not fail] - "before parallel processing implementation"

use std::path::{Path, PathBuf};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{watch, Mutex, RwLock};
use tokio_util::sync::CancellationToken;
use whisper_rs::{WhisperContext, WhisperContextParameters, FullParams, SamplingStrategy};
use serde::{Serialize, Deserialize};
use anyhow::{Result, anyhow};
use reqwest::Client;
use tokio::fs;
use tokio::io::{AsyncWriteExt, BufWriter};
use crate::config::WHISPER_MODEL_CATALOG;
use super::acceleration::{whisper_context_acceleration_for, WhisperCompiledBackend};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum ModelStatus {
    Available,
    Missing,
    Downloading { progress: u8 },
    Error(String),
    Corrupted { file_size: u64, expected_min_size: u64 },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelInfo {
    pub name: String,
    pub path: PathBuf,
    pub size_mb: u32,
    pub accuracy: String,
    pub speed: String,
    pub status: ModelStatus,
    pub description: String,
}

struct ActiveDownload {
    cancellation: CancellationToken,
    completion: watch::Sender<bool>,
}

#[cfg(test)]
struct DownloadStateTestHook {
    cancellation_first_lock_acquired: tokio::sync::Notify,
    continue_cancellation: tokio::sync::Notify,
    discovery_active_lock_acquired: tokio::sync::Notify,
    continue_discovery: tokio::sync::Notify,
}

#[derive(Debug, thiserror::Error)]
#[error("Download cancelled by user")]
pub(crate) struct DownloadCancelled;

pub(crate) fn is_download_cancelled(error: &anyhow::Error) -> bool {
    error.downcast_ref::<DownloadCancelled>().is_some()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CancelDownloadOutcome {
    Cancelled,
    Pending,
}

const CANCEL_DOWNLOAD_CLEANUP_TIMEOUT: Duration = Duration::from_secs(5);
const DOWNLOAD_CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
#[cfg(not(test))]
const DOWNLOAD_REQUEST_TIMEOUT: Duration = Duration::from_secs(45);
#[cfg(not(test))]
const DOWNLOAD_CHUNK_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_TCP_KEEPALIVE: Duration = Duration::from_secs(30);
const DOWNLOAD_BUFFER_SIZE: usize = 2 * 1024 * 1024;
const DOWNLOAD_PROGRESS_RESET_THRESHOLD_BYTES: u64 = 64 * 1024;
#[cfg(not(test))]
const DOWNLOAD_MAX_CONSECUTIVE_FAILURES: usize = 6;
#[cfg(not(test))]
const DOWNLOAD_MAX_TOTAL_ATTEMPTS: usize = 50;

#[derive(Debug, Clone, Copy)]
struct DownloadRetryPolicy {
    max_consecutive_failures: usize,
    max_total_attempts: usize,
    base_retry_delay: Duration,
    max_retry_delay: Duration,
    request_timeout: Duration,
    chunk_timeout: Duration,
}

impl DownloadRetryPolicy {
    #[cfg(not(test))]
    fn default_policy() -> Self {
        Self {
            max_consecutive_failures: DOWNLOAD_MAX_CONSECUTIVE_FAILURES,
            max_total_attempts: DOWNLOAD_MAX_TOTAL_ATTEMPTS,
            base_retry_delay: Duration::from_secs(2),
            max_retry_delay: Duration::from_secs(15),
            request_timeout: DOWNLOAD_REQUEST_TIMEOUT,
            chunk_timeout: DOWNLOAD_CHUNK_TIMEOUT,
        }
    }

    #[cfg(test)]
    fn default_policy() -> Self {
        Self {
            max_consecutive_failures: 3,
            max_total_attempts: 10,
            base_retry_delay: Duration::from_millis(10),
            max_retry_delay: Duration::from_millis(50),
            request_timeout: Duration::from_secs(5),
            chunk_timeout: Duration::from_secs(5),
        }
    }

    fn delay_for_failure(&self, consecutive_failures: usize) -> Duration {
        let shift = consecutive_failures.saturating_sub(1).min(4) as u32;
        let multiplier = 1u32 << shift;
        self.base_retry_delay
            .saturating_mul(multiplier)
            .min(self.max_retry_delay)
    }
}

fn partial_download_path(file_path: &Path) -> PathBuf {
    let mut os = file_path.as_os_str().to_os_string();
    os.push(".part");
    PathBuf::from(os)
}

fn huggingface_endpoint() -> String {
    std::env::var("HF_ENDPOINT")
        .ok()
        .map(|value| value.trim().trim_end_matches('/').to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "https://huggingface.co".to_string())
}

#[derive(Debug, PartialEq, Eq)]
enum ParsedContentRange {
    Range {
        start: u64,
        end: u64,
        total: Option<u64>,
    },
    Unsatisfied {
        total: u64,
    },
}

fn parse_content_range(header: &reqwest::header::HeaderValue) -> Option<ParsedContentRange> {
    let raw = header.to_str().ok()?.trim();
    let rest = raw.strip_prefix("bytes ")?.trim();
    let (range_part, total_part) = rest.split_once('/')?;
    let range_part = range_part.trim();
    let total_part = total_part.trim();

    if range_part == "*" {
        let total = total_part.parse::<u64>().ok()?;
        return Some(ParsedContentRange::Unsatisfied { total });
    }

    let (start_str, end_str) = range_part.split_once('-')?;
    let start = start_str.trim().parse::<u64>().ok()?;
    let end = end_str.trim().parse::<u64>().ok()?;
    if end < start {
        return None;
    }

    let total = if total_part == "*" {
        None
    } else {
        Some(total_part.parse::<u64>().ok()?)
    };

    Some(ParsedContentRange::Range { start, end, total })
}

fn is_retryable_http_status(status: reqwest::StatusCode) -> bool {
    status.is_server_error()
        || status == reqwest::StatusCode::REQUEST_TIMEOUT
        || status == reqwest::StatusCode::TOO_MANY_REQUESTS
}


/// 中文转写的引导提示：中文为主，专有名词/专业术语保留英文。
const CHINESE_TRANSCRIPTION_PROMPT: &str =
    "以下是普通话会议内容。请用简体中文转写，专有名词和专业术语可以保留英文。";

/// 为中文目标语言选择 initial prompt；其他语言不注入。
fn initial_prompt_for_language(language_code: Option<&str>) -> Option<&'static str> {
    match language_code {
        Some("zh") | Some("zh-cn") | Some("zh-CN") => Some(CHINESE_TRANSCRIPTION_PROMPT),
        _ => None,
    }
}

pub struct WhisperEngine {
    models_dir: PathBuf,
    current_context: Arc<RwLock<Option<WhisperContext>>>,
    current_model: Arc<RwLock<Option<String>>>,
    available_models: Arc<RwLock<HashMap<String, ModelInfo>>>,
    // A model remains active until its owning worker has completed cleanup.
    active_downloads: Arc<Mutex<HashMap<String, Arc<ActiveDownload>>>>,
    #[cfg(test)]
    download_state_test_hook: std::sync::Mutex<Option<Arc<DownloadStateTestHook>>>,
}

impl WhisperEngine {
    /// Detect available GPU acceleration capabilities
    fn detect_gpu_acceleration() -> bool {
        match WhisperCompiledBackend::current() {
            WhisperCompiledBackend::Metal => {
                log::info!("macOS detected - attempting to enable Metal GPU acceleration");
                true
            }
            WhisperCompiledBackend::Cuda => {
                log::info!("CUDA feature enabled - attempting GPU acceleration");
                true
            }
            WhisperCompiledBackend::Vulkan => {
                log::info!("Vulkan feature enabled - attempting GPU acceleration");
                true
            }
            WhisperCompiledBackend::HipBlas => {
                log::info!("HIP BLAS feature enabled - attempting GPU acceleration");
                true
            }
            WhisperCompiledBackend::Cpu => {
                log::info!("No GPU acceleration features detected - using CPU processing");
                false
            }
        }
    }

    pub fn new() -> Result<Self> {
        Self::new_with_models_dir(None)
    }

    /// Create a new WhisperEngine with optional custom models directory
    /// If models_dir is None, uses default location (app data dir for production, local for dev)
    pub fn new_with_models_dir(models_dir: Option<PathBuf>) -> Result<Self> {
        // PERFORMANCE: Suppress verbose whisper.cpp and Metal logs
        // These C library logs bypass Rust logging and clutter output
        // Set environment variables to reduce C library verbosity
        std::env::set_var("GGML_METAL_LOG_LEVEL", "1"); // 0=off, 1=error, 2=warn, 3=info
        std::env::set_var("WHISPER_LOG_LEVEL", "1");    // Reduce whisper.cpp verbosity

        let models_dir = if let Some(dir) = models_dir {
            // Use provided directory (for production with app_data_dir)
            dir
        } else {
            // Fallback: determine based on debug/release mode
            let current_dir = std::env::current_dir()
                .map_err(|e| anyhow!("Failed to get current directory: {}", e))?;

            // Development: Use frontend/models or backend directories
            // Production: Use system directories (should be overridden by caller)
            if cfg!(debug_assertions) {
                // Development mode - try frontend and backend directories
                if current_dir.join("models").exists() {
                    current_dir.join("models")
                } else if current_dir.join("../models").exists() {
                    current_dir.join("../models")
                } else if current_dir.join("backend/whisper-server-package/models").exists() {
                    current_dir.join("backend/whisper-server-package/models")
                } else if current_dir.join("../backend/whisper-server-package/models").exists() {
                    current_dir.join("../backend/whisper-server-package/models")
                } else {
                    // Create models directory in current directory for development
                    current_dir.join("models")
                }
            } else {
                // Production mode fallback (shouldn't reach here, caller should provide path)
                log::warn!("WhisperEngine: No models directory provided, using fallback path");
                dirs::data_dir()
                    .or_else(|| dirs::home_dir())
                    .ok_or_else(|| anyhow!("Could not find system data directory"))?
                    .join("Meetily")
                    .join("models")
            }
        };
        
        log::info!("WhisperEngine using models directory: {}", models_dir.display());
        log::info!("Debug mode: {}", cfg!(debug_assertions));

        // Log acceleration capabilities
        let gpu_support = Self::detect_gpu_acceleration();
        log::info!("Hardware acceleration support: {}", if gpu_support { "enabled" } else { "disabled" });

        #[cfg(feature = "metal")]
        log::info!("Apple Metal GPU support: enabled");

        #[cfg(feature = "openblas")]
        log::info!("OpenBLAS CPU optimization: enabled");

        #[cfg(feature = "coreml")]
        log::info!("Apple CoreML support: enabled");

        #[cfg(feature = "cuda")]
        log::info!("NVIDIA CUDA support: enabled");

        #[cfg(feature = "vulkan")]
        log::info!("Vulkan GPU support: enabled");

        #[cfg(feature = "openmp")]
        log::info!("OpenMP parallel processing: enabled");
        
        let engine = Self {
            models_dir,
            current_context: Arc::new(RwLock::new(None)),
            current_model: Arc::new(RwLock::new(None)),
            available_models: Arc::new(RwLock::new(HashMap::new())),
            active_downloads: Arc::new(Mutex::new(HashMap::new())),
            #[cfg(test)]
            download_state_test_hook: std::sync::Mutex::new(None),
        };
        
        Ok(engine)
    }

    #[cfg(test)]
    fn test_hook(&self) -> Option<Arc<DownloadStateTestHook>> {
        self.download_state_test_hook
            .lock()
            .expect("download state test hook mutex should not be poisoned")
            .clone()
    }
    
    pub async fn discover_models(&self) -> Result<Vec<ModelInfo>> {
        let models_dir = &self.models_dir;
        let mut models = Vec::new();
        // Use centralized model catalog from config.rs
        let model_configs = WHISPER_MODEL_CATALOG;

        for &(name, filename, size_mb, accuracy, speed, description) in model_configs {
            let model_path = models_dir.join(filename);
            let status = if model_path.exists() {
                // Check if file size is reasonable (at least 1MB for a valid model)
                match std::fs::metadata(&model_path) {
                    Ok(metadata) => {
                        let file_size_bytes = metadata.len();
                        let file_size_mb = file_size_bytes / (1024 * 1024);
                        let expected_min_size_mb = (size_mb as f64 * 0.9) as u64; // Allow 90% of expected size as minimum for more accurate corruption detection

                        if file_size_mb >= expected_min_size_mb && file_size_mb > 1 {
                            // File size looks good, but let's also check if it's a valid GGML file
                            match self.validate_model_file(&model_path).await {
                                Ok(_) => ModelStatus::Available,
                                Err(_) => {
                                    log::warn!("Model file {} has correct size but appears corrupted (failed validation)",
                                             filename);
                                    ModelStatus::Corrupted {
                                        file_size: file_size_bytes,
                                        expected_min_size: (expected_min_size_mb * 1024 * 1024) as u64
                                    }
                                }
                            }
                        } else if file_size_mb > 0 {
                            log::warn!("Model file {} exists but is corrupted ({} MB, expected ~{} MB)",
                                     filename, file_size_mb, size_mb);
                            ModelStatus::Corrupted {
                                file_size: file_size_bytes,
                                expected_min_size: (expected_min_size_mb * 1024 * 1024) as u64
                            }
                        } else {
                            ModelStatus::Missing
                        }
                    }
                    Err(_) => ModelStatus::Missing
                }
            } else {
                ModelStatus::Missing
            };
            
            let model_info = ModelInfo {
                name: name.to_string(),
                path: model_path,
                size_mb: size_mb as u32,
                accuracy: accuracy.to_string(),
                speed: speed.to_string(),
                status,
                description: description.to_string(),
            };
            
            models.push(model_info);
        }
        
        let active_downloads = self.active_downloads.lock().await;
        #[cfg(test)]
        if let Some(hook) = self.test_hook() {
            hook.discovery_active_lock_acquired.notify_one();
            hook.continue_discovery.notified().await;
        }
        let mut available_models = self.available_models.write().await;
        for model in &mut models {
            if active_downloads.contains_key(&model.name) {
                let progress = available_models
                    .get(&model.name)
                    .and_then(|cached| match cached.status {
                        ModelStatus::Downloading { progress } => Some(progress),
                        _ => None,
                    })
                    .unwrap_or(0);
                model.status = ModelStatus::Downloading { progress };
            }
        }
        available_models.clear();
        for model in &models {
            available_models.insert(model.name.clone(), model.clone());
        }
        
        Ok(models)
    }
    
    pub async fn load_model(&self, model_name: &str) -> Result<()> {
        let models = self.available_models.read().await;
        let model_info = models.get(model_name)
            .ok_or_else(|| anyhow!("Model {} not found", model_name))?;

        match model_info.status {
            ModelStatus::Available => {
                // FIX 5: Check if this model is already loaded
                if let Some(current_model) = self.current_model.read().await.as_ref() {
                    if current_model == model_name {
                        log::info!("Model {} is already loaded, skipping reload", model_name);
                        return Ok(());
                    }

                    // FIX 5: Unload current model before loading new one
                    log::info!("Unloading current model '{}' before loading '{}'", current_model, model_name);
                    self.unload_model().await;
                }

                log::info!("Loading model: {}", model_name);

                // PERFORMANCE OPTIMIZATION: Use comprehensive hardware profile for optimal GPU configuration
                let hardware_profile = crate::audio::HardwareProfile::detect();
                let adaptive_config = hardware_profile.get_whisper_config();
                let acceleration = whisper_context_acceleration_for(
                    WhisperCompiledBackend::current(),
                    hardware_profile.gpu_type,
                    hardware_profile.performance_tier,
                );

                let context_param = WhisperContextParameters {
                    use_gpu: acceleration.use_gpu,
                    gpu_device: acceleration.gpu_device,
                    flash_attn: acceleration.flash_attn,
                    ..Default::default()
                };

                log::info!(
                    "Whisper acceleration decision: compiled_backend={} runtime_detected_gpu={:?} use_gpu={} flash_attn={} gpu_device={}",
                    acceleration.compiled_backend.as_str(),
                    acceleration.runtime_detected_gpu,
                    acceleration.use_gpu,
                    acceleration.flash_attn,
                    acceleration.gpu_device,
                );

                // PERFORMANCE: Suppress verbose C library logs during model loading
                // This hides the excessive Metal/GGML initialization logs in release builds
                let ctx = {
                    // let _suppressor = crate::whisper_engine::StderrSuppressor::new();

                    // Load whisper context with hardware-optimized parameters
                    WhisperContext::new_with_params(&model_info.path.to_string_lossy(), context_param)
                        .map_err(|e| anyhow!("Failed to load model {}: {}", model_name, e))?
                    // Suppressor dropped here, stderr restored
                };

                // Update current context and model
                *self.current_context.write().await = Some(ctx);
                *self.current_model.write().await = Some(model_name.to_string());

                // Enhanced acceleration status reporting
                let acceleration_status = acceleration.status_label();

                log::info!("Successfully loaded model: {} with {} (Performance Tier: {:?}, Beam Size: {}, Threads: {:?})",
                          model_name, acceleration_status, hardware_profile.performance_tier,
                          adaptive_config.beam_size, adaptive_config.max_threads);
                Ok(())
            },
            ModelStatus::Missing => {
                Err(anyhow!("Model {} is not downloaded", model_name))
            },
            ModelStatus::Downloading { .. } => {
                Err(anyhow!("Model {} is currently downloading", model_name))
            },
            ModelStatus::Error(ref err) => {
                Err(anyhow!("Model {} has error: {}", model_name, err))
            },
            ModelStatus::Corrupted { .. } => {
                Err(anyhow!("Model {} is corrupted and cannot be loaded", model_name))
            }
        }
    }

    pub async fn unload_model(&self) -> bool  {
        let mut ctx_guard = self.current_context.write().await;
        let unloaded = ctx_guard.take().is_some();
        if unloaded {
            log::info!("📉Whisper model unloaded");
        }

        let mut model_name_guard = self.current_model.write().await;
        model_name_guard.take();

        unloaded
    }

    pub async fn get_current_model(&self) -> Option<String> {
        self.current_model.read().await.clone()
    }
    
    pub async fn is_model_loaded(&self) -> bool {
        self.current_context.read().await.is_some()
    }
    
    // Enhanced function to clean repetitive text patterns and meaningless outputs
    fn clean_repetitive_text(text: &str) -> String {
        if text.is_empty() {
            return String::new();
        }

        // Check for obviously meaningless patterns first
        if Self::is_meaningless_output(text) {
            log::debug!(
                "Filtered meaningless Whisper output text_length={}",
                text.chars().count()
            );
            return String::new();
        }

        let words: Vec<&str> = text.split_whitespace().collect();
        if words.len() < 3 {
            return text.to_string();
        }

        // Enhanced repetition detection with sliding window
        let cleaned_words = Self::remove_word_repetitions(&words);

        // Remove phrase repetitions with more sophisticated detection
        let cleaned_words = Self::remove_phrase_repetitions(&cleaned_words);

        // Check for overall repetition ratio
        let final_text = cleaned_words.join(" ");
        if Self::calculate_repetition_ratio(&final_text) > 0.7 {
            log::debug!(
                "Filtered repetitive Whisper output text_length={}",
                final_text.chars().count()
            );
            return String::new();
        }

        final_text
    }

    // Check for obviously meaningless patterns
    fn is_meaningless_output(text: &str) -> bool {
        let text_lower = text.to_lowercase();

        // Check for common meaningless patterns
        let meaningless_patterns = [
            "thank you for watching",
            "thanks for watching",
            "like and subscribe",
            "music playing",
            "applause",
            "laughter",
            "um um um",
            "uh uh uh",
            "ah ah ah",
        ];

        for pattern in &meaningless_patterns {
            if text_lower.contains(pattern) {
                return true;
            }
        }

        // Check if text is mostly the same character or very short repetitive patterns
        let unique_chars: HashSet<char> = text.chars().collect();
        if unique_chars.len() <= 3 && text.len() > 10 {
            return true;
        }

        false
    }

    // Enhanced word repetition removal
    fn remove_word_repetitions<'a>(words: &'a [&'a str]) -> Vec<&'a str> {
        let mut cleaned_words = Vec::new();
        let mut i = 0;

        while i < words.len() {
            let current_word = words[i];
            let mut repeat_count = 1;

            // Count consecutive repetitions of the same word
            while i + repeat_count < words.len() && words[i + repeat_count] == current_word {
                repeat_count += 1;
            }

            // Be more aggressive: if word is repeated 2+ times, only keep one instance
            if repeat_count >= 2 {
                cleaned_words.push(current_word);
                i += repeat_count;
            } else {
                cleaned_words.push(current_word);
                i += 1;
            }
        }

        cleaned_words
    }

    // Enhanced phrase repetition removal with variable length detection
    fn remove_phrase_repetitions<'a>(words: &'a [&'a str]) -> Vec<&'a str> {
        if words.len() < 4 {
            return words.to_vec();
        }

        let mut final_words = Vec::new();
        let mut i = 0;

        while i < words.len() {
            let mut phrase_found = false;

            // Check for 2-word to 5-word phrase repetitions
            for phrase_len in 2..=std::cmp::min(5, (words.len() - i) / 2) {
                if i + phrase_len * 2 <= words.len() {
                    let phrase1 = &words[i..i + phrase_len];
                    let phrase2 = &words[i + phrase_len..i + phrase_len * 2];

                    if phrase1 == phrase2 {
                        // Add the phrase once and skip the repetition
                        final_words.extend_from_slice(phrase1);
                        i += phrase_len * 2;
                        phrase_found = true;
                        break;
                    }
                }
            }

            if !phrase_found {
                final_words.push(words[i]);
                i += 1;
            }
        }

        final_words
    }

    // Calculate repetition ratio in text
    fn calculate_repetition_ratio(text: &str) -> f32 {
        let words: Vec<&str> = text.split_whitespace().collect();
        if words.len() < 4 {
            return 0.0;
        }

        let mut word_counts = HashMap::new();
        for word in &words {
            *word_counts.entry(word.to_lowercase()).or_insert(0) += 1;
        }

        let total_words = words.len() as f32;
        let repeated_words: usize = word_counts.values().map(|&count| if count > 1 { count - 1 } else { 0 }).sum();

        repeated_words as f32 / total_words
    }
    
    /// Transcribe audio with streaming support for partial results and adaptive quality
    pub async fn transcribe_audio_with_confidence(&self, audio_data: Vec<f32>, language: Option<String>) -> Result<(String, f32, bool)> {
        let ctx_lock = self.current_context.read().await;
        let ctx = ctx_lock.as_ref()
            .ok_or_else(|| anyhow!("No model loaded. Please load a model first."))?;

        // Get adaptive configuration based on hardware
        let hardware_profile = crate::audio::HardwareProfile::detect();
        let adaptive_config = hardware_profile.get_whisper_config();

        // ADAPTIVE parameters - optimized for current hardware
        let mut params = FullParams::new(SamplingStrategy::BeamSearch {
            beam_size: adaptive_config.beam_size as i32,
            patience: 1.0
        });

        // Configure with adaptive settings
        // If language is "auto" or None, use automatic language detection (pass None)
        // If language is "auto-translate", enable translation to English
        // Otherwise, use the specified language code
        let (language_code, should_translate) = match language.as_deref() {
            Some("auto") | None => (None, false),
            Some("auto-translate") => (None, true),
            Some(lang) => (Some(lang), false),
        };
        params.set_language(language_code);
        params.set_translate(should_translate);
        if let Some(prompt) = initial_prompt_for_language(language_code) {
            params.set_initial_prompt(prompt);
        }

        // CRITICAL: Disable timestamp tokens to prevent whisper.cpp chunking heuristics
        // The "single timestamp ending - skip entire chunk" optimization incorrectly discards
        // complete, valid transcriptions. Disabling timestamps forces whisper to return ALL text.
        params.set_no_timestamps(true);     // Prevent timestamp-based segment skipping
        params.set_token_timestamps(true);  // Keep for any timestamp-aware features

        // PERFORMANCE: Disable ALL whisper.cpp internal printing
        // This reduces C library log spam significantly
        params.set_print_special(false);      // Don't print special tokens
        params.set_print_progress(false);     // Don't print progress
        params.set_print_realtime(false);     // Don't print realtime info
        params.set_print_timestamps(false);   // Don't print timestamps

        // Additional suppression to reduce C library verbosity
        params.set_suppress_blank(true);
        params.set_suppress_non_speech_tokens(true);
        params.set_temperature(adaptive_config.temperature);
        params.set_max_initial_ts(1.0);
        params.set_entropy_thold(2.4);
        params.set_logprob_thold(-1.0);
        // BALANCED FIX: Lowered from 0.75 to 0.55 to allow quiet speech detection
        // Previous value was too aggressive and rejected valid quiet speech
        // 0.55 is balanced - prevents hallucinations while preserving quiet speech
        params.set_no_speech_thold(0.55);
        params.set_max_len(200);
        params.set_single_segment(false);

        // Set thread count based on hardware (if supported by whisper.cpp)
        if let Some(_max_threads) = adaptive_config.max_threads {
            // Note: whisper.cpp may or may not expose thread control through params
            // Removed debug log to reduce I/O overhead in transcription hot path
        }

        let duration_seconds = audio_data.len() as f64 / 16000.0;
        let is_partial = duration_seconds < 15.0; // Consider chunks under 15s as partial

        // PERFORMANCE: Suppress verbose C library logs during transcription
        // This hides whisper_full_with_state debug logs and beam search details
        let (num_segments, state) = {
            // let _suppressor = crate::whisper_engine::StderrSuppressor::new();

            let mut state = ctx.create_state()?;
            state.full(params, &audio_data)?;
            let num_segments = state.full_n_segments();

            (num_segments, state)
            // Suppressor dropped here, stderr restored
        };
        let mut result = String::new();
        let mut total_confidence = 0.0;
        let mut segment_count = 0;

        let num_segments = num_segments?;
        for i in 0..num_segments {
            let segment_text = match state.full_get_segment_text_lossy(i) {
                Ok(text) => text,
                Err(_) => continue,
            };

            // Calculate confidence based on segment length and duration (simplified approach)
            let segment_length = segment_text.len() as f32;
            let segment_confidence = if segment_length > 0.0 {
                (segment_length / 100.0).min(0.9) + 0.1 // 0.1 to 1.0 confidence based on text length
            } else {
                0.1
            };
            total_confidence += segment_confidence;
            segment_count += 1;

            let cleaned_text = segment_text.trim();
            if !cleaned_text.is_empty() {
                if !result.is_empty() {
                    result.push(' ');
                }
                result.push_str(cleaned_text);
            }
        }

        let final_result = result.trim().to_string();
        let cleaned_result = Self::clean_repetitive_text(&final_result);

        let avg_confidence = if segment_count > 0 {
            total_confidence / segment_count as f32
        } else {
            0.0
        };

        Ok((cleaned_result, avg_confidence, is_partial))
    }

    pub async fn transcribe_audio(
        &self,
        audio_data: Vec<f32>,
        language: Option<String>,
    ) -> Result<String> {
        let ctx_lock = self.current_context.read().await;
        let ctx = ctx_lock
            .as_ref()
            .ok_or_else(|| anyhow!("No model loaded. Please load a model first."))?;
        let hardware_profile = crate::audio::HardwareProfile::detect();
        let adaptive_config = hardware_profile.get_whisper_config();
        let mut params = FullParams::new(SamplingStrategy::BeamSearch {
            beam_size: adaptive_config.beam_size as i32,
            patience: 1.0,
        });

        let (language_code, should_translate) = match language.as_deref() {
            Some("auto") | None => (None, false),
            Some("auto-translate") => (None, true),
            Some(lang) => (Some(lang), false),
        };
        params.set_language(language_code);
        params.set_translate(should_translate);
        if let Some(prompt) = initial_prompt_for_language(language_code) {
            params.set_initial_prompt(prompt);
        }
        params.set_no_timestamps(true);
        params.set_token_timestamps(true);
        params.set_print_special(false);
        params.set_print_progress(false);
        params.set_print_realtime(false);
        params.set_print_timestamps(false);
        params.set_suppress_blank(true);
        params.set_suppress_non_speech_tokens(true);
        params.set_temperature(0.3);
        params.set_max_initial_ts(1.0);
        params.set_entropy_thold(2.4);
        params.set_logprob_thold(-1.0);
        params.set_no_speech_thold(0.55);
        params.set_max_len(200);
        params.set_single_segment(false);

        let mut state = ctx.create_state()?;
        state.full(params, &audio_data)?;
        let num_segments = state.full_n_segments()?;
        let mut result = String::new();

        for i in 0..num_segments {
            let segment_text = match state.full_get_segment_text_lossy(i) {
                Ok(text) => text,
                Err(_) => continue,
            };
            let cleaned_text = segment_text.trim();
            if !cleaned_text.is_empty() {
                if !result.is_empty() {
                    result.push(' ');
                }
                result.push_str(cleaned_text);
            }
        }

        Ok(Self::clean_repetitive_text(result.trim()))
    }
    
    pub async fn get_models_directory(&self) -> PathBuf {
        self.models_dir.clone()
    }

    /// Validate if a model file is a valid GGML file by checking its header
    async fn validate_model_file(&self, model_path: &PathBuf) -> Result<()> {
        use tokio::io::AsyncReadExt;

        let mut file = fs::File::open(model_path).await
            .map_err(|e| anyhow!("Failed to open model file: {}", e))?;

        // Read the first 8 bytes to check for GGML magic number
        let mut buffer = [0u8; 8];
        file.read_exact(&mut buffer).await
            .map_err(|e| anyhow!("Failed to read model file header: {}", e))?;

        // Check for GGML magic number (various versions and endianness)
        if buffer.starts_with(b"ggml") || buffer.starts_with(b"GGUF") || buffer.starts_with(b"ggmf") ||
           buffer.starts_with(b"lmgg") || buffer.starts_with(b"FUGU") || buffer.starts_with(b"fmgg") {
            Ok(())
        } else {
            Err(anyhow!("Invalid model file: missing GGML/GGUF magic number. Found: {:?}",
                       String::from_utf8_lossy(&buffer[..4])))
        }
    }

    pub async fn delete_model(&self, model_name: &str) -> Result<String> {
        log::info!("Attempting to delete model: {}", model_name);

        // Get model info to find the file path
        let model_info = {
            let models = self.available_models.read().await;
            models.get(model_name).cloned()
        };

        let model_info = model_info.ok_or_else(|| anyhow!("Model '{}' not found", model_name))?;

        // Check if model is corrupted before allowing deletion
        log::info!("Model '{}' has status: {:?}", model_name, model_info.status);
        match &model_info.status {
            ModelStatus::Corrupted { file_size, expected_min_size } => {
                log::info!("Deleting corrupted model '{}' (file size: {} bytes, expected min: {} bytes)",
                          model_name, file_size, expected_min_size);

                // Delete the file (and any leftover partial file)
                if model_info.path.exists() {
                    fs::remove_file(&model_info.path).await
                        .map_err(|e| anyhow!("Failed to delete file '{}': {}", model_info.path.display(), e))?;
                    log::info!("Successfully deleted corrupted file: {}", model_info.path.display());
                } else {
                    log::warn!("File '{}' does not exist, nothing to delete", model_info.path.display());
                }
                let part_path = partial_download_path(&model_info.path);
                if part_path.exists() {
                    let _ = fs::remove_file(&part_path).await;
                }

                // Update model status to Missing
                {
                    let mut models = self.available_models.write().await;
                    if let Some(model) = models.get_mut(model_name) {
                        model.status = ModelStatus::Missing;
                    }
                }

                Ok(format!("Successfully deleted corrupted model '{}'", model_name))
            }
            ModelStatus::Available => {
                // Allow deletion of available models for testing/cleanup
                log::info!("Deleting available model '{}' (for cleanup)", model_name);

                if model_info.path.exists() {
                    fs::remove_file(&model_info.path).await
                        .map_err(|e| anyhow!("Failed to delete file '{}': {}", model_info.path.display(), e))?;
                    log::info!("Successfully deleted available model file: {}", model_info.path.display());
                } else {
                    log::warn!("File '{}' does not exist, nothing to delete", model_info.path.display());
                }
                let part_path = partial_download_path(&model_info.path);
                if part_path.exists() {
                    let _ = fs::remove_file(&part_path).await;
                }

                // Update model status to Missing
                {
                    let mut models = self.available_models.write().await;
                    if let Some(model) = models.get_mut(model_name) {
                        model.status = ModelStatus::Missing;
                    }
                }

                Ok(format!("Successfully deleted model '{}'", model_name))
            }
            _ => {
                Err(anyhow!("只能删除已损坏或可用的模型。模型「{}」当前状态：{:?}", model_name, model_info.status))
            }
        }
    }
    
    async fn reserve_active_download(&self, model_name: &str) -> Result<Arc<ActiveDownload>> {
        let mut active_downloads = self.active_downloads.lock().await;
        if active_downloads.contains_key(model_name) {
            return Err(anyhow!("{}", crate::error_codes::download_already_in_progress(&model_name)));
        }

        let (completion, _) = watch::channel(false);
        let active_download = Arc::new(ActiveDownload {
            cancellation: CancellationToken::new(),
            completion,
        });

        active_downloads.insert(model_name.to_string(), Arc::clone(&active_download));
        Ok(active_download)
    }

    async fn finish_download(
        &self,
        model_name: &str,
        active_download: &Arc<ActiveDownload>,
        file_path: &PathBuf,
        mut result: Result<()>,
    ) -> Result<()> {
        let active_owner_matches = {
            let active_downloads = self.active_downloads.lock().await;
            matches!(
                active_downloads.get(model_name),
                Some(current) if Arc::ptr_eq(current, active_download)
            )
        };
        if !active_owner_matches {
            log::warn!("Download owner for {} was no longer active during finalization", model_name);
            active_download.completion.send_replace(true);
            return result;
        }

        if result.is_ok() && !active_download.cancellation.is_cancelled() {
            result = self.validate_model_file(file_path).await;

            if result.is_ok() {
                let expected_min_size = WHISPER_MODEL_CATALOG
                    .iter()
                    .find(|model| model.0 == model_name)
                    .map(|model| ((model.2 as f64 * 0.9) as u64) * 1024 * 1024);

                result = match expected_min_size {
                    Some(expected_min_size) => match fs::metadata(file_path).await {
                        Ok(metadata) if metadata.len() >= expected_min_size => Ok(()),
                        Ok(metadata) => Err(anyhow!(
                            "下载的模型文件过小：{} 字节（至少需要 {} 字节）",
                            metadata.len(),
                            expected_min_size
                        )),
                        Err(e) => Err(anyhow!(
                            "读取模型文件信息失败：{}",
                            e
                        )),
                    },
                    None => Err(anyhow!(
                        "不支持的模型，无法校验下载：{}",
                        model_name
                    )),
                };
            }
        }

        let part_path = partial_download_path(file_path);

        if result.is_err() && !active_download.cancellation.is_cancelled() {
            if file_path.exists() {
                if let Err(e) = fs::remove_file(file_path).await {
                    log::warn!("Failed to clean up failed download file: {}", e);
                } else {
                    log::info!("Cleaned up failed download file: {}", file_path.display());
                }
            }
            if part_path.exists() {
                match fs::metadata(&part_path).await {
                    Ok(metadata) if metadata.len() > 0 => {
                        log::info!(
                            "Preserving partial download ({} bytes) for resume: {}",
                            metadata.len(),
                            part_path.display()
                        );
                    }
                    _ => {
                        let _ = fs::remove_file(&part_path).await;
                    }
                }
            }
        }

        let (released_active_owner, cancellation_won) = {
            let mut active_downloads = self.active_downloads.lock().await;
            match active_downloads.get(model_name) {
                Some(current) if Arc::ptr_eq(current, active_download) => {
                    if active_download.cancellation.is_cancelled() {
                        (false, true)
                    } else {
                        active_downloads.remove(model_name);
                        (true, false)
                    }
                }
                _ => {
                    log::warn!("Download owner for {} was no longer active during finalization", model_name);
                    (false, active_download.cancellation.is_cancelled())
                }
            }
        };

        if cancellation_won {
            result = Err(DownloadCancelled.into());
            for path in [&part_path, file_path] {
                if path.exists() {
                    if let Err(e) = fs::remove_file(path).await {
                        log::warn!("Failed to clean up cancelled download file {}: {}", path.display(), e);
                    } else {
                        log::info!("Cleaned up cancelled download file: {}", path.display());
                    }
                }
            }

            let removed = {
                let mut active_downloads = self.active_downloads.lock().await;
                #[cfg(test)]
                if let Some(hook) = self.test_hook() {
                    hook.cancellation_first_lock_acquired.notify_one();
                    hook.continue_cancellation.notified().await;
                }

                let mut models = self.available_models.write().await;
                match active_downloads.get(model_name) {
                    Some(current) if Arc::ptr_eq(current, active_download) => {
                        if let Some(model_info) = models.get_mut(model_name) {
                            model_info.status = ModelStatus::Missing;
                        }
                        active_downloads.remove(model_name);
                        true
                    }
                    _ => false,
                }
            };
            if !removed {
                log::warn!("Download owner for {} was no longer active during cancellation cleanup", model_name);
            }
        } else if released_active_owner {
            let mut models = self.available_models.write().await;
            if let Some(model_info) = models.get_mut(model_name) {
                if result.is_ok() {
                    model_info.status = ModelStatus::Available;
                    model_info.path = file_path.clone();
                } else {
                    model_info.status = ModelStatus::Missing;
                }
            }
        }

        active_download.completion.send_replace(true);
        result
    }

    pub async fn download_model(&self, model_name: &str, progress_callback: Option<Box<dyn Fn(u8) + Send>>) -> Result<()> {
        log::info!("Starting download for model: {}", model_name);

        let filename = match model_name {
            "tiny" => "ggml-tiny.bin",
            "base" => "ggml-base.bin",
            "small" => "ggml-small.bin",
            "medium" => "ggml-medium.bin",
            "large-v3-turbo" => "ggml-large-v3-turbo.bin",
            "large-v3" => "ggml-large-v3.bin",
            "tiny-q5_1" => "ggml-tiny-q5_1.bin",
            "base-q5_1" => "ggml-base-q5_1.bin",
            "small-q5_1" => "ggml-small-q5_1.bin",
            "medium-q5_0" => "ggml-medium-q5_0.bin",
            "large-v3-turbo-q5_0" => "ggml-large-v3-turbo-q5_0.bin",
            "large-v3-q5_0" => "ggml-large-v3-q5_0.bin",
            _ => return Err(anyhow!("不支持的模型：{}", model_name)),
        };

        let model_url = format!("{}/ggerganov/whisper.cpp/resolve/main/{}", huggingface_endpoint(), filename);
        self.download_model_from_url(model_name, &model_url, progress_callback).await
    }

    async fn download_model_from_url(
        &self,
        model_name: &str,
        model_url: &str,
        progress_callback: Option<Box<dyn Fn(u8) + Send>>,
    ) -> Result<()> {
        self.download_model_from_url_with_policy(
            model_name,
            model_url,
            progress_callback,
            DownloadRetryPolicy::default_policy(),
        )
        .await
    }

    async fn download_model_from_url_with_policy(
        &self,
        model_name: &str,
        model_url: &str,
        progress_callback: Option<Box<dyn Fn(u8) + Send>>,
        policy: DownloadRetryPolicy,
    ) -> Result<()> {
        let active_download = self.reserve_active_download(model_name).await?;
        let file_path = self.models_dir.join(format!("ggml-{}.bin", model_name));

        let result = self
            .download_model_with_owner(
                model_name,
                model_url,
                &file_path,
                &active_download,
                progress_callback,
                policy,
            )
            .await;

        self.finish_download(model_name, &active_download, &file_path, result)
            .await
    }

    async fn set_downloading_progress(&self, model_name: &str, progress: u8) {
        let mut models = self.available_models.write().await;
        if let Some(model_info) = models.get_mut(model_name) {
            model_info.status = ModelStatus::Downloading { progress };
        }
    }

    async fn download_model_with_owner(
        &self,
        model_name: &str,
        model_url: &str,
        file_path: &PathBuf,
        active_download: &ActiveDownload,
        progress_callback: Option<Box<dyn Fn(u8) + Send>>,
        policy: DownloadRetryPolicy,
    ) -> Result<()> {
        if active_download.cancellation.is_cancelled() {
            return Err(DownloadCancelled.into());
        }

        if !self.models_dir.exists() {
            fs::create_dir_all(&self.models_dir)
                .await
                .map_err(|e| anyhow!("创建模型目录失败：{}", e))?;
        }

        let part_path = partial_download_path(file_path);

        let client = Client::builder()
            .user_agent(concat!("Meetily/", env!("CARGO_PKG_VERSION")))
            .tcp_nodelay(true)
            .tcp_keepalive(Some(DOWNLOAD_TCP_KEEPALIVE))
            .pool_max_idle_per_host(1)
            .connect_timeout(DOWNLOAD_CONNECT_TIMEOUT)
            .build()
            .map_err(|e| anyhow!("创建下载客户端失败：{}", e))?;

        self.set_downloading_progress(model_name, 0).await;
        if let Some(ref callback) = progress_callback {
            callback(0);
        }

        use futures_util::StreamExt;

        let mut known_total_size: Option<u64> = None;
        let mut last_progress_report = 0u8;
        let mut last_report_time = std::time::Instant::now();
        let mut total_attempts = 0usize;
        let mut consecutive_failures = 0usize;
        let mut saw_stream_error = false;
        let mut last_error: Option<anyhow::Error> = None;

        loop {
            if active_download.cancellation.is_cancelled() {
                return Err(DownloadCancelled.into());
            }

            if total_attempts >= policy.max_total_attempts
                || consecutive_failures >= policy.max_consecutive_failures
            {
                let base_error = last_error.unwrap_or_else(|| anyhow!("网络中断"));
                if saw_stream_error && !base_error.to_string().contains("读取下载数据失败") {
                    return Err(anyhow!(
                        "读取下载数据失败（已自动重试 {} 次仍未恢复）：{}",
                        total_attempts,
                        base_error
                    ));
                }
                return Err(base_error);
            }

            if total_attempts > 0 {
                let delay = policy.delay_for_failure(consecutive_failures.max(1));
                log::warn!(
                    "Retrying download for {} (attempt {}/{}, consecutive failures: {}) in {:?}...",
                    model_name,
                    total_attempts + 1,
                    policy.max_total_attempts,
                    consecutive_failures,
                    delay
                );
                tokio::select! {
                    biased;
                    _ = active_download.cancellation.cancelled() => return Err(DownloadCancelled.into()),
                    _ = tokio::time::sleep(delay) => {}
                }
            }

            total_attempts += 1;

            let existing_size = match fs::metadata(&part_path).await {
                Ok(metadata) => metadata.len(),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => 0,
                Err(e) => return Err(anyhow!("读取临时下载文件失败：{}", e)),
            };

            let mut request = client.get(model_url);
            if existing_size > 0 {
                log::info!(
                    "Resuming Whisper model '{}' from byte {} ({:.1} MB)",
                    model_name,
                    existing_size,
                    existing_size as f64 / (1024.0 * 1024.0)
                );
                request = request.header(reqwest::header::RANGE, format!("bytes={}-", existing_size));
            }

            let response = tokio::select! {
                biased;
                _ = active_download.cancellation.cancelled() => return Err(DownloadCancelled.into()),
                response = tokio::time::timeout(policy.request_timeout, request.send()) => {
                    match response {
                        Ok(Ok(resp)) => resp,
                        Ok(Err(e)) => {
                            consecutive_failures += 1;
                            log::warn!("Download request failed for {} (attempt {}): {}", model_name, total_attempts, e);
                            last_error = Some(anyhow!("启动下载失败：{}", e));
                            continue;
                        }
                        Err(_) => {
                            consecutive_failures += 1;
                            log::warn!("Download request timed out for {} (attempt {})", model_name, total_attempts);
                            last_error = Some(anyhow!("连接模型服务器超时"));
                            continue;
                        }
                    }
                }
            };

            let status = response.status();
            let (mut downloaded, total_size, append_mode) = if existing_size > 0
                && status == reqwest::StatusCode::PARTIAL_CONTENT
            {
                let parsed = response
                    .headers()
                    .get(reqwest::header::CONTENT_RANGE)
                    .and_then(parse_content_range);

                match parsed {
                    Some(ParsedContentRange::Range { start, end, total }) if start == existing_size => {
                        let range_len = end.saturating_sub(start).saturating_add(1);
                        let resolved_total = total
                            .or_else(|| {
                                response
                                    .content_length()
                                    .and_then(|cl| existing_size.checked_add(cl))
                            })
                            .or_else(|| existing_size.checked_add(range_len))
                            .unwrap_or(0);

                        if let Some(expected_total) = known_total_size {
                            if resolved_total > 0 && resolved_total != expected_total {
                                log::warn!(
                                    "Remote file size changed for {} ({} -> {}), restarting download",
                                    model_name,
                                    expected_total,
                                    resolved_total
                                );
                                let _ = fs::remove_file(&part_path).await;
                                known_total_size = None;
                                consecutive_failures += 1;
                                last_error = Some(anyhow!("远程模型文件大小发生变化，正在重新下载"));
                                continue;
                            }
                        }

                        if resolved_total > 0 {
                            known_total_size = Some(resolved_total);
                        }
                        (existing_size, resolved_total, true)
                    }
                    _ => {
                        log::warn!(
                            "Invalid or mismatched Content-Range while resuming {}, restarting from byte 0",
                            model_name
                        );
                        let _ = fs::remove_file(&part_path).await;
                        known_total_size = None;
                        consecutive_failures += 1;
                        last_error = Some(anyhow!("服务器断点续传响应异常，正在重新下载"));
                        continue;
                    }
                }
            } else if existing_size > 0 && status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
                let satisfied_locally = response
                    .headers()
                    .get(reqwest::header::CONTENT_RANGE)
                    .and_then(parse_content_range)
                    .map(|range| matches!(range, ParsedContentRange::Unsatisfied { total } if total == existing_size))
                    .unwrap_or(false);

                if satisfied_locally {
                    log::info!(
                        "Partial file for {} already matches full remote length ({} bytes)",
                        model_name,
                        existing_size
                    );
                    break;
                }

                log::warn!(
                    "416 Range Not Satisfiable for {} at offset {}, restarting from byte 0",
                    model_name,
                    existing_size
                );
                let _ = fs::remove_file(&part_path).await;
                known_total_size = None;
                consecutive_failures += 1;
                last_error = Some(anyhow!("断点续传偏移无效，正在重新下载"));
                continue;
            } else if status == reqwest::StatusCode::OK {
                if existing_size > 0 {
                    log::warn!(
                        "Server returned 200 OK instead of 206 Partial Content for {}, starting fresh",
                        model_name
                    );
                }
                let content_len = response.content_length().unwrap_or(0);
                if content_len > 0 {
                    known_total_size = Some(content_len);
                }
                (0u64, content_len, false)
            } else if is_retryable_http_status(status) {
                consecutive_failures += 1;
                log::warn!(
                    "Retryable HTTP status {} while downloading {} (attempt {})",
                    status,
                    model_name,
                    total_attempts
                );
                last_error = Some(anyhow!("下载失败，HTTP 状态：{}", status));
                continue;
            } else {
                let _ = fs::remove_file(&part_path).await;
                return Err(anyhow!("下载失败，HTTP 状态：{}", status));
            };

            let file = if append_mode {
                fs::OpenOptions::new()
                    .write(true)
                    .append(true)
                    .open(&part_path)
                    .await
                    .map_err(|e| anyhow!("打开续传文件失败：{}", e))?
            } else {
                fs::OpenOptions::new()
                    .create(true)
                    .write(true)
                    .truncate(true)
                    .open(&part_path)
                    .await
                    .map_err(|e| anyhow!("创建文件失败：{}", e))?
            };
            let mut writer = BufWriter::with_capacity(DOWNLOAD_BUFFER_SIZE, file);

            if total_size > 0 && downloaded > 0 {
                let resumed_progress = ((downloaded as f64 / total_size as f64) * 100.0).min(99.0) as u8;
                if resumed_progress > last_progress_report {
                    self.set_downloading_progress(model_name, resumed_progress).await;
                    if let Some(ref callback) = progress_callback {
                        callback(resumed_progress);
                    }
                    last_progress_report = resumed_progress;
                    last_report_time = std::time::Instant::now();
                }
            }

            let mut stream = response.bytes_stream();
            let mut bytes_this_attempt = 0u64;
            let mut attempt_error: Option<anyhow::Error> = None;

            loop {
                let next_chunk = tokio::select! {
                    biased;
                    _ = active_download.cancellation.cancelled() => {
                        let _ = writer.flush().await;
                        drop(writer);
                        return Err(DownloadCancelled.into());
                    }
                    chunk_result = tokio::time::timeout(policy.chunk_timeout, stream.next()) => chunk_result,
                };

                let chunk_result = match next_chunk {
                    Ok(Some(res)) => res,
                    Ok(None) => break,
                    Err(_) => {
                        saw_stream_error = true;
                        attempt_error = Some(anyhow!(
                            "读取下载数据失败：{} 秒内未收到数据（连接卡顿）",
                            policy.chunk_timeout.as_secs()
                        ));
                        break;
                    }
                };

                if active_download.cancellation.is_cancelled() {
                    let _ = writer.flush().await;
                    drop(writer);
                    return Err(DownloadCancelled.into());
                }

                let chunk = match chunk_result {
                    Ok(chunk) => chunk,
                    Err(e) => {
                        saw_stream_error = true;
                        attempt_error = Some(anyhow!("读取下载数据失败：{}", e));
                        break;
                    }
                };

                writer
                    .write_all(&chunk)
                    .await
                    .map_err(|e| anyhow!("写入文件失败：{}", e))?;

                let chunk_len = chunk.len() as u64;
                downloaded += chunk_len;
                bytes_this_attempt += chunk_len;

                let progress = if total_size > 0 {
                    ((downloaded as f64 / total_size as f64) * 100.0).min(100.0) as u8
                } else {
                    0
                };

                let time_since_last_report = last_report_time.elapsed().as_secs();
                if progress >= last_progress_report + 1 || progress == 100 || time_since_last_report >= 2 {
                    self.set_downloading_progress(model_name, progress).await;
                    if let Some(ref callback) = progress_callback {
                        callback(progress);
                    }
                    last_progress_report = progress;
                    last_report_time = std::time::Instant::now();
                }
            }

            writer
                .flush()
                .await
                .map_err(|e| anyhow!("刷新下载文件失败：{}", e))?;
            drop(writer);

            if active_download.cancellation.is_cancelled() {
                return Err(DownloadCancelled.into());
            }

            if let Some(err) = attempt_error {
                log::warn!(
                    "Whisper download interrupted for {} at {} / {} bytes (+{} bytes this attempt): {}",
                    model_name,
                    downloaded,
                    total_size,
                    bytes_this_attempt,
                    err
                );
                if bytes_this_attempt >= DOWNLOAD_PROGRESS_RESET_THRESHOLD_BYTES {
                    consecutive_failures = 0;
                } else {
                    consecutive_failures += 1;
                }
                last_error = Some(err);
                continue;
            }

            if total_size > 0 && downloaded < total_size {
                saw_stream_error = true;
                let err = anyhow!(
                    "读取下载数据失败：连接提前断开（已下载 {} / {} 字节）",
                    downloaded,
                    total_size
                );
                log::warn!(
                    "Premature EOF for {} (+{} bytes this attempt): {}",
                    model_name,
                    bytes_this_attempt,
                    err
                );
                if bytes_this_attempt >= DOWNLOAD_PROGRESS_RESET_THRESHOLD_BYTES {
                    consecutive_failures = 0;
                } else {
                    consecutive_failures += 1;
                }
                last_error = Some(err);
                continue;
            }

            if total_size > 0 && downloaded > total_size {
                let _ = fs::remove_file(&part_path).await;
                return Err(anyhow!(
                    "下载数据大小异常：收到 {} 字节，预期 {} 字节",
                    downloaded,
                    total_size
                ));
            }

            break;
        }

        if active_download.cancellation.is_cancelled() {
            return Err(DownloadCancelled.into());
        }

        if file_path.exists() {
            let _ = fs::remove_file(file_path).await;
        }
        fs::rename(&part_path, file_path)
            .await
            .map_err(|e| anyhow!("保存模型文件失败：{}", e))?;

        self.set_downloading_progress(model_name, 100).await;
        if let Some(ref callback) = progress_callback {
            callback(100);
        }

        if active_download.cancellation.is_cancelled() {
            return Err(DownloadCancelled.into());
        }

        Ok(())
    }

    pub async fn cancel_download(&self, model_name: &str) -> Result<CancelDownloadOutcome> {
        self.cancel_download_with_timeout(model_name, CANCEL_DOWNLOAD_CLEANUP_TIMEOUT)
            .await
    }

    async fn cancel_download_with_timeout(
        &self,
        model_name: &str,
        cleanup_timeout: Duration,
    ) -> Result<CancelDownloadOutcome> {
        log::info!("Cancelling download for model: {}", model_name);

        let Some(active_download) = self.active_downloads.lock().await.get(model_name).cloned() else {
            return Ok(CancelDownloadOutcome::Cancelled);
        };

        active_download.cancellation.cancel();

        let mut completion = active_download.completion.subscribe();
        if !*completion.borrow() {
            match tokio::time::timeout(cleanup_timeout, completion.changed()).await {
                Ok(Ok(())) => {}
                Ok(Err(_)) => {
                    return Err(anyhow!("Download worker ended before completing cancellation cleanup"));
                }
                Err(_) => {
                    return Ok(CancelDownloadOutcome::Pending);
                }
            }
        }

        Ok(CancelDownloadOutcome::Cancelled)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio::sync::oneshot;
    use tokio::time::{timeout, Duration};

    fn tiny_model(models: &[ModelInfo]) -> &ModelInfo {
        models
            .iter()
            .find(|model| model.name == "tiny")
            .expect("tiny should be present in the Whisper model catalog")
    }

    #[tokio::test]
    async fn discover_models_keeps_active_downloads_downloading_before_a_file_exists() {
        let dir = tempfile::tempdir().unwrap();
        let engine = WhisperEngine::new_with_models_dir(Some(dir.path().to_path_buf())).unwrap();

        let _active_download = engine.reserve_active_download("tiny").await.unwrap();
        engine.available_models.write().await.insert(
            "tiny".to_string(),
            ModelInfo {
                name: "tiny".to_string(),
                path: dir.path().join("ggml-tiny.bin"),
                size_mb: 75,
                accuracy: "Basic".to_string(),
                speed: "Fast".to_string(),
                status: ModelStatus::Downloading { progress: 42 },
                description: "test model".to_string(),
            },
        );

        let absent = engine.discover_models().await.unwrap();
        assert!(matches!(
            tiny_model(&absent).status,
            ModelStatus::Downloading { progress: 42 }
        ));

        std::fs::write(dir.path().join("ggml-tiny.bin"), b"").unwrap();
        let zero_byte = engine.discover_models().await.unwrap();
        assert!(matches!(
            tiny_model(&zero_byte).status,
            ModelStatus::Downloading { progress: 42 }
        ));

        std::fs::write(dir.path().join("ggml-tiny.bin"), [0_u8; 32]).unwrap();
        let partial = engine.discover_models().await.unwrap();
        assert!(matches!(
            tiny_model(&partial).status,
            ModelStatus::Downloading { progress: 42 }
        ));
    }

    #[tokio::test]
    async fn discover_models_uses_disk_state_after_a_download_is_no_longer_active() {
        let dir = tempfile::tempdir().unwrap();
        let engine = WhisperEngine::new_with_models_dir(Some(dir.path().to_path_buf())).unwrap();

        let model_path = dir.path().join("ggml-tiny.bin");
        std::fs::write(&model_path, b"").unwrap();
        let missing_models = engine.discover_models().await.unwrap();
        assert!(matches!(tiny_model(&missing_models).status, ModelStatus::Missing));

        std::fs::write(&model_path, vec![0_u8; 2 * 1024 * 1024]).unwrap();
        let corrupted_models = engine.discover_models().await.unwrap();

        assert!(matches!(
            tiny_model(&corrupted_models).status,
            ModelStatus::Corrupted { .. }
        ));
    }

    #[tokio::test]
    async fn finish_download_publishes_available_after_releasing_active_owner() {
        let dir = tempfile::tempdir().unwrap();
        let engine = WhisperEngine::new_with_models_dir(Some(dir.path().to_path_buf())).unwrap();
        let model_path = dir.path().join("ggml-tiny.bin");

        std::fs::write(&model_path, b"ggml\0\0\0\0").unwrap();
        std::fs::OpenOptions::new()
            .write(true)
            .open(&model_path)
            .unwrap()
            .set_len(68 * 1024 * 1024)
            .unwrap();

        engine.discover_models().await.unwrap();
        let active_download = engine.reserve_active_download("tiny").await.unwrap();
        let active_models = engine.discover_models().await.unwrap();
        assert!(matches!(
            tiny_model(&active_models).status,
            ModelStatus::Downloading { progress: 0 }
        ));

        engine
            .finish_download("tiny", &active_download, &model_path, Ok(()))
            .await
            .unwrap();

        assert!(!engine.active_downloads.lock().await.contains_key("tiny"));
        assert!(matches!(
            engine
                .available_models
                .read()
                .await
                .get("tiny")
                .expect("tiny should remain cached")
                .status,
            ModelStatus::Available
        ));

        let rediscovered_models = engine.discover_models().await.unwrap();
        assert!(matches!(
            tiny_model(&rediscovered_models).status,
            ModelStatus::Available
        ));
    }

    #[tokio::test]
    async fn finish_download_rejects_invalid_header_and_cleans_file() {
        let dir = tempfile::tempdir().unwrap();
        let engine = WhisperEngine::new_with_models_dir(Some(dir.path().to_path_buf())).unwrap();
        let model_path = dir.path().join("ggml-tiny.bin");
        std::fs::write(&model_path, b"not-a-model").unwrap();

        engine.discover_models().await.unwrap();
        let active_download = engine.reserve_active_download("tiny").await.unwrap();
        let error = engine
            .finish_download("tiny", &active_download, &model_path, Ok(()))
            .await
            .unwrap_err();

        assert!(error
            .to_string()
            .contains("Invalid model file: missing GGML/GGUF magic number"));
        assert!(!engine.active_downloads.lock().await.contains_key("tiny"));
        assert!(!model_path.exists());
        assert!(matches!(
            engine
                .available_models
                .read()
                .await
                .get("tiny")
                .expect("tiny should remain cached")
                .status,
            ModelStatus::Missing
        ));
    }

    #[tokio::test]
    async fn unsupported_download_does_not_leave_an_active_transfer() {
        let dir = tempfile::tempdir().unwrap();
        let engine = WhisperEngine::new_with_models_dir(Some(dir.path().to_path_buf())).unwrap();

        assert!(engine.download_model("not-a-model", None).await.is_err());
        assert!(!engine.active_downloads.lock().await.contains_key("not-a-model"));
    }

    #[tokio::test]
    async fn duplicate_download_reservation_is_rejected_while_the_first_owner_is_active() {
        let dir = tempfile::tempdir().unwrap();
        let engine = WhisperEngine::new_with_models_dir(Some(dir.path().to_path_buf())).unwrap();

        let _first_owner = engine.reserve_active_download("tiny").await.unwrap();
        assert!(engine.reserve_active_download("tiny").await.is_err());
    }

    #[tokio::test]
    async fn cancelled_finalization_holds_active_ownership_before_discovery() {
        let dir = tempfile::tempdir().unwrap();
        let engine = Arc::new(WhisperEngine::new_with_models_dir(Some(dir.path().to_path_buf())).unwrap());
        engine.discover_models().await.unwrap();

        let active_download = engine.reserve_active_download("tiny").await.unwrap();
        active_download.cancellation.cancel();

        let hook = Arc::new(DownloadStateTestHook {
            cancellation_first_lock_acquired: tokio::sync::Notify::new(),
            continue_cancellation: tokio::sync::Notify::new(),
            discovery_active_lock_acquired: tokio::sync::Notify::new(),
            continue_discovery: tokio::sync::Notify::new(),
        });
        *engine.download_state_test_hook.lock().unwrap() = Some(Arc::clone(&hook));

        let finalization_engine = Arc::clone(&engine);
        let finalization_owner = Arc::clone(&active_download);
        let model_path = dir.path().join("ggml-tiny.bin");
        let finalization = tokio::spawn(async move {
            finalization_engine
                .finish_download(
                    "tiny",
                    &finalization_owner,
                    &model_path,
                    Err(DownloadCancelled.into()),
                )
                .await
        });

        timeout(
            Duration::from_secs(1),
            hook.cancellation_first_lock_acquired.notified(),
        )
        .await
        .expect("cancellation finalization should reach its first lock");

        let discovery_engine = Arc::clone(&engine);
        let discovery = tokio::spawn(async move { discovery_engine.discover_models().await });

        assert!(
            timeout(
                Duration::from_millis(100),
                hook.discovery_active_lock_acquired.notified(),
            )
            .await
            .is_err(),
            "discovery must wait for cancellation to release active ownership"
        );

        hook.continue_cancellation.notify_one();
        let finalization_result = timeout(Duration::from_secs(1), finalization)
            .await
            .expect("cancelled finalization should complete")
            .unwrap()
            .unwrap_err();
        assert!(is_download_cancelled(&finalization_result));

        timeout(
            Duration::from_secs(1),
            hook.discovery_active_lock_acquired.notified(),
        )
        .await
        .expect("discovery should acquire active ownership after cancellation finalizes");
        hook.continue_discovery.notify_one();

        let models = timeout(Duration::from_secs(1), discovery)
            .await
            .expect("discovery should complete")
            .unwrap()
            .unwrap();
        assert!(matches!(tiny_model(&models).status, ModelStatus::Missing));
        assert!(!engine.active_downloads.lock().await.contains_key("tiny"));
    }

    #[tokio::test]
    async fn cancelling_an_unresponsive_download_keeps_ownership_reserved() {
        let dir = tempfile::tempdir().unwrap();
        let engine = WhisperEngine::new_with_models_dir(Some(dir.path().to_path_buf())).unwrap();
        let active_download = engine.reserve_active_download("tiny").await.unwrap();

        let outcome = engine
            .cancel_download_with_timeout("tiny", Duration::from_millis(1))
            .await
            .expect("an unresponsive download should report cancellation pending");

        assert_eq!(outcome, CancelDownloadOutcome::Pending);
        assert!(active_download.cancellation.is_cancelled());
        assert!(matches!(
            engine.active_downloads.lock().await.get("tiny"),
            Some(current) if Arc::ptr_eq(current, &active_download)
        ));
        assert!(engine.reserve_active_download("tiny").await.is_err());
    }

    #[tokio::test]
    async fn late_cancellation_preserves_a_completed_model_state() {
        let dir = tempfile::tempdir().unwrap();
        let engine = WhisperEngine::new_with_models_dir(Some(dir.path().to_path_buf())).unwrap();
        let model_path = dir.path().join("ggml-tiny.bin");

        std::fs::write(&model_path, b"ggml\0\0\0\0").unwrap();
        std::fs::OpenOptions::new()
            .write(true)
            .open(&model_path)
            .unwrap()
            .set_len(68 * 1024 * 1024)
            .unwrap();

        engine.discover_models().await.unwrap();
        let active_download = engine.reserve_active_download("tiny").await.unwrap();
        engine
            .finish_download("tiny", &active_download, &model_path, Ok(()))
            .await
            .unwrap();

        assert_eq!(
            engine
                .cancel_download_with_timeout("tiny", Duration::from_millis(1))
                .await
                .unwrap(),
            CancelDownloadOutcome::Cancelled
        );
        assert!(matches!(
            tiny_model(&engine.discover_models().await.unwrap()).status,
            ModelStatus::Available
        ));
    }

    async fn stalled_http_server(
    ) -> (
        String,
        oneshot::Receiver<()>,
        oneshot::Sender<()>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (headers_sent, headers_ready) = oneshot::channel();
        let (release_body, body_released) = oneshot::channel();

        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0_u8; 1024];
            socket.read(&mut request).await.unwrap();
            socket
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\nConnection: close\r\n\r\n",
                )
                .await
                .unwrap();
            socket.flush().await.unwrap();
            headers_sent.send(()).unwrap();
            let _ = body_released.await;
            let _ = socket.write_all(b"test").await;
        });

        (format!("http://{address}/model.bin"), headers_ready, release_body, server)
    }

    async fn response_http_server(
        content_length: usize,
        body: &'static [u8],
    ) -> (
        String,
        oneshot::Receiver<Vec<u8>>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (request_sent, request_received) = oneshot::channel();

        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            let mut buffer = [0_u8; 1024];
            loop {
                let bytes_read = socket.read(&mut buffer).await.unwrap();
                if bytes_read == 0 {
                    break;
                }

                request.extend_from_slice(&buffer[..bytes_read]);
                if request.ends_with(b"\r\n\r\n") {
                    break;
                }
            }
            request_sent.send(request).unwrap();

            let headers = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {content_length}\r\nConnection: close\r\n\r\n"
            );
            socket.write_all(headers.as_bytes()).await.unwrap();
            socket.write_all(body).await.unwrap();
            socket.flush().await.unwrap();
        });

        (format!("http://{address}/model.bin"), request_received, server)
    }

    #[tokio::test]
    async fn downloaded_model_sends_user_agent_and_rejects_undersized_valid_header() {
        let dir = tempfile::tempdir().unwrap();
        let engine = WhisperEngine::new_with_models_dir(Some(dir.path().to_path_buf())).unwrap();
        engine.discover_models().await.unwrap();
        let (url, request, server) = response_http_server(8, b"ggml\0\0\0\0").await;

        let error = engine.download_model_from_url("tiny", &url, None).await.unwrap_err();
        let request = String::from_utf8(request.await.unwrap()).unwrap();
        server.await.unwrap();

        assert!(error.to_string().contains("过小"));
        assert!(request.to_ascii_lowercase().contains(&format!(
            "user-agent: meetily/{}",
            env!("CARGO_PKG_VERSION")
        )));
        assert!(!engine.active_downloads.lock().await.contains_key("tiny"));
        assert!(!dir.path().join("ggml-tiny.bin").exists());
        assert!(matches!(
            engine
                .available_models
                .read()
                .await
                .get("tiny")
                .expect("tiny should remain cached")
                .status,
            ModelStatus::Missing
        ));
    }


    #[tokio::test]
    async fn cancelling_a_stalled_download_waits_for_cleanup_before_retry_can_start() {
        let dir = tempfile::tempdir().unwrap();
        let engine = Arc::new(WhisperEngine::new_with_models_dir(Some(dir.path().to_path_buf())).unwrap());
        let (url_a, headers_a, release_a, server_a) = stalled_http_server().await;

        let download_a_engine = Arc::clone(&engine);
        let download_a = tokio::spawn(async move {
            download_a_engine
                .download_model_from_url("tiny", &url_a, None)
                .await
        });

        timeout(Duration::from_secs(1), headers_a)
            .await
            .expect("first request should receive response headers")
            .unwrap();

        assert!(engine.active_downloads.lock().await.contains_key("tiny"));
        let status_while_active = engine.discover_models().await.unwrap();
        assert!(matches!(
            tiny_model(&status_while_active).status,
            ModelStatus::Downloading { progress: 0 }
        ));

        timeout(Duration::from_secs(1), engine.cancel_download("tiny"))
            .await
            .expect("cancellation should not wait for a stalled response body")
            .unwrap();

        let download_a_result = timeout(Duration::from_secs(1), download_a)
            .await
            .expect("cancelled worker should finish promptly")
            .unwrap();
        assert!(is_download_cancelled(&download_a_result.unwrap_err()));
        assert!(!engine.active_downloads.lock().await.contains_key("tiny"));
        assert!(!dir.path().join("ggml-tiny.bin").exists());

        let (url_b, headers_b, release_b, server_b) = stalled_http_server().await;
        let download_b_engine = Arc::clone(&engine);
        let download_b = tokio::spawn(async move {
            download_b_engine
                .download_model_from_url("tiny", &url_b, None)
                .await
        });
        timeout(Duration::from_secs(1), headers_b)
            .await
            .expect("retry should reserve the released model slot")
            .unwrap();
        assert!(engine.active_downloads.lock().await.contains_key("tiny"));

        timeout(Duration::from_secs(1), engine.cancel_download("tiny"))
            .await
            .expect("retry cancellation should also complete promptly")
            .unwrap();
        assert!(is_download_cancelled(
            &timeout(Duration::from_secs(1), download_b)
                .await
                .expect("retry worker should finish promptly")
                .unwrap()
                .unwrap_err()
        ));

        let _ = release_a.send(());
        let _ = release_b.send(());
        let _ = server_a.await;
        let _ = server_b.await;
    }

    #[tokio::test]
    async fn incomplete_response_cleans_partial_file_and_cache() {
        let dir = tempfile::tempdir().unwrap();
        let engine = WhisperEngine::new_with_models_dir(Some(dir.path().to_path_buf())).unwrap();
        let model_path = dir.path().join("ggml-tiny.bin");
        engine.discover_models().await.unwrap();
        let (url, _request, server) = response_http_server(8, b"ggml").await;

        let error = engine
            .download_model_from_url("tiny", &url, None)
            .await
            .unwrap_err();
        server.await.unwrap();

        assert!(error.to_string().contains("读取下载数据失败"));
        assert!(!engine.active_downloads.lock().await.contains_key("tiny"));
        assert!(!model_path.exists());
        assert!(matches!(
            engine
                .available_models
                .read()
                .await
                .get("tiny")
                .expect("tiny should remain cached")
                .status,
            ModelStatus::Missing
        ));

        let models = engine.discover_models().await.unwrap();
        assert!(matches!(tiny_model(&models).status, ModelStatus::Missing));
    }

    #[tokio::test]
    async fn terminal_download_error_releases_the_active_transfer() {
        let dir = tempfile::tempdir().unwrap();
        let engine = WhisperEngine::new_with_models_dir(Some(dir.path().to_path_buf())).unwrap();
        let model_path = dir.path().join("ggml-tiny.bin");
        std::fs::write(&model_path, vec![0_u8; 2 * 1024 * 1024]).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0_u8; 1024];
            socket.read(&mut request).await.unwrap();
            socket
                .write_all(b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\n\r\n")
                .await
                .unwrap();
        });

        assert!(engine
            .download_model_from_url("tiny", &format!("http://{address}/model.bin"), None)
            .await
            .is_err());
        server.await.unwrap();

        assert!(!engine.active_downloads.lock().await.contains_key("tiny"));
        assert!(!model_path.exists());
        let models = engine.discover_models().await.unwrap();
        assert!(matches!(tiny_model(&models).status, ModelStatus::Missing));
    }

    #[test]
    fn parse_content_range_handles_valid_and_invalid_headers() {
        use reqwest::header::HeaderValue;

        assert_eq!(
            parse_content_range(&HeaderValue::from_static("bytes 100-199/500")),
            Some(ParsedContentRange::Range {
                start: 100,
                end: 199,
                total: Some(500),
            })
        );
        assert_eq!(
            parse_content_range(&HeaderValue::from_static("bytes 0-9/*")),
            Some(ParsedContentRange::Range {
                start: 0,
                end: 9,
                total: None,
            })
        );
        assert_eq!(
            parse_content_range(&HeaderValue::from_static("bytes */512")),
            Some(ParsedContentRange::Unsatisfied { total: 512 })
        );
        assert_eq!(
            parse_content_range(&HeaderValue::from_static("bytes 20-10/100")),
            None
        );
        assert_eq!(
            parse_content_range(&HeaderValue::from_static("invalid")),
            None
        );
    }

    #[tokio::test]
    async fn download_automatically_resumes_after_mid_stream_disconnect() {
        let dir = tempfile::tempdir().unwrap();
        let engine = WhisperEngine::new_with_models_dir(Some(dir.path().to_path_buf())).unwrap();
        engine.discover_models().await.unwrap();

        let total_size = 68 * 1024 * 1024_usize;
        let first_chunk_len = 128 * 1024_usize;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // Attempt 1: send valid GGML header + partial body, then drop connection
            {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut req = [0_u8; 2048];
                let n = socket.read(&mut req).await.unwrap();
                let req_str = String::from_utf8_lossy(&req[..n]).to_ascii_lowercase();
                assert!(!req_str.contains("range:"));

                let headers = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {total_size}\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n"
                );
                socket.write_all(headers.as_bytes()).await.unwrap();
                let mut first_part = vec![0_u8; first_chunk_len];
                first_part[..4].copy_from_slice(b"ggml");
                socket.write_all(&first_part).await.unwrap();
                socket.flush().await.unwrap();
            }

            // Attempt 2: verify Range header and send remaining bytes via 206 Partial Content
            {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut req = [0_u8; 2048];
                let n = socket.read(&mut req).await.unwrap();
                let req_str = String::from_utf8_lossy(&req[..n]).to_ascii_lowercase();
                assert!(
                    req_str.contains(&format!("range: bytes={first_chunk_len}-")),
                    "expected Range resume header, got: {req_str}"
                );

                let remaining = total_size - first_chunk_len;
                let end_byte = total_size - 1;
                let headers = format!(
                    "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {first_chunk_len}-{end_byte}/{total_size}\r\nContent-Length: {remaining}\r\nConnection: close\r\n\r\n"
                );
                socket.write_all(headers.as_bytes()).await.unwrap();
                let zero_buf = vec![0_u8; 256 * 1024];
                let mut left = remaining;
                while left > 0 {
                    let to_write = left.min(zero_buf.len());
                    socket.write_all(&zero_buf[..to_write]).await.unwrap();
                    left -= to_write;
                }
                socket.flush().await.unwrap();
            }
        });

        engine
            .download_model_from_url("tiny", &format!("http://{address}/ggml-tiny.bin"), None)
            .await
            .expect("download should automatically resume and succeed");
        server.await.unwrap();

        let model_path = dir.path().join("ggml-tiny.bin");
        let part_path = partial_download_path(&model_path);
        assert!(model_path.exists());
        assert!(!part_path.exists());
        assert_eq!(std::fs::metadata(&model_path).unwrap().len(), total_size as u64);
        assert!(matches!(
            tiny_model(&engine.discover_models().await.unwrap()).status,
            ModelStatus::Available
        ));
    }

    #[tokio::test]
    async fn download_preserves_partial_file_for_manual_retry_and_resumes_from_offset() {
        let dir = tempfile::tempdir().unwrap();
        let engine = WhisperEngine::new_with_models_dir(Some(dir.path().to_path_buf())).unwrap();
        engine.discover_models().await.unwrap();

        let total_size = 68 * 1024 * 1024_usize;
        let first_chunk_len = 16 * 1024_usize;

        // First server drops after sending partial payload and closes listener so auto-retries exhaust
        let (url_1, server_1) = {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut req = [0_u8; 2048];
                let _ = socket.read(&mut req).await.unwrap();
                let headers = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {total_size}\r\nConnection: close\r\n\r\n"
                );
                socket.write_all(headers.as_bytes()).await.unwrap();
                let mut first_part = vec![0_u8; first_chunk_len];
                first_part[..4].copy_from_slice(b"ggml");
                socket.write_all(&first_part).await.unwrap();
                socket.flush().await.unwrap();
            });
            (format!("http://{address}/ggml-tiny.bin"), server)
        };

        let first_err = engine
            .download_model_from_url("tiny", &url_1, None)
            .await
            .unwrap_err();
        server_1.await.unwrap();
        assert!(first_err.to_string().contains("读取下载数据失败"));

        let model_path = dir.path().join("ggml-tiny.bin");
        let part_path = partial_download_path(&model_path);
        assert!(!model_path.exists());
        assert!(part_path.exists());
        assert_eq!(std::fs::metadata(&part_path).unwrap().len(), first_chunk_len as u64);

        // Second manual retry should resume from the preserved .part offset
        let listener_2 = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address_2 = listener_2.local_addr().unwrap();
        let server_2 = tokio::spawn(async move {
            let (mut socket, _) = listener_2.accept().await.unwrap();
            let mut req = [0_u8; 2048];
            let n = socket.read(&mut req).await.unwrap();
            let req_str = String::from_utf8_lossy(&req[..n]).to_ascii_lowercase();
            assert!(
                req_str.contains(&format!("range: bytes={first_chunk_len}-")),
                "manual retry should resume from existing .part file, got: {req_str}"
            );

            let remaining = total_size - first_chunk_len;
            let end_byte = total_size - 1;
            let headers = format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {first_chunk_len}-{end_byte}/{total_size}\r\nContent-Length: {remaining}\r\nConnection: close\r\n\r\n"
            );
            socket.write_all(headers.as_bytes()).await.unwrap();
            let zero_buf = vec![0_u8; 256 * 1024];
            let mut left = remaining;
            while left > 0 {
                let to_write = left.min(zero_buf.len());
                socket.write_all(&zero_buf[..to_write]).await.unwrap();
                left -= to_write;
            }
            socket.flush().await.unwrap();
        });

        engine
            .download_model_from_url("tiny", &format!("http://{address_2}/ggml-tiny.bin"), None)
            .await
            .expect("manual retry should resume and complete download");
        server_2.await.unwrap();

        assert!(model_path.exists());
        assert!(!part_path.exists());
        assert_eq!(std::fs::metadata(&model_path).unwrap().len(), total_size as u64);
    }

    #[tokio::test]
    async fn stalled_chunk_triggers_timeout_and_resumes_download() {
        let dir = tempfile::tempdir().unwrap();
        let engine = WhisperEngine::new_with_models_dir(Some(dir.path().to_path_buf())).unwrap();
        engine.discover_models().await.unwrap();

        let total_size = 68 * 1024 * 1024_usize;
        let first_chunk_len = 8 * 1024_usize;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // Attempt 1: send partial bytes then stall until client times out
            let (mut socket1, _) = listener.accept().await.unwrap();
            let mut req1 = [0_u8; 2048];
            let _ = socket1.read(&mut req1).await.unwrap();
            let headers1 = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {total_size}\r\nConnection: close\r\n\r\n"
            );
            socket1.write_all(headers1.as_bytes()).await.unwrap();
            let mut first_part = vec![0_u8; first_chunk_len];
            first_part[..4].copy_from_slice(b"ggml");
            socket1.write_all(&first_part).await.unwrap();
            socket1.flush().await.unwrap();

            // Attempt 2: accept resumed request while keeping socket1 open
            let (mut socket2, _) = listener.accept().await.unwrap();
            let mut req2 = [0_u8; 2048];
            let n2 = socket2.read(&mut req2).await.unwrap();
            let req2_str = String::from_utf8_lossy(&req2[..n2]).to_ascii_lowercase();
            assert!(
                req2_str.contains(&format!("range: bytes={first_chunk_len}-")),
                "expected Range resume after stall timeout, got: {req2_str}"
            );
            let remaining = total_size - first_chunk_len;
            let end_byte = total_size - 1;
            let headers2 = format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {first_chunk_len}-{end_byte}/{total_size}\r\nContent-Length: {remaining}\r\nConnection: close\r\n\r\n"
            );
            socket2.write_all(headers2.as_bytes()).await.unwrap();
            let zero_buf = vec![0_u8; 256 * 1024];
            let mut left = remaining;
            while left > 0 {
                let to_write = left.min(zero_buf.len());
                socket2.write_all(&zero_buf[..to_write]).await.unwrap();
                left -= to_write;
            }
            socket2.flush().await.unwrap();
            drop(socket1);
        });

        let fast_stall_policy = DownloadRetryPolicy {
            max_consecutive_failures: 3,
            max_total_attempts: 5,
            base_retry_delay: Duration::from_millis(10),
            max_retry_delay: Duration::from_millis(20),
            request_timeout: Duration::from_secs(2),
            chunk_timeout: Duration::from_millis(150),
        };

        engine
            .download_model_from_url_with_policy(
                "tiny",
                &format!("http://{address}/ggml-tiny.bin"),
                None,
                fast_stall_policy,
            )
            .await
            .expect("stalled download should time out, reconnect with Range, and complete");
        server.await.unwrap();

        assert!(dir.path().join("ggml-tiny.bin").exists());
        assert!(!partial_download_path(&dir.path().join("ggml-tiny.bin")).exists());
    }
}
