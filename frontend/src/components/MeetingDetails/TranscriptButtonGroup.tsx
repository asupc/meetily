"use client";

import { useState, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { Copy, FolderOpen, Loader2, RefreshCw, Sparkles, Users } from 'lucide-react';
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
 isTranscribing?: boolean;
 transcribingProgress?: number;
 isOtherTranscribing?: boolean;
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
 isTranscribing = false,
 transcribingProgress,
 isOtherTranscribing = false,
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
 <div className="w-full">
 <div className="flex flex-wrap items-center justify-start w-full gap-1.5">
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
 className="px-2.5 @[22rem]:px-3"
 onClick={() => {
 onOpenMeetingFolder();
 }}
 title="打开录音文件夹"
 >
 <FolderOpen className="mr-1" size={18} />
 <span className="hidden @[22rem]:inline">录音</span>
 </Button>

 {onManageSpeakers && (
 <Button
 size="sm"
 variant="outline"
 className="px-2 @[22rem]:px-3"
 onClick={onManageSpeakers}
 disabled={!hasExistingTranscripts || isTranscribing}
 title="查看并命名说话人"
 >
 <Users className="mr-1" size={18} />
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
 disabled={!hasExistingTranscripts || isTranscribing}
 title={
 isTranscribing
 ? '正在转录中，请等待转录完成后再校对'
 : hasExistingTranscripts
 ? '使用行业词表与大语言模型单独校对专业术语'
 : '暂无可校对的转录内容'
 }
 >
 <Sparkles className="mr-1" size={16} />
 <span className="hidden @[22rem]:inline">术语校对</span>
 </Button>
 )}

 {canTranscribeAudio && (
 <Button
 size="sm"
 variant="outline"
 disabled={isOtherTranscribing}
 className="px-2.5 @[22rem]:px-3"
 onClick={() => {
 if (onOpenRetranscribe) {
 onOpenRetranscribe();
 } else {
 setShowRetranscribeDialog(true);
 }
 }}
 title={
 isTranscribing
 ? '当前会议正在转录中，点击查看进度或取消'
 : isOtherTranscribing
 ? '另一个会议正在后台转录中，请等待完成或先取消'
 : hasExistingTranscripts
 ? '重新转录该会议的录音（将覆盖当前转录内容）'
 : '选择语音模型转录已录制的音频'
 }
 >
 {isTranscribing ? (
 <Loader2 className="h-4 w-4 animate-spin mr-1 text-signal-ink" />
 ) : (
 <RefreshCw className="mr-1" size={18} />
 )}
 <span className="hidden @[22rem]:inline">
 {isTranscribing
 ? `转录中${typeof transcribingProgress === 'number' ? ` ${Math.round(transcribingProgress)}%` : '…'}`
 : hasExistingTranscripts
 ? '重新转录'
 : '模型转录'}
 </span>
 </Button>
 )}
 </div>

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
