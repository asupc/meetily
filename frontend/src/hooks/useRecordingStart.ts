import { t } from '@/lib/i18n';
import {
  isRecordingAlreadyInProgress,
  isRecordingStartTimedOut,
  TRANSCRIPTION_RUNTIME_START_ERROR_CODE,
  translateError,
} from '@/lib/i18n/errorCodes';
import { useState, useEffect, useCallback, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useTranscripts } from '@/contexts/TranscriptContext';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';
import { useConfig } from '@/contexts/ConfigContext';
import { useRecordingState, RecordingStatus } from '@/contexts/RecordingStateContext';
import { recordingService } from '@/services/recordingService';
import { showRecordingNotification } from '@/lib/recordingNotification';
import {
  getProviderCommands,
  hasDownloadingModel,
  type ModelWithStatus,
} from '@/lib/transcription-model-readiness';
import {
  buildQwenAsrContextPrompt,
  loadQwenAsrPreferences,
  syncQwenAsrPreferencesToStore,
  type QwenAsrHealth,
} from '@/lib/qwen-asr-preferences';
import { loadRecordingDraft } from '@/lib/recording-draft';
import {
  buildEffectiveVocabulary,
  loadTerminologyPreferences,
} from '@/lib/terminology-preferences';
import { toast } from 'sonner';

const TRANSCRIPTION_RUNTIME_USER_MESSAGE = t('error.transcriptionRuntimeInit');

const isTranscriptionRuntimeStartError = (error: unknown) =>
  String(error) === TRANSCRIPTION_RUNTIME_START_ERROR_CODE;

interface UseRecordingStartReturn {
  handleRecordingStart: () => Promise<void>;
  isAutoStarting: boolean;
}

interface TranscriptConfig {
  provider?: string;
}

/**
 * Custom hook for managing recording start lifecycle.
 * Handles both manual start (button click) and auto-start (from sidebar navigation).
 *
 * Features:
 * - Meeting title generation (format: Meeting DD_MM_YY_HH_MM_SS)
 * - Transcript clearing on start
 * - Recording notification display
 * - Auto-start from sidebar via sessionStorage flag
 */
export function useRecordingStart(
  isRecording: boolean,
  setIsRecording: (value: boolean) => void,
  showModal?: (name: 'modelSelector', message?: string) => void
): UseRecordingStartReturn {
  const [isAutoStarting, setIsAutoStarting] = useState(false);

  // Synchronous latch: a rapid double-click re-enters handleRecordingStart
  // before any state update lands, so an async/state guard can't stop it.
  const isStartingRef = useRef(false);

  const { clearTranscripts, setMeetingTitle } = useTranscripts();
  const { setIsMeetingActive } = useSidebar();
  const { selectedDevices } = useConfig();
  const { setStatus } = useRecordingState();

  // Generate meeting title with timestamp
  const generateMeetingTitle = useCallback(() => {
    const now = new Date();
    const day = String(now.getDate()).padStart(2, '0');
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const year = String(now.getFullYear()).slice(-2);
    const hours = String(now.getHours()).padStart(2, '0');
    const minutes = String(now.getMinutes()).padStart(2, '0');
    const seconds = String(now.getSeconds()).padStart(2, '0');
    return `Meeting ${day}_${month}_${year}_${hours}_${minutes}_${seconds}`;
  }, []);

  const getTranscriptionProvider = useCallback(async (): Promise<string> => {
    try {
      const config = await invoke<TranscriptConfig | null>('api_get_transcript_config');
      return config?.provider || 'localWhisper';
    } catch (error) {
      console.error('Failed to load transcription provider:', error);
      return 'localWhisper';
    }
  }, []);

  // Check the selected local transcription provider, not a hardcoded engine.
  const checkTranscriptionModelReady = useCallback(async (): Promise<boolean> => {
    try {
      const provider = await getTranscriptionProvider();
      const commands = getProviderCommands(provider);

      if (commands) {
        await invoke(commands.initialize);
        return await invoke<boolean>(commands.hasAvailableModels);
      }

      console.error(`Unsupported transcription provider: ${provider}`);
      return false;
    } catch (error) {
      console.error('Failed to check transcription model status:', error);
      return false;
    }
  }, [getTranscriptionProvider]);

  // Check download status for the selected local transcription provider.
  const checkIfModelDownloading = useCallback(async (): Promise<boolean> => {
    try {
      const provider = await getTranscriptionProvider();
      const commands = getProviderCommands(provider);
      if (!commands) return false;

      const models = await invoke<ModelWithStatus[]>(commands.getAvailableModels);
      return hasDownloadingModel(models);
    } catch (error) {
      console.error('Failed to check model download status:', error);
      return false; // Default to not downloading (will show error + modal)
    }
  }, [getTranscriptionProvider]);

  // Sync current meeting draft + terminology into Rust for live Qwen3-ASR contextual biasing,
  // and only show a non-blocking fallback notice when live transcription IS enabled but unavailable.
  const prepareLiveTranscriptionBeforeStart = useCallback(async () => {
    try {
      const prefs = await invoke<{ live_transcription?: boolean }>('get_recording_preferences');
      if (!prefs?.live_transcription) {
        // Pure audio-only mode requested by user — no live model readiness warning needed.
        return;
      }

      const provider = await getTranscriptionProvider();
      if (provider === 'qwen_asr') {
        const qwenPrefs = loadQwenAsrPreferences();
        await syncQwenAsrPreferencesToStore(qwenPrefs);

        // Push current workbench draft & terminology to Rust so Qwen3-ASR biases live chunks
        try {
          const [draft, globalTerm] = await Promise.all([
            Promise.resolve(loadRecordingDraft()),
            loadTerminologyPreferences(),
          ]);
          const effectiveIndustries =
            draft.selectedIndustries.length > 0
              ? draft.selectedIndustries
              : globalTerm.selectedIndustries;
          const effectiveCustomTerms = draft.customTerms.trim() || globalTerm.customTerms;
          const { industryNames, vocabulary } = buildEffectiveVocabulary({
            selectedIndustries: effectiveIndustries,
            customTerms: effectiveCustomTerms,
            autoProofreadAfterTranscription: globalTerm.autoProofreadAfterTranscription,
          });
          const meetingContext = [draft.title.trim(), draft.topics.trim(), draft.background.trim()]
            .filter(Boolean)
            .join('\n');
          const contextPrompt = buildQwenAsrContextPrompt({
            meetingContext,
            industryNames,
            vocabularyTerms: vocabulary,
          });
          await invoke('set_live_asr_context_command', {
            context: contextPrompt || null,
          });
        } catch (ctxErr) {
          console.warn('Failed to sync live Qwen3-ASR context before start:', ctxErr);
        }

        try {
          const health = await invoke<QwenAsrHealth>('check_qwen_asr_health_command', {
            endpoint: qwenPrefs.endpoint,
          });
          if (health.ready) return;
          toast.info('已自动回退为纯录音模式', {
            description: health.loading
              ? '本地 Qwen3-ASR 模型正在加载中，本次将先保存录音，结束后可自动或手动转录。'
              : `本地 Qwen3-ASR 服务未就绪（${health.error || '请检查设置'}），本次将先保存录音。`,
            duration: 6000,
          });
        } catch {
          toast.info('已自动回退为纯录音模式', {
            description: '本地 Qwen3-ASR 服务尚未启动，可前往「设置 → 转录」启动服务；本次录音结束后仍可自动或手动转录。',
            duration: 6000,
          });
        }
        return;
      }

      const modelReady = await checkTranscriptionModelReady();
      if (modelReady) return;

      const isDownloading = await checkIfModelDownloading();
      if (isDownloading) {
        toast.info('已进入纯录音模式', {
          description: '转录模型正在下载中，录音结束后可在会议详情中选择模型转录。',
          duration: 5000,
        });
      } else {
        toast.info('已进入纯录音模式', {
          description: '当前未下载转录模型，本次仅保存录音，结束后可选择模型进行转录。',
          duration: 5000,
        });
      }
    } catch (error) {
      console.warn('Failed to preflight live transcription readiness:', error);
    }
  }, [getTranscriptionProvider, checkTranscriptionModelReady, checkIfModelDownloading]);

  // Handle manual recording start (from button click)
  const handleRecordingStart = useCallback(async () => {
    if (isStartingRef.current) {
      console.log('handleRecordingStart ignored - start already in progress');
      return;
    }
    isStartingRef.current = true;
    try {
      console.log('handleRecordingStart called - checking selected transcription model status');

      // Allow recording even if no transcription model/service is ready yet.
      await prepareLiveTranscriptionBeforeStart();

      const randomTitle = generateMeetingTitle();
      setMeetingTitle(randomTitle);

      // Set STARTING status before initiating backend recording
      setStatus(RecordingStatus.STARTING, '正在初始化录音…');

      // Start the actual backend recording
      console.log('Starting backend recording with meeting:', randomTitle);
      await recordingService.startRecordingWithDevices(
        selectedDevices?.micDevice || null,
        selectedDevices?.systemDevice || null,
        randomTitle
      );
      console.log('Backend recording started successfully');

      // Update state after successful backend start
      // Note: RECORDING status will be set by RecordingStateContext event listener
      console.log('Setting isRecordingState to true');
      setIsRecording(true); // This will also update the sidebar via the useEffect
      clearTranscripts(); // Clear previous transcripts when starting new recording
      setIsMeetingActive(true);

      // Show recording notification if enabled
      await showRecordingNotification();
    } catch (error) {
      console.error('Failed to start recording:', error);
      const errorMsg = error instanceof Error ? error.message : String(error);

      // A racing second start that lost to a live recording must not clobber
      // the running recording's state. The winning start is live, so reflect
      // RECORDING here — leaving STARTING latched would keep the Stop button
      // disabled forever, since it's gated on isStartingRecording.
      if (isRecordingAlreadyInProgress(errorMsg)) {
        console.warn('Start rejected because recording is already active - leaving live recording state untouched');
        setStatus(RecordingStatus.RECORDING);
        return;
      }

      const isRuntimeError = isTranscriptionRuntimeStartError(error);
      if (isRecordingStartTimedOut(errorMsg)) {
        toast.error('录音启动超时，请重试');
      }

      setStatus(RecordingStatus.ERROR, isRuntimeError
        ? TRANSCRIPTION_RUNTIME_USER_MESSAGE
        : errorMsg);
      setIsRecording(false); // Reset state on error
      if (isRuntimeError) return;
      // Re-throw so RecordingControls can handle device-specific errors
      throw error;
    } finally {
      isStartingRef.current = false;
    }
  }, [generateMeetingTitle, setMeetingTitle, setIsRecording, clearTranscripts, setIsMeetingActive, prepareLiveTranscriptionBeforeStart, selectedDevices, setStatus]);

  // Check for autoStartRecording flag and start recording automatically
  useEffect(() => {
    const checkAutoStartRecording = async () => {
      if (typeof window !== 'undefined') {
        const shouldAutoStart = sessionStorage.getItem('autoStartRecording');
        if (shouldAutoStart === 'true' && !isRecording && !isAutoStarting) {
          console.log('Auto-starting recording from navigation...');
          setIsAutoStarting(true);
          sessionStorage.removeItem('autoStartRecording'); // Clear the flag

          // Allow recording even if no transcription model/service is ready yet.
          await prepareLiveTranscriptionBeforeStart();

          // Start the actual backend recording
          try {
            // Generate meeting title
            const generatedMeetingTitle = generateMeetingTitle();

            // Set STARTING status before initiating backend recording
            setStatus(RecordingStatus.STARTING, '正在初始化录音…');

            console.log('Auto-starting backend recording with meeting:', generatedMeetingTitle);
            const result = await recordingService.startRecordingWithDevices(
              selectedDevices?.micDevice || null,
              selectedDevices?.systemDevice || null,
              generatedMeetingTitle
            );
            console.log('Auto-start backend recording result:', result);

            // Update UI state after successful backend start
            // Note: RECORDING status will be set by RecordingStateContext event listener
            setMeetingTitle(generatedMeetingTitle);
            setIsRecording(true);
            clearTranscripts();
            setIsMeetingActive(true);

            // Show recording notification if enabled
            await showRecordingNotification();
          } catch (error) {
            console.error('Failed to auto-start recording:', error);
            const errorMsg = error instanceof Error ? error.message : String(error);
            if (isRecordingAlreadyInProgress(errorMsg)) {
              // Benign race — another start won and is live; skip ERROR/alert.
              setStatus(RecordingStatus.RECORDING);
            } else {
              const isRuntimeError = isTranscriptionRuntimeStartError(error);
              setStatus(RecordingStatus.ERROR, isRuntimeError
                ? TRANSCRIPTION_RUNTIME_USER_MESSAGE
                : errorMsg);
              if (!isRuntimeError) {
                alert(`无法开始录音。\n\n${errorMsg}`);
              }
            }
          } finally {
            setIsAutoStarting(false);
          }
        }
      }
    };

    checkAutoStartRecording();
  }, [
    isRecording,
    isAutoStarting,
    selectedDevices,
    generateMeetingTitle,
    setMeetingTitle,
    setIsRecording,
    clearTranscripts,
    setIsMeetingActive,
    prepareLiveTranscriptionBeforeStart,
    setStatus,
  ]);

  // Listen for direct recording trigger from sidebar when already on home page
  useEffect(() => {
    const handleDirectStart = async () => {
      if (isRecording || isAutoStarting) {
        console.log('Recording already in progress, ignoring direct start event');
        return;
      }

      console.log('Direct start from sidebar - checking selected transcription model status');
      setIsAutoStarting(true);

      // Allow recording even if no transcription model/service is ready yet.
      await prepareLiveTranscriptionBeforeStart();

      try {
        // Generate meeting title
        const generatedMeetingTitle = generateMeetingTitle();

        // Set STARTING status before initiating backend recording
        setStatus(RecordingStatus.STARTING, '正在初始化录音…');

        console.log('Starting backend recording with meeting:', generatedMeetingTitle);
        const result = await recordingService.startRecordingWithDevices(
          selectedDevices?.micDevice || null,
          selectedDevices?.systemDevice || null,
          generatedMeetingTitle
        );
        console.log('Backend recording result:', result);

        // Update UI state after successful backend start
        // Note: RECORDING status will be set by RecordingStateContext event listener
        setMeetingTitle(generatedMeetingTitle);
        setIsRecording(true);
        clearTranscripts();
        setIsMeetingActive(true);

        // Show recording notification if enabled
        await showRecordingNotification();
      } catch (error) {
        console.error('Failed to start recording from sidebar:', error);
        const errorMsg = error instanceof Error ? error.message : String(error);
        if (isRecordingAlreadyInProgress(errorMsg)) {
          // Benign race — another start won and is live; skip ERROR/alert.
          setStatus(RecordingStatus.RECORDING);
        } else {
          const isRuntimeError = isTranscriptionRuntimeStartError(error);
          setStatus(RecordingStatus.ERROR, isRuntimeError
            ? TRANSCRIPTION_RUNTIME_USER_MESSAGE
            : errorMsg);
          if (!isRuntimeError) {
            alert(`无法开始录音。\n\n${errorMsg}`);
          }
        }
      } finally {
        setIsAutoStarting(false);
      }
    };

    window.addEventListener('start-recording-from-sidebar', handleDirectStart);

    return () => {
      window.removeEventListener('start-recording-from-sidebar', handleDirectStart);
    };
  }, [
    isRecording,
    isAutoStarting,
    selectedDevices,
    generateMeetingTitle,
    setMeetingTitle,
    setIsRecording,
    clearTranscripts,
    setIsMeetingActive,
    prepareLiveTranscriptionBeforeStart,
    setStatus,
  ]);

  return {
    handleRecordingStart,
    isAutoStarting,
  };
}
