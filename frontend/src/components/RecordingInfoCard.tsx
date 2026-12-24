'use client';

import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  Check,
  Eye,
  FilePlus2,
  FileText,
  RotateCcw,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { invoke } from '@tauri-apps/api/core';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { selectReferenceFiles } from '@/lib/meeting-notes';
import {
  INDUSTRY_PRESETS,
  buildEffectiveVocabulary,
  loadTerminologyPreferences,
} from '@/lib/terminology-preferences';
import { IndustryTerminologyPreviewDialog } from '@/components/IndustryTerminologyPreviewDialog';
import { buildQwenAsrContextPrompt } from '@/lib/qwen-asr-preferences';
import {
  EMPTY_RECORDING_DRAFT,
  RecordingMeetingDraft,
  clearRecordingDraft,
  hasRecordingDraftContent,
  loadRecordingDraft,
  saveRecordingDraft,
} from '@/lib/recording-draft';

interface RecordingInfoCardProps {
  isRecording: boolean;
  isPaused: boolean;
}

export function RecordingInfoCard({ isRecording, isPaused }: RecordingInfoCardProps) {
  const [draft, setDraft] = useState<RecordingMeetingDraft>(EMPTY_RECORDING_DRAFT);
  const [pickingFiles, setPickingFiles] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewIndustryId, setPreviewIndustryId] = useState<string | null>(null);

  // Load any in-session draft; if terminology hasn't been customized yet, seed from global preferences.
  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      const existing = loadRecordingDraft();
      if (
        !existing.terminologyTouched
        && existing.selectedIndustries.length === 0
        && !existing.customTerms.trim()
      ) {
        const globalPrefs = await loadTerminologyPreferences();
        if (cancelled) return;
        const seeded: RecordingMeetingDraft = {
          ...existing,
          selectedIndustries: globalPrefs.selectedIndustries,
          customTerms: globalPrefs.customTerms,
        };
        setDraft(seeded);
        saveRecordingDraft(seeded);
      } else {
        if (!cancelled) setDraft(existing);
      }
      if (!cancelled) setInitialized(true);
    };
    void init();
    return () => {
      cancelled = true;
    };
  }, []);

  // Debounce-sync current meeting topic/background/terminology into Rust so live
  // Qwen3-ASR transcription can use the latest context immediately.
  useEffect(() => {
    if (!initialized) return;
    const timer = setTimeout(() => {
      const { industryNames, vocabulary } = buildEffectiveVocabulary({
        selectedIndustries: draft.selectedIndustries,
        customTerms: draft.customTerms,
        autoProofreadAfterTranscription: true,
      });
      const meetingContext = [draft.title.trim(), draft.topics.trim(), draft.background.trim()]
        .filter(Boolean)
        .join('\n');
      const prompt = buildQwenAsrContextPrompt({
        meetingContext,
        industryNames,
        vocabularyTerms: vocabulary,
      });
      void invoke('set_live_asr_context_command', {
        context: prompt || null,
      }).catch(() => {
        // Ignore outside Tauri
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [
    initialized,
    draft.title,
    draft.topics,
    draft.background,
    draft.selectedIndustries,
    draft.customTerms,
  ]);

  const updateDraft = (updater: (prev: RecordingMeetingDraft) => RecordingMeetingDraft) => {
    setDraft((prev) => {
      const next = updater(prev);
      saveRecordingDraft(next);
      return next;
    });
  };

  const toggleIndustry = (presetId: string) => {
    updateDraft((prev) => {
      const exists = prev.selectedIndustries.includes(presetId);
      const nextIndustries = exists
        ? prev.selectedIndustries.filter((id) => id !== presetId)
        : [...prev.selectedIndustries, presetId];
      return {
        ...prev,
        selectedIndustries: nextIndustries,
        terminologyTouched: true,
      };
    });
  };

  const handleAddReferenceFiles = async () => {
    setPickingFiles(true);
    try {
      const picked = await selectReferenceFiles();
      if (picked.length === 0) return;
      updateDraft((prev) => {
        const existingPaths = new Set(prev.referenceFiles.map((f) => f.path));
        const additions = picked.filter((f) => !existingPaths.has(f.path));
        return {
          ...prev,
          referenceFiles: [...prev.referenceFiles, ...additions],
        };
      });
    } catch (error) {
      console.error('Failed to select reference files:', error);
      toast.error('选择参考文件失败');
    } finally {
      setPickingFiles(false);
    }
  };

  const handleRemoveReferenceFile = (path: string) => {
    updateDraft((prev) => ({
      ...prev,
      referenceFiles: prev.referenceFiles.filter((f) => f.path !== path),
    }));
  };

  const handleReset = async () => {
    clearRecordingDraft();
    const globalPrefs = await loadTerminologyPreferences();
    const fresh: RecordingMeetingDraft = {
      ...EMPTY_RECORDING_DRAFT,
      selectedIndustries: globalPrefs.selectedIndustries,
      customTerms: globalPrefs.customTerms,
    };
    setDraft(fresh);
    saveRecordingDraft(fresh);
  };

  const hasContent = hasRecordingDraftContent(draft);

  return (
    <div className="w-full rounded-xl border border-border bg-card/85 shadow-sm p-5 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3.5">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            {isRecording ? (
              <span
                className={`inline-block w-2.5 h-2.5 rounded-full ${
                  isPaused ? 'bg-amber-500' : 'bg-blue-500 animate-pulse'
                }`}
              />
            ) : (
              <Sparkles className="w-4 h-4 text-blue-500" />
            )}
            <h2 className="text-sm font-semibold text-foreground">
              {isRecording
                ? isPaused
                  ? '录音已暂停 · 会议信息记录'
                  : '正在录音（纯录音模式）· 会议信息记录'
                : '本次会议信息（可选）'}
            </h2>
          </div>
          <p className="text-xs text-muted-foreground">
            {isRecording
              ? '录音期间可随时录入主题、参会人、背景及专业术语，停止录音后将自动保存并用于后续转录校对与摘要生成。'
              : '可提前填写会议主题、参会人、背景与行业术语，录音结束后自动写入会议笔记。'}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {initialized && hasContent && (
            <>
              <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                <Check className="w-3 h-3" />
                已暂存
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void handleReset()}
                className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                title="清空已填写的会议信息"
              >
                <RotateCcw className="w-3 h-3 mr-1" />
                清空
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Meeting Title */}
      <div className="space-y-1.5">
        <Label htmlFor="rec-meeting-title" className="text-xs font-medium text-foreground flex items-center gap-1.5">
          <FileText className="w-3.5 h-3.5 text-muted-foreground" />
          <span>会议主题 / 标题</span>
        </Label>
        <Input
          id="rec-meeting-title"
          value={draft.title}
          onChange={(e) => updateDraft((prev) => ({ ...prev, title: e.target.value }))}
          placeholder="例如：MES 与 MIO 系统接口梳理（留空则按时间自动命名）"
          className="h-9 text-sm"
        />
      </div>

      {/* Topics & Participants */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        <div className="space-y-1.5">
          <Label htmlFor="rec-meeting-topics" className="text-xs font-medium text-foreground">
            关键议题
          </Label>
          <Textarea
            id="rec-meeting-topics"
            rows={2}
            value={draft.topics}
            onChange={(e) => updateDraft((prev) => ({ ...prev, topics: e.target.value }))}
            placeholder="本次会议要讨论的核心问题、议题或待确认事项"
            className="text-xs resize-y"
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="rec-meeting-participants" className="text-xs font-medium text-foreground flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-muted-foreground" />
            <span>参会人 / 讨论人员</span>
          </Label>
          <Textarea
            id="rec-meeting-participants"
            rows={2}
            value={draft.participants}
            onChange={(e) => updateDraft((prev) => ({ ...prev, participants: e.target.value }))}
            placeholder="用逗号或换行分隔，例如：张三、李四、王五"
            className="text-xs resize-y"
          />
        </div>
      </div>

      {/* Background & Key Notes */}
      <div className="space-y-1.5">
        <Label htmlFor="rec-meeting-background" className="text-xs font-medium text-foreground">
          会议背景与重点记录
        </Label>
        <Textarea
          id="rec-meeting-background"
          rows={3}
          value={draft.background}
          onChange={(e) => updateDraft((prev) => ({ ...prev, background: e.target.value }))}
          placeholder="记录会议背景、核心结论、待办或希望 AI 生成摘要时重点关注的内容…"
          className="text-xs resize-y"
        />
      </div>

      {/* Industry & Custom Terminology for Post-Transcription Proofreading */}
      <div className="space-y-2.5 pt-2 border-t border-border/70">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label className="text-xs font-medium text-foreground flex items-center gap-1.5">
            <BookOpen className="w-3.5 h-3.5 text-muted-foreground" />
            <span>所属行业与专业术语（用于后续转录校对）</span>
          </Label>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                setPreviewIndustryId(
                  draft.selectedIndustries[0] ?? INDUSTRY_PRESETS[0]?.id ?? null
                );
                setPreviewOpen(true);
              }}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
            >
              <Eye className="w-3 h-3" />
              <span>预览词表</span>
            </button>
            <span className="text-[11px] text-muted-foreground">
              已选 {draft.selectedIndustries.length} 个行业
            </span>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {INDUSTRY_PRESETS.map((preset) => {
            const selected = draft.selectedIndustries.includes(preset.id);
            return (
              <div
                key={preset.id}
                className={`inline-flex items-center rounded-md border text-xs font-medium transition-colors overflow-hidden ${
                  selected
                    ? 'border-blue-500 bg-blue-500/15 text-blue-700 dark:text-blue-300'
                    : 'border-border bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground'
                }`}
              >
                <button
                  type="button"
                  onClick={() => toggleIndustry(preset.id)}
                  title={preset.description}
                  className="inline-flex items-center gap-1 pl-2.5 pr-1.5 py-1 cursor-pointer"
                >
                  {selected && <Check className="h-3 w-3 shrink-0" />}
                  <span>{preset.name}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPreviewIndustryId(preset.id);
                    setPreviewOpen(true);
                  }}
                  title={`预览「${preset.name}」的 ${preset.terms.length} 个术语`}
                  aria-label={`预览 ${preset.name} 术语词表`}
                  className={`inline-flex items-center justify-center px-1.5 py-1 border-l transition-colors cursor-pointer ${
                    selected
                      ? 'border-blue-500/30 hover:bg-blue-500/20 text-blue-700 dark:text-blue-300'
                      : 'border-border/70 hover:bg-muted text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Eye className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>

        <Textarea
          rows={2}
          value={draft.customTerms}
          onChange={(e) =>
            updateDraft((prev) => ({
              ...prev,
              customTerms: e.target.value,
              terminologyTouched: true,
            }))
          }
          placeholder="本次会议涉及的专有名词、缩写或纠错映射，如：MES, MIO, FDC, WaferMap, 马斯克 => Mask"
          className="text-xs resize-y"
        />
      </div>

      {/* Reference Notes & Files */}
      <div className="space-y-2 pt-2 border-t border-border/70">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor="rec-meeting-references" className="text-xs font-medium text-foreground">
            参考材料（可选，用于摘要纠错与对照）
          </Label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleAddReferenceFiles()}
            disabled={pickingFiles}
            className="h-7 px-2.5 text-xs gap-1.5"
          >
            <FilePlus2 className="w-3.5 h-3.5" />
            添加参考文件
          </Button>
        </div>

        <Input
          id="rec-meeting-references"
          value={draft.references}
          onChange={(e) => updateDraft((prev) => ({ ...prev, references: e.target.value }))}
          placeholder="参考材料说明，例如：以《接口设计文档 v2.1》为准"
          className="h-8 text-xs"
        />

        {draft.referenceFiles.length > 0 && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {draft.referenceFiles.map((file) => (
              <span
                key={file.path}
                title={file.path}
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/50 px-2 py-1 text-xs text-foreground max-w-full"
              >
                <span className="truncate max-w-[240px]">{file.name}</span>
                <button
                  type="button"
                  onClick={() => handleRemoveReferenceFile(file.path)}
                  className="text-muted-foreground hover:text-foreground shrink-0"
                  aria-label={`移除 ${file.name}`}
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      <IndustryTerminologyPreviewDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        initialIndustryId={previewIndustryId}
        selectedIndustries={draft.selectedIndustries}
        onToggleIndustry={toggleIndustry}
      />
    </div>
  );
}
