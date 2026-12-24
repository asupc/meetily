'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { Sparkles, Loader2, AlertCircle, X, Settings } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import { Button } from '../ui/button';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { toast } from 'sonner';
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

interface TerminologyProofreadDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meetingId: string;
  transcriptCount: number;
  onComplete?: () => Promise<void> | void;
}

interface ProofreadProgressEvent {
  meeting_id: string;
  current_batch: number;
  total_batches: number;
  progress_percentage: number;
  message: string;
}

export interface ProofreadResult {
  meeting_id: string;
  total_segments: number;
  updated_segments: number;
  skipped_batches: number;
  provider: string;
  model: string;
}

export function TerminologyProofreadDialog({
  open,
  onOpenChange,
  meetingId,
  transcriptCount,
  onComplete,
}: TerminologyProofreadDialogProps) {
  const router = useRouter();
  const [prefs, setPrefs] = useState<TerminologyPreferences>(DEFAULT_TERMINOLOGY_PREFERENCES);
  const [meetingContextPrompt, setMeetingContextPrompt] = useState<string>('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState<ProofreadProgressEvent | null>(null);
  const [error, setError] = useState<string | null>(null);

  const prevOpenRef = useRef(false);
  const onCompleteRef = useRef(onComplete);
  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  const { industryNames, vocabulary } = useMemo(
    () => buildEffectiveVocabulary(prefs),
    [prefs]
  );

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (open && !wasOpen) {
      setIsProcessing(false);
      setProgress(null);
      setError(null);
      Promise.all([
        loadTerminologyPreferences(),
        readMeetingTerminology(meetingId).catch(() => null),
        readSummaryContext(meetingId).catch(() => null),
      ]).then(([globalPrefs, meetingTerm, summaryCtx]) => {
        if (meetingTerm && hasMeetingTerminology(meetingTerm)) {
          setPrefs({
            ...globalPrefs,
            selectedIndustries: meetingTerm.selectedIndustries,
            customTerms: meetingTerm.customTerms,
          });
        } else {
          setPrefs(globalPrefs);
        }
        setMeetingContextPrompt(
          summaryCtx ? composeProofreadMeetingContext(summaryCtx) : ''
        );
      });
    }
  }, [open, meetingId]);

  useEffect(() => {
    if (!open) return;

    let cleanedUp = false;
    let unlisten: UnlistenFn | null = null;

    listen<ProofreadProgressEvent>('transcript-proofread-progress', (event) => {
      if (event.payload.meeting_id === meetingId) {
        setProgress(event.payload);
      }
    }).then((fn) => {
      if (cleanedUp) {
        fn();
      } else {
        unlisten = fn;
      }
    });

    return () => {
      cleanedUp = true;
      unlisten?.();
    };
  }, [open, meetingId]);

  const handleStartProofread = async () => {
    const cleanMeetingContext = meetingContextPrompt.trim();
    if (vocabulary.length === 0 && !cleanMeetingContext) {
      setError('请至少选择一个行业预设、输入自定义专业术语或补充会议主题背景');
      return;
    }

    setIsProcessing(true);
    setError(null);
    setProgress({
      meeting_id: meetingId,
      current_batch: 0,
      total_batches: 1,
      progress_percentage: 5,
      message: '正在准备行业词表与转录片段...',
    });

    // Save preferences (both global defaults and this meeting's terminology)
    await Promise.all([
      saveTerminologyPreferences(prefs),
      saveMeetingTerminology(meetingId, {
        selectedIndustries: prefs.selectedIndustries,
        customTerms: prefs.customTerms,
      }).catch((err) => console.warn('Failed to save per-meeting terminology:', err)),
    ]);

    try {
      const result = await invoke<ProofreadResult>('proofread_meeting_transcripts', {
        meetingId,
        industryNames,
        vocabulary,
        meetingContext: cleanMeetingContext || null,
      });

      setIsProcessing(false);
      await onCompleteRef.current?.();

      if (result.updated_segments > 0) {
        toast.success(
          `术语校对完成，已修正 ${result.updated_segments} / ${result.total_segments} 条转录片段`
        );
      } else {
        toast.success('术语校对完成，未发现需要修正的专业术语错误');
      }
      onOpenChange(false);
    } catch (err: unknown) {
      setIsProcessing(false);
      const msg = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
      if (msg.includes('取消')) {
        toast.info('已取消术语校对');
        onOpenChange(false);
      } else {
        setError(msg);
      }
    }
  };

  const handleCancel = async () => {
    if (isProcessing) {
      try {
        await invoke('cancel_transcript_proofread_command');
      } catch (err) {
        console.error('Failed to cancel terminology proofread:', err);
      }
      return;
    }
    onOpenChange(false);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && isProcessing) {
      return;
    }
    onOpenChange(nextOpen);
  };

  const isMissingModelError =
    error !== null && (error.includes('尚未配置') || error.includes('API 密钥'));

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="sm:max-w-[560px] max-h-[85vh] overflow-y-auto"
        onEscapeKeyDown={(e) => {
          if (isProcessing) e.preventDefault();
        }}
        onInteractOutside={(e) => {
          if (isProcessing) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {isProcessing ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin text-blue-600 dark:text-blue-400" />
                正在进行行业术语校对…
              </>
            ) : error ? (
              <>
                <AlertCircle className="h-5 w-5 text-red-600 dark:text-red-400" />
                术语校对失败
              </>
            ) : (
              <>
                <Sparkles className="h-5 w-5 text-blue-600 dark:text-blue-400" />
                行业词表 + LLM 术语校对
              </>
            )}
          </DialogTitle>
          <DialogDescription>
            {isProcessing
              ? progress?.message || '正在调用已配置的大语言模型校对专业术语…'
              : error
                ? '校对过程中发生错误，原有转录内容未被修改'
                : `对当前 ${transcriptCount} 条转录片段进行术语纠错，严格保留原有时间戳与说话人信息，无需重新识别音频。`}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {!isProcessing && !error && (
            <div className="space-y-2.5">
              {meetingContextPrompt && (
                <div className="rounded-md border border-blue-500/25 bg-blue-500/10 px-2.5 py-1.5 text-xs text-blue-700 dark:text-blue-300">
                  已关联本次会议录入的主题与背景信息，将一并用于术语校对。
                </div>
              )}
              <TerminologySelector
                value={prefs}
                onChange={setPrefs}
                showAutoToggle={false}
                compact={true}
              />
            </div>
          )}

          {isProcessing && progress && (
            <div className="space-y-2 py-2">
              <div className="w-full bg-border rounded-full h-3 overflow-hidden">
                <div
                  className="bg-blue-600 h-3 rounded-full transition-all duration-300 ease-out"
                  style={{ width: `${Math.min(progress.progress_percentage, 100)}%` }}
                />
              </div>
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>
                  批次 {progress.current_batch}/{progress.total_batches}
                </span>
                <span>{Math.round(progress.progress_percentage)}%</span>
              </div>
              <p className="text-sm text-muted-foreground text-center pt-1">
                {progress.message}
              </p>
            </div>
          )}

          {error && (
            <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-lg p-3 space-y-2.5">
              <p className="text-sm text-red-800 dark:text-red-300">{error}</p>
              {isMissingModelError && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    onOpenChange(false);
                    router.push('/settings?tab=modelSettings');
                  }}
                >
                  <Settings className="h-3.5 w-3.5 mr-1.5" />
                  前往设置配置模型
                </Button>
              )}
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
                onClick={handleStartProofread}
                className="bg-blue-600 hover:bg-blue-700"
                disabled={(vocabulary.length === 0 && !meetingContextPrompt.trim()) || transcriptCount === 0}
              >
                <Sparkles className="h-4 w-4 mr-2" />
                开始术语校对
              </Button>
            </>
          )}
          {isProcessing && (
            <Button variant="outline" onClick={handleCancel}>
              <X className="h-4 w-4 mr-2" />
              取消校对
            </Button>
          )}
          {error && (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                关闭
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  setError(null);
                  setProgress(null);
                }}
              >
                返回重试
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
