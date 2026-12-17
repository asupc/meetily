import { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { useTranscripts } from '@/contexts/TranscriptContext';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';
import { useRecordingState, RecordingStatus } from '@/contexts/RecordingStateContext';
import { storageService } from '@/services/storageService';
import { transcriptService } from '@/services/transcriptService';
import {
  applyPinnedSummaryLanguageToMeeting,
  detectAndCacheSummaryLanguage,
} from '@/lib/summary-language-preferences';

type SummaryStatus = 'idle' | 'processing' | 'summarizing' | 'regenerating' | 'completed' | 'error';

interface UseRecordingStopReturn {
  handleRecordingStop: (callApi: boolean) => Promise<void>;
  isStopping: boolean;
  isProcessingTranscript: boolean;
  isSavingTranscript: boolean;
  summaryStatus: SummaryStatus;
  setIsStopping: (value: boolean) => void;
}

/**
 * Custom hook for managing recording stop lifecycle.
 * Handles the complex stop sequence: transcription wait → buffer flush → SQLite save → navigation.
 *
 * Features:
 * - Transcription completion polling (60s max, 500ms interval)
 * - Transcript buffer flush coordination
 * - SQLite meeting save with folder_path from sessionStorage
 * - Auto-navigation to meeting details
 * - Toast notifications for success/error
 * - Window exposure for Rust callbacks
 */
export function useRecordingStop(
  setIsRecording: (value: boolean) => void,
  setIsRecordingDisabled: (value: boolean) => void
): UseRecordingStopReturn {
  // USE global state instead
  const recordingState = useRecordingState();
  const {
    status,
    setStatus,
    isStopping,
    isProcessing: isProcessingTranscript,
    isSaving: isSavingTranscript
  } = recordingState;

  const {
    transcriptsRef,
    flushBuffer,
    clearTranscripts,
    meetingTitle,
    markMeetingAsSaved,
  } = useTranscripts();

  const {
    refetchMeetings,
    setCurrentMeeting,
    setMeetings,
    meetings,
    setIsMeetingActive,
  } = useSidebar();

  const router = useRouter();

  // Guard to prevent duplicate/concurrent stop calls (e.g., from UI and tray simultaneously)
  const stopInProgressRef = useRef(false);

  // Promise to track recording-stopped event data (fixes race condition with recording-stop-complete)
  const recordingStoppedDataRef = useRef<Promise<void> | null>(null);

  // Set up recording-stopped listener for meeting navigation
  useEffect(() => {
    let unlistenFn: (() => void) | undefined;

    const setupRecordingStoppedListener = async () => {
      try {
        console.log('Setting up recording-stopped listener for navigation...');
        unlistenFn = await listen<{
          message: string;
          folder_path?: string;
          meeting_name?: string;
          live_transcription?: boolean;
        }>('recording-stopped', async (event) => {
          // Create promise that resolves when sessionStorage is set (prevents race condition)
          recordingStoppedDataRef.current = (async () => {
            const { folder_path, meeting_name, live_transcription } = event.payload;

            // Store folder_path and meeting_name for later use in handleRecordingStop
            if (folder_path) {
              sessionStorage.setItem('last_recording_folder_path', folder_path);
            } else {
              sessionStorage.removeItem('last_recording_folder_path');
            }
            if (meeting_name) {
              sessionStorage.setItem('last_recording_meeting_name', meeting_name);
            }
            if (typeof live_transcription === 'boolean') {
              sessionStorage.setItem('last_recording_live_transcription', String(live_transcription));
            } else {
              sessionStorage.removeItem('last_recording_live_transcription');
            }
          })();

        });
        console.log('Recording stopped listener setup complete');
      } catch (error) {
        console.error('Failed to setup recording stopped listener:', error);
      }
    };

    setupRecordingStoppedListener();

    return () => {
      console.log('Cleaning up recording stopped listener...');
      if (unlistenFn) {
        unlistenFn();
      }
    };
  }, [router]);

  // Main recording stop handler
  const handleRecordingStop = useCallback(async (isCallApi: boolean) => {
    if (recordingStoppedDataRef.current) {
      await recordingStoppedDataRef.current;
    }

    // Guard: prevent duplicate/concurrent stop calls
    if (stopInProgressRef.current) {
      return;
    }
    stopInProgressRef.current = true;

    // Set status to STOPPING immediately
    setStatus(RecordingStatus.STOPPING);
    setIsRecording(false);
    setIsRecordingDisabled(true);
    const stopStartTime = Date.now();

    try {
      console.log('Post-stop processing (new implementation)...', {
        stop_initiated_at: new Date(stopStartTime).toISOString(),
        current_transcript_count: transcriptsRef.current.length
      });

      // Note: stop_recording is already called by RecordingControls.stopRecordingAction
      // This function only handles post-stop processing (transcription wait, API call, navigation)
      console.log('Recording already stopped by RecordingControls, processing transcription...');

      const wasLiveTranscription = sessionStorage.getItem('last_recording_live_transcription') !== 'false';
      let transcriptionComplete = !wasLiveTranscription;

      if (wasLiveTranscription) {
        // Wait for transcription to complete
        setStatus(RecordingStatus.PROCESSING_TRANSCRIPTS, '正在等待转录完成…');
        console.log('Waiting for transcription to complete...');

        const MAX_WAIT_TIME = 60000; // 60 seconds maximum wait (increased for longer processing)
        const POLL_INTERVAL = 500; // Check every 500ms
        let elapsedTime = 0;

        // Listen for transcription-complete event
        const unlistenComplete = await listen('transcription-complete', () => {
          console.log('Received transcription-complete event');
          transcriptionComplete = true;
        });

        // Poll for transcription status
        while (elapsedTime < MAX_WAIT_TIME && !transcriptionComplete) {
          try {
            const status = await transcriptService.getTranscriptionStatus();
            console.log('Transcription status:', status);

            // Check if transcription is complete
            if (!status.is_processing && status.chunks_in_queue === 0) {
              console.log('Transcription complete - no active processing and no chunks in queue');
              transcriptionComplete = true;
              break;
            }

            // If no activity for more than 8 seconds and no chunks in queue, consider it done (increased from 5s to 8s)
            if (status.last_activity_ms > 8000 && status.chunks_in_queue === 0) {
              console.log('Transcription likely complete - no recent activity and empty queue');
              transcriptionComplete = true;
              break;
            }

            // Update user with current status
            if (status.chunks_in_queue > 0) {
              console.log(`Processing ${status.chunks_in_queue} remaining audio chunks...`);
              setStatus(RecordingStatus.PROCESSING_TRANSCRIPTS, `正在处理剩余的 ${status.chunks_in_queue} 个音频分块…`);
            }

            // Wait before next check
            await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL));
            elapsedTime += POLL_INTERVAL;
          } catch (error) {
            console.error('Error checking transcription status:', error);
            break;
          }
        }

        // Clean up listener
        console.log('🧹 CLEANUP: Cleaning up transcription-complete listener');
        unlistenComplete();

        if (!transcriptionComplete && elapsedTime >= MAX_WAIT_TIME) {
          console.warn('⏰ Transcription wait timeout reached after', elapsedTime, 'ms');
        } else {
          console.log('✅ Transcription completed after', elapsedTime, 'ms');
          // Wait longer for any late transcript segments (increased from 1s to 4s)
          console.log('⏳ Waiting for late transcript segments...');
          await new Promise(resolve => setTimeout(resolve, 4000));
        }

        // Final buffer flush: process ALL remaining transcripts regardless of timing
        const flushStartTime = Date.now();
        console.log('🔄 Final buffer flush: forcing processing of any remaining transcripts...', {
          flush_started_at: new Date(flushStartTime).toISOString(),
          time_since_stop: flushStartTime - stopStartTime,
          current_transcript_count: transcriptsRef.current.length
        });
        setStatus(RecordingStatus.PROCESSING_TRANSCRIPTS, '正在刷新转录缓冲区…');
        flushBuffer();
        const flushEndTime = Date.now();
        console.log('✅ Final buffer flush completed', {
          flush_duration: flushEndTime - flushStartTime,
          total_time_since_stop: flushEndTime - stopStartTime,
          final_transcript_count: transcriptsRef.current.length
        });

        // Wait a bit more to ensure all transcript state updates have been processed
        console.log('Waiting for transcript state updates to complete...');
        await new Promise(resolve => setTimeout(resolve, 500));
      } else {
        console.log('Audio-only recording stopped — skipping live transcription wait');
        flushBuffer();
      }

      // Save to SQLite
      // NOTE: enabled to save COMPLETE transcripts after frontend receives all updates
      // This ensures user sees all transcripts streaming in before database save
      if (isCallApi && transcriptionComplete == true) {

        setStatus(RecordingStatus.SAVING, '正在将会议保存到数据库…');

        // Get fresh transcript state (ALL transcripts including late ones)
        const freshTranscripts = [...transcriptsRef.current];

        // Get folder_path and meeting_name from recording-stopped event
        const folderPath = sessionStorage.getItem('last_recording_folder_path');
        const savedMeetingName = sessionStorage.getItem('last_recording_meeting_name');

        console.log('💾 Saving COMPLETE transcripts to database...', {
          transcript_count: freshTranscripts.length,
          meeting_name: savedMeetingName || meetingTitle,
          folder_path: folderPath,
          sample_text: freshTranscripts.length > 0 ? freshTranscripts[0].text.substring(0, 50) + '...' : 'none',
          last_transcript: freshTranscripts.length > 0 ? freshTranscripts[freshTranscripts.length - 1].text.substring(0, 30) + '...' : 'none',
        });

        try {
          const responseData = await storageService.saveMeeting(
            savedMeetingName || meetingTitle || '新会议',  // PREFER savedMeetingName (backend source)
            freshTranscripts,
            folderPath
          );

          const meetingId = responseData.meeting_id;
          if (!meetingId) {
            console.error('No meeting_id in response:', responseData);
            throw new Error('保存操作未返回会议 ID');
          }

          let shouldDetectSummaryLanguage = false;
          try {
            shouldDetectSummaryLanguage = !(await applyPinnedSummaryLanguageToMeeting(meetingId));
          } catch (error) {
            console.warn('Failed to apply pinned summary language preference for new meeting:', error);
            toast.warning('无法应用默认摘要语言', {
              description: '会议已保存，但未能应用默认摘要语言。',
            });
          }

          // Mark meeting as saved in IndexedDB (for recovery system)
          await markMeetingAsSaved();

          // Clean up session storage
          sessionStorage.removeItem('last_recording_folder_path');
          sessionStorage.removeItem('last_recording_meeting_name');
          sessionStorage.removeItem('last_recording_live_transcription');
          // Clean up IndexedDB meeting ID (redundant with markMeetingAsSaved cleanup, but ensures cleanup)
          sessionStorage.removeItem('indexeddb_current_meeting_id');

          let transcriptCount = freshTranscripts.length;
          if (!wasLiveTranscription) {
            setStatus(RecordingStatus.PROCESSING_TRANSCRIPTS, '录音已保存，正在转录…');
            try {
              if (!folderPath) throw new Error('未找到本次录音的保存目录。');
              const result = await invoke<{ segments_count: number }>('transcribe_saved_recording', {
                meetingId,
                meetingFolderPath: folderPath,
              });
              transcriptCount = result.segments_count;
            } catch (error) {
              toast.warning('自动转录未完成', {
                description: `会议已保存。${error instanceof Error ? error.message : String(error)}`,
              });
            }
          } else {
            // 批量转录完成后会自行触发说话人识别。
            void invoke('api_run_diarization', { meetingId }).catch((error) => {
              console.warn('Failed to start speaker diarization:', error);
            });
          }

          // Refetch meetings and set current meeting
          await refetchMeetings();
          let transcriptTexts = freshTranscripts.map(t => t.text);

          try {
            const meetingData = await storageService.getMeeting(meetingId);
            if (meetingData) {
              if (!wasLiveTranscription && transcriptCount > 0) {
                transcriptTexts = meetingData.transcripts.map((t: { text: string }) => t.text);
              }
              setCurrentMeeting({
                id: meetingId,
                title: meetingData.title
              });
              console.log('✅ Current meeting set:', meetingData.title);
            }
          } catch (error) {
            console.warn('Could not fetch meeting details, using ID only:', error);
            setCurrentMeeting({ id: meetingId, title: savedMeetingName || meetingTitle || '新会议' });
          }

          if (shouldDetectSummaryLanguage && transcriptTexts.length > 0) {
            try {
              await detectAndCacheSummaryLanguage(meetingId, transcriptTexts);
            } catch (error) {
              console.warn('Failed to detect summary language for new meeting:', error);
              toast.warning('无法检测摘要语言', {
                description: '会议已保存，但“自动”未能检测出摘要语言。',
              });
            }
          }

          // Mark as completed
          setStatus(RecordingStatus.COMPLETED);

          // Show success toast with navigation option
          toast.success('录音已保存！', {
            description: transcriptCount > 0
              ? `已保存 ${transcriptCount} 条转录。`
              : '本次会议没有生成转录。',
            action: {
              label: '查看会议',
              onClick: () => {
                router.push(`/meeting-details?id=${meetingId}`);
              }
            },
            duration: 10000,
          });

          // Auto-navigate after a short delay
          setTimeout(() => {
            router.push(`/meeting-details?id=${meetingId}`);
            clearTranscripts()

            // Reset to IDLE after navigation
            setStatus(RecordingStatus.IDLE);
          }, 2000);

        } catch (saveError) {
          console.error('Failed to save meeting to database:', saveError);
          setStatus(RecordingStatus.ERROR, saveError instanceof Error ? saveError.message : '未知错误');
          toast.error('保存会议失败', {
            description: saveError instanceof Error ? saveError.message : '未知错误'
          });
          throw saveError;
        }
      } else {
        // No save needed, go back to IDLE
        setStatus(RecordingStatus.IDLE);
      }

      setIsMeetingActive(false);
      // isRecording already set to false at function start
      setIsRecordingDisabled(false);
    } catch (error) {
      console.error('Error in handleRecordingStop:', error);
      setStatus(RecordingStatus.ERROR, error instanceof Error ? error.message : '未知错误');
      // isRecording already set to false at function start
      setIsRecordingDisabled(false);
    } finally {
      // Always reset the guard flag when done
      stopInProgressRef.current = false;
    }
  }, [
    setIsRecording,
    setIsRecordingDisabled,
    setStatus,
    transcriptsRef,
    flushBuffer,
    clearTranscripts,
    meetingTitle,
    markMeetingAsSaved,
    refetchMeetings,
    setCurrentMeeting,
    setMeetings,
    meetings,
    setIsMeetingActive,
    router,
  ]);

  // Expose handleRecordingStop function to window for Rust callbacks
  const handleRecordingStopRef = useRef(handleRecordingStop);
  useEffect(() => {
    handleRecordingStopRef.current = handleRecordingStop;
  });

  useEffect(() => {
    (window as any).handleRecordingStop = (callApi: boolean = true) => {
      handleRecordingStopRef.current(callApi);
    };

    // Cleanup on unmount
    return () => {
      delete (window as any).handleRecordingStop;
    };
  }, []);

  // Derive summaryStatus from RecordingStatus for backward compatibility
  const summaryStatus: SummaryStatus = status === RecordingStatus.PROCESSING_TRANSCRIPTS ? 'processing' : 'idle';

  return {
    handleRecordingStop,
    isStopping,
    isProcessingTranscript,
    isSavingTranscript,
    summaryStatus,
    setIsStopping: (value: boolean) => {
      setStatus(value ? RecordingStatus.STOPPING : RecordingStatus.IDLE);
    },
  };
}
