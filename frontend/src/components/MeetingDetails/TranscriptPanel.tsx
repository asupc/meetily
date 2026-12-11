"use client";

import { Transcript, TranscriptSegmentData } from '@/types';
import { VirtualizedTranscriptView } from '@/components/VirtualizedTranscriptView';
import { TranscriptButtonGroup } from './TranscriptButtonGroup';
import { RetranscribeDialog } from './RetranscribeDialog';
import { Button } from '@/components/ui/button';
import { Mic, Sparkles } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';

interface TranscriptPanelProps {
  transcripts: Transcript[];
  customPrompt: string;
  onPromptChange: (value: string) => void;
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

  // Audio playback jump callback
  onSegmentClick?: (segment: TranscriptSegmentData) => void;

  // Speaker id → display name map for labeling segments
  speakerNames?: Record<string, string>;
  // Open the speaker rename dialog
  onManageSpeakers?: () => void;
}

export function TranscriptPanel({
  transcripts,
  customPrompt,
  onPromptChange,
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
  onSegmentClick,
  speakerNames = {},
  onManageSpeakers,
}: TranscriptPanelProps) {
  const [showRetranscribeDialog, setShowRetranscribeDialog] = useState(false);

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
          onManageSpeakers={onManageSpeakers}
        />
      </div>

      {/* Transcript content - show audio transcription CTA when saved meeting has no transcripts yet */}
      <div className="flex-1 overflow-hidden pb-4">
        {!isRecording && convertedSegments.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center px-6 text-center">
            <div className="w-12 h-12 rounded-2xl bg-amber-500/12 border border-amber-500/20 flex items-center justify-center mb-4">
              <Mic className="w-6 h-6 text-amber-600 dark:text-amber-400" />
            </div>
            <p className="text-base font-semibold text-foreground">本次会议暂无转录内容</p>
            <p className="text-sm text-muted-foreground mt-1.5 max-w-sm">
              {canTranscribeAudio
                ? '录音文件已保存，你可以选择已下载的语音模型立即转录本次录音。'
                : '本次会议尚未生成转录文本。'}
            </p>
            {canTranscribeAudio && (
              <Button
                type="button"
                className="mt-5 bg-blue-600 hover:bg-blue-700 text-white"
                onClick={() => setShowRetranscribeDialog(true)}
              >
                <Sparkles className="w-4 h-4 mr-2" />
                使用模型转录
              </Button>
            )}
          </div>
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
        />
      )}

      {/* Custom prompt input at bottom of transcript section */}
      {!isRecording && convertedSegments.length > 0 && (
        <div className="p-3 bg-card/80 border-t border-border">
          <textarea
            placeholder="为 AI 摘要添加上下文，例如参会人、会议概览、目标等…"
            className="w-full px-3 py-2 border border-border rounded-md text-sm focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500 bg-background shadow-sm min-h-[80px] resize-y"
            value={customPrompt}
            onChange={(e) => onPromptChange(e.target.value)}
          />
        </div>
      )}
    </div>
  );
}
