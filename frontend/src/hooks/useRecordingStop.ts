import { useEffect, useCallback, useRef } from 'react';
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
import {
  clearRecordingDraft,
  loadRecordingDraft,
  persistRecordingDraftToMeeting,
} from '@/lib/recording-draft';
import {
  buildQwenAsrContextPrompt,
  loadQwenAsrPreferences,
} from '@/lib/qwen-asr-preferences';
import {
  buildEffectiveVocabulary,
  loadTerminologyPreferences,
} from '@/lib/terminology-preferences';
import {
  composeProofreadMeetingContext,
  hasMeetingTerminology,
  readMeetingTerminology,
  readSummaryContext,
} from '@/lib/meeting-notes';
import { loadWorkflowPreferences } from '@/lib/workflow-preferences';
import { runPostTranscriptionPipeline } from '@/lib/post-transcription-pipeline';

type SummaryStatus = 'idle' | 'processing' | 'summarizing' | 'regenerating' | 'completed' | 'error';

interface UseRecordingStopReturn {
  handleRecordingStop: (callApi: boolean) => Promise<void>;
  isStopping: boolean;
  isProcessingTranscript: boolean;
  isSavingTranscript: boolean;
  summaryStatus: SummaryStatus;
  setIsStopping: (value: boolean) => void;
}

const LAST_RECORDING_STORAGE_KEYS = [
  'last_recording_folder_path',
  'last_recording_meeting_name',
  'last_recording_live_transcription',
  'last_recording_meeting_id',
] as const;

function clearLastRecordingSessionStorage() {
  for (const key of LAST_RECORDING_STORAGE_KEYS) {
    sessionStorage.removeItem(key);
  }
}

async function shouldAutoTranscribeAfterRecording(): Promise<boolean> {
  const workflowPrefs = await loadWorkflowPreferences();
  return workflowPrefs.autoTranscribeAfterRecording;
}

/**
 * Custom hook for managing recording stop lifecycle.
 * Handles the complex stop sequence: transcription wait → buffer flush → SQLite save → navigation.
 *
 * Features:
 * - Transcription completion polling (60s max, 500ms interval)
 * - Transcript buffer flush coordination
 * - SQLite meeting save (or reuse of backend-persisted meeting_id for audio-only recordings)
 * - Immediate sidebar refresh before optional offline transcription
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

  // Promise to track recording-stopped event data (fixes race condition with stop_recording / recording-stop-complete)
  const recordingStoppedDataRef = useRef<Promise<void> | null>(null);
  const stoppedPayloadReceivedRef = useRef(false);
  const stoppedPayloadWaiterRef = useRef<(() => void) | null>(null);

  // Set up recording-started and recording-stopped listeners
  useEffect(() => {
    let unlistenStarted: (() => void) | undefined;
    let unlistenStopped: (() => void) | undefined;
    let disposed = false;

    const setupRecordingListeners = async () => {
      try {
        console.log('Setting up recording lifecycle listeners for stop handling...');
        const startedFn = await listen('recording-started', () => {
          clearLastRecordingSessionStorage();
          recordingStoppedDataRef.current = null;
          stoppedPayloadReceivedRef.current = false;
        });

        const stoppedFn = await listen<{
          message: string;
          folder_path?: string;
          meeting_name?: string;
          live_transcription?: boolean;
          meeting_id?: string | null;
        }>('recording-stopped', async (event) => {
          // Create promise that resolves when sessionStorage is set (prevents race condition)
          recordingStoppedDataRef.current = (async () => {
            const { folder_path, meeting_name, live_transcription, meeting_id } = event.payload;

            // Store folder_path, meeting_name, live_transcription, and backend-persisted meeting_id
            if (folder_path) {
              sessionStorage.setItem('last_recording_folder_path', folder_path);
            } else {
              sessionStorage.removeItem('last_recording_folder_path');
            }
            if (meeting_name) {
              sessionStorage.setItem('last_recording_meeting_name', meeting_name);
            } else {
              sessionStorage.removeItem('last_recording_meeting_name');
            }
            if (typeof live_transcription === 'boolean') {
              sessionStorage.setItem('last_recording_live_transcription', String(live_transcription));
            } else {
              sessionStorage.removeItem('last_recording_live_transcription');
            }
            if (meeting_id) {
              sessionStorage.setItem('last_recording_meeting_id', meeting_id);
            } else {
              sessionStorage.removeItem('last_recording_meeting_id');
            }

            stoppedPayloadReceivedRef.current = true;
            if (stoppedPayloadWaiterRef.current) {
              const resolve = stoppedPayloadWaiterRef.current;
              stoppedPayloadWaiterRef.current = null;
              resolve();
            }
          })();
        });

        if (disposed) {
          startedFn();
          stoppedFn();
        } else {
          unlistenStarted = startedFn;
          unlistenStopped = stoppedFn;
          console.log('Recording stopped listener setup complete');
        }
      } catch (error) {
        console.error('Failed to setup recording stopped listener:', error);
      }
    };

    setupRecordingListeners();

    return () => {
      disposed = true;
      console.log('Cleaning up recording stopped listener...');
      unlistenStarted?.();
      unlistenStopped?.();
      if (stoppedPayloadWaiterRef.current) {
        const resolve = stoppedPayloadWaiterRef.current;
        stoppedPayloadWaiterRef.current = null;
        resolve();
      }
    };
  }, [router]);

  // Main recording stop handler
  const handleRecordingStop = useCallback(async (isCallApi: boolean) => {
    // Guard: prevent duplicate/concurrent stop calls
    if (stopInProgressRef.current) {
      return;
    }
    stopInProgressRef.current = true;

    // Wait for recording-stopped event payload if stop_recording resolved slightly ahead of the event
    if (recordingStoppedDataRef.current) {
      await recordingStoppedDataRef.current;
    } else if (
      !stoppedPayloadReceivedRef.current &&
      sessionStorage.getItem('last_recording_meeting_id') === null &&
      sessionStorage.getItem('last_recording_folder_path') === null &&
      sessionStorage.getItem('last_recording_live_transcription') === null
    ) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (stoppedPayloadWaiterRef.current === done) {
            stoppedPayloadWaiterRef.current = null;
          }
          resolve();
        }, 1500);
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        stoppedPayloadWaiterRef.current = done;
      });
      if (recordingStoppedDataRef.current) {
        await recordingStoppedDataRef.current;
      }
    }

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

      // Save to SQLite (or reuse meeting_id already persisted by backend for audio-only recordings)
      if (isCallApi && transcriptionComplete == true) {
        setStatus(RecordingStatus.SAVING, '正在将会议保存到数据库…');

        // Get fresh transcript state (ALL transcripts including late ones)
        const freshTranscripts = [...transcriptsRef.current];

        // Get folder_path, meeting_name, and optional backend-persisted meeting_id from recording-stopped event
        const folderPath = sessionStorage.getItem('last_recording_folder_path');
        const savedMeetingName = sessionStorage.getItem('last_recording_meeting_name');
        const persistedMeetingId = sessionStorage.getItem('last_recording_meeting_id');
        const recordingDraft = loadRecordingDraft();
        const draftTitle = recordingDraft.title.trim();
        const effectiveTitle = draftTitle || savedMeetingName || meetingTitle || '新会议';

        console.log('💾 Finalizing meeting persistence...', {
          persisted_meeting_id: persistedMeetingId,
          transcript_count: freshTranscripts.length,
          meeting_name: effectiveTitle,
          folder_path: folderPath,
        });

        try {
          let meetingId = persistedMeetingId;
          if (!meetingId) {
            const responseData = await storageService.saveMeeting(
              effectiveTitle,
              freshTranscripts,
              folderPath
            );
            meetingId = responseData.meeting_id;
          }

          if (!meetingId) {
            throw new Error('保存操作未返回会议 ID');
          }

          // Persist any meeting info captured on the recording workbench (title, topics,
          // participants, background, reference files, and per-meeting terminology).
          await persistRecordingDraftToMeeting(meetingId, recordingDraft, {
            updateTitle: Boolean(persistedMeetingId && draftTitle),
          });
          clearRecordingDraft();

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
          clearLastRecordingSessionStorage();
          stoppedPayloadReceivedRef.current = false;
          recordingStoppedDataRef.current = null;
          sessionStorage.removeItem('indexeddb_current_meeting_id');

          // Immediately refresh sidebar meetings list BEFORE any optional offline transcription
          // so the recording appears in "会议笔记" right away.
          await refetchMeetings();
          setCurrentMeeting({ id: meetingId, title: effectiveTitle });

          let transcriptCount = freshTranscripts.length;
          let autoTranscribeAfterRecording = false;
          if (!wasLiveTranscription) {
            autoTranscribeAfterRecording = await shouldAutoTranscribeAfterRecording();
            if (autoTranscribeAfterRecording) {
              setStatus(RecordingStatus.PROCESSING_TRANSCRIPTS, '录音已保存，正在转录…');
              try {
                if (!folderPath) throw new Error('未找到本次录音的保存目录。');

                const [transcriptConfig, globalTerm, meetingTerm, summaryCtx] = await Promise.all([
                  invoke<{ provider?: string; model?: string } | null>('api_get_transcript_config').catch(() => null),
                  loadTerminologyPreferences(),
                  readMeetingTerminology(meetingId).catch(() => null),
                  readSummaryContext(meetingId).catch(() => null),
                ]);

                const qwenPrefs = loadQwenAsrPreferences();
                const useQwenAsr =
                  transcriptConfig?.provider === 'qwen_asr' ||
                  (!transcriptConfig?.provider && qwenPrefs.preferredEngine === 'qwen_asr');

                const selectedLanguage =
                  typeof window !== 'undefined' ? localStorage.getItem('primaryLanguage') : null;
                const languageArg =
                  selectedLanguage && selectedLanguage !== 'auto' && selectedLanguage !== 'auto-translate'
                    ? selectedLanguage
                    : null;

                let contextPrompt: string | null = null;
                if (useQwenAsr) {
                  const effectiveTerm =
                    meetingTerm && hasMeetingTerminology(meetingTerm)
                      ? {
                          ...globalTerm,
                          selectedIndustries: meetingTerm.selectedIndustries,
                          customTerms: meetingTerm.customTerms,
                        }
                      : globalTerm;
                  const { industryNames, vocabulary } = buildEffectiveVocabulary(effectiveTerm);
                  const builtContext = buildQwenAsrContextPrompt({
                    meetingContext: summaryCtx ? composeProofreadMeetingContext(summaryCtx) : '',
                    industryNames,
                    vocabularyTerms: vocabulary,
                  });
                  contextPrompt = builtContext.trim() ? builtContext : null;
                }

                const result = await invoke<{ segments_count: number }>('transcribe_saved_recording', {
                  meetingId,
                  meetingFolderPath: folderPath,
                  language: languageArg,
                  provider: useQwenAsr ? 'qwen_asr' : (transcriptConfig?.provider || null),
                  model: useQwenAsr ? qwenPrefs.modelId : (transcriptConfig?.model || null),
                  qwenAsrEndpoint: useQwenAsr ? qwenPrefs.endpoint : null,
                  contextPrompt,
                });
                transcriptCount = result.segments_count;
              } catch (error) {
                toast.warning('自动转录未完成', {
                  description: `会议已保存。${error instanceof Error ? error.message : String(error)}`,
                });
              }
              await refetchMeetings();
            }
          } else {
            // 批量转录完成后会自行触发说话人识别。
            void invoke('api_run_diarization', { meetingId }).catch((error) => {
              console.warn('Failed to start speaker diarization:', error);
            });
          }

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
            setCurrentMeeting({ id: meetingId, title: effectiveTitle });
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

          // Run post-transcription automation pipeline:
          // 1) Automatic LLM terminology calibration (if enabled)
          // 2) Automatic AI summary generation (if enabled, using calibrated transcripts)
          let pipelineResult = null;
          if (transcriptCount > 0) {
            pipelineResult = await runPostTranscriptionPipeline({
              meetingId,
              segmentsCount: transcriptCount,
              onStageChange: (_stage, message) => {
                setStatus(RecordingStatus.PROCESSING_TRANSCRIPTS, message);
              },
            });

            if (pipelineResult.proofreadError) {
              toast.warning('自动术语校准未完成', {
                description: `${pipelineResult.proofreadError}。进入会议详情后可手动重新校准。`,
              });
            }
          }

          // Mark as completed
          setStatus(RecordingStatus.COMPLETED);

          // Show success toast with navigation option
          let toastDescription = transcriptCount > 0
            ? `已保存 ${transcriptCount} 条转录。`
            : (!wasLiveTranscription && !autoTranscribeAfterRecording)
              ? '录音文件已保存到会议笔记，进入会议详情后可播放或选择模型转录。'
              : '本次会议没有生成转录。';

          if (transcriptCount > 0 && pipelineResult) {
            const extras: string[] = [];
            if (pipelineResult.proofreadSucceeded) {
              extras.push(
                pipelineResult.proofreadUpdatedSegments > 0
                  ? `已自动校准 ${pipelineResult.proofreadUpdatedSegments} 条术语`
                  : '术语校准已完成'
              );
            }
            if (pipelineResult.summaryStarted) {
              extras.push('正在后台自动生成摘要');
            }
            if (extras.length > 0) {
              toastDescription = `已保存 ${transcriptCount} 条转录（${extras.join('，')}）。`;
            }
          }

          toast.success('录音已保存！', {
            description: toastDescription,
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
            clearTranscripts();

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
