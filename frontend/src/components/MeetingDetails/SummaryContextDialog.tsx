'use client';

import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import {
  EMPTY_SUMMARY_CONTEXT,
  hasSummaryContext,
  normaliseSummaryContext,
  saveSummaryContext,
  type SummaryContext,
} from '@/lib/meeting-notes';

interface SummaryContextDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meetingId: string;
  initialContext: SummaryContext;
  isSubmitting?: boolean;
  onSubmit: (context: SummaryContext) => Promise<void>;
}

export function SummaryContextDialog({
  open,
  onOpenChange,
  meetingId,
  initialContext,
  isSubmitting = false,
  onSubmit,
}: SummaryContextDialogProps) {
  const [context, setContext] = useState<SummaryContext>(EMPTY_SUMMARY_CONTEXT);
  const [remember, setRemember] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setContext(normaliseSummaryContext(initialContext));
  }, [open, initialContext]);

  const update = (key: keyof SummaryContext, value: string) =>
    setContext((prev) => ({ ...prev, [key]: value }));

  const submit = async () => {
    setSaving(true);
    try {
      if (remember && hasSummaryContext(context)) {
        await saveSummaryContext(meetingId, context);
      }
      await onSubmit(context);
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  const busy = saving || isSubmitting;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="w-4 h-4" />
            生成摘要
          </DialogTitle>
          <DialogDescription>
            补充会议背景能让摘要更准确。可留空直接生成。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="summary-topics">关键主题</Label>
            <Textarea
              id="summary-topics"
              rows={2}
              placeholder="本次会议要解决的核心问题、议题，例如：Q4 增长复盘；新版本排期"
              value={context.topics}
              onChange={(event) => update('topics', event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="summary-participants">参会人 / 讨论人员</Label>
            <Textarea
              id="summary-participants"
              rows={2}
              placeholder="用逗号或换行分隔，例如：张三、李四、王五"
              value={context.participants}
              onChange={(event) => update('participants', event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="summary-background">背景与重点要求</Label>
            <Textarea
              id="summary-background"
              rows={3}
              placeholder="为什么开这个会、希望 AI 特别关注什么"
              value={context.background}
              onChange={(event) => update('background', event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="summary-references">参考材料</Label>
            <Textarea
              id="summary-references"
              rows={2}
              placeholder="相关文档、上次纪要、链接等（可选）"
              value={context.references}
              onChange={(event) => update('references', event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="summary-glossary">术语纠正</Label>
            <Textarea
              id="summary-glossary"
              rows={2}
              placeholder={'每行一条，格式：错词 => 正确词\n例如：WrapperMap => WaferMap'}
              value={context.glossary}
              onChange={(event) => update('glossary', event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              语音识别可能把专业词听错，生成摘要前会按此表自动纠正。
            </p>
          </div>

          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <input
              type="checkbox"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
              className="h-4 w-4 rounded border-border"
            />
            保存本次填写的信息，下次自动回填
          </label>
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={busy}>
            取消
          </Button>
          <Button size="sm" onClick={() => void submit()} disabled={busy} className="gap-2">
            <Sparkles className="w-4 h-4" />
            {busy ? '正在生成…' : '生成摘要'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
