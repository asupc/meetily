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
  // indicates stop-processing state for transcripts; derived from backend statuses.
  isProcessingStop: boolean;
  isStopping: boolean;
  showModal: (name: ModalType, message?: string) => void;
}

export function TranscriptPanel({
  isProcessingStop,
  isStopping,
  showModal
}: TranscriptPanelProps) {
  // Contexts
  const { transcripts, transcriptContainerRef, copyTranscript } = useTranscripts();
  const { transcriptModelConfig } = useConfig();
  const { isRecording, isPaused, liveTranscription } = useRecordingState();
  const { checkPermissions, isChecking, hasSystemAudio, hasMicrophone } = usePermissionCheck();
  const isLinux = useIsLinux();

  // Convert transcripts to segments for virtualized view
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

  // Show the structured meeting info editor when recording in pure audio-only mode
  // or when idle with no live transcripts yet.
  const showAudioOnlyInfoCard =
    (isRecording && !liveTranscription && segments.length === 0)
    || (!isRecording && segments.length === 0);

  return (
    <div ref={transcriptContainerRef} className="w-full bg-background flex flex-col overflow-y-auto custom-scrollbar">
      {/* Studio Top Context Bar */}
      <div className="sticky top-0 z-10 h-14 px-5 bg-card/95 backdrop-blur-sm border-b border-border flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          {isRecording ? (
            isPaused ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                已暂停
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-red-500/15 text-red-600 dark:text-red-400 shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-rec-pulse" />
                录音中
              </span>
            )
          ) : (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-muted border border-border text-muted-foreground shrink-0">
              待机就绪
            </span>
          )}
          <span className="text-sm font-semibold text-foreground truncate">实时录音工作台</span>
          {isRecording && (
            <span
              className={`hidden sm:inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-medium border shrink-0 ${
                liveTranscription
                  ? 'bg-blue-500/10 border-blue-500/25 text-blue-700 dark:text-blue-300'
                  : 'bg-muted border-border text-muted-foreground'
              }`}
            >
              {liveTranscription ? '实时转录已开启' : '纯录音模式'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <ButtonGroup>
            {transcripts?.length > 0 && (
              <Button
                variant="outline"
                size="sm"
                onClick={copyTranscript}
                title="复制转录"
                className="h-8 text-xs"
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
                className="h-8 text-xs"
              >
                <GlobeIcon className="w-3.5 h-3.5" />
                <span className="hidden md:inline">语言</span>
              </Button>
            )}
          </ButtonGroup>
        </div>
      </div>

      {/* Permission Warning - Not needed on Linux */}
      {!isRecording && !isChecking && !isLinux && (
        <div className="flex justify-center px-4 pt-4">
          <PermissionWarning
            hasMicrophone={hasMicrophone}
            hasSystemAudio={hasSystemAudio}
            onRecheck={checkPermissions}
            isRechecking={isChecking}
          />
        </div>
      )}

      {/* Main Content */}
      <div className="pb-28 pt-5 px-5">
        <div className="flex justify-center">
          <div className="w-full max-w-3xl">
            {showAudioOnlyInfoCard ? (
              <div className="space-y-4">
                {isRecording && <RecordingStatusBar isPaused={isPaused} />}
                <RecordingInfoCard isRecording={isRecording} isPaused={isPaused} />
              </div>
            ) : (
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
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
