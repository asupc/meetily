//! Local speaker diarization: model management and the diarization run.
//!
//! Uses `pyannote-rs` (pyannote segmentation + WeSpeaker CAM++ embedding) on the
//! same `ort` runtime already bundled with the app, so no extra native runtime is
//! shipped.

use crate::diarization::assign::{assign_speakers, SegmentRange, SpeakerSpan};
use crate::diarization::commands::DiarizationModelsDir;
use anyhow::{anyhow, Result};
use futures_util::StreamExt;
use pyannote_rs::{EmbeddingExtractor, EmbeddingManager};
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::Manager;

const SEGMENTATION_MODEL: &str = "segmentation-3.0.onnx";
const EMBEDDING_MODEL: &str = "wespeaker_en_voxceleb_CAM++.onnx";
const SEGMENTATION_URL: &str = "https://github.com/thewh1teagle/pyannote-rs/releases/download/v0.1.0/segmentation-3.0.onnx";
const EMBEDDING_URL: &str = "https://github.com/thewh1teagle/pyannote-rs/releases/download/v0.1.0/wespeaker_en_voxceleb_CAM%2B%2B.onnx";
const SEGMENTATION_BYTES: u64 = 5_983_836;
const EMBEDDING_BYTES: u64 = 29_292_684;

/// Cosine-similarity threshold for clustering a segment into a known speaker.
const SPEAKER_SIMILARITY_THRESHOLD: f32 = 0.5;
/// Upper bound on distinct speakers. Extra speakers fold into the closest match.
const MAX_SPEAKERS: usize = 8;
/// Diarization expects 16 kHz mono samples.
const SAMPLE_RATE: u32 = 16_000;
/// Long recordings are processed in chunks to bound peak memory.
const CHUNK_SECONDS: usize = 600;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiarizationModelStatus {
    pub ready: bool,
    pub missing: Vec<String>,
    pub total_bytes: u64,
    pub model_dir: String,
}

fn model_dir<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf> {
    let guard = app
        .try_state::<DiarizationModelsDir>()
        .ok_or_else(|| anyhow!("Diarization models directory is not configured"))?;
    Ok(guard.0.clone())
}

fn artifact_path(dir: &Path, filename: &str) -> PathBuf {
    dir.join(filename)
}

fn artifact_ready(path: &Path, expected_bytes: u64) -> bool {
    std::fs::metadata(path)
        .map(|meta| meta.is_file() && meta.len() == expected_bytes)
        .unwrap_or(false)
}

pub fn model_status<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<DiarizationModelStatus> {
    let dir = model_dir(app)?;
    let mut missing = Vec::new();
    if !artifact_ready(&artifact_path(&dir, SEGMENTATION_MODEL), SEGMENTATION_BYTES) {
        missing.push(SEGMENTATION_MODEL.to_string());
    }
    if !artifact_ready(&artifact_path(&dir, EMBEDDING_MODEL), EMBEDDING_BYTES) {
        missing.push(EMBEDDING_MODEL.to_string());
    }
    Ok(DiarizationModelStatus {
        ready: missing.is_empty(),
        missing,
        total_bytes: SEGMENTATION_BYTES + EMBEDDING_BYTES,
        model_dir: dir.to_string_lossy().into_owned(),
    })
}

pub fn models_ready<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    model_status(app).map(|status| status.ready).unwrap_or(false)
}

/// Downloads any missing model files, reporting aggregate progress as a fraction.
pub async fn download_models<R, F>(app: &tauri::AppHandle<R>, on_progress: F) -> Result<()>
where
    R: tauri::Runtime,
    F: Fn(f32) + Send + Sync,
{
    let dir = model_dir(app)?;
    std::fs::create_dir_all(&dir)?;

    let plan = [
        (SEGMENTATION_MODEL, SEGMENTATION_URL, SEGMENTATION_BYTES),
        (EMBEDDING_MODEL, EMBEDDING_URL, EMBEDDING_BYTES),
    ];
    let total: u64 = plan.iter().map(|(_, _, bytes)| *bytes).sum();
    let client = reqwest::Client::builder()
        .user_agent(concat!("Meetily/", env!("CARGO_PKG_VERSION")))
        .build()?;

    let mut completed: u64 = 0;
    for (filename, url, expected) in plan {
        let target = artifact_path(&dir, filename);
        if artifact_ready(&target, expected) {
            completed += expected;
            on_progress(completed as f32 / total as f32);
            continue;
        }

        let response = client
            .get(url)
            .timeout(Duration::from_secs(600))
            .send()
            .await?
            .error_for_status()?;
        let temp = target.with_extension("onnx.part");
        let mut file = std::fs::File::create(&temp)?;
        let mut stream = response.bytes_stream();
        let mut written: u64 = 0;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk?;
            file.write_all(&chunk)?;
            written += chunk.len() as u64;
            on_progress((completed + written) as f32 / total as f32);
        }
        file.flush()?;
        drop(file);

        if written != expected {
            let _ = std::fs::remove_file(&temp);
            return Err(anyhow!(
                "Downloaded {filename} has {written} bytes, expected {expected}"
            ));
        }
        std::fs::rename(&temp, &target)?;
        completed += expected;
        on_progress(completed as f32 / total as f32);
    }

    Ok(())
}

/// Runs diarization on decoded 16 kHz mono audio.
///
/// Returns one span per detected speech segment, with a stable 1-based speaker id.
/// Runs on a blocking thread because ONNX inference is CPU-bound.
pub async fn diarize<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    samples: Vec<f32>,
) -> Result<Vec<SpeakerSpan>> {
    let status = model_status(app)?;
    if !status.ready {
        return Err(anyhow!("Diarization models are not downloaded"));
    }
    let dir = model_dir(app)?;

    tokio::task::spawn_blocking(move || diarize_blocking(&dir, &samples))
        .await
        .map_err(|error| anyhow!("Diarization task panicked: {error}"))?
}

fn diarize_blocking(dir: &Path, samples: &[f32]) -> Result<Vec<SpeakerSpan>> {
    let segmentation = artifact_path(dir, SEGMENTATION_MODEL);
    let embedding = artifact_path(dir, EMBEDDING_MODEL);
    let mut extractor = EmbeddingExtractor::new(&embedding)
        .map_err(|error| anyhow!("Failed to load speaker embedding model: {error}"))?;
    let mut manager = EmbeddingManager::new(MAX_SPEAKERS);

    // Convert once; diarization consumes i16 samples.
    let samples_i16: Vec<i16> = samples
        .iter()
        .map(|value| (value.clamp(-1.0, 1.0) * i16::MAX as f32) as i16)
        .collect();

    let mut spans = Vec::new();
    let chunk_len = SAMPLE_RATE as usize * CHUNK_SECONDS;
    let mut offset_samples = 0usize;

    while offset_samples < samples_i16.len() {
        let end = (offset_samples + chunk_len).min(samples_i16.len());
        let chunk = &samples_i16[offset_samples..end];
        let offset_seconds = offset_samples as f64 / SAMPLE_RATE as f64;

        let segments = pyannote_rs::get_segments(chunk, SAMPLE_RATE, &segmentation)
            .map_err(|error| anyhow!("Speaker segmentation failed: {error}"))?;

        for segment in segments {
            let segment = segment.map_err(|error| anyhow!("Speaker segmentation failed: {error}"))?;
            let embedding = match extractor.compute(&segment.samples) {
                Ok(embedding) => embedding.collect::<Vec<f32>>(),
                Err(_) => continue,
            };
            let speaker_id = if manager.get_all_speakers().len() >= MAX_SPEAKERS {
                manager.get_best_speaker_match(embedding).ok()
            } else {
                manager.search_speaker(embedding, SPEAKER_SIMILARITY_THRESHOLD)
            };
            if let Some(speaker_id) = speaker_id {
                spans.push(SpeakerSpan {
                    start: offset_seconds + segment.start,
                    end: offset_seconds + segment.end,
                    speaker_id: speaker_id as u32,
                });
            }
        }

        offset_samples = end;
    }

    Ok(spans)
}

/// Assigns speaker ids to transcript segments. Pure wrapper over `assign`.
pub fn assign_to_transcripts(
    ranges: &[SegmentRange],
    spans: &[SpeakerSpan],
) -> Vec<Option<u32>> {
    assign_speakers(ranges, spans)
}

/// Assigns a single transcript segment. Re-exported for the command layer.
pub fn assign_speaker(range: SegmentRange, spans: &[SpeakerSpan]) -> Option<u32> {
    crate::diarization::assign::assign_speaker(range, spans)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn artifact_ready_requires_exact_size() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("model.onnx");
        std::fs::write(&path, vec![0u8; 10]).unwrap();
        assert!(artifact_ready(&path, 10));
        assert!(!artifact_ready(&path, 11));
        assert!(!artifact_ready(&dir.path().join("missing.onnx"), 10));
    }
}
