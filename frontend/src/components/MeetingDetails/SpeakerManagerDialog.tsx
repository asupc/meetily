'use client';

import { useCallback, useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { listMeetingSpeakers, renameSpeaker } from '@/lib/meeting-notes';
import type { SpeakerInfo } from '@/types';

interface SpeakerManagerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meetingId: string;
  speakerNames: Record<string, string>;
  onNamesChanged: (names: Record<string, string>) => void;
}

function formatStart(seconds: number | null): string {
  if (seconds === null || Number.isNaN(seconds)) return '';
  const total = Math.floor(seconds);
  const mm = Math.floor(total / 60).toString().padStart(2, '0');
  const ss = (total % 60).toString().padStart(2, '0');
  return `[${mm}:${ss}]`;
}

export function SpeakerManagerDialog({
  open,
  onOpenChange,
  meetingId,
  speakerNames,
  onNamesChanged,
}: SpeakerManagerDialogProps) {
  const [speakers, setSpeakers] = useState<SpeakerInfo[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [isLoading, setIsLoading] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const result = await listMeetingSpeakers(meetingId);
      setSpeakers(result);
      setDrafts(
        Object.fromEntries(
          result.map((speaker) => [speaker.speaker_id, speakerNames[speaker.speaker_id] ?? ''])
        )
      );
    } catch (error) {
      console.error('Failed to load speakers:', error);
      toast.error('读取说话人失败');
    } finally {
      setIsLoading(false);
    }
  }, [meetingId, speakerNames]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const handleSave = async (speakerId: string) => {
    const name = drafts[speakerId]?.trim() ?? '';
    setSavingId(speakerId);
    try {
      const updated = await renameSpeaker(meetingId, speakerId, name || null);
      setSpeakers(updated);
      const next = { ...speakerNames };
      if (name) next[speakerId] = name;
      else delete next[speakerId];
      onNamesChanged(next);
      toast.success('说话人名称已保存');
    } catch (error) {
      console.error('Failed to rename speaker:', error);
      toast.error('保存说话人名称失败');
    } finally {
      setSavingId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-w-lg max-h-[85vh] flex-col overflow-hidden"
        resizeStorageKey="speaker-manager"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2">
            <Users className="w-4 h-4" />
            说话人
          </DialogTitle>
          <DialogDescription>
            为本次录音识别出的说话人命名。名称仅用于本场会议。
          </DialogDescription>
        </DialogHeader>

        {isLoading ? (
          <p className="text-sm text-muted-foreground py-6 text-center">正在读取说话人…</p>
        ) : speakers.length === 0 ? (
          <p className="text-sm text-muted-foreground py-6 text-center">
            尚未识别出说话人。录音保存后会自动识别；也可稍后重试。
          </p>
        ) : (
          <div className="flex-1 min-h-0 space-y-3 overflow-y-auto custom-scrollbar pr-1">
            {speakers.map((speaker) => (
              <div key={speaker.speaker_id} className="flex items-end gap-2">
                <div className="flex-1 space-y-1">
                  <Label htmlFor={`speaker-${speaker.speaker_id}`} className="text-xs text-muted-foreground">
                    说话人 {speaker.speaker_id} · {speaker.segment_count} 段
                    {speaker.first_start_seconds !== null && ` · ${formatStart(speaker.first_start_seconds)}`}
                  </Label>
                  <Input
                    id={`speaker-${speaker.speaker_id}`}
                    value={drafts[speaker.speaker_id] ?? ''}
                    placeholder={`说话人 ${speaker.speaker_id}`}
                    onChange={(event) =>
                      setDrafts((prev) => ({ ...prev, [speaker.speaker_id]: event.target.value }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void handleSave(speaker.speaker_id);
                    }}
                  />
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={savingId === speaker.speaker_id}
                  onClick={() => void handleSave(speaker.speaker_id)}
                >
                  {savingId === speaker.speaker_id ? '保存中…' : '保存'}
                </Button>
              </div>
            ))}
          </div>
        )}

        <div className="mt-auto flex shrink-0 justify-end pt-2">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            完成
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
