'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, Check, Copy, Plus, Search, X } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  INDUSTRY_PRESETS,
  IndustryPreset,
  countMatchingTerms,
  filterPresetTermGroups,
  getIndustryPresetById,
} from '@/lib/terminology-preferences';

export interface IndustryTerminologyPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialIndustryId?: string | null;
  selectedIndustries?: string[];
  onToggleIndustry?: (presetId: string) => void;
  disabled?: boolean;
}

function renderHighlightedTerm(term: string, query: string): React.ReactNode {
  const cleanQuery = query.trim();
  if (!cleanQuery) return term;

  const lowerTerm = term.toLowerCase();
  const lowerQuery = cleanQuery.toLowerCase();
  const matchIdx = lowerTerm.indexOf(lowerQuery);
  if (matchIdx === -1) return term;

  const before = term.slice(0, matchIdx);
  const match = term.slice(matchIdx, matchIdx + cleanQuery.length);
  const after = term.slice(matchIdx + cleanQuery.length);

  return (
    <>
      {before}
      <mark className="rounded-sm bg-primary/25 px-0.5 text-foreground">
        {match}
      </mark>
      {after}
    </>
  );
}

export function IndustryTerminologyPreviewDialog({
  open,
  onOpenChange,
  initialIndustryId = null,
  selectedIndustries = [],
  onToggleIndustry,
  disabled = false,
}: IndustryTerminologyPreviewDialogProps) {
  const resolveDefaultId = (preferredId?: string | null): string => {
    if (preferredId && getIndustryPresetById(preferredId)) {
      return preferredId;
    }
    const firstSelected = selectedIndustries.find((id) => Boolean(getIndustryPresetById(id)));
    if (firstSelected) {
      return firstSelected;
    }
    return INDUSTRY_PRESETS[0]?.id ?? '';
  };

  const [activeIndustryId, setActiveIndustryId] = useState<string>(() =>
    resolveDefaultId(initialIndustryId)
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setActiveIndustryId(resolveDefaultId(initialIndustryId));
      setSearchQuery('');
      setCopiedId(null);
    }
  }, [open, initialIndustryId]);

  const activePreset: IndustryPreset | undefined = useMemo(
    () => getIndustryPresetById(activeIndustryId) ?? INDUSTRY_PRESETS[0],
    [activeIndustryId]
  );

  const normalizedQuery = searchQuery.trim();

  const matchCountsByIndustry = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const preset of INDUSTRY_PRESETS) {
      counts[preset.id] = countMatchingTerms(preset, normalizedQuery);
    }
    return counts;
  }, [normalizedQuery]);

  const otherMatchingPresets = useMemo(() => {
    if (!normalizedQuery || !activePreset) return [];
    return INDUSTRY_PRESETS.filter(
      (preset) => preset.id !== activePreset.id && (matchCountsByIndustry[preset.id] ?? 0) > 0
    );
  }, [normalizedQuery, activePreset, matchCountsByIndustry]);

  const totalMatchingTerms = useMemo(
    () =>
      Object.values(matchCountsByIndustry).reduce((sum, count) => sum + count, 0),
    [matchCountsByIndustry]
  );

  const filteredGroups = useMemo(() => {
    if (!activePreset) return [];
    return filterPresetTermGroups(activePreset, normalizedQuery);
  }, [activePreset, normalizedQuery]);

  const activeIsSelected = activePreset
    ? selectedIndustries.includes(activePreset.id)
    : false;

  const handleCopyTerms = async () => {
    if (!activePreset) return;
    const text = activePreset.terms.join(', ');
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopiedId(activePreset.id);
        setTimeout(() => {
          setCopiedId((current) => (current === activePreset.id ? null : current));
        }, 1800);
      }
    } catch (err) {
      console.warn('Failed to copy industry terminology:', err);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-[780px] h-[600px] max-h-[88vh] flex flex-col p-0 gap-0 overflow-hidden"
        resizeStorageKey="industry-terminology-preview"
        minResizeWidth={480}
        minResizeHeight={360}
      >
        <DialogHeader className="shrink-0 px-5 pt-5 pb-3 border-b border-border space-y-1">
          <DialogTitle className="flex items-center gap-2 text-base">
            <BookOpen className="h-4 w-4 text-signal-ink" />
            <span>行业术语词库预览</span>
          </DialogTitle>
          <DialogDescription className="text-xs">
            查看各行业内置的高频专业术语与缩写，也可直接搜索定位或切换选用状态。
          </DialogDescription>
        </DialogHeader>

        {/* Search bar */}
        <div className="shrink-0 px-5 py-3 border-b border-border bg-muted/25 flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="跨行业搜索术语或缩写（例如：MES、K8s、EBITDA、良率…）"
              className="h-8 pl-8 pr-8 text-xs bg-background"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                aria-label="清空搜索"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <span className="text-xs text-muted-foreground shrink-0">
            {normalizedQuery
              ? `共匹配 ${totalMatchingTerms} 个词条`
              : `共 ${INDUSTRY_PRESETS.length} 个行业 · ${INDUSTRY_PRESETS.reduce((acc, p) => acc + p.terms.length, 0)} 个内置词条`}
          </span>
        </div>

        {/* Main split body */}
        <div className="flex flex-col sm:flex-row flex-1 min-h-0">
          {/* Left industry selector */}
          <div className="sm:w-56 shrink-0 border-b sm:border-b-0 sm:border-r border-border bg-muted/15 overflow-x-auto sm:overflow-y-auto p-2 flex sm:flex-col gap-1">
            {INDUSTRY_PRESETS.map((preset) => {
              const isActive = activePreset?.id === preset.id;
              const isSelected = selectedIndustries.includes(preset.id);
              const matchCount = matchCountsByIndustry[preset.id] ?? preset.terms.length;
              const hasZeroMatch = Boolean(normalizedQuery) && matchCount === 0;

              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setActiveIndustryId(preset.id)}
                  className={`shrink-0 sm:shrink sm:w-full text-left rounded-md border px-2.5 py-2 transition-colors flex items-center justify-between gap-2 ${
                    isActive
                      ? 'border-primary/30 bg-primary/12 text-foreground'
                      : 'border-transparent hover:bg-muted/70 text-muted-foreground hover:text-foreground'
                  } ${hasZeroMatch && !isActive ? 'opacity-50' : ''}`}
                >
                  <div className="min-w-0 flex items-center gap-1.5">
                    {isSelected && (
                      <span
                        className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground"
                        title="已选用该行业"
                      >
                        <Check className="h-2.5 w-2.5" />
                      </span>
                    )}
                    <span className="text-xs font-medium truncate">{preset.name}</span>
                  </div>
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] tabular-nums ${
                      normalizedQuery && matchCount > 0
                        ? 'bg-primary/15 text-signal-ink font-medium'
                        : 'bg-muted text-muted-foreground'
                    }`}
                  >
                    {normalizedQuery ? `${matchCount}/${preset.terms.length}` : preset.terms.length}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Right terminology detail panel */}
          {activePreset && (
            <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
              <div className="px-4 py-3 border-b border-border flex flex-wrap items-start justify-between gap-2 bg-background">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="text-sm font-semibold text-foreground">
                      {activePreset.name}
                    </h4>
                    <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                      共 {activePreset.terms.length} 词
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {activePreset.description}
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void handleCopyTerms()}
                    className="h-7 px-2.5 text-xs gap-1"
                  >
                    {copiedId === activePreset.id ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>复制词表</span>
                      </>
                    )}
                  </Button>

                  {onToggleIndustry && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={disabled}
                      variant={activeIsSelected ? 'outline' : 'default'}
                      onClick={() => onToggleIndustry(activePreset.id)}
                      className={`h-7 px-2.5 text-xs gap-1 ${
                        activeIsSelected
                          ? 'border-primary/30 text-signal-ink bg-primary/10 hover:bg-primary/15'
                          : 'bg-primary hover:bg-primary text-primary-foreground'
                      }`}
                    >
                      {activeIsSelected ? (
                        <>
                          <Check className="h-3 w-3" />
                          <span>已选用</span>
                        </>
                      ) : (
                        <>
                          <Plus className="h-3 w-3" />
                          <span>选用该行业</span>
                        </>
                      )}
                    </Button>
                  )}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-4">
                {filteredGroups.length > 0 ? (
                  filteredGroups.map((group) => (
                    <div key={group.label} className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-muted-foreground">
                          {group.label}
                        </span>
                        <span className="text-[11px] text-muted-foreground/80">
                          {group.terms.length} 词
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {group.terms.map((term) => (
                          <span
                            key={term}
                            className="inline-flex items-center rounded-md border border-border bg-muted/45 px-2 py-0.5 text-xs text-foreground"
                          >
                            {renderHighlightedTerm(term, normalizedQuery)}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="py-8 text-center space-y-3">
                    <p className="text-xs text-muted-foreground">
                      「{activePreset.name}」中未找到包含 “{normalizedQuery}” 的术语。
                    </p>
                    {otherMatchingPresets.length > 0 ? (
                      <div className="space-y-2">
                        <p className="text-[11px] text-muted-foreground">
                          以下行业包含匹配词条，点击快速切换查看：
                        </p>
                        <div className="flex flex-wrap justify-center gap-1.5">
                          {otherMatchingPresets.map((preset) => (
                            <button
                              key={preset.id}
                              type="button"
                              onClick={() => setActiveIndustryId(preset.id)}
                              className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs font-medium text-signal-ink hover:bg-primary/15"
                            >
                              <span>{preset.name}</span>
                              <span className="text-[11px] opacity-80">
                                ({matchCountsByIndustry[preset.id]})
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <p className="text-[11px] text-muted-foreground">
                        可在下方「自定义术语 / 纠错映射」输入框中自行补充该词条。
                      </p>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0 px-5 py-3 border-t border-border bg-muted/20 flex-row items-center justify-between sm:justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            已选用 {selectedIndustries.length} 个行业预设
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onOpenChange(false)}
          >
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
