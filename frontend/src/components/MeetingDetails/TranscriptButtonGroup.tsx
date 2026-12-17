"use client";

import { useState, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import { Copy, FolderOpen, RefreshCw, Sparkles, Users } from 'lucide-react';
import { RetranscribeDialog } from './RetranscribeDialog';
import { TerminologyProofreadDialog } from './TerminologyProofreadDialog';


interface TranscriptButtonGroupProps {
  transcriptCount: number;
  onCopyTranscript: () => void;
  onOpenMeetingFolder: () => Promise<void>;
  meetingId?: string;
  meetingFolderPath?: string | null;
  onRefetchTranscripts?: () => Promise<void>;
  onOpenRetranscribe?: () => void;
  onOpenProofread?: () => void;
  onManageSpeakers?: () => void;
}


export function TranscriptButtonGroup({
  transcriptCount,
  onCopyTranscript,
  onOpenMeetingFolder,
  meetingId,
  meetingFolderPath,
  onRefetchTranscripts,
  onOpenRetranscribe,
  onOpenProofread,
  onManageSpeakers,
}: TranscriptButtonGroupProps) {
  const [showRetranscribeDialog, setShowRetranscribeDialog] = useState(false);
  const [showProofreadDialog, setShowProofreadDialog] = useState(false);

  const canTranscribeAudio = Boolean(meetingId && meetingFolderPath);
  const hasExistingTranscripts = transcriptCount > 0;

  const handleRetranscribeComplete = useCallback(async () => {
    // Refetch transcripts to show the updated data
    if (onRefetchTranscripts) {
      await onRefetchTranscripts();
    }
  }, [onRefetchTranscripts]);

  return (
    <div className="flex items-center justify-center w-full gap-2">
      <ButtonGroup>
        <Button
          variant="outline"
          size="sm"
          className="px-2 @[22rem]:px-3"
          onClick={() => {
            onCopyTranscript();
          }}
          disabled={transcriptCount === 0}
          title={transcriptCount === 0 ? '暂无转录内容' : '复制转录'}
        >
          <Copy />
          <span className="hidden @[22rem]:inline">复制</span>
        </Button>

        <Button
          size="sm"
          variant="outline"
          className="px-2 @[22rem]:px-4"
          onClick={() => {
            onOpenMeetingFolder();
          }}
          title="打开录音文件夹"
        >
          <FolderOpen className="@[22rem]:mr-2" size={18} />
          <span className="hidden @[22rem]:inline">录音</span>
        </Button>

        {onManageSpeakers && (
          <Button
            size="sm"
            variant="outline"
            className="px-2 @[22rem]:px-3"
            onClick={onManageSpeakers}
            disabled={!hasExistingTranscripts}
            title="查看并命名说话人"
          >
            <Users className="@[22rem]:mr-2" size={18} />
            <span className="hidden @[22rem]:inline">说话人</span>
          </Button>
        )}

        {meetingId && (
          <Button
            size="sm"
            variant="outline"
            className="px-2 @[22rem]:px-3"
            onClick={() => {
              if (onOpenProofread) {
                onOpenProofread();
              } else {
                setShowProofreadDialog(true);
              }
            }}
            disabled={!hasExistingTranscripts}
            title={
              hasExistingTranscripts
                ? '使用行业词表与大语言模型单独校对专业术语'
                : '暂无可校对的转录内容'
            }
          >
            <Sparkles className="@[22rem]:mr-2" size={16} />
            <span className="hidden @[22rem]:inline">术语校对</span>
          </Button>
        )}

        {canTranscribeAudio && (
          <Button
            size="sm"
            variant="outline"
            className="bg-gradient-to-r from-blue-50 dark:from-blue-950/40 to-purple-50 dark:to-purple-950/40 hover:from-blue-100 dark:hover:from-blue-900/50 hover:to-purple-100 dark:hover:to-purple-900/50 border-blue-200 dark:border-blue-900 px-2 @[22rem]:px-4"
            onClick={() => {
              if (onOpenRetranscribe) {
                onOpenRetranscribe();
              } else {
                setShowRetranscribeDialog(true);
              }
            }}
            title={hasExistingTranscripts ? '重新转录该会议的录音（将覆盖当前转录内容）' : '选择语音模型转录已录制的音频'}
          >
            <RefreshCw className="@[22rem]:mr-2" size={18} />
            <span className="hidden @[22rem]:inline">
              {hasExistingTranscripts ? '重新转录' : '模型转录'}
            </span>
          </Button>
        )}
      </ButtonGroup>

      {!onOpenRetranscribe && canTranscribeAudio && meetingId && meetingFolderPath && (
        <RetranscribeDialog
          open={showRetranscribeDialog}
          onOpenChange={setShowRetranscribeDialog}
          meetingId={meetingId}
          meetingFolderPath={meetingFolderPath}
          hasExistingTranscripts={hasExistingTranscripts}
          onComplete={handleRetranscribeComplete}
        />
      )}

      {!onOpenProofread && meetingId && (
        <TerminologyProofreadDialog
          open={showProofreadDialog}
          onOpenChange={setShowProofreadDialog}
          meetingId={meetingId}
          transcriptCount={transcriptCount}
          onComplete={handleRetranscribeComplete}
        />
      )}
    </div>
  );
}
