use std::path::{Path, PathBuf};
use anyhow::{Result, anyhow};
use log::{info, warn, error};
use super::encode::encode_single_audio;
use super::recording_state::AudioChunk;
use serde::{Serialize, Deserialize};

use super::ffmpeg::find_ffmpeg_path;

/// Audio data without device type (we only store mixed audio)
#[derive(Clone)]
struct AudioData {
    data: Vec<f32>,
    // sample_rate: u32,
}

/// Incremental audio saver that writes checkpoints every 30 seconds
/// to minimize memory usage and enable crash recovery
pub struct IncrementalAudioSaver {
    checkpoint_buffer: Vec<AudioData>,
    checkpoint_interval_samples: usize,  // 30s at 48kHz = 1,440,000 samples
    checkpoint_count: u32,
    checkpoints_dir: PathBuf,
    meeting_folder: PathBuf,
    sample_rate: u32,
}

impl IncrementalAudioSaver {
    /// Create a new incremental saver
    ///
    /// # Arguments
    /// * `meeting_folder` - Path to the meeting folder (contains .checkpoints/)
    /// * `sample_rate` - Sample rate of audio (typically 48000)
    pub fn new(meeting_folder: PathBuf, sample_rate: u32) -> Result<Self> {
        let checkpoints_dir = meeting_folder.join(".checkpoints");

        // Verify checkpoints directory exists
        if !checkpoints_dir.exists() {
            return Err(anyhow!("Checkpoints directory does not exist: {}", checkpoints_dir.display()));
        }

        Ok(Self {
            checkpoint_buffer: Vec::new(),
            checkpoint_interval_samples: sample_rate as usize * 30, // 30 seconds
            checkpoint_count: 0,
            checkpoints_dir,
            meeting_folder,
            sample_rate,
        })
    }

    /// Add an audio chunk to the buffer
    /// Automatically saves a checkpoint when buffer reaches 30 seconds
    pub fn add_chunk(&mut self, chunk: AudioChunk) -> Result<()> {
        let audio_data = AudioData {
            data: chunk.data,
            // sample_rate: chunk.sample_rate,
        };

        self.checkpoint_buffer.push(audio_data);

        // Calculate total samples in buffer
        let total_samples: usize = self.checkpoint_buffer
            .iter()
            .map(|c| c.data.len())
            .sum();

        // Save checkpoint when buffer reaches threshold (30 seconds)
        if total_samples >= self.checkpoint_interval_samples {
            self.save_checkpoint()?;
            self.checkpoint_buffer.clear();
        }

        Ok(())
    }

    /// Save current buffer as a checkpoint file
    fn save_checkpoint(&mut self) -> Result<()> {
        // Concatenate all chunks in buffer
        let audio_data: Vec<f32> = self.checkpoint_buffer
            .iter()
            .flat_map(|c| &c.data)
            .cloned()
            .collect();

        if audio_data.is_empty() {
            warn!("Attempted to save empty checkpoint, skipping");
            return Ok(());
        }

        // Generate checkpoint filename
        let checkpoint_path = self.checkpoints_dir
            .join(format!("audio_chunk_{:03}.mp4", self.checkpoint_count));

        // Encode and save checkpoint
        encode_single_audio(
            bytemuck::cast_slice(&audio_data),
            self.sample_rate,
            1,  // mono
            &checkpoint_path
        )?;

        let duration_seconds = audio_data.len() as f32 / self.sample_rate as f32;
        self.checkpoint_count += 1;

        info!("Saved checkpoint {}: {:.2}s of audio ({} samples)",
              self.checkpoint_count,
              duration_seconds,
              audio_data.len());

        Ok(())
    }

    /// Finalize the recording: save final checkpoint, merge all checkpoints, cleanup
    ///
    /// Returns the path to the final merged audio.mp4 file
    pub async fn finalize(&mut self) -> Result<PathBuf> {
        info!("Finalizing incremental recording...");

        // Save final buffer if not empty
        if !self.checkpoint_buffer.is_empty() {
            info!("Saving final checkpoint with remaining {} chunks", self.checkpoint_buffer.len());
            self.save_checkpoint()?;
            self.checkpoint_buffer.clear();
        }

        if self.checkpoint_count == 0 {
            return Err(anyhow!("No audio checkpoints to merge - recording may have failed"));
        }

        // Merge all checkpoints using FFmpeg concat
        let final_audio_path = self.meeting_folder.join("audio.mp4");
        self.merge_checkpoints(&final_audio_path).await?;

        // Clean up checkpoints directory
        info!("Cleaning up {} checkpoint files", self.checkpoint_count);
        if let Err(_) = std::fs::remove_dir_all(&self.checkpoints_dir) {
            warn!("Failed to clean up checkpoints");
            // Non-fatal - user can manually delete
        }

        info!("Finalized recording");

        Ok(final_audio_path)
    }

    /// Merge all checkpoint files into final audio.mp4 using FFmpeg concat
    /// Uses concat demuxer for fast merging without re-encoding
    async fn merge_checkpoints(&self, output: &PathBuf) -> Result<()> {
        info!("Merging {} checkpoints into final audio file...", self.checkpoint_count);

        // Create concat list file for FFmpeg
        let list_file = self.checkpoints_dir.join("concat_list.txt");
        let mut list_content = String::new();

        for i in 0..self.checkpoint_count {
            let checkpoint_path = self.checkpoints_dir
                .join(format!("audio_chunk_{:03}.mp4", i));

            // Verify checkpoint exists
            if !checkpoint_path.exists() {
                return Err(anyhow!("Checkpoint file missing: {}", checkpoint_path.display()));
            }

            // Use absolute path for FFmpeg (required for safe mode)
            let abs_path = checkpoint_path.canonicalize()?;
            list_content.push_str(&format!("file '{}'\n", escape_ffmpeg_concat_path(&abs_path)));
        }

        std::fs::write(&list_file, list_content)?;

        let ffmpeg_path = find_ffmpeg_path()
            .ok_or_else(|| anyhow!("FFmpeg not found. Please install FFmpeg to finalize recordings."))?;
        info!("FFmpeg selected");

        // Run FFmpeg concat command
        // Using concat demuxer with copy codec for fast merging (no re-encoding)
        
        let mut command = std::process::Command::new(ffmpeg_path);
        
        command.args(&[
            "-f", "concat",          // Use concat demuxer
            "-safe", "0",            // Allow absolute paths
            "-i", list_file.to_str().unwrap(),
            "-c", "copy",            // Copy codec - no re-encoding!
            "-y",                    // Overwrite output file
            output.to_str().unwrap()
        ]);

        // Hide console window on Windows to prevent CMD popup during finalization
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let ffmpeg_output = command.output()?;

        if !ffmpeg_output.status.success() {
            let stderr = String::from_utf8_lossy(&ffmpeg_output.stderr);
            error!("FFmpeg merge failed");
            return Err(anyhow!("FFmpeg concat failed: {}", stderr));
        }

        // Verify output file was created
        if !output.exists() {
            return Err(anyhow!("Merged audio file was not created: {}", output.display()));
        }

        info!("Successfully merged {} checkpoints", self.checkpoint_count);

        Ok(())
    }

    /// Get the meeting folder path
    pub fn get_meeting_folder(&self) -> &PathBuf {
        &self.meeting_folder
    }

    /// Get current checkpoint count
    pub fn get_checkpoint_count(&self) -> u32 {
        self.checkpoint_count
    }
}

/// Audio recovery status for transcript recovery feature
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AudioRecoveryStatus {
    pub status: String, // "success" | "partial" | "failed" | "none"
    pub chunk_count: u32,
    pub estimated_duration_seconds: f64,
    pub audio_file_path: Option<String>,
    pub message: String,
}

fn escape_ffmpeg_concat_path(path: &Path) -> String {
    path.to_string_lossy().replace('\'', "'\\''")
}

fn has_non_empty_merged_audio(folder: &Path) -> bool {
    let audio_path = folder.join("audio.mp4");
    std::fs::metadata(&audio_path)
        .map(|meta| meta.is_file() && meta.len() > 0)
        .unwrap_or(false)
}

fn update_metadata_after_recovery(folder: &Path, estimated_duration_seconds: Option<f64>) {
    let metadata_path = folder.join("metadata.json");
    if !metadata_path.is_file() {
        return;
    }

    let raw = match std::fs::read_to_string(&metadata_path) {
        Ok(content) => content,
        Err(e) => {
            warn!("Failed to read metadata.json during audio recovery: {}", e);
            return;
        }
    };

    let mut value: serde_json::Value = match serde_json::from_str(&raw) {
        Ok(parsed) => parsed,
        Err(e) => {
            warn!("Failed to parse metadata.json during audio recovery: {}", e);
            return;
        }
    };

    if let Some(obj) = value.as_object_mut() {
        obj.insert("status".to_string(), serde_json::json!("completed"));
        if obj.get("completed_at").map_or(true, |v| v.is_null()) {
            obj.insert(
                "completed_at".to_string(),
                serde_json::json!(chrono::Utc::now().to_rfc3339()),
            );
        }
        if let Some(duration) = estimated_duration_seconds {
            if duration > 0.0 && obj.get("duration_seconds").map_or(true, |v| v.is_null()) {
                obj.insert("duration_seconds".to_string(), serde_json::json!(duration));
            }
        }
        if obj
            .get("audio_file")
            .and_then(|v| v.as_str())
            .map_or(true, |s| s.is_empty())
        {
            obj.insert("audio_file".to_string(), serde_json::json!("audio.mp4"));
        }
    }

    let serialized = match serde_json::to_string_pretty(&value) {
        Ok(s) => s,
        Err(e) => {
            warn!("Failed to serialize metadata.json during audio recovery: {}", e);
            return;
        }
    };

    let temp_path = folder.join(".metadata.json.tmp");
    if let Err(e) = std::fs::write(&temp_path, serialized)
        .and_then(|_| std::fs::rename(&temp_path, &metadata_path))
    {
        warn!("Failed to update metadata.json after audio recovery: {}", e);
    }
}

/// Recover audio from checkpoint files
/// This is called by the transcript recovery system to merge audio chunks after a crash
#[tauri::command]
pub async fn recover_audio_from_checkpoints(
    meeting_folder: String,
    _sample_rate: u32
) -> Result<AudioRecoveryStatus, String> {
    info!("Starting audio recovery");

    let folder_path = PathBuf::from(&meeting_folder);
    let checkpoints_dir = folder_path.join(".checkpoints");
    let output_path = folder_path.join("audio.mp4");
    let output_path_str = output_path
        .to_str()
        .ok_or("Invalid output path")?
        .to_string();

    // Scan for non-empty checkpoint files if checkpoints directory exists
    let mut checkpoint_files: Vec<_> = if checkpoints_dir.exists() {
        let mut skipped_empty = 0u32;
        let files: Vec<_> = std::fs::read_dir(&checkpoints_dir)
            .map_err(|e| format!("Failed to read checkpoints directory: {}", e))?
            .filter_map(|entry| entry.ok())
            .filter(|entry| {
                let path = entry.path();
                if path.extension().and_then(|s| s.to_str()) != Some("mp4") {
                    return false;
                }
                match entry.metadata() {
                    Ok(meta) if meta.is_file() && meta.len() > 0 => true,
                    _ => {
                        skipped_empty += 1;
                        false
                    }
                }
            })
            .collect();
        if skipped_empty > 0 {
            warn!(
                "Skipped {} empty/unreadable audio checkpoint file(s) during recovery",
                skipped_empty
            );
        }
        files
    } else {
        Vec::new()
    };

    if checkpoint_files.is_empty() {
        if has_non_empty_merged_audio(&folder_path) {
            info!("No audio checkpoints found, using existing merged audio.mp4");
            update_metadata_after_recovery(&folder_path, None);
            return Ok(AudioRecoveryStatus {
                status: "success".to_string(),
                chunk_count: 0,
                estimated_duration_seconds: 0.0,
                audio_file_path: Some(output_path_str),
                message: "Recovered existing audio file".to_string(),
            });
        }

        info!("No audio checkpoints or merged audio found");
        return Ok(AudioRecoveryStatus {
            status: "none".to_string(),
            chunk_count: 0,
            estimated_duration_seconds: 0.0,
            audio_file_path: None,
            message: "No audio checkpoints found".to_string(),
        });
    }

    // Sort by filename (audio_chunk_000.mp4, audio_chunk_001.mp4, etc.)
    checkpoint_files.sort_by_key(|entry| entry.path());

    let chunk_count = checkpoint_files.len() as u32;
    let estimated_duration = (chunk_count as f64) * 30.0; // 30 seconds per chunk

    info!("Found {} checkpoint files, estimated duration: {:.2}s", chunk_count, estimated_duration);

    // Create FFmpeg concat file
    let concat_file_path = checkpoints_dir.join("concat_list.txt");
    let mut concat_content = String::new();

    for entry in &checkpoint_files {
        let path = entry.path().canonicalize()
            .map_err(|e| format!("Failed to canonicalize path: {}", e))?;
        concat_content.push_str(&format!("file '{}'\n", escape_ffmpeg_concat_path(&path)));
    }

    std::fs::write(&concat_file_path, concat_content)
        .map_err(|e| format!("Failed to write concat file: {}", e))?;

    let ffmpeg_path = find_ffmpeg_path()
        .ok_or_else(|| "FFmpeg not found. Please install FFmpeg to recover audio.".to_string())?;
    info!("FFmpeg selected for recovery");

    let mut command = std::process::Command::new(ffmpeg_path);

    command.args(&[
        "-f", "concat",
        "-safe", "0",
        "-i", concat_file_path.to_str().unwrap(),
        "-c", "copy",
        "-y", // Overwrite if exists
        &output_path_str
    ]);

    // Hide console window on Windows
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let ffmpeg_result = command.output();

    match ffmpeg_result {
        Ok(output) if output.status.success() && has_non_empty_merged_audio(&folder_path) => {
            // Clean up concat file
            let _ = std::fs::remove_file(concat_file_path);

            update_metadata_after_recovery(&folder_path, Some(estimated_duration));

            info!("Successfully recovered audio from {} checkpoints", chunk_count);

            Ok(AudioRecoveryStatus {
                status: "success".to_string(),
                chunk_count,
                estimated_duration_seconds: estimated_duration,
                audio_file_path: Some(output_path_str),
                message: format!("Successfully recovered {} audio chunks", chunk_count),
            })
        }
        Ok(output) => {
            let _ = std::fs::remove_file(concat_file_path);
            let error = String::from_utf8_lossy(&output.stderr);
            error!("FFmpeg recovery failed");
            Ok(AudioRecoveryStatus {
                status: "failed".to_string(),
                chunk_count,
                estimated_duration_seconds: estimated_duration,
                audio_file_path: None,
                message: format!("FFmpeg failed: {}", error),
            })
        }
        Err(e) => {
            let _ = std::fs::remove_file(concat_file_path);
            error!("Failed to run FFmpeg");
            Ok(AudioRecoveryStatus {
                status: "failed".to_string(),
                chunk_count,
                estimated_duration_seconds: estimated_duration,
                audio_file_path: None,
                message: format!("Failed to run FFmpeg: {}", e),
            })
        }
    }
}

/// Clean up checkpoint files after successful recording or recovery
/// This command is called by the frontend after successful save to clean up checkpoint files
#[tauri::command]
pub async fn cleanup_checkpoints(meeting_folder: String) -> Result<(), String> {
    info!("Cleaning up checkpoints");

    let folder_path = PathBuf::from(&meeting_folder);
    let checkpoints_dir = folder_path.join(".checkpoints");

    if checkpoints_dir.exists() {
        std::fs::remove_dir_all(&checkpoints_dir)
            .map_err(|e| format!("Failed to remove checkpoints directory: {}", e))?;
        info!("Successfully cleaned up checkpoints directory");
    } else {
        info!("No checkpoints directory to clean up");
    }

    Ok(())
}

/// Check if a meeting folder has recoverable audio (non-empty checkpoint .mp4 files or an existing audio.mp4)
#[tauri::command]
pub async fn has_audio_checkpoints(meeting_folder: String) -> Result<bool, String> {
    let folder_path = PathBuf::from(&meeting_folder);
    let checkpoints_dir = folder_path.join(".checkpoints");

    if checkpoints_dir.exists() {
        let has_mp4_files = std::fs::read_dir(&checkpoints_dir)
            .map_err(|e| format!("Failed to read checkpoints directory: {}", e))?
            .filter_map(|entry| entry.ok())
            .any(|entry| {
                entry.path().extension().and_then(|s| s.to_str()) == Some("mp4")
                    && entry
                        .metadata()
                        .map(|meta| meta.is_file() && meta.len() > 0)
                        .unwrap_or(false)
            });

        if has_mp4_files {
            return Ok(true);
        }
    }

    Ok(has_non_empty_merged_audio(&folder_path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;
    use super::super::recording_state::DeviceType;

    #[tokio::test]
    async fn test_checkpoint_creation() {
        // Create temp meeting folder
        let temp_dir = tempdir().unwrap();
        let meeting_folder = temp_dir.path().join("Test_Meeting");
        std::fs::create_dir_all(&meeting_folder).unwrap();
        std::fs::create_dir_all(meeting_folder.join(".checkpoints")).unwrap();

        let mut saver = IncrementalAudioSaver::new(
            meeting_folder.clone(),
            48000
        ).unwrap();

        // Add 60 seconds worth of audio (should create 2 checkpoints)
        for i in 0..120 {  // 120 chunks of 0.5s each
            let chunk = AudioChunk {
                data: vec![0.5f32; 24000],  // 0.5s at 48kHz
                sample_rate: 48000,
                timestamp: i as f64 * 0.5,  // timestamp in seconds
                chunk_id: i as u64,
                device_type: DeviceType::Microphone,
            };
            saver.add_chunk(chunk).unwrap();
        }

        // Verify 2 checkpoints created
        assert_eq!(saver.checkpoint_count, 2);

        // Finalize and verify merge
        let final_path = saver.finalize().await.unwrap();
        assert!(final_path.exists());

        // Verify checkpoints directory deleted
        assert!(!meeting_folder.join(".checkpoints").exists());
    }

    #[tokio::test]
    async fn test_empty_recording() {
        let temp_dir = tempdir().unwrap();
        let meeting_folder = temp_dir.path().join("Empty_Test");
        std::fs::create_dir_all(&meeting_folder).unwrap();
        std::fs::create_dir_all(meeting_folder.join(".checkpoints")).unwrap();

        let mut saver = IncrementalAudioSaver::new(
            meeting_folder.clone(),
            48000
        ).unwrap();

        // Try to finalize without adding any chunks
        let result = saver.finalize().await;
        assert!(result.is_err());
        assert!(result.unwrap_err().to_string().contains("No audio checkpoints"));
    }

    #[tokio::test]
    async fn test_has_audio_checkpoints_recognizes_existing_merged_audio_and_ignores_empty_chunks() {
        let temp_dir = tempdir().unwrap();
        let meeting_folder = temp_dir.path().join("Recovered_Audio_Test");
        let checkpoints_dir = meeting_folder.join(".checkpoints");
        std::fs::create_dir_all(&checkpoints_dir).unwrap();

        // A 0-byte truncated checkpoint should not count as valid audio
        std::fs::write(checkpoints_dir.join("audio_chunk_000.mp4"), b"").unwrap();
        assert!(!has_audio_checkpoints(meeting_folder.to_string_lossy().to_string())
            .await
            .unwrap());

        // An existing non-empty merged audio.mp4 should count as recoverable audio
        std::fs::write(meeting_folder.join("audio.mp4"), b"fake-mp4-bytes").unwrap();
        assert!(has_audio_checkpoints(meeting_folder.to_string_lossy().to_string())
            .await
            .unwrap());

        let status = recover_audio_from_checkpoints(
            meeting_folder.to_string_lossy().to_string(),
            48000,
        )
        .await
        .unwrap();
        assert_eq!(status.status, "success");
        assert!(status.audio_file_path.is_some());
    }

    #[tokio::test]
    async fn test_recover_audio_updates_metadata_after_checkpoint_merge() {
        let temp_dir = tempdir().unwrap();
        let meeting_folder = temp_dir.path().join("Crash_Recovery_Test");
        std::fs::create_dir_all(meeting_folder.join(".checkpoints")).unwrap();
        std::fs::write(
            meeting_folder.join("metadata.json"),
            r#"{"version":"1.0","status":"recording","completed_at":null,"duration_seconds":null,"audio_file":"audio.mp4"}"#,
        )
        .unwrap();

        let mut saver = IncrementalAudioSaver::new(meeting_folder.clone(), 48000).unwrap();
        for i in 0..60 {
            let chunk = AudioChunk {
                data: vec![0.1f32; 24000],
                sample_rate: 48000,
                timestamp: i as f64 * 0.5,
                chunk_id: i as u64,
                device_type: DeviceType::Microphone,
            };
            saver.add_chunk(chunk).unwrap();
        }
        assert_eq!(saver.checkpoint_count, 1);

        // Simulate a 0-byte truncated trailing chunk written right at power loss
        std::fs::write(
            meeting_folder.join(".checkpoints").join("audio_chunk_001.mp4"),
            b"",
        )
        .unwrap();

        let status = recover_audio_from_checkpoints(
            meeting_folder.to_string_lossy().to_string(),
            48000,
        )
        .await
        .unwrap();
        assert_eq!(status.status, "success");
        assert_eq!(status.chunk_count, 1);
        assert!(meeting_folder.join("audio.mp4").exists());

        let updated_meta: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(meeting_folder.join("metadata.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(updated_meta["status"], "completed");
        assert!(updated_meta["completed_at"].is_string());
        assert_eq!(updated_meta["duration_seconds"], 30.0);
    }
}
