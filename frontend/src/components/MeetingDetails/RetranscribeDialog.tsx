import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { RefreshCw, Loader2, AlertCircle, X, Download, Play, Settings, FileText, Sparkles } from 'lucide-react';
import { Switch } from '../ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { Button } from '../ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui/select';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { toast } from 'sonner';
import { useConfig } from '@/contexts/ConfigContext';
import { LANGUAGES } from '@/constants/languages';
import { useTranscriptionModels, ModelOption } from '@/hooks/useTranscriptionModels';
import { TerminologySelector } from '@/components/TerminologySelector';
import {
  DEFAULT_TERMINOLOGY_PREFERENCES,
  TerminologyPreferences,
  buildEffectiveVocabulary,
  loadTerminologyPreferences,
  saveTerminologyPreferences,
} from '@/lib/terminology-preferences';
import {
  buildQwenAsrContextPrompt,
  DEFAULT_QWEN_ASR_ENDPOINT,
  DEFAULT_QWEN_ASR_MODEL,
  DEFAULT_QWEN_ASR_SOURCE,
  loadQwenAsrPreferences,
  QwenAsrDownloadSource,
  QwenAsrHealth,
  QwenAsrManagerStatus,
  saveQwenAsrPreferences,
} from '@/lib/qwen-asr-preferences';
import {
  composeProofreadMeetingContext,
  hasMeetingTerminology,
  readMeetingTerminology,
  readSummaryContext,
  saveMeetingTerminology,
  type SummaryContext,
} from '@/lib/meeting-notes';
import {
  loadWorkflowPreferences,
  saveWorkflowPreferences,
} from '@/lib/workflow-preferences';
import { runPostTranscriptionPipeline } from '@/lib/post-transcription-pipeline';

interface RetranscribeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meetingId: string;
  meetingFolderPath: string | null;
  hasExistingTranscripts?: boolean;
  onComplete?: () => Promise<void> | void;
  onAutoSummaryRequested?: (context: SummaryContext) => Promise<void>;
}

interface RetranscriptionProgress {
  meeting_id: string;
  stage: string;
  progress_percentage: number;
  message: string;
}

interface RetranscriptionResult {
  meeting_id: string;
  segments_count: number;
  duration_seconds: number;
  language: string | null;
}

interface RetranscriptionError {
  meeting_id: string;
  error: string;
}

interface ProofreadProgressEvent {
  meeting_id: string;
  current_batch: number;
  total_batches: number;
  progress_percentage: number;
  message: string;
}

type DialogPhase = 'idle' | 'transcribing' | 'proofreading';

function formatRetranscriptionError(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.includes('ERR_RETRANSCRIPTION_ALREADY_IN_PROGRESS')) {
    return '当前已有转录任务正在后台运行，请等待其完成或先取消该任务后再试。';
  }
  if (trimmed === 'Retranscription cancelled' || trimmed === '重新转录已取消') {
    return '转录已取消';
  }
  return trimmed;
}

export function RetranscribeDialog({
  open,
  onOpenChange,
  meetingId,
  meetingFolderPath,
  hasExistingTranscripts = true,
  onComplete,
  onAutoSummaryRequested,
}: RetranscribeDialogProps) {
  const router = useRouter();
  const { selectedLanguage, transcriptModelConfig } = useConfig();
  const [phase, setPhase] = useState<DialogPhase>('idle');
  const [progress, setProgress] = useState<RetranscriptionProgress | null>(null);
  const [busyOtherJob, setBusyOtherJob] = useState<RetranscriptionProgress | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedLang, setSelectedLang] = useState(selectedLanguage || 'auto');
  const [termPrefs, setTermPrefs] = useState<TerminologyPreferences>(
    DEFAULT_TERMINOLOGY_PREFERENCES
  );
  const [autoGenerateSummary, setAutoGenerateSummary] = useState<boolean>(false);
  const [meetingContextPrompt, setMeetingContextPrompt] = useState<string>('');
  const [asrBackend, setAsrBackend] = useState<'builtin' | 'qwen_asr'>('builtin');
  const [qwenAsrEndpoint, setQwenAsrEndpoint] = useState<string>(DEFAULT_QWEN_ASR_ENDPOINT);
  const [qwenModelId, setQwenModelId] = useState<string>(DEFAULT_QWEN_ASR_MODEL);
  const [qwenDownloadSource, setQwenDownloadSource] = useState<QwenAsrDownloadSource>(
    DEFAULT_QWEN_ASR_SOURCE
  );
  const [qwenManagerStatus, setQwenManagerStatus] = useState<QwenAsrManagerStatus | null>(null);
  const [qwenAsrHealth, setQwenAsrHealth] = useState<QwenAsrHealth | null>(null);
  const [qwenAsrCheckError, setQwenAsrCheckError] = useState<string | null>(null);
  const [checkingQwenAsr, setCheckingQwenAsr] = useState(false);
  const [startingQwenServer, setStartingQwenServer] = useState(false);

  const isProcessing = phase !== 'idle';

  // Use centralized model fetching hook
  const {
    availableModels,
    selectedModelKey,
    setSelectedModelKey,
    loadingModels,
    fetchModels,
    resetSelection,
  } = useTranscriptionModels(transcriptModelConfig);

  // Stable refs for callbacks and latest terminology preferences to avoid listener re-registration
  const onCompleteRef = useRef(onComplete);
  const onOpenChangeRef = useRef(onOpenChange);
  const onAutoSummaryRef = useRef(onAutoSummaryRequested);
  const termPrefsRef = useRef(termPrefs);
  const autoSummaryRef = useRef(autoGenerateSummary);
  const meetingContextRef = useRef(meetingContextPrompt);
  const phaseRef = useRef<DialogPhase>(phase);
  useEffect(() => { onCompleteRef.current = onComplete; }, [onComplete]);
  useEffect(() => { onOpenChangeRef.current = onOpenChange; }, [onOpenChange]);
  useEffect(() => { onAutoSummaryRef.current = onAutoSummaryRequested; }, [onAutoSummaryRequested]);
  useEffect(() => { termPrefsRef.current = termPrefs; }, [termPrefs]);
  useEffect(() => { autoSummaryRef.current = autoGenerateSummary; }, [autoGenerateSummary]);
  useEffect(() => { meetingContextRef.current = meetingContextPrompt; }, [meetingContextPrompt]);
  useEffect(() => { phaseRef.current = phase; }, [phase]);

  // Track previous open state to only reset on closed→open transition
  const prevOpenRef = useRef(false);

  // Helper to get selected model details (memoized)
  const selectedModelDetails = useMemo((): ModelOption | undefined => {
    if (!selectedModelKey) return undefined;
    const colonIndex = selectedModelKey.indexOf(':');
    if (colonIndex === -1) return undefined;
    const provider = selectedModelKey.slice(0, colonIndex);
    const name = selectedModelKey.slice(colonIndex + 1);
    return availableModels.find(m => m.provider === provider && m.name === name);
  }, [selectedModelKey, availableModels]);

  // Reset state when dialog transitions from closed to open, and attach to any active backend job
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (open && !wasOpen) {
      resetSelection();
      setPhase('idle');
      setProgress(null);
      setBusyOtherJob(null);
      setIsCancelling(false);
      setError(null);
      setSelectedLang(selectedLanguage || 'auto');

      // Check if a transcription job is already running in the backend
      invoke<RetranscriptionProgress | null>('get_retranscription_status_command')
        .then((active) => {
          if (!active) return;
          if (active.meeting_id === meetingId) {
            setPhase('transcribing');
            setProgress(active);
          } else {
            setBusyOtherJob(active);
          }
        })
        .catch(() => {
          // Ignore outside Tauri
        });

      const qwenPrefs = loadQwenAsrPreferences();
      setQwenAsrEndpoint(qwenPrefs.endpoint);
      setQwenModelId(qwenPrefs.modelId);
      setQwenDownloadSource(qwenPrefs.downloadSource);
      setAsrBackend(qwenPrefs.preferredEngine === 'qwen_asr' ? 'qwen_asr' : 'builtin');
      setQwenManagerStatus(null);
      setQwenAsrHealth(null);
      setQwenAsrCheckError(null);
      setStartingQwenServer(false);

      // Fetch available models, global terminology/workflow preferences & per-meeting saved info
      fetchModels();
      Promise.all([
        loadTerminologyPreferences(),
        loadWorkflowPreferences(),
        readMeetingTerminology(meetingId).catch(() => null),
        readSummaryContext(meetingId).catch(() => null),
      ]).then(([globalPrefs, workflowPrefs, meetingTerm, summaryCtx]) => {
        if (meetingTerm && hasMeetingTerminology(meetingTerm)) {
          setTermPrefs({
            ...globalPrefs,
            selectedIndustries: meetingTerm.selectedIndustries,
            customTerms: meetingTerm.customTerms,
          });
        } else {
          setTermPrefs(globalPrefs);
        }
        setAutoGenerateSummary(workflowPrefs.autoGenerateSummaryAfterTranscription);
        setMeetingContextPrompt(
          summaryCtx ? composeProofreadMeetingContext(summaryCtx) : ''
        );
      });
    }
  }, [open, meetingId, selectedLanguage, transcriptModelConfig, fetchModels, resetSelection]);

  // Listen for retranscription & post-transcription proofread events
  useEffect(() => {
    if (!open) return;

    const unlisteners: UnlistenFn[] = [];
    const cleanedUpRef = { current: false };

    const setupListeners = async () => {
      // Progress events (speech recognition)
      const unlistenProgress = await listen<RetranscriptionProgress>(
        'retranscription-progress',
        (event) => {
          if (event.payload.meeting_id === meetingId) {
            if (phaseRef.current !== 'proofreading') {
              setPhase('transcribing');
              setProgress(event.payload);
            }
          } else {
            setBusyOtherJob(event.payload);
          }
        }
      );
      if (cleanedUpRef.current) {
        unlistenProgress();
        return;
      }
      unlisteners.push(unlistenProgress);

      // Progress events (post-transcription terminology proofread)
      const unlistenProofreadProgress = await listen<ProofreadProgressEvent>(
        'transcript-proofread-progress',
        (event) => {
          if (event.payload.meeting_id === meetingId && phaseRef.current === 'proofreading') {
            setProgress({
              meeting_id: meetingId,
              stage: `术语校对 (${event.payload.current_batch}/${event.payload.total_batches})`,
              progress_percentage: event.payload.progress_percentage,
              message: event.payload.message,
            });
          }
        }
      );
      if (cleanedUpRef.current) {
        unlistenProofreadProgress();
        unlisteners.forEach(u => u());
        return;
      }
      unlisteners.push(unlistenProofreadProgress);

      // Completion event
      const unlistenComplete = await listen<RetranscriptionResult>(
        'retranscription-complete',
        async (event) => {
          if (event.payload.meeting_id !== meetingId) {
            setBusyOtherJob((prev) =>
              prev?.meeting_id === event.payload.meeting_id ? null : prev
            );
            setIsCancelling(false);
            return;
          }

          setIsCancelling(false);
          const segmentsCount = event.payload.segments_count;
          const currentTermPrefs = termPrefsRef.current;
          const currentMeetingContext = meetingContextRef.current.trim();
          const shouldAutoSummary = autoSummaryRef.current;

          // Run unified post-transcription pipeline (auto proofread -> auto summary)
          const pipelineResult = await runPostTranscriptionPipeline({
            meetingId,
            segmentsCount,
            terminologyOverride: currentTermPrefs,
            autoProofreadOverride: currentTermPrefs.autoProofreadAfterTranscription,
            autoSummaryOverride: shouldAutoSummary,
            meetingContextOverride: currentMeetingContext,
            onStageChange: (stage, message) => {
              if (stage === 'proofreading') {
                setPhase('proofreading');
                setProgress({
                  meeting_id: meetingId,
                  stage: '术语校对',
                  progress_percentage: 5,
                  message,
                });
              } else if (stage === 'summarizing') {
                setProgress({
                  meeting_id: meetingId,
                  stage: '自动生成摘要',
                  progress_percentage: 95,
                  message,
                });
              }
            },
            triggerInPageSummary: onAutoSummaryRef.current
              ? async (ctx) => {
                  // Refresh transcripts first so UI displays calibrated text before summary starts
                  await onCompleteRef.current?.();
                  await onAutoSummaryRef.current?.(ctx);
                }
              : undefined,
          });

          setPhase('idle');

          if (pipelineResult.proofreadError) {
            toast.warning(
              `转录已完成（${segmentsCount} 条），但自动术语校对未完成：${pipelineResult.proofreadError}。可随时点击「术语校对」重试。`
            );
          } else if (pipelineResult.proofreadCancelled) {
            toast.info(
              pipelineResult.summaryStarted
                ? `转录已完成（${segmentsCount} 条），已跳过术语校对，正在自动生成摘要。`
                : `转录已完成（${segmentsCount} 条），已跳过自动术语校对。`
            );
          } else {
            const notes: string[] = [];
            if (pipelineResult.proofreadSucceeded) {
              notes.push(
                pipelineResult.proofreadUpdatedSegments > 0
                  ? `已自动校对修正 ${pipelineResult.proofreadUpdatedSegments} 条术语片段`
                  : '行业术语校对已完成'
              );
            }
            if (pipelineResult.summaryStarted) {
              notes.push('已自动开始生成摘要');
            }
            toast.success(
              notes.length > 0
                ? `转录完成（${segmentsCount} 条），${notes.join('，')}。`
                : `转录完成！已生成 ${segmentsCount} 条转录片段。`
            );
          }

          await onCompleteRef.current?.();
          onOpenChangeRef.current(false);
        }
      );
      if (cleanedUpRef.current) {
        unlistenComplete();
        unlisteners.forEach(u => u());
        return;
      }
      unlisteners.push(unlistenComplete);

      // Error event
      const unlistenError = await listen<RetranscriptionError>(
        'retranscription-error',
        (event) => {
          if (event.payload.meeting_id !== meetingId) {
            setBusyOtherJob((prev) =>
              prev?.meeting_id === event.payload.meeting_id ? null : prev
            );
            setIsCancelling(false);
            return;
          }

          setPhase('idle');
          setIsCancelling(false);
          const formatted = formatRetranscriptionError(event.payload.error);
          if (formatted === '转录已取消') {
            setProgress(null);
            toast.info('转录已取消');
            onOpenChangeRef.current(false);
          } else {
            setError(formatted);
          }
        }
      );
      if (cleanedUpRef.current) {
        unlistenError();
        unlisteners.forEach(u => u());
        return;
      }
      unlisteners.push(unlistenError);
    };

    setupListeners();

    return () => {
      cleanedUpRef.current = true;
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [open, meetingId]);

  const handleRefreshQwenStatus = async (opts?: { endpoint?: string; silent?: boolean }) => {
    const targetEndpoint = (opts?.endpoint ?? qwenAsrEndpoint).trim() || DEFAULT_QWEN_ASR_ENDPOINT;
    if (!opts?.silent) {
      setCheckingQwenAsr(true);
    }
    setQwenAsrCheckError(null);
    try {
      const status = await invoke<QwenAsrManagerStatus>('get_qwen_asr_manager_status_command', {
        endpoint: targetEndpoint,
        modelId: qwenModelId,
      });
      setQwenManagerStatus(status);
      setQwenAsrHealth(status.health);
      if (status.health && !status.health.ready && !status.health.loading) {
        setQwenAsrCheckError(status.health.error || '服务未就绪');
      } else if (!status.health && status.last_error) {
        setQwenAsrCheckError(status.last_error);
      }
    } catch (err: unknown) {
      setQwenAsrHealth(null);
      setQwenAsrCheckError(
        typeof err === 'string' ? err : err instanceof Error ? err.message : String(err)
      );
    } finally {
      if (!opts?.silent) {
        setCheckingQwenAsr(false);
      }
    }
  };

  const handleStartQwenServer = async () => {
    const targetEndpoint = qwenAsrEndpoint.trim() || DEFAULT_QWEN_ASR_ENDPOINT;
    setStartingQwenServer(true);
    setQwenAsrCheckError(null);
    try {
      const status = await invoke<QwenAsrManagerStatus>('start_qwen_asr_server_command', {
        endpoint: targetEndpoint,
        modelId: qwenModelId,
        source: qwenDownloadSource,
      });
      setQwenManagerStatus(status);
      setQwenAsrHealth(status.health);
      if (status.health?.ready) {
        toast.success('内置 Qwen3-ASR 服务已就绪');
      } else {
        toast.success('已启动内置 Qwen3-ASR 服务，正在加载模型到显存…');
      }
    } catch (err: unknown) {
      const msg = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
      setQwenAsrCheckError(msg);
      toast.error(msg);
    } finally {
      setStartingQwenServer(false);
    }
  };

  useEffect(() => {
    if (open && asrBackend === 'qwen_asr' && !isProcessing) {
      void handleRefreshQwenStatus();
    }
  }, [open, asrBackend]);

  // Auto-poll while built-in Qwen3-ASR server is starting/loading or downloading
  useEffect(() => {
    if (!open || asrBackend !== 'qwen_asr' || isProcessing) return;
    const hasHealthError = Boolean(qwenAsrHealth && !qwenAsrHealth.ready && !qwenAsrHealth.loading);
    const isTransitional = Boolean(
      qwenManagerStatus?.busy_action ||
      qwenAsrHealth?.loading ||
      (qwenManagerStatus?.managed_running && !qwenAsrHealth?.ready && !hasHealthError)
    );
    if (!isTransitional) return;

    const timer = setInterval(() => {
      void handleRefreshQwenStatus({ silent: true });
    }, 2000);
    return () => clearInterval(timer);
  }, [
    open,
    asrBackend,
    isProcessing,
    qwenManagerStatus?.busy_action,
    qwenManagerStatus?.managed_running,
    qwenAsrHealth?.loading,
    qwenAsrHealth?.ready,
  ]);

  const handleStartRetranscription = async () => {
    if (!meetingFolderPath) {
      setError('未找到会议录音文件夹路径');
      return;
    }

    // Persist user's industry, custom terms & auto-summary preference
    await Promise.all([
      saveTerminologyPreferences(termPrefs),
      saveWorkflowPreferences({
        autoGenerateSummaryAfterTranscription: autoGenerateSummary,
      }),
      saveMeetingTerminology(meetingId, {
        selectedIndustries: termPrefs.selectedIndustries,
        customTerms: termPrefs.customTerms,
      }).catch((err) => console.warn('Failed to save per-meeting terminology:', err)),
    ]);

    setPhase('transcribing');
    setError(null);
    setProgress({
      meeting_id: meetingId,
      stage: 'preparing',
      progress_percentage: 0,
      message: '正在准备转录任务…',
    });

    saveQwenAsrPreferences({
      endpoint: qwenAsrEndpoint,
      preferredEngine: asrBackend === 'qwen_asr' ? 'qwen_asr' : 'whisper',
    });

    try {
      const languageToSend = selectedLang === 'auto' ? null : selectedLang;
      const isQwenAsr = asrBackend === 'qwen_asr';
      const effectiveVocab = isQwenAsr ? buildEffectiveVocabulary(termPrefs) : null;
      const qwenContextPrompt = isQwenAsr
        ? buildQwenAsrContextPrompt({
            meetingContext: meetingContextPrompt,
            industryNames: effectiveVocab?.industryNames || [],
            vocabularyTerms: effectiveVocab?.vocabulary || [],
          })
        : null;

      await invoke('start_retranscription_command', {
        meetingId,
        meetingFolderPath,
        language: languageToSend,
        model: isQwenAsr ? (qwenAsrHealth?.model || qwenModelId || DEFAULT_QWEN_ASR_MODEL) : (selectedModelDetails?.name || null),
        provider: isQwenAsr ? 'qwen_asr' : (selectedModelDetails?.provider || null),
        qwenAsrEndpoint: isQwenAsr ? (qwenAsrEndpoint.trim() || DEFAULT_QWEN_ASR_ENDPOINT) : null,
        contextPrompt: qwenContextPrompt && qwenContextPrompt.trim().length > 0 ? qwenContextPrompt : null,
      });
    } catch (err: unknown) {
      setPhase('idle');
      const rawMsg =
        typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
      setError(formatRetranscriptionError(rawMsg));
    }
  };

  const handleCancelOtherJob = async () => {
    setIsCancelling(true);
    try {
      await invoke('cancel_retranscription_command');
      toast.info('已发送取消请求，等待当前片段处理完成…');
    } catch (err) {
      setIsCancelling(false);
      setBusyOtherJob(null);
      console.error('Failed to cancel other retranscription:', err);
    }
  };

  const handleCancel = async () => {
    if (phase === 'proofreading') {
      try {
        await invoke('cancel_transcript_proofread_command');
      } catch (err) {
        console.error('Failed to cancel terminology proofreading:', err);
      }
      return;
    }

    if (phase === 'transcribing') {
      setIsCancelling(true);
      try {
        await invoke('cancel_retranscription_command');
        toast.info('已发送取消请求，等待当前片段处理完成…');
      } catch (err) {
        console.error('Failed to cancel retranscription:', err);
        setPhase('idle');
        setProgress(null);
        setIsCancelling(false);
        onOpenChange(false);
      }
      return;
    }
    onOpenChange(false);
  };

  // Allow closing the dialog during transcription (background transcription continues and TranscriptPanel shows live progress)
  const handleOpenChange = (newOpen: boolean) => {
    if (!newOpen && phase === 'proofreading') {
      return;
    }
    onOpenChange(newOpen);
  };

  const handleEscapeKeyDown = (event: KeyboardEvent) => {
    if (phase === 'proofreading') {
      event.preventDefault();
    }
  };

  const handleInteractOutside = (event: Event) => {
    if (phase === 'proofreading') {
      event.preventDefault();
    }
  };

  const renderLanguageSelect = (className = 'h-8 text-xs') => (
    <Select value={selectedLang} onValueChange={setSelectedLang}>
      <SelectTrigger className={className}>
        <SelectValue placeholder="选择语言" />
      </SelectTrigger>
      <SelectContent className="max-h-60">
        {LANGUAGES.map((lang) => (
          <SelectItem key={lang.code} value={lang.code}>
            {lang.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="sm:max-w-[560px] max-h-[90vh] flex flex-col p-0 gap-0 overflow-hidden"
        resizeStorageKey="retranscribe"
        minResizeWidth={380}
        minResizeHeight={320}
        onEscapeKeyDown={handleEscapeKeyDown}
        onInteractOutside={handleInteractOutside}
      >
        <DialogHeader className="shrink-0 space-y-1 border-b border-border px-5 pt-4 pb-3">
          <DialogTitle className="flex items-center gap-2 text-base">
            {phase === 'proofreading' ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin text-signal-ink" />
                正在自动进行行业术语校对…
              </>
            ) : phase === 'transcribing' ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin text-signal-ink" />
                {isCancelling
                  ? '正在取消转录…'
                  : hasExistingTranscripts
                    ? '正在重新转录…'
                    : '正在转录录音…'}
              </>
            ) : error ? (
              <>
                <AlertCircle className="h-5 w-5 text-red-600 dark:text-red-400" />
                {hasExistingTranscripts ? '重新转录失败' : '转录失败'}
              </>
            ) : (
              <>
                <RefreshCw className="h-5 w-5 text-signal-ink" />
                {hasExistingTranscripts ? '重新转录会议' : '使用模型转录录音'}
              </>
            )}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {isProcessing
              ? isCancelling
                ? '正在等待当前音频片段结束并释放模型，请稍候…'
                : progress?.message || '正在处理音频…'
              : error
                ? (hasExistingTranscripts ? '重新转录时发生错误' : '转录时发生错误')
                : (hasExistingTranscripts
                  ? '选择引擎、语言与行业词表，新结果将覆盖当前转录内容'
                  : '选择引擎、语言与行业词表来转录本次录音')}
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 min-h-0 space-y-3.5 overflow-y-auto custom-scrollbar px-5 py-4">
          {!isProcessing && !error && busyOtherJob && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3.5 space-y-2.5">
              <div className="flex items-start gap-2 text-amber-800 dark:text-amber-300">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <div className="text-xs space-y-1">
                  <p className="font-medium">
                    当前已有另一个会议正在后台转录（{Math.round(busyOtherJob.progress_percentage)}%）
                  </p>
                  <p className="text-muted-foreground">
                    {busyOtherJob.message || '请等待该任务完成后再开始新的转录，或先取消正在进行的任务。'}
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isCancelling}
                onClick={() => void handleCancelOtherJob()}
              >
                <X className="h-3.5 w-3.5 mr-1.5" />
                {isCancelling ? '正在取消…' : '取消当前后台转录'}
              </Button>
            </div>
          )}

          {!isProcessing && !error && (
            <div className="space-y-2">
              <span className="block text-xs font-medium text-muted-foreground">转录引擎</span>
              <div className="grid grid-cols-2 gap-1 rounded-[4px] border border-border bg-muted/50 p-1">
                <button
                  type="button"
                  onClick={() => setAsrBackend('builtin')}
                  title="Whisper / Parakeet"
                  className={`h-8 rounded-[2px] px-2 text-xs font-medium transition-colors ${
                    asrBackend === 'builtin'
                      ? 'bg-card text-foreground shadow-[inset_0_0_0_1px_hsl(var(--border)),inset_0_-2px_0_hsl(var(--primary))]'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  内置模型 <span className="text-[11px] opacity-70">Whisper / Parakeet</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAsrBackend('qwen_asr')}
                  title="内置服务 · 上下文与术语感知"
                  className={`h-8 rounded-[2px] px-2 text-xs font-medium transition-colors ${
                    asrBackend === 'qwen_asr'
                      ? 'bg-card text-foreground shadow-[inset_0_0_0_1px_hsl(var(--border)),inset_0_-2px_0_hsl(var(--primary))]'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  本地 Qwen3-ASR
                </button>
              </div>
              {asrBackend === 'qwen_asr' && (
                <div className="rounded-md border border-border bg-muted/30 p-2.5 space-y-2">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={qwenAsrEndpoint}
                      onChange={(e) => setQwenAsrEndpoint(e.target.value)}
                      placeholder={DEFAULT_QWEN_ASR_ENDPOINT}
                      className="flex-1 h-8 rounded-[3px] border border-input bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 px-2.5 text-xs shrink-0"
                      onClick={() => void handleRefreshQwenStatus()}
                      disabled={checkingQwenAsr}
                    >
                      {checkingQwenAsr ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        '检测服务'
                      )}
                    </Button>
                  </div>

                  {qwenAsrHealth?.ready ? (
                    <p className="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                      <span className="truncate">
                        已就绪 · {qwenAsrHealth.model}（{qwenAsrHealth.device}）
                      </span>
                    </p>
                  ) : qwenAsrHealth && !qwenAsrHealth.loading ? (
                    <p
                      className="text-xs text-red-600 dark:text-red-400 line-clamp-2"
                      title={qwenAsrHealth.error || '未知错误'}
                    >
                      模型加载失败：{qwenAsrHealth.error || '未知错误'}
                    </p>
                  ) : qwenAsrHealth?.loading || qwenManagerStatus?.managed_running ? (
                    <p className="text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                      <Loader2 className="h-3 w-3 animate-spin shrink-0" />
                      <span className="truncate">
                        模型正在加载到显存中（{qwenAsrHealth?.model || qwenModelId}），就绪后自动更新…
                      </span>
                    </p>
                  ) : qwenManagerStatus?.busy_action ? (
                    <p className="text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                      <Loader2 className="h-3 w-3 animate-spin shrink-0" />
                      <span className="truncate">
                        {qwenManagerStatus.status_message || '正在后台初始化或下载模型…'}
                      </span>
                    </p>
                  ) : qwenManagerStatus?.venv_ready ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs text-amber-700 dark:text-amber-400">
                        内置服务未运行，可一键启动
                      </p>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          className="h-7 px-2.5 text-xs"
                          onClick={() => void handleStartQwenServer()}
                          disabled={startingQwenServer}
                        >
                          {startingQwenServer ? (
                            <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                          ) : (
                            <Play className="h-3 w-3 mr-1" />
                          )}
                          立即启动服务
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 px-2.5 text-xs"
                          onClick={() => {
                            onOpenChange(false);
                            router.push('/settings?tab=Transcriptionmodels');
                          }}
                        >
                          <Settings className="h-3 w-3 mr-1" />
                          管理服务
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p
                        className="min-w-0 flex-1 text-xs text-muted-foreground line-clamp-2"
                        title={qwenAsrCheckError || undefined}
                      >
                        {qwenAsrCheckError
                          ? `未连接：${qwenAsrCheckError}`
                          : '尚未初始化 Qwen3-ASR 环境与模型，请前往“设置 → 转录”下载并启动'}
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 px-2.5 text-xs shrink-0"
                        onClick={() => {
                          onOpenChange(false);
                          router.push('/settings?tab=Transcriptionmodels');
                        }}
                      >
                        <Download className="h-3 w-3 mr-1" />
                        前往设置下载模型
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {!isProcessing && !error && asrBackend === 'builtin' && (availableModels.length > 0 || loadingModels) && (
            <div className="grid grid-cols-2 gap-3">
              <div className="min-w-0 space-y-1.5">
                <span className="block text-xs font-medium text-muted-foreground">识别语言</span>
                {renderLanguageSelect()}
              </div>
              <div className="min-w-0 space-y-1.5">
                <span className="block text-xs font-medium text-muted-foreground">语音模型</span>
                <Select value={selectedModelKey} onValueChange={setSelectedModelKey} disabled={loadingModels}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue placeholder={loadingModels ? "正在加载模型…" : "选择模型"} />
                  </SelectTrigger>
                  <SelectContent>
                    {availableModels.map((model) => (
                      <SelectItem key={`${model.provider}:${model.name}`} value={`${model.provider}:${model.name}`}>
                        {model.displayName} ({Math.round(model.size_mb)} MB)
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          {!isProcessing && !error && !(asrBackend === 'builtin' && (availableModels.length > 0 || loadingModels)) && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-muted-foreground">识别语言</span>
              {renderLanguageSelect('w-56 h-8 text-xs')}
            </div>
          )}

          {!isProcessing && !error && asrBackend === 'builtin' && !loadingModels && availableModels.length === 0 && (
            <div className="rounded-md border border-border bg-muted/40 p-3 space-y-2">
              <p className="text-xs text-foreground font-medium">尚未下载语音转录模型</p>
              <p className="text-xs text-muted-foreground">
                请先在“设置 → 转录”中下载任意 Whisper 模型后再转录。
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={() => {
                  onOpenChange(false);
                  router.push('/settings?tab=Transcriptionmodels');
                }}
              >
                <Download className="h-3 w-3 mr-1" />
                前往设置下载模型
              </Button>
            </div>
          )}

          {!isProcessing && !error && (asrBackend === 'qwen_asr' || availableModels.length > 0) && (
            <div className="pt-3 border-t border-border space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <div
                  className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-2"
                  title="开启后，转录完成时自动调用已配置的摘要模型按所选行业词表纠正专业术语与缩写"
                >
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <Sparkles className="h-3.5 w-3.5 text-signal-ink shrink-0" />
                    <span>自动术语校对</span>
                  </div>
                  <Switch
                    checked={termPrefs.autoProofreadAfterTranscription}
                    onCheckedChange={(checked) =>
                      setTermPrefs({ ...termPrefs, autoProofreadAfterTranscription: checked })
                    }
                    aria-label="自动术语校对"
                  />
                </div>

                <div
                  className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-2"
                  title="开启后，转录与术语校准完成后将自动调用已配置的摘要模型生成会议纪要"
                >
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <FileText className="h-3.5 w-3.5 text-signal-ink shrink-0" />
                    <span>自动生成摘要</span>
                  </div>
                  <Switch
                    checked={autoGenerateSummary}
                    onCheckedChange={setAutoGenerateSummary}
                    aria-label="自动生成摘要"
                  />
                </div>
              </div>

              {meetingContextPrompt && (
                <p className="text-[11px] text-muted-foreground">
                  {asrBackend === 'qwen_asr'
                    ? '已关联会议主题、背景与词表，将注入 Qwen3-ASR 上下文。'
                    : '已关联会议主题与背景，将一并用于术语校对。'}
                </p>
              )}

              <TerminologySelector
                value={termPrefs}
                onChange={setTermPrefs}
                showAutoToggle={false}
                compact={true}
              />
            </div>
          )}

          {isProcessing && progress && (
            <div className="space-y-2 py-2">
              <div className="relative">
                <div className="w-full bg-border rounded-full h-3 overflow-hidden">
                  <div
                    className="bg-primary h-3 rounded-full transition-all duration-300 ease-out"
                    style={{ width: `${Math.min(progress.progress_percentage, 100)}%` }}
                  />
                </div>
                <div className="flex justify-between text-xs text-muted-foreground mt-1">
                  <span>{progress.stage}</span>
                  <span>{Math.round(progress.progress_percentage)}%</span>
                </div>
              </div>
              <p className="text-sm text-muted-foreground text-center">
                {progress.message}
              </p>
            </div>
          )}

          {error && (
            <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-lg p-3">
              <p className="text-sm text-red-800 dark:text-red-300">{error}</p>
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0 border-t border-border bg-muted/20 px-5 py-3">
          {!isProcessing && !error && (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button
                onClick={handleStartRetranscription}
                className="bg-primary hover:bg-primary"
                disabled={!meetingFolderPath || Boolean(busyOtherJob) || (asrBackend === 'builtin' ? (loadingModels || !selectedModelDetails) : (!qwenAsrEndpoint.trim() || checkingQwenAsr || startingQwenServer))}
              >
                <RefreshCw className="h-4 w-4 mr-2" />
                {hasExistingTranscripts ? '开始重新转录' : '开始转录'}
              </Button>
            </>
          )}
          {isProcessing && (
            <>
              {phase === 'transcribing' && (
                <Button variant="ghost" onClick={() => onOpenChange(false)}>
                  后台继续
                </Button>
              )}
              <Button variant="outline" onClick={handleCancel} disabled={isCancelling}>
                <X className="h-4 w-4 mr-2" />
                {phase === 'proofreading'
                  ? '跳过校对'
                  : isCancelling
                    ? '正在取消…'
                    : '取消转录'}
              </Button>
            </>
          )}
          {error && (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                关闭
              </Button>
              <Button
                onClick={() => {
                  setError(null);
                  setProgress(null);
                }}
                variant="outline"
              >
                重试
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
