import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { RefreshCw, Globe, Loader2, AlertCircle, X, Cpu, Download } from 'lucide-react';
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
  loadQwenAsrPreferences,
  QwenAsrHealth,
  saveQwenAsrPreferences,
} from '@/lib/qwen-asr-preferences';
import {
  composeProofreadMeetingContext,
  hasMeetingTerminology,
  readMeetingTerminology,
  readSummaryContext,
  saveMeetingTerminology,
} from '@/lib/meeting-notes';
import type { ProofreadResult } from './TerminologyProofreadDialog';

interface RetranscribeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meetingId: string;
  meetingFolderPath: string | null;
  hasExistingTranscripts?: boolean;
  onComplete?: () => void;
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
  const [meetingContextPrompt, setMeetingContextPrompt] = useState<string>('');
  const [asrBackend, setAsrBackend] = useState<'builtin' | 'qwen_asr'>('builtin');
  const [qwenAsrEndpoint, setQwenAsrEndpoint] = useState<string>(DEFAULT_QWEN_ASR_ENDPOINT);
  const [qwenAsrHealth, setQwenAsrHealth] = useState<QwenAsrHealth | null>(null);
  const [qwenAsrCheckError, setQwenAsrCheckError] = useState<string | null>(null);
  const [checkingQwenAsr, setCheckingQwenAsr] = useState(false);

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
  const termPrefsRef = useRef(termPrefs);
  const meetingContextRef = useRef(meetingContextPrompt);
  const phaseRef = useRef<DialogPhase>(phase);
  useEffect(() => { onCompleteRef.current = onComplete; }, [onComplete]);
  useEffect(() => { onOpenChangeRef.current = onOpenChange; }, [onOpenChange]);
  useEffect(() => { termPrefsRef.current = termPrefs; }, [termPrefs]);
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
      setAsrBackend(qwenPrefs.preferredEngine === 'qwen_asr' ? 'qwen_asr' : 'builtin');
      setQwenAsrHealth(null);
      setQwenAsrCheckError(null);

      // Fetch available models, global terminology preferences & per-meeting saved info
      fetchModels();
      Promise.all([
        loadTerminologyPreferences(),
        readMeetingTerminology(meetingId).catch(() => null),
        readSummaryContext(meetingId).catch(() => null),
      ]).then(([globalPrefs, meetingTerm, summaryCtx]) => {
        if (meetingTerm && hasMeetingTerminology(meetingTerm)) {
          setTermPrefs({
            ...globalPrefs,
            selectedIndustries: meetingTerm.selectedIndustries,
            customTerms: meetingTerm.customTerms,
          });
        } else {
          setTermPrefs(globalPrefs);
        }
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
          const { industryNames, vocabulary } = buildEffectiveVocabulary(currentTermPrefs);
          const currentMeetingContext = meetingContextRef.current.trim();
          const shouldAutoProofread =
            currentTermPrefs.autoProofreadAfterTranscription &&
            (vocabulary.length > 0 || currentMeetingContext.length > 0) &&
            segmentsCount > 0;

          if (!shouldAutoProofread) {
            setPhase('idle');
            toast.success(`转录完成！已生成 ${segmentsCount} 条转录片段。`);
            onCompleteRef.current?.();
            onOpenChangeRef.current(false);
            return;
          }

          // Seamlessly run automatic LLM terminology proofreading
          setPhase('proofreading');
          setProgress({
            meeting_id: meetingId,
            stage: '术语校对',
            progress_percentage: 5,
            message: '语音转录已完成，正在自动进行行业术语校对…',
          });

          try {
            const proofreadResult = await invoke<ProofreadResult>(
              'proofread_meeting_transcripts',
              {
                meetingId,
                industryNames,
                vocabulary,
                meetingContext: currentMeetingContext || null,
              }
            );
            setPhase('idle');
            if (proofreadResult.updated_segments > 0) {
              toast.success(
                `转录完成（${segmentsCount} 条），已自动校对修正 ${proofreadResult.updated_segments} 条术语片段。`
              );
            } else {
              toast.success(
                `转录完成（${segmentsCount} 条），行业术语校对已完成。`
              );
            }
          } catch (err: unknown) {
            setPhase('idle');
            const msg =
              typeof err === 'string'
                ? err
                : err instanceof Error
                  ? err.message
                  : String(err);
            if (msg.includes('取消')) {
              toast.info(
                `转录已完成（${segmentsCount} 条），已跳过自动术语校对。`
              );
            } else {
              toast.warning(
                `转录已完成（${segmentsCount} 条），但自动术语校对未完成：${msg}。可随时点击「术语校对」重试。`
              );
            }
          }

          onCompleteRef.current?.();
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

  const handleCheckQwenAsrHealth = async (endpointOverride?: string) => {
    const targetEndpoint = (endpointOverride ?? qwenAsrEndpoint).trim() || DEFAULT_QWEN_ASR_ENDPOINT;
    setCheckingQwenAsr(true);
    setQwenAsrCheckError(null);
    try {
      const health = await invoke<QwenAsrHealth>('check_qwen_asr_health_command', {
        endpoint: targetEndpoint,
      });
      setQwenAsrHealth(health);
      if (!health.ready && !health.loading) {
        setQwenAsrCheckError(health.error || '服务未就绪');
      }
    } catch (err: unknown) {
      setQwenAsrHealth(null);
      setQwenAsrCheckError(
        typeof err === 'string' ? err : err instanceof Error ? err.message : String(err)
      );
    } finally {
      setCheckingQwenAsr(false);
    }
  };

  useEffect(() => {
    if (open && asrBackend === 'qwen_asr' && !isProcessing) {
      void handleCheckQwenAsrHealth();
    }
  }, [open, asrBackend]);

  const handleStartRetranscription = async () => {
    if (!meetingFolderPath) {
      setError('未找到会议录音文件夹路径');
      return;
    }

    // Persist user's industry & custom terms (both global defaults and this meeting's notes)
    await Promise.all([
      saveTerminologyPreferences(termPrefs),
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
        model: isQwenAsr ? (qwenAsrHealth?.model || 'Qwen/Qwen3-ASR-1.7B') : (selectedModelDetails?.name || null),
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

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="sm:max-w-[520px] max-h-[85vh] overflow-y-auto"
        onEscapeKeyDown={handleEscapeKeyDown}
        onInteractOutside={handleInteractOutside}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {phase === 'proofreading' ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin text-blue-600 dark:text-blue-400" />
                正在自动进行行业术语校对…
              </>
            ) : phase === 'transcribing' ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin text-blue-600 dark:text-blue-400" />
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
                <RefreshCw className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                {hasExistingTranscripts ? '重新转录会议' : '使用模型转录录音'}
              </>
            )}
          </DialogTitle>
          <DialogDescription>
            {isProcessing
              ? isCancelling
                ? '正在等待当前音频片段结束并释放模型，请稍候…'
                : progress?.message || '正在处理音频…'
              : error
                ? (hasExistingTranscripts ? '重新转录时发生错误' : '转录时发生错误')
                : (hasExistingTranscripts
                  ? '选择语言、语音模型及行业词表重新转录，新结果将覆盖当前转录内容'
                  : '选择语言、语音模型及行业词表来转录本次录音')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-3">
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
            <div className="space-y-2.5">
              <div className="flex items-center gap-2">
                <Cpu className="h-4 w-4 text-muted-foreground" />
                <span className="text-sm font-medium">转录引擎</span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setAsrBackend('builtin')}
                  className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                    asrBackend === 'builtin'
                      ? 'border-blue-500 bg-blue-500/10 text-foreground'
                      : 'border-border bg-background text-muted-foreground hover:bg-muted/50'
                  }`}
                >
                  <div className="text-xs font-medium">内置模型</div>
                  <div className="text-[11px] opacity-80">Whisper / Parakeet</div>
                </button>
                <button
                  type="button"
                  onClick={() => setAsrBackend('qwen_asr')}
                  className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                    asrBackend === 'qwen_asr'
                      ? 'border-blue-500 bg-blue-500/10 text-foreground'
                      : 'border-border bg-background text-muted-foreground hover:bg-muted/50'
                  }`}
                >
                  <div className="text-xs font-medium">本地 Qwen3-ASR 1.7B</div>
                  <div className="text-[11px] opacity-80">上下文与术语感知</div>
                </button>
              </div>
              {asrBackend === 'qwen_asr' && (
                <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={qwenAsrEndpoint}
                      onChange={(e) => setQwenAsrEndpoint(e.target.value)}
                      placeholder={DEFAULT_QWEN_ASR_ENDPOINT}
                      className="flex-1 h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-blue-500"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs shrink-0"
                      onClick={() => handleCheckQwenAsrHealth()}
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
                    <p className="text-xs text-emerald-700 dark:text-emerald-400">
                      已就绪 · {qwenAsrHealth.model}（{qwenAsrHealth.device}）
                    </p>
                  ) : qwenAsrHealth?.loading ? (
                    <p className="text-xs text-amber-700 dark:text-amber-400">
                      模型正在加载到显存中（{qwenAsrHealth.model}），请稍候再点“检测服务”。
                    </p>
                  ) : qwenAsrCheckError ? (
                    <p className="text-xs text-amber-700 dark:text-amber-400 break-words">
                      未连接：{qwenAsrCheckError}
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      请先运行项目内 services/qwen_asr_server/start_windows.bat 启动本地服务。
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {!isProcessing && !error && (
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <Globe className="h-4 w-4 text-muted-foreground" />
                <span className="text-sm font-medium">语言</span>
              </div>
              <Select value={selectedLang} onValueChange={setSelectedLang}>
                <SelectTrigger className="w-full">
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
              <p className="text-xs text-muted-foreground">
                选择具体语言可提升准确率，也可以使用自动检测。
              </p>
            </div>
          )}

          {!isProcessing && !error && asrBackend === 'builtin' && availableModels.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <Cpu className="h-4 w-4 text-muted-foreground" />
                <span className="text-sm font-medium">模型</span>
              </div>
              <Select value={selectedModelKey} onValueChange={setSelectedModelKey} disabled={loadingModels}>
                <SelectTrigger className="w-full">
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
          )}

          {!isProcessing && !error && asrBackend === 'builtin' && !loadingModels && availableModels.length === 0 && (
            <div className="rounded-lg border border-border bg-muted/50 p-3.5 space-y-2.5">
              <p className="text-sm text-foreground font-medium">尚未下载语音转录模型</p>
              <p className="text-xs text-muted-foreground">
                请先在“设置 → 转录”中下载任意 Whisper 模型，下载完成后即可随时回来转录这段录音。
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  onOpenChange(false);
                  router.push('/settings?tab=Transcriptionmodels');
                }}
              >
                <Download className="h-4 w-4 mr-1.5" />
                前往设置下载模型
              </Button>
            </div>
          )}

          {!isProcessing && !error && (asrBackend === 'qwen_asr' || availableModels.length > 0) && (
            <div className="pt-2 border-t border-border space-y-2.5">
              {meetingContextPrompt && (
                <div className="rounded-md border border-blue-500/25 bg-blue-500/10 px-2.5 py-1.5 text-xs text-blue-700 dark:text-blue-300">
                  {asrBackend === 'qwen_asr' ? '已关联本次会议录入的主题、背景与行业词表，将直接注入 Qwen3-ASR 声学解码上下文。' : '已关联本次会议录入的主题与背景信息，将一并用于术语校对。'}
                </div>
              )}
              <TerminologySelector
                value={termPrefs}
                onChange={setTermPrefs}
                showAutoToggle={true}
                compact={true}
              />
            </div>
          )}

          {isProcessing && progress && (
            <div className="space-y-2 py-2">
              <div className="relative">
                <div className="w-full bg-border rounded-full h-3 overflow-hidden">
                  <div
                    className="bg-blue-600 h-3 rounded-full transition-all duration-300 ease-out"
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

        <DialogFooter>
          {!isProcessing && !error && (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                取消
              </Button>
              <Button
                onClick={handleStartRetranscription}
                className="bg-blue-600 hover:bg-blue-700"
                disabled={!meetingFolderPath || Boolean(busyOtherJob) || (asrBackend === 'builtin' ? (loadingModels || !selectedModelDetails) : (!qwenAsrEndpoint.trim() || checkingQwenAsr))}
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
