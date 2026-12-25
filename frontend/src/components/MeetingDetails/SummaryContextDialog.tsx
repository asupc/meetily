'use client';

import { useEffect, useState } from 'react';
import { Sparkles, FilePlus2, X, RefreshCw, Cpu, Gauge } from 'lucide-react';
import { toast } from 'sonner';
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  EMPTY_SUMMARY_CONTEXT,
  hasSummaryContext,
  normaliseSummaryContext,
  saveSummaryContext,
  selectReferenceFiles,
  type SummaryContext,
} from '@/lib/meeting-notes';
import {
  SUMMARY_SPEED_OPTIONS,
  SummarySpeedMode,
  mergeModelOptions,
  readSummarySpeedMode,
  writeSummarySpeedMode,
} from '@/lib/summary-preferences';

interface SummaryContextDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  meetingId: string;
  initialContext: SummaryContext;
  isSubmitting?: boolean;
  onSubmit: (context: SummaryContext, modelOverride?: string, speedMode?: SummarySpeedMode) => Promise<void>;
  modelOptions?: string[];
  selectedModel?: string;
  onSelectModel?: (model: string) => void;
  onFetchRemoteModels?: () => Promise<string[]>;
}

export function SummaryContextDialog({
  open,
  onOpenChange,
  meetingId,
  initialContext,
  isSubmitting = false,
  onSubmit,
  modelOptions = [],
  selectedModel = '',
  onSelectModel,
  onFetchRemoteModels,
}: SummaryContextDialogProps) {
  const [context, setContext] = useState<SummaryContext>(EMPTY_SUMMARY_CONTEXT);
  const [remember, setRemember] = useState(true);
  const [saving, setSaving] = useState(false);
  const [localModel, setLocalModel] = useState(selectedModel);
  const [localSpeed, setLocalSpeed] = useState<SummarySpeedMode>(() => readSummarySpeedMode());
  const [fetchingModels, setFetchingModels] = useState(false);

  useEffect(() => {
    if (open) {
      setContext(normaliseSummaryContext(initialContext));
      setLocalModel(selectedModel);
      setLocalSpeed(readSummarySpeedMode());
    }
  }, [open, initialContext, selectedModel]);

  const effectiveModelChoices = mergeModelOptions(modelOptions, localModel);
  const speedHint = SUMMARY_SPEED_OPTIONS.find((o) => o.value === localSpeed)?.hint;

  const handlePullModels = async () => {
    if (!onFetchRemoteModels) return;
    setFetchingModels(true);
    try {
      const fetched = await onFetchRemoteModels();
      if (fetched.length > 0) {
        toast.success(`已获取 ${fetched.length} 个可用模型`);
        if (!fetched.includes(localModel) && !selectedModel) {
          setLocalModel(fetched[0]);
        }
      } else {
        toast.info('服务端未返回可用模型');
      }
    } catch (err) {
      toast.error('拉取模型列表失败', {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setFetchingModels(false);
    }
  };

  const update = (key: 'topics' | 'participants' | 'background' | 'references', value: string) =>
    setContext((prev) => ({ ...prev, [key]: value }));

  const [pickingFiles, setPickingFiles] = useState(false);

  const addReferenceFiles = async () => {
    setPickingFiles(true);
    try {
      const picked = await selectReferenceFiles();
      if (picked.length === 0) return;
      setContext((prev) => {
        const existing = new Set(prev.referenceFiles.map((file) => file.path));
        const additions = picked.filter((file) => !existing.has(file.path));
        return { ...prev, referenceFiles: [...prev.referenceFiles, ...additions] };
      });
    } catch (error) {
      console.error('Failed to select reference files:', error);
      toast.error('选择参考文件失败');
    } finally {
      setPickingFiles(false);
    }
  };

  const removeReferenceFile = (path: string) => {
    setContext((prev) => ({
      ...prev,
      referenceFiles: prev.referenceFiles.filter((file) => file.path !== path),
    }));
  };

  const submit = async () => {
    setSaving(true);
    try {
      if (remember && hasSummaryContext(context)) {
        await saveSummaryContext(meetingId, context);
      }
      const finalModel = localModel.trim();
      writeSummarySpeedMode(localSpeed);
      onSelectModel?.(finalModel);
      await onSubmit(context, finalModel || undefined, localSpeed);
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  const busy = saving || isSubmitting;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-[640px] max-h-[88vh] flex flex-col p-0 gap-0 overflow-hidden"
        resizeStorageKey="summary-context"
        minResizeWidth={360}
        minResizeHeight={320}
      >
        <DialogHeader className="shrink-0 space-y-1 border-b border-border px-5 pt-4 pb-3">
          <DialogTitle className="flex items-center gap-2 text-base">
            <Sparkles className="h-4 w-4 text-signal-ink" />
            生成摘要
          </DialogTitle>
          <DialogDescription className="text-xs">
            补充会议背景能让摘要更准确，所有内容均可留空直接生成。
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 min-h-0 space-y-3.5 overflow-y-auto custom-scrollbar px-5 py-4">
          <div className="rounded-md border border-border bg-muted/20 p-3 space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="min-w-0 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label className="flex items-center gap-1.5">
                    <Cpu className="h-3.5 w-3.5 text-primary" />
                    本次使用模型
                  </Label>
                  {onFetchRemoteModels && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-5 -my-1 px-1.5 text-[11px] gap-1 text-muted-foreground hover:text-foreground [&_svg]:size-3"
                      onClick={() => void handlePullModels()}
                      disabled={fetchingModels || busy}
                      title="从当前供应商拉取最新模型列表"
                    >
                      <RefreshCw className={fetchingModels ? 'animate-spin' : ''} />
                      拉取模型
                    </Button>
                  )}
                </div>
                <Select value={localModel} onValueChange={setLocalModel} disabled={busy}>
                  <SelectTrigger className="h-8 text-xs bg-background">
                    <SelectValue placeholder="选择模型" />
                  </SelectTrigger>
                  <SelectContent>
                    {effectiveModelChoices.map((m) => (
                      <SelectItem key={m} value={m} className="text-xs">
                        {m}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="min-w-0 space-y-1.5">
                <Label className="flex items-center gap-1.5">
                  <Gauge className="h-3.5 w-3.5 text-primary" />
                  生成速度档位
                </Label>
                <Select
                  value={localSpeed}
                  onValueChange={(v) => setLocalSpeed(v as SummarySpeedMode)}
                  disabled={busy}
                >
                  <SelectTrigger className="h-8 text-xs bg-background">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SUMMARY_SPEED_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value} className="text-xs">
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            {speedHint && (
              <p className="text-[11px] text-muted-foreground leading-relaxed">{speedHint}</p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="summary-topics">关键主题</Label>
              <Textarea
                id="summary-topics"
                rows={2}
                className="min-h-[64px] px-2.5 py-1.5 text-xs leading-relaxed"
                placeholder="核心问题或议题，例如：Q4 增长复盘；新版本排期"
                value={context.topics}
                onChange={(event) => update('topics', event.target.value)}
              />
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="summary-participants">参会人 / 讨论人员</Label>
              <Textarea
                id="summary-participants"
                rows={2}
                className="min-h-[64px] px-2.5 py-1.5 text-xs leading-relaxed"
                placeholder="逗号分隔，例如：张三、李四、王五"
                value={context.participants}
                onChange={(event) => update('participants', event.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="summary-background">背景与重点要求</Label>
            <Textarea
              id="summary-background"
              rows={2}
              className="min-h-[64px] px-2.5 py-1.5 text-xs leading-relaxed"
              placeholder="为什么开这个会、希望 AI 特别关注什么"
              value={context.background}
              onChange={(event) => update('background', event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="summary-references">参考材料说明</Label>
            <Textarea
              id="summary-references"
              rows={1}
              className="min-h-[36px] px-2.5 py-1.5 text-xs leading-relaxed"
              placeholder="补充说明，例如：以 PRD v2.3 为准（可选）"
              value={context.references}
              onChange={(event) => update('references', event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label>参考文件</Label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2.5 text-xs gap-1 [&_svg]:size-3.5"
                onClick={() => void addReferenceFiles()}
                disabled={pickingFiles || busy}
              >
                <FilePlus2 />
                添加文件
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              <span className="block">支持 TXT/MD/CSV、DOCX、XLSX、PDF，生成时读取文件最新内容辅助纠正识别错误。</span>
              <span className="block">文件内容将随摘要请求发送给当前模型服务商（使用云端模型时内容会离开本机）。</span>
            </p>
            {context.referenceFiles.length > 0 && (
              <ul className="max-h-24 space-y-1 overflow-y-auto custom-scrollbar pr-0.5">
                {context.referenceFiles.map((file) => (
                  <li
                    key={file.path}
                    className="flex items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-2.5 py-1 text-xs"
                  >
                    <span className="truncate" title={file.path}>
                      {file.name}
                    </span>
                    <button
                      type="button"
                      className="text-muted-foreground hover:text-foreground shrink-0"
                      onClick={() => removeReferenceFile(file.path)}
                      aria-label={`移除 ${file.name}`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <DialogFooter className="shrink-0 flex-row flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/20 px-5 py-3 sm:space-x-0">
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
            <input
              type="checkbox"
              checked={remember}
              onChange={(event) => setRemember(event.target.checked)}
              className="h-3.5 w-3.5 rounded border-border"
            />
            保存本次填写的信息，下次自动回填
          </label>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={busy}>
              取消
            </Button>
            <Button size="sm" onClick={() => void submit()} disabled={busy} className="gap-1.5">
              <Sparkles />
              {busy ? '正在生成…' : '生成摘要'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
