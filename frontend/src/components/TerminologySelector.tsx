'use client';

import React, { useMemo, useState } from 'react';
import { BookOpen, Check, Eye, Sparkles } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import {
  INDUSTRY_PRESETS,
  TerminologyPreferences,
  buildEffectiveVocabulary,
} from '@/lib/terminology-preferences';
import { IndustryTerminologyPreviewDialog } from '@/components/IndustryTerminologyPreviewDialog';

interface TerminologySelectorProps {
  value: TerminologyPreferences;
  onChange: (next: TerminologyPreferences) => void;
  showAutoToggle?: boolean;
  compact?: boolean;
  disabled?: boolean;
}

export function TerminologySelector({
  value,
  onChange,
  showAutoToggle = true,
  compact = false,
  disabled = false,
}: TerminologySelectorProps) {
  const { vocabulary } = useMemo(() => buildEffectiveVocabulary(value), [value]);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewIndustryId, setPreviewIndustryId] = useState<string | null>(null);

  const toggleIndustry = (presetId: string) => {
    if (disabled) return;
    const exists = value.selectedIndustries.includes(presetId);
    const nextIndustries = exists
      ? value.selectedIndustries.filter((id) => id !== presetId)
      : [...value.selectedIndustries, presetId];
    onChange({
      ...value,
      selectedIndustries: nextIndustries,
    });
  };

  const openPreview = (presetId?: string) => {
    setPreviewIndustryId(presetId ?? value.selectedIndustries[0] ?? INDUSTRY_PRESETS[0]?.id ?? null);
    setPreviewOpen(true);
  };

  return (
    <div className={compact ? 'space-y-3' : 'space-y-4'}>
      {showAutoToggle && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2.5">
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
              <Sparkles className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              <span>转录完成后自动校准（LLM 行业术语校对）</span>
            </div>
            <p className="text-xs text-muted-foreground">
              实时转录、录音后自动转录或手动模型转录完成后，自动调用已配置的摘要模型按所选行业词表纠正专业术语与缩写
            </p>
          </div>
          <Switch
            checked={value.autoProofreadAfterTranscription}
            onCheckedChange={(checked) =>
              onChange({
                ...value,
                autoProofreadAfterTranscription: checked,
              })
            }
            disabled={disabled}
          />
        </div>
      )}

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label className="text-sm font-medium text-foreground flex items-center gap-1.5">
            <BookOpen className="h-3.5 w-3.5 text-muted-foreground" />
            <span>行业预设词表（可多选）</span>
          </Label>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => openPreview()}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
            >
              <Eye className="h-3.5 w-3.5" />
              <span>预览全部词表</span>
            </button>
            <span className="text-xs text-muted-foreground">
              已生效 {vocabulary.length} 个词条
            </span>
          </div>
        </div>

        <div className={compact ? 'flex flex-wrap gap-1.5' : 'grid grid-cols-1 sm:grid-cols-2 gap-2.5'}>
          {INDUSTRY_PRESETS.map((preset) => {
            const selected = value.selectedIndustries.includes(preset.id);
            if (compact) {
              return (
                <div
                  key={preset.id}
                  className={`inline-flex items-center rounded-md border text-xs font-medium transition-colors overflow-hidden ${
                    selected
                      ? 'border-blue-500 bg-blue-500/15 text-blue-700 dark:text-blue-300'
                      : 'border-border bg-background text-muted-foreground hover:border-foreground/30 hover:text-foreground'
                  } ${disabled ? 'opacity-60' : ''}`}
                >
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => toggleIndustry(preset.id)}
                    className={`inline-flex items-center gap-1 pl-2.5 pr-1.5 py-1 ${
                      disabled ? 'cursor-not-allowed' : 'cursor-pointer'
                    }`}
                    title={preset.description}
                  >
                    {selected && <Check className="h-3 w-3 shrink-0" />}
                    <span>{preset.name}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openPreview(preset.id)}
                    className={`inline-flex items-center justify-center px-1.5 py-1 border-l transition-colors cursor-pointer ${
                      selected
                        ? 'border-blue-500/30 hover:bg-blue-500/20 text-blue-700 dark:text-blue-300'
                        : 'border-border/70 hover:bg-muted text-muted-foreground hover:text-foreground'
                    }`}
                    title={`预览「${preset.name}」的 ${preset.terms.length} 个术语`}
                    aria-label={`预览 ${preset.name} 术语词表`}
                  >
                    <Eye className="h-3 w-3" />
                  </button>
                </div>
              );
            }

            return (
              <div
                key={preset.id}
                className={`rounded-lg border p-3 transition-colors flex flex-col justify-between gap-2 ${
                  selected
                    ? 'border-blue-500 bg-blue-500/10'
                    : 'border-border bg-background hover:border-foreground/25'
                } ${disabled ? 'opacity-60' : ''}`}
              >
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => toggleIndustry(preset.id)}
                  className={`text-left w-full ${
                    disabled ? 'cursor-not-allowed' : 'cursor-pointer'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-foreground">{preset.name}</span>
                    <span
                      className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] ${
                        selected
                          ? 'border-blue-500 bg-blue-600 text-white'
                          : 'border-muted-foreground/40'
                      }`}
                    >
                      {selected && <Check className="h-3 w-3" />}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1 line-clamp-1">
                    {preset.description}
                  </p>
                </button>

                <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-border/50">
                  <span className="text-[11px] text-muted-foreground truncate">
                    {preset.terms.slice(0, 4).join(' · ')}…（{preset.terms.length} 词）
                  </span>
                  <button
                    type="button"
                    onClick={() => openPreview(preset.id)}
                    className="inline-flex items-center gap-1 shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-500/10 transition-colors cursor-pointer"
                    title={`预览「${preset.name}」的全部 ${preset.terms.length} 个术语`}
                    aria-label={`预览 ${preset.name} 术语词表`}
                  >
                    <Eye className="h-3 w-3" />
                    <span>预览</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="space-y-1.5">
        <Label className="text-sm font-medium text-foreground">
          自定义术语 / 纠错映射（可选）
        </Label>
        <Textarea
          value={value.customTerms}
          onChange={(e) =>
            onChange({
              ...value,
              customTerms: e.target.value,
            })
          }
          disabled={disabled}
          rows={compact ? 2 : 3}
          placeholder="每行一个或用逗号分隔，支持“误写 => 正确术语”，例如：MES, Mask, COA, 马斯克 => Mask, 麦克思 => MES"
          className="text-xs resize-y"
        />
        <p className="text-[11px] text-muted-foreground">
          支持公司简称、项目代号、人名或常见同音误写映射；保存后每次转录和校对都会自动复用。
        </p>
      </div>

      <IndustryTerminologyPreviewDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        initialIndustryId={previewIndustryId}
        selectedIndustries={value.selectedIndustries}
        onToggleIndustry={toggleIndustry}
        disabled={disabled}
      />
    </div>
  );
}
