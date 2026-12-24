"use client";

import { Transcript, TranscriptSegmentData } from '@/types';
import type { SummaryContext } from '@/lib/meeting-notes';
import { VirtualizedTranscriptView } from '@/components/VirtualizedTranscriptView';
import { TranscriptButtonGroup } from './TranscriptButtonGroup';
import { RetranscribeDialog } from './RetranscribeDialog';
import { TerminologyProofreadDialog } from './TerminologyProofreadDialog';
import { Button } from '@/components/ui/button';
import { AlertCircle, Loader2, Mic, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { toast } from 'sonner';

interface ActiveRetranscriptionStatus {
  meeting_id: string;
  stage: string;
  progress_percentage: number;
  message: string;
}

interface TranscriptPanelProps {
  transcripts: Transcript[];
  onCopyTranscript: () => void;
  onOpenMeetingFolder: () => Promise<void>;
  isRecording: boolean;
  disableAutoScroll?: boolean;

  // Optional pagination props (when using virtualization)
  usePagination?: boolean;
  segments?: TranscriptSegmentData[];
  hasMore?: boolean;
  isLoadingMore?: boolean;
  totalCount?: number;
  loadedCount?: number;
  onLoadMore?: () => void;

  // Retranscription props
  meetingId?: string;
  meetingFolderPath?: string | null;
  onRefetchTranscripts?: () => Promise<void>;
  onAutoSummaryRequested?: (context: SummaryContext) => Promise<void>;

  // Audio playback jump callback
  onSegmentClick?: (segment: TranscriptSegmentData) => void;

  // Speaker id → display name map for labeling segments
  speakerNames?: Record<string, string>;
  // Open the speaker rename dialog
  onManageSpeakers?: () => void;
}

export function TranscriptPanel({
  transcripts,
  onCopyTranscript,
  onOpenMeetingFolder,
  isRecording,
  disableAutoScroll = false,
  usePagination = false,
  segments,
  hasMore,
  isLoadingMore,
  totalCount,
  loadedCount,
  onLoadMore,
  meetingId,
  meetingFolderPath,
  onRefetchTranscripts,
  onAutoSummaryRequested,
  onSegmentClick,
  speakerNames = {},
  onManageSpeakers,
}: TranscriptPanelProps) {
  const [showRetranscribeDialog, setShowRetranscribeDialog] = useState(false);
  const [showProofreadDialog, setShowProofreadDialog] = useState(false);
  const [activeJob, setActiveJob] = useState<ActiveRetranscriptionStatus | null>(null);
  const [isCancellingJob, setIsCancellingJob] = useState(false);

  const onRefetchRef = useRef(onRefetchTranscripts);
  useEffect(() => {
    onRefetchRef.current = onRefetchTranscripts;
  }, [onRefetchTranscripts]);

  // Query current backend retranscription status on mount / meeting change and subscribe to live events
  useEffect(() => {
    let disposed = false;
    const unlisteners: UnlistenFn[] = [];

    invoke<ActiveRetranscriptionStatus | null>('get_retranscription_status_command')
      .then((status) => {
        if (!disposed) {
          setActiveJob(status);
        }
      })
      .catch(() => {
        // Ignore when running outside Tauri
      });

    const setupListeners = async () => {
      const unlistenProgress = await listen<ActiveRetranscriptionStatus>(
        'retranscription-progress',
        (event) => {
          if (!disposed) {
            setActiveJob(event.payload);
          }
        }
      );
      if (disposed) {
        unlistenProgress();
        return;
      }
      unlisteners.push(unlistenProgress);

      const unlistenComplete = await listen<{ meeting_id: string }>(
        'retranscription-complete',
        (event) => {
          if (disposed) return;
          setActiveJob((prev) =>
            prev?.meeting_id === event.payload.meeting_id ? null : prev
          );
          setIsCancellingJob(false);
          if (meetingId && event.payload.meeting_id === meetingId) {
            void onRefetchRef.current?.();
          }
        }
      );
      if (disposed) {
        unlistenComplete();
        unlisteners.forEach((u) => u());
        return;
      }
      unlisteners.push(unlistenComplete);

      const unlistenError = await listen<{ meeting_id: string; error: string }>(
        'retranscription-error',
        (event) => {
          if (disposed) return;
          setActiveJob((prev) =>
            prev?.meeting_id === event.payload.meeting_id ? null : prev
          );
          setIsCancellingJob(false);
        }
      );
      if (disposed) {
        unlistenError();
        unlisteners.forEach((u) => u());
        return;
      }
      unlisteners.push(unlistenError);
    };

    void setupListeners();

    return () => {
      disposed = true;
      unlisteners.forEach((u) => u());
    };
  }, [meetingId]);

  const handleCancelActiveJob = useCallback(async () => {
    setIsCancellingJob(true);
    try {
      await invoke('cancel_retranscription_command');
      toast.info('已发送取消请求，等待当前片段处理完成…');
    } catch (err) {
      setIsCancellingJob(false);
      setActiveJob(null);
      console.warn('Failed to cancel retranscription:', err);
    }
  }, []);

  const handleRetranscribeComplete = useCallback(async () => {
    if (onRefetchTranscripts) {
      await onRefetchTranscripts();
    }
  }, [onRefetchTranscripts]);

  // Convert transcripts to segments if pagination is not used but we want virtualization
  const convertedSegments = useMemo(() => {
    if (usePagination && segments) {
      return segments;
    }
    // Convert transcripts to segments for virtualization
    return transcripts.map(t => ({
      id: t.id,
      timestamp: t.audio_start_time ?? 0,
      endTime: t.audio_end_time,
      text: t.text,
      confidence: t.confidence,
      speaker: t.speaker ?? null,
      speakerName: t.speaker ? speakerNames[t.speaker] : undefined,
    }));
  }, [transcripts, usePagination, segments, speakerNames]);

  const effectiveTranscriptCount = usePagination
    ? (totalCount ?? convertedSegments.length)
    : (transcripts?.length || 0);
  const canTranscribeAudio = Boolean(meetingId && meetingFolderPath);
  const isCurrentMeetingTranscribing = Boolean(
    meetingId && activeJob && activeJob.meeting_id === meetingId
  );
  const isOtherMeetingTranscribing = Boolean(
    activeJob && (!meetingId || activeJob.meeting_id !== meetingId)
  );

  return (
    <div className="flex h-full min-w-0 w-full bg-background flex-col relative @container">
      {/* Title area */}
      <div className="px-4 py-3 bg-card/70 border-b border-border">
        <TranscriptButtonGroup
          transcriptCount={effectiveTranscriptCount}
          onCopyTranscript={onCopyTranscript}
          onOpenMeetingFolder={onOpenMeetingFolder}
          meetingId={meetingId}
          meetingFolderPath={meetingFolderPath}
          onRefetchTranscripts={onRefetchTranscripts}
          onOpenRetranscribe={canTranscribeAudio ? () => setShowRetranscribeDialog(true) : undefined}
          onOpenProofread={meetingId ? () => setShowProofreadDialog(true) : undefined}
          onManageSpeakers={onManageSpeakers}
          isTranscribing={isCurrentMeetingTranscribing}
          transcribingProgress={isCurrentMeetingTranscribing ? activeJob?.progress_percentage : undefined}
          isOtherTranscribing={isOtherMeetingTranscribing}
        />
      </div>

      {/* Live banner when THIS meeting is re-transcribing over existing transcripts */}
      {isCurrentMeetingTranscribing && convertedSegments.length > 0 && activeJob && (
        <div className="px-4 py-2.5 bg-blue-500/10 border-b border-blue-500/20 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <Loader2 className="w-4 h-4 animate-spin text-blue-600 dark:text-blue-400 shrink-0" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-foreground truncate">
                  {isCancellingJob ? '正在取消转录…' : activeJob.message || '正在后台转录音频…'}
                </span>
                <span className="text-blue-600 dark:text-blue-400 font-medium shrink-0">
                  {Math.round(activeJob.progress_percentage)}%
                </span>
              </div>
              <div className="w-full bg-border rounded-full h-1.5 overflow-hidden">
                <div
                  className="bg-blue-600 h-1.5 rounded-full transition-all duration-300"
                  style={{ width: `${Math.min(activeJob.progress_percentage, 100)}%` }}
                />
              </div>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs shrink-0"
            disabled={isCancellingJob}
            onClick={() => void handleCancelActiveJob()}
          >
            <X className="w-3.5 h-3.5 mr-1" />
            取消
          </Button>
        </div>
      )}

      {/* Info banner when ANOTHER meeting is currently transcribing in the background */}
      {isOtherMeetingTranscribing && activeJob && (
        <div className="px-4 py-2 bg-amber-500/10 border-b border-amber-500/20 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 min-w-0 text-amber-800 dark:text-amber-300">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              另一个会议正在后台转录中（{Math.round(activeJob.progress_percentage)}%），完成后即可转录当前会议。
            </span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs text-amber-800 dark:text-amber-300 hover:bg-amber-500/15 shrink-0"
            disabled={isCancellingJob}
            onClick={() => void handleCancelActiveJob()}
          >
            {isCancellingJob ? '取消中…' : '取消该任务'}
          </Button>
        </div>
      )}

      {/* Transcript content - show live progress or audio transcription CTA */}
      <div className="flex-1 overflow-hidden pb-4">
        {!isRecording && convertedSegments.length === 0 ? (
          isCurrentMeetingTranscribing && activeJob ? (
            <div className="h-full flex flex-col items-center justify-center px-6 text-center">
              <div className="w-12 h-12 rounded-2xl bg-blue-500/15 border border-blue-500/25 flex items-center justify-center mb-4">
                <Loader2 className="w-6 h-6 animate-spin text-blue-600 dark:text-blue-400" />
              </div>
              <p className="text-base font-semibold text-foreground">
                {isCancellingJob ? '正在取消转录…' : '正在转录本次录音…'}
              </p>
              <p className="text-sm text-muted-foreground mt-1.5 max-w-sm">
                {activeJob.message || '正在后台处理音频文件，请稍候…'}
              </p>
              <div className="w-full max-w-xs mt-4 space-y-1.5">
                <div className="w-full bg-border rounded-full h-2.5 overflow-hidden">
                  <div
                    className="bg-blue-600 h-2.5 rounded-full transition-all duration-300 ease-out"
                    style={{ width: `${Math.min(activeJob.progress_percentage, 100)}%` }}
                  />
                </div>
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>{activeJob.stage}</span>
                  <span>{Math.round(activeJob.progress_percentage)}%</span>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-5"
                disabled={isCancellingJob}
                onClick={() => void handleCancelActiveJob()}
              >
                <X className="w-4 h-4 mr-1.5" />
                {isCancellingJob ? '正在取消…' : '取消转录'}
              </Button>
            </div>
          ) : (
            <div className="h-full flex flex-col items-center justify-center px-6 text-center">
              <div className="w-12 h-12 rounded-2xl bg-amber-500/12 border border-amber-500/20 flex items-center justify-center mb-4">
                <Mic className="w-6 h-6 text-amber-600 dark:text-amber-400" />
              </div>
              <p className="text-base font-semibold text-foreground">本次会议暂无转录内容</p>
              <p className="text-sm text-muted-foreground mt-1.5 max-w-sm">
                {canTranscribeAudio
                  ? isOtherMeetingTranscribing
                    ? '另一个会议正在后台转录中，待其完成或取消后即可转录本次录音。'
                    : '录音文件已保存，你可以选择已下载的语音模型立即转录本次录音。'
                  : '本次会议尚未生成转录文本。'}
              </p>
              {canTranscribeAudio && (
                <Button
                  type="button"
                  disabled={isOtherMeetingTranscribing}
                  className="mt-5 bg-blue-600 hover:bg-blue-700 text-white"
                  onClick={() => setShowRetranscribeDialog(true)}
                >
                  <Sparkles className="w-4 h-4 mr-2" />
                  {isOtherMeetingTranscribing ? '等待其他转录完成…' : '使用模型转录'}
                </Button>
              )}
            </div>
          )
        ) : (
          <VirtualizedTranscriptView
            segments={convertedSegments}
            isRecording={isRecording}
            isPaused={false}
            isProcessing={false}
            isStopping={false}
            enableStreaming={false}
            showConfidence={true}
            disableAutoScroll={disableAutoScroll}
            hasMore={hasMore}
            isLoadingMore={isLoadingMore}
            totalCount={totalCount}
            loadedCount={loadedCount}
            onLoadMore={onLoadMore}
            onSegmentClick={onSegmentClick}
          />
        )}
      </div>

      {canTranscribeAudio && meetingId && meetingFolderPath && (
        <RetranscribeDialog
          open={showRetranscribeDialog}
          onOpenChange={setShowRetranscribeDialog}
          meetingId={meetingId}
          meetingFolderPath={meetingFolderPath}
          hasExistingTranscripts={effectiveTranscriptCount > 0}
          onComplete={handleRetranscribeComplete}
          onAutoSummaryRequested={onAutoSummaryRequested}
        />
      )}

      {meetingId && (
        <TerminologyProofreadDialog
          open={showProofreadDialog}
          onOpenChange={setShowProofreadDialog}
          meetingId={meetingId}
          transcriptCount={effectiveTranscriptCount}
          onComplete={handleRetranscribeComplete}
        />
      )}
    </div>
  );
}
