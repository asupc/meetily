import { VirtualizedTranscriptView } from '@/components/VirtualizedTranscriptView';
import { RecordingStatusBar } from '@/components/RecordingStatusBar';
import { RecordingInfoCard } from '@/components/RecordingInfoCard';
import { PermissionWarning } from '@/components/PermissionWarning';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Copy, GlobeIcon } from 'lucide-react';
import { useTranscripts } from '@/contexts/TranscriptContext';
import { useConfig } from '@/contexts/ConfigContext';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { usePermissionCheck } from '@/hooks/usePermissionCheck';
import { ModalType } from '@/hooks/useModalState';
import { useIsLinux } from '@/hooks/usePlatform';
import { useMemo } from 'react';

/**
 * TranscriptPanel Component
 *
 * Displays transcript content with controls for copying and language settings.
 * In pure audio-only recording mode (or idle before recording), provides a structured
 * meeting context form so users can capture title, topics, participants, background,
 * terminology, and reference files for downstream transcription and summary generation.
 */

interface TranscriptPanelProps {
  isProcessingStop: boolean;
  isStopping: boolean;
  showModal: (name: ModalType, message?: string) => void;
}

export function TranscriptPanel({
  isProcessingStop,
  isStopping,
  showModal
}: TranscriptPanelProps) {
  const { transcripts, transcriptContainerRef, copyTranscript } = useTranscripts();
  const { transcriptModelConfig } = useConfig();
  const { isRecording, isPaused, liveTranscription } = useRecordingState();
  const { checkPermissions, isChecking, hasSystemAudio, hasMicrophone } = usePermissionCheck();
  const isLinux = useIsLinux();

  const segments = useMemo(() =>
    transcripts.map(t => ({
      id: t.id,
      timestamp: t.audio_start_time ?? 0,
      endTime: t.audio_end_time,
      text: t.text,
      confidence: t.confidence,
    })),
    [transcripts]
  );

  const showAudioOnlyInfoCard =
    (isRecording && !liveTranscription && segments.length === 0)
    || (!isRecording && segments.length === 0);

  return (
    <section className="hw-panel w-full flex-1 min-h-0 flex flex-col overflow-hidden">
      {/* 面板眉栏：丝印标识 + 段数读数 + 操作键 */}
      <div className="shrink-0 h-11 px-3.5 bg-muted/45 border-b border-border flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="hw-label text-foreground/80">转写流 · Transcript</span>
          {segments.length > 0 && (
            <span className="font-mono text-[10px] tabular-nums text-muted-foreground bg-background/70 border border-border rounded-[2px] px-1.5 py-0.5">
              {String(segments.length).padStart(2, '0')} SEG
            </span>
          )}
          {isRecording && (
            <span
              className={`hidden sm:inline-flex items-center px-1.5 py-0.5 rounded-[2px] font-mono text-[10px] border shrink-0 ${
                liveTranscription
                  ? 'bg-primary/10 border-primary/30 text-signal-ink'
                  : 'bg-muted border-border text-muted-foreground'
              }`}
            >
              {liveTranscription ? 'LIVE · 实时转录' : 'AUDIO · 纯录音'}
            </span>
          )}
        </div>

        <ButtonGroup>
          {transcripts?.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              onClick={copyTranscript}
              title="复制转录"
              className="h-7 text-xs shadow-none"
            >
              <Copy className="w-3.5 h-3.5" />
              <span className="hidden md:inline">复制</span>
            </Button>
          )}
          {(transcriptModelConfig.provider === "localWhisper" || transcriptModelConfig.provider === "qwen_asr") && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => showModal('languageSettings')}
              title="转录语言"
              className="h-7 text-xs shadow-none"
            >
              <GlobeIcon className="w-3.5 h-3.5" />
              <span className="hidden md:inline">语言</span>
            </Button>
          )}
        </ButtonGroup>
      </div>

      {/* 权限提示（非 Linux 且未录音时显示） */}
      {!isRecording && !isChecking && !isLinux && (
        <div className="shrink-0 px-4 pt-3">
          <PermissionWarning
            hasMicrophone={hasMicrophone}
            hasSystemAudio={hasSystemAudio}
            onRecheck={checkPermissions}
            isRechecking={isChecking}
          />
        </div>
      )}

      {/* 主内容区 */}
      {showAudioOnlyInfoCard ? (
        <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar px-4 py-4">
          <div className="mx-auto w-full max-w-4xl space-y-3.5">
            {isRecording && <RecordingStatusBar isPaused={isPaused} />}
            <RecordingInfoCard isRecording={isRecording} isPaused={isPaused} />
          </div>
        </div>
      ) : (
        <div className="flex-1 min-h-0 relative" ref={transcriptContainerRef}>
          <VirtualizedTranscriptView
            segments={segments}
            isRecording={isRecording}
            isPaused={isPaused}
            isProcessing={isProcessingStop}
            isStopping={isStopping}
            liveTranscription={liveTranscription}
            enableStreaming={isRecording}
            showConfidence={true}
          />
        </div>
      )}
    </section>
  );
}
