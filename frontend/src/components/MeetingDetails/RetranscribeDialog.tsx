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
  const [error, setError] = useState<string | null>(null);
  const [selectedLang, setSelectedLang] = useState(selectedLanguage || 'auto');
  const [termPrefs, setTermPrefs] = useState<TerminologyPreferences>(
    DEFAULT_TERMINOLOGY_PREFERENCES
  );
  const [meetingContextPrompt, setMeetingContextPrompt] = useState<string>('');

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

  // Reset state only when dialog transitions from closed to open
  // This prevents re-initialization when config changes while dialog is already open
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (open && !wasOpen) {
      resetSelection();
      setPhase('idle');
      setProgress(null);
      setError(null);
      setSelectedLang(selectedLanguage || 'auto');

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
          if (event.payload.meeting_id === meetingId && phaseRef.current === 'transcribing') {
            setProgress(event.payload);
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
          if (event.payload.meeting_id !== meetingId) return;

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
          if (event.payload.meeting_id === meetingId) {
            setPhase('idle');
            setError(event.payload.error);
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
    setProgress(null);

    try {
      const languageToSend = selectedLang === 'auto' ? null : selectedLang;

      await invoke('start_retranscription_command', {
        meetingId,
        meetingFolderPath,
        language: languageToSend,
        model: selectedModelDetails?.name || null,
        provider: selectedModelDetails?.provider || null,
      });
    } catch (err: unknown) {
      setPhase('idle');
      const errorMsg =
        typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
      setError(errorMsg);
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
      try {
        await invoke('cancel_retranscription_command');
        setPhase('idle');
        setProgress(null);
        toast.info('重新转录已取消');
      } catch (err) {
        console.error('Failed to cancel retranscription:', err);
      }
    }
    onOpenChange(false);
  };

  // Prevent closing during processing
  const handleOpenChange = (newOpen: boolean) => {
    if (!newOpen && isProcessing) {
      return;
    }
    onOpenChange(newOpen);
  };

  const handleEscapeKeyDown = (event: KeyboardEvent) => {
    if (isProcessing) {
      event.preventDefault();
    }
  };

  const handleInteractOutside = (event: Event) => {
    if (isProcessing) {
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
                {hasExistingTranscripts ? '正在重新转录…' : '正在转录录音…'}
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
              ? progress?.message || '正在处理音频…'
              : error
                ? (hasExistingTranscripts ? '重新转录时发生错误' : '转录时发生错误')
                : (hasExistingTranscripts
                  ? '选择语言、语音模型及行业词表重新转录，新结果将覆盖当前转录内容'
                  : '选择语言、语音模型及行业词表来转录本次录音')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-3">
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

          {!isProcessing && !error && availableModels.length > 0 && (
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

          {!isProcessing && !error && !loadingModels && availableModels.length === 0 && (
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

          {!isProcessing && !error && availableModels.length > 0 && (
            <div className="pt-2 border-t border-border space-y-2.5">
              {meetingContextPrompt && (
                <div className="rounded-md border border-blue-500/25 bg-blue-500/10 px-2.5 py-1.5 text-xs text-blue-700 dark:text-blue-300">
                  已关联本次会议录入的主题与背景信息，将一并用于术语校对。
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
                disabled={!meetingFolderPath || loadingModels || !selectedModelDetails}
              >
                <RefreshCw className="h-4 w-4 mr-2" />
                {hasExistingTranscripts ? '开始重新转录' : '开始转录'}
              </Button>
            </>
          )}
          {isProcessing && (
            <Button variant="outline" onClick={handleCancel}>
              <X className="h-4 w-4 mr-2" />
              {phase === 'proofreading' ? '跳过校对' : '取消'}
            </Button>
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
