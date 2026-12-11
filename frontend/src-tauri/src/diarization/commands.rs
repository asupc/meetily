//! Tauri commands for speaker diarization.

use crate::api::meeting_audio::find_meeting_audio;
use crate::audio::decoder::decode_audio_file;
use crate::database::repositories::meeting::MeetingsRepository;
use crate::database::repositories::meeting_notes::MeetingNotesRepository;
use crate::diarization::assign::SegmentRange;
use crate::diarization::engine;
use crate::state::AppState;
use log::{info, warn};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

/// Models directory for diarization, set during app setup.
pub struct DiarizationModelsDir(pub PathBuf);

/// One diarization job runs at a time; ONNX inference is CPU-bound.
static DIARIZATION_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

/// Tracks which meeting the running job belongs to (for "already running" replies).
static ACTIVE_MEETING: Mutex<Option<String>> = Mutex::new(None);

#[derive(Debug, Clone, Serialize)]
pub struct RunDiarizationResponse {
    pub started: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SpeakerSummary {
    pub speaker_id: String,
    pub name: Option<String>,
    pub segment_count: i64,
    pub first_start_seconds: Option<f64>,
}

struct InProgressGuard;

impl InProgressGuard {
    fn acquire(meeting_id: &str) -> Option<Self> {
        if DIARIZATION_IN_PROGRESS
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return None;
        }
        if let Ok(mut active) = ACTIVE_MEETING.lock() {
            *active = Some(meeting_id.to_string());
        }
        Some(Self)
    }
}

impl Drop for InProgressGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE_MEETING.lock() {
            *active = None;
        }
        DIARIZATION_IN_PROGRESS.store(false, Ordering::SeqCst);
    }
}

pub fn set_models_directory<R: Runtime>(app: &AppHandle<R>) {
    let Ok(app_data_dir) = app.path().app_data_dir() else {
        return;
    };
    let dir = app_data_dir.join("models").join("diarization");
    if let Err(error) = std::fs::create_dir_all(&dir) {
        log::error!("Failed to create diarization models directory: {}", error);
        return;
    }
    app.manage(DiarizationModelsDir(dir));
}

async fn resolve_meeting_audio(
    state: &State<'_, AppState>,
    meeting_id: &str,
) -> Result<Option<PathBuf>, String> {
    let meeting = MeetingsRepository::get_meeting_metadata(state.db_manager.pool(), meeting_id)
        .await
        .map_err(|error| format!("加载会议失败：{error}"))?
        .ok_or_else(|| format!("未找到会议：{meeting_id}"))?;

    let Some(folder_path) = meeting.folder_path.filter(|path| !path.trim().is_empty()) else {
        return Ok(None);
    };

    find_meeting_audio(&PathBuf::from(folder_path))
        .map_err(|error| format!("读取会议音频失败：{error}"))
}

/// Starts diarization in the background and returns immediately.
#[tauri::command]
pub async fn api_run_diarization<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    meeting_id: String,
) -> Result<RunDiarizationResponse, String> {
    info!("api_run_diarization called for meeting {}", meeting_id);

    let status = engine::model_status(&app).map_err(|error| error.to_string())?;
    if !status.ready {
        let _ = app.emit(
            "diarization-error",
            serde_json::json!({
                "meeting_id": meeting_id,
                "reason": "model_missing",
                "message": "说话人识别模型尚未下载"
            }),
        );
        return Ok(RunDiarizationResponse {
            started: false,
            reason: Some("model_missing".to_string()),
        });
    }

    let audio_path = match resolve_meeting_audio(&state, &meeting_id).await? {
        Some(path) => path,
        None => {
            let _ = app.emit(
                "diarization-error",
                serde_json::json!({
                    "meeting_id": meeting_id,
                    "reason": "no_audio",
                    "message": "该会议没有可用的录音文件"
                }),
            );
            return Ok(RunDiarizationResponse {
                started: false,
                reason: Some("no_audio".to_string()),
            });
        }
    };

    let Some(guard) = InProgressGuard::acquire(&meeting_id) else {
        return Ok(RunDiarizationResponse {
            started: false,
            reason: Some("in_progress".to_string()),
        });
    };

    let pool = state.db_manager.pool().clone();
    let app_for_task = app.clone();
    let meeting_for_task = meeting_id.clone();

    tauri::async_runtime::spawn(async move {
        let _guard = guard;
        if let Err(error) =
            run_diarization(app_for_task, pool, meeting_for_task.clone(), audio_path).await
        {
            warn!("Diarization failed for {}: {}", meeting_for_task, error);
            let _ = app.emit(
                "diarization-error",
                serde_json::json!({
                    "meeting_id": meeting_for_task,
                    "reason": "failed",
                    "message": error
                }),
            );
        }
    });

    Ok(RunDiarizationResponse {
        started: true,
        reason: None,
    })
}

/// Runs diarization for a meeting from Rust code (e.g. after retranscription).
///
/// Resolves the meeting's audio, then runs the same pipeline as the command.
/// Returns an error (without emitting) when models or audio are unavailable.
pub async fn run_diarization_for_meeting<R: Runtime>(
    app: AppHandle<R>,
    meeting_id: String,
) -> Result<(), String> {
    if !engine::models_ready(&app) {
        return Err("说话人识别模型尚未下载".to_string());
    }
    let state = app
        .try_state::<AppState>()
        .ok_or_else(|| "应用状态不可用".to_string())?;
    let Some(audio_path) = resolve_meeting_audio(&state, &meeting_id).await? else {
        return Err("该会议没有可用的录音文件".to_string());
    };
    drop(state);

    let Some(_guard) = InProgressGuard::acquire(&meeting_id) else {
        return Err("已有说话人识别任务在运行".to_string());
    };
    let pool = app.state::<AppState>().db_manager.pool().clone();
    run_diarization(app, pool, meeting_id, audio_path).await
}

async fn run_diarization<R: Runtime>(
    app: AppHandle<R>,
    pool: sqlx::SqlitePool,
    meeting_id: String,
    audio_path: PathBuf,
) -> Result<(), String> {
    emit_progress(&app, &meeting_id, "decoding", 5, "正在解码录音…");

    let decoded = tokio::task::spawn_blocking(move || decode_audio_file(&audio_path))
        .await
        .map_err(|error| format!("解码任务失败：{error}"))?
        .map_err(|error| format!("解码录音失败：{error}"))?;
    let samples = decoded.to_whisper_format();

    emit_progress(&app, &meeting_id, "diarizing", 25, "正在识别说话人…");
    let spans = engine::diarize(&app, samples)
        .await
        .map_err(|error| format!("说话人识别失败：{error}"))?;

    emit_progress(&app, &meeting_id, "assigning", 80, "正在回写说话人…");

    let transcripts = MeetingsRepository::get_meeting_transcripts_paginated(
        &pool, &meeting_id, i64::MAX, 0,
    )
    .await
    .map_err(|error| format!("读取转录失败：{error}"))?;

    // Segments without recording-relative timestamps (legacy rows) cannot be
    // mapped reliably; leaving them unassigned is better than collapsing them
    // onto 0s and matching the first speaker.
    let ranges: Vec<Option<SegmentRange>> = transcripts
        .0
        .iter()
        .map(|transcript| match (transcript.audio_start_time, transcript.audio_end_time) {
            (Some(start), Some(end)) if end > start => Some(SegmentRange { start, end }),
            _ => None,
        })
        .collect();

    let mut conn = pool
        .acquire()
        .await
        .map_err(|error| format!("数据库连接失败：{error}"))?;
    let mut tx = sqlx::Connection::begin(&mut *conn)
        .await
        .map_err(|error| format!("开启事务失败：{error}"))?;

    // Clear previous assignments first so a re-run cannot leave stale labels on
    // segments that no longer overlap any speaker.
    sqlx::query("UPDATE transcripts SET speaker = NULL WHERE meeting_id = ?")
        .bind(&meeting_id)
        .execute(&mut *tx)
        .await
        .map_err(|error| format!("清理旧说话人失败：{error}"))?;

    let mut assigned = 0usize;
    for (transcript, range) in transcripts.0.iter().zip(ranges.iter()) {
        let Some(range) = range else { continue };
        if let Some(speaker_id) = engine::assign_speaker(*range, &spans) {
            sqlx::query("UPDATE transcripts SET speaker = ? WHERE id = ?")
                .bind(speaker_id.to_string())
                .bind(&transcript.id)
                .execute(&mut *tx)
                .await
                .map_err(|error| format!("回写说话人失败：{error}"))?;
            assigned += 1;
        }
    }

    tx.commit()
        .await
        .map_err(|error| format!("提交说话人失败：{error}"))?;

    let speaker_count = spans
        .iter()
        .map(|span| span.speaker_id)
        .collect::<std::collections::BTreeSet<_>>()
        .len();

    emit_progress(&app, &meeting_id, "complete", 100, "说话人识别完成");
    let _ = app.emit(
        "diarization-complete",
        serde_json::json!({
            "meeting_id": meeting_id,
            "speaker_count": speaker_count,
            "assigned": assigned
        }),
    );

    // Persist speaker names mapping is untouched; the mapping lives in meeting_notes.
    Ok(())
}

fn emit_progress<R: Runtime>(
    app: &AppHandle<R>,
    meeting_id: &str,
    stage: &str,
    percent: u32,
    message: &str,
) {
    let _ = app.emit(
        "diarization-progress",
        serde_json::json!({
            "meeting_id": meeting_id,
            "stage": stage,
            "percent": percent,
            "message": message
        }),
    );
}

/// Reads the `speaker_names` map from the meeting's notes.
async fn read_speaker_names(
    pool: &sqlx::SqlitePool,
    meeting_id: &str,
) -> Result<std::collections::HashMap<String, String>, String> {
    let note = MeetingNotesRepository::get_notes(pool, meeting_id)
        .await
        .map_err(|error| format!("读取会议笔记失败：{error}"))?;
    let names = note
        .and_then(|note| note.notes_json)
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|root| root.get("speaker_names").cloned())
        .and_then(|names| names.as_object().cloned())
        .map(|object| {
            object
                .into_iter()
                .filter_map(|(key, value)| value.as_str().map(|name| (key, name.to_string())))
                .collect()
        })
        .unwrap_or_default();
    Ok(names)
}

/// Lists distinct speakers for a meeting so the rename dialog can show them all,
/// independent of transcript pagination. Includes the user-assigned display name.
#[tauri::command]
pub async fn api_list_meeting_speakers(
    state: State<'_, AppState>,
    meeting_id: String,
) -> Result<Vec<SpeakerSummary>, String> {
    let pool = state.db_manager.pool();
    let rows = sqlx::query_as::<_, (String, i64, Option<f64>)>(
        "SELECT speaker, COUNT(*), MIN(audio_start_time)
         FROM transcripts
         WHERE meeting_id = ? AND speaker IS NOT NULL AND speaker <> ''
         GROUP BY speaker
         ORDER BY MIN(audio_start_time) ASC",
    )
    .bind(&meeting_id)
    .fetch_all(pool)
    .await
    .map_err(|error| format!("读取说话人失败：{error}"))?;

    let names = read_speaker_names(pool, &meeting_id).await?;

    Ok(rows
        .into_iter()
        .map(|(speaker_id, segment_count, first_start_seconds)| SpeakerSummary {
            name: names.get(&speaker_id).cloned(),
            speaker_id,
            segment_count,
            first_start_seconds,
        })
        .collect())
}

/// Renames a speaker (or clears the name when `name` is empty).
#[tauri::command]
pub async fn api_rename_speaker(
    state: State<'_, AppState>,
    meeting_id: String,
    speaker_id: String,
    name: Option<String>,
) -> Result<Vec<SpeakerSummary>, String> {
    let pool = state.db_manager.pool();
    MeetingNotesRepository::set_speaker_name(pool, &meeting_id, &speaker_id, name.as_deref())
        .await
        .map_err(|error| format!("保存说话人名称失败：{error}"))?;
    api_list_meeting_speakers(state, meeting_id).await
}

/// Returns the stored notes JSON for a meeting (summary context + speaker names).
#[tauri::command]
pub async fn api_get_meeting_notes(
    state: State<'_, AppState>,
    meeting_id: String,
) -> Result<Option<serde_json::Value>, String> {
    let note = MeetingNotesRepository::get_notes(state.db_manager.pool(), &meeting_id)
        .await
        .map_err(|error| format!("读取会议笔记失败：{error}"))?;
    Ok(note.and_then(|note| {
        note.notes_json
            .and_then(|raw| serde_json::from_str(&raw).ok())
    }))
}

/// Merges a JSON patch into the meeting's notes (top-level keys).
#[tauri::command]
pub async fn api_save_meeting_notes(
    state: State<'_, AppState>,
    meeting_id: String,
    patch: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let note = MeetingNotesRepository::merge_notes_json(
        state.db_manager.pool(),
        &meeting_id,
        patch,
    )
    .await
    .map_err(|error| format!("保存会议笔记失败：{error}"))?;
    Ok(note
        .notes_json
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or(serde_json::Value::Null))
}

#[tauri::command]
pub async fn diarization_model_status(
    app: AppHandle<impl Runtime>,
) -> Result<engine::DiarizationModelStatus, String> {
    engine::model_status(&app).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn diarization_download_model(
    app: AppHandle<impl Runtime>,
) -> Result<engine::DiarizationModelStatus, String> {
    let app_for_progress = app.clone();
    engine::download_models(&app, move |fraction| {
        let _ = app_for_progress.emit(
            "diarization-model-download-progress",
            serde_json::json!({ "percent": (fraction * 100.0).round() as u32 }),
        );
    })
    .await
    .map_err(|error| format!("下载说话人识别模型失败：{error}"))?;
    engine::model_status(&app).map_err(|error| error.to_string())
}
