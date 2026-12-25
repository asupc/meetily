'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  Code2,
  Copy,
  Eye,
  FileText,
  LayoutList,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Star,
  Trash2,
} from 'lucide-react';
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
import { Input } from '@/components/ui/input';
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
  SECTION_FORMAT_OPTIONS,
  SUMMARY_TEMPLATES_UPDATED_EVENT,
  SummaryTemplateDetails,
  SummaryTemplateDraft,
  SummaryTemplateInfo,
  TABLE_FORMAT_PRESETS,
  TemplateSection,
  TemplateSectionFormat,
  buildTemplateMarkdownPreview,
  createEmptySection,
  createNewCustomTemplateDraft,
  deleteSummaryTemplate,
  duplicateSummaryTemplate,
  getEffectiveItemFormat,
  getSectionFormatBadge,
  getSummaryTemplateDetails,
  listSummaryTemplates,
  parseMarkdownTableHeaders,
  resetSummaryTemplate,
  saveSummaryTemplate,
  toDraftFromDetails,
  validateTemplateDraft,
} from '@/lib/summary-templates';

export interface SummaryTemplateManagerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTemplateId?: string | null;
  initialMode?: 'preview' | 'edit' | 'create';
  selectedTemplateId?: string | null;
  defaultTemplateId?: string | null;
  onSelectTemplate?: (templateId: string, templateName: string) => void;
  onSetDefaultTemplate?: (templateId: string) => Promise<void> | void;
  onTemplatesChanged?: (templates: SummaryTemplateInfo[]) => void;
}

type WorkspaceMode = 'preview' | 'edit';
type PreviewStyle = 'visual' | 'markdown';

function normalizeErrorMessage(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

export function SummaryTemplateManagerDialog({
  open,
  onOpenChange,
  initialTemplateId = null,
  initialMode = 'preview',
  selectedTemplateId = null,
  defaultTemplateId = null,
  onSelectTemplate,
  onSetDefaultTemplate,
  onTemplatesChanged,
}: SummaryTemplateManagerDialogProps) {
  const [templates, setTemplates] = useState<SummaryTemplateInfo[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [activeDetails, setActiveDetails] = useState<SummaryTemplateDetails | null>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [mode, setMode] = useState<WorkspaceMode>('preview');
  const [previewStyle, setPreviewStyle] = useState<PreviewStyle>('visual');
  const [draft, setDraft] = useState<SummaryTemplateDraft>(createNewCustomTemplateDraft);
  const [isDirty, setIsDirty] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [copiedMarkdown, setCopiedMarkdown] = useState(false);

  const loadTemplateDetails = useCallback(async (templateId: string) => {
    setLoadingDetails(true);
    setLoadError(null);
    setConfirmDeleteId(null);
    try {
      const details = await getSummaryTemplateDetails(templateId);
      setActiveId(details.id);
      setActiveDetails(details);
      setDraft(toDraftFromDetails(details));
      setIsCreatingNew(false);
      setIsDirty(false);
      setValidationError(null);
      return details;
    } catch (err) {
      const msg = normalizeErrorMessage(err);
      setLoadError(`加载模板详情失败：${msg}`);
      return null;
    } finally {
      setLoadingDetails(false);
    }
  }, []);

  const refreshTemplateList = useCallback(
    async (preferredId?: string | null) => {
      setLoadingList(true);
      try {
        const list = await listSummaryTemplates();
        setTemplates(list);
        onTemplatesChanged?.(list);

        if (preferredId && list.some((item) => item.id === preferredId)) {
          return { list, targetId: preferredId };
        }
        const fallback =
          list.find((item) => item.id === selectedTemplateId)?.id ??
          list.find((item) => item.id === defaultTemplateId)?.id ??
          list[0]?.id ??
          null;
        return { list, targetId: fallback };
      } catch (err) {
        const msg = normalizeErrorMessage(err);
        setLoadError(`加载摘要模板列表失败：${msg}`);
        return { list: [], targetId: null };
      } finally {
        setLoadingList(false);
      }
    },
    [defaultTemplateId, onTemplatesChanged, selectedTemplateId]
  );

  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    const init = async () => {
      setLoadError(null);
      setValidationError(null);
      setConfirmDeleteId(null);
      setPreviewStyle('visual');

      const { targetId } = await refreshTemplateList(initialTemplateId);
      if (cancelled) return;

      if (initialMode === 'create') {
        setIsCreatingNew(true);
        setActiveId(null);
        setActiveDetails(null);
        setDraft(createNewCustomTemplateDraft());
        setMode('edit');
        setIsDirty(true);
        return;
      }

      setMode(initialMode === 'edit' ? 'edit' : 'preview');
      if (targetId) {
        await loadTemplateDetails(targetId);
      }
    };

    void init();
    return () => {
      cancelled = true;
    };
  }, [open, initialTemplateId, initialMode]);

  // Keep list fresh if another component modifies templates while dialog is open
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const onUpdated = () => {
      void listSummaryTemplates()
        .then((list) => {
          setTemplates(list);
          onTemplatesChanged?.(list);
        })
        .catch(() => {});
    };
    window.addEventListener(SUMMARY_TEMPLATES_UPDATED_EVENT, onUpdated);
    return () => {
      window.removeEventListener(SUMMARY_TEMPLATES_UPDATED_EVENT, onUpdated);
    };
  }, [open, onTemplatesChanged]);

  const previewMarkdown = useMemo(() => buildTemplateMarkdownPreview(draft), [draft]);

  const handleStartCreateNew = () => {
    setIsCreatingNew(true);
    setActiveId(null);
    setActiveDetails(null);
    setDraft(createNewCustomTemplateDraft());
    setMode('edit');
    setIsDirty(true);
    setValidationError(null);
    setLoadError(null);
    setConfirmDeleteId(null);
  };

  const handleSelectSidebarTemplate = async (templateId: string) => {
    if (!isCreatingNew && templateId === activeId && !isDirty) {
      return;
    }
    await loadTemplateDetails(templateId);
  };

  const updateDraft = (updater: (prev: SummaryTemplateDraft) => SummaryTemplateDraft) => {
    setDraft((prev) => updater(prev));
    setIsDirty(true);
    setValidationError(null);
  };

  const updateSection = (
    index: number,
    patch: Partial<TemplateSection>
  ) => {
    updateDraft((prev) => ({
      ...prev,
      sections: prev.sections.map((section, i) =>
        i === index ? { ...section, ...patch } : section
      ),
    }));
  };

  const moveSection = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    updateDraft((prev) => {
      if (target < 0 || target >= prev.sections.length) return prev;
      const next = [...prev.sections];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return { ...prev, sections: next };
    });
  };

  const duplicateSection = (index: number) => {
    updateDraft((prev) => {
      const source = prev.sections[index];
      if (!source) return prev;
      const next = [...prev.sections];
      next.splice(index + 1, 0, {
        ...source,
        title: source.title ? `${source.title}（副本）` : '',
      });
      return { ...prev, sections: next };
    });
  };

  const removeSection = (index: number) => {
    updateDraft((prev) => {
      if (prev.sections.length <= 1) return prev;
      return {
        ...prev,
        sections: prev.sections.filter((_, i) => i !== index),
      };
    });
  };

  const addSection = () => {
    updateDraft((prev) => ({
      ...prev,
      sections: [...prev.sections, createEmptySection()],
    }));
  };

  const handleRevertDraft = () => {
    if (isCreatingNew) {
      setDraft(createNewCustomTemplateDraft());
      setValidationError(null);
      return;
    }
    if (activeDetails) {
      setDraft(toDraftFromDetails(activeDetails));
      setIsDirty(false);
      setValidationError(null);
    }
  };

  const handleSave = async () => {
    const error = validateTemplateDraft(draft);
    if (error) {
      setValidationError(error);
      return;
    }

    setSaving(true);
    setValidationError(null);
    try {
      const saved = await saveSummaryTemplate(isCreatingNew ? null : activeId, draft);
      setActiveId(saved.id);
      setActiveDetails(saved);
      setDraft(toDraftFromDetails(saved));
      setIsCreatingNew(false);
      setIsDirty(false);
      await refreshTemplateList(saved.id);
      toast.success(isCreatingNew ? '已创建自定义摘要模板' : '摘要模板已保存', {
        description: `模板「${saved.name}」已生效`,
      });
      setMode('preview');
    } catch (err) {
      const msg = normalizeErrorMessage(err);
      setValidationError(msg);
      toast.error('保存摘要模板失败', { description: msg });
    } finally {
      setSaving(false);
    }
  };

  const handleDuplicate = async () => {
    if (!activeDetails) return;
    setDuplicating(true);
    try {
      const cloned = await duplicateSummaryTemplate(activeDetails.id);
      setActiveId(cloned.id);
      setActiveDetails(cloned);
      setDraft(toDraftFromDetails(cloned));
      setIsCreatingNew(false);
      setIsDirty(false);
      setMode('edit');
      await refreshTemplateList(cloned.id);
      toast.success('已复制为自定义模板', {
        description: `正在编辑「${cloned.name}」`,
      });
    } catch (err) {
      toast.error('复制模板失败', { description: normalizeErrorMessage(err) });
    } finally {
      setDuplicating(false);
    }
  };

  const handleResetToDefault = async () => {
    if (!activeDetails) return;
    setResetting(true);
    try {
      const restored = await resetSummaryTemplate(activeDetails.id);
      setActiveDetails(restored);
      setDraft(toDraftFromDetails(restored));
      setIsDirty(false);
      setValidationError(null);
      await refreshTemplateList(restored.id);
      toast.success('已恢复内置模板默认框架', {
        description: restored.name,
      });
    } catch (err) {
      toast.error('恢复默认模板失败', { description: normalizeErrorMessage(err) });
    } finally {
      setResetting(false);
    }
  };

  const handleDelete = async (templateId: string) => {
    setDeleting(true);
    try {
      await deleteSummaryTemplate(templateId);
      setConfirmDeleteId(null);
      const { targetId } = await refreshTemplateList(null);
      if (targetId) {
        await loadTemplateDetails(targetId);
      } else {
        setActiveId(null);
        setActiveDetails(null);
      }
      setMode('preview');
      toast.success('已删除自定义模板');
    } catch (err) {
      toast.error('删除模板失败', { description: normalizeErrorMessage(err) });
    } finally {
      setDeleting(false);
    }
  };

  const handleCopyMarkdown = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(previewMarkdown);
        setCopiedMarkdown(true);
        setTimeout(() => setCopiedMarkdown(false), 1800);
      }
    } catch (err) {
      console.warn('Failed to copy markdown framework:', err);
    }
  };

  const isSelectedForMeeting = Boolean(activeDetails && selectedTemplateId === activeDetails.id);
  const isDefaultTemplate = Boolean(activeDetails && defaultTemplateId === activeDetails.id);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-[940px] h-[640px] max-h-[88vh] flex flex-col p-0 gap-0 overflow-hidden"
        resizeStorageKey="summary-template-manager"
        minResizeWidth={680}
        minResizeHeight={420}
      >
        <DialogHeader className="shrink-0 px-5 pt-5 pb-3 border-b border-border space-y-1">
          <DialogTitle className="flex items-center gap-2 text-base">
            <FileText className="h-4 w-4 text-signal-ink" />
            <span>摘要模板预览与管理</span>
          </DialogTitle>
          <DialogDescription className="text-xs">
            预览各摘要模板的输出框架，自由编辑内置或自定义模板的章节与写作指令，或创建新的自定义模板。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col md:flex-row flex-1 min-h-0">
          {/* Left Template List Sidebar */}
          <div className="md:w-64 shrink-0 border-b md:border-b-0 md:border-r border-border bg-muted/15 flex flex-col overflow-hidden">
            <div className="p-2.5 border-b border-border/70">
              <Button
                type="button"
                size="sm"
                onClick={handleStartCreateNew}
                className="w-full h-8 text-xs bg-primary hover:bg-primary text-primary-foreground gap-1.5"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>新建自定义模板</span>
              </Button>
            </div>

            <div className="flex-1 overflow-x-auto md:overflow-y-auto p-2 flex md:flex-col gap-1">
              {loadingList && templates.length === 0 ? (
                <div className="flex items-center justify-center py-8 text-xs text-muted-foreground gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>加载模板…</span>
                </div>
              ) : (
                <>
                  {isCreatingNew && (
                    <div className="shrink-0 md:shrink rounded-md border border-primary/30 bg-primary/12 px-2.5 py-2 text-left">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-xs font-medium text-foreground truncate">
                          {draft.name.trim() || '未命名自定义模板'}
                        </span>
                        <span className="rounded bg-primary/20 px-1.5 py-0.5 text-[10px] font-medium text-signal-ink shrink-0">
                          新建中
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground mt-0.5">
                        {draft.sections.length} 个章节 · 尚未保存
                      </p>
                    </div>
                  )}

                  {templates.map((tpl) => {
                    const isActive = !isCreatingNew && activeId === tpl.id;
                    const isDefault = defaultTemplateId === tpl.id;
                    const isSelected = selectedTemplateId === tpl.id;
                    const isCustomOnly = tpl.is_builtin === false;
                    const isModifiedBuiltin = Boolean(tpl.is_builtin && tpl.is_customized);

                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => void handleSelectSidebarTemplate(tpl.id)}
                        className={`shrink-0 md:shrink md:w-full text-left rounded-md border px-2.5 py-2 transition-colors ${
                          isActive
                            ? 'border-primary/30 bg-primary/12 text-foreground'
                            : 'border-transparent hover:bg-muted/70 text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="text-xs font-medium truncate text-foreground">
                            {tpl.name}
                          </span>
                          {isSelected && (
                            <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          )}
                        </div>
                        <div className="flex items-center flex-wrap gap-1 mt-1">
                          {typeof tpl.section_count === 'number' && (
                            <span className="text-[10px] text-muted-foreground">
                              {tpl.section_count} 节
                            </span>
                          )}
                          {isDefault && (
                            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                              默认
                            </span>
                          )}
                          {isCustomOnly && (
                            <span className="rounded-[2px] bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-signal-ink">
                              自定义
                            </span>
                          )}
                          {isModifiedBuiltin && (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                              已自定义
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          </div>

          {/* Right Workspace */}
          <div className="flex-1 min-w-0 flex flex-col overflow-hidden bg-background">
            {/* Top Workspace Toolbar */}
            <div className="px-4 py-2.5 border-b border-border flex flex-wrap items-center justify-between gap-2 bg-muted/20">
              {/* Preview / Edit Mode Switcher */}
              <div className="inline-flex items-center rounded-lg border border-border bg-background p-0.5">
                <button
                  type="button"
                  onClick={() => setMode('preview')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    mode === 'preview'
                      ? 'bg-primary/15 text-signal-ink'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Eye className="h-3.5 w-3.5" />
                  <span>框架预览</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMode('edit')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                    mode === 'edit'
                      ? 'bg-primary/15 text-signal-ink'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Pencil className="h-3.5 w-3.5" />
                  <span>编辑框架</span>
                </button>
              </div>

              {/* Template-level Actions */}
              {!isCreatingNew && activeDetails && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {onSelectTemplate && (
                    <Button
                      type="button"
                      size="sm"
                      variant={isSelectedForMeeting ? 'outline' : 'default'}
                      onClick={() => onSelectTemplate(activeDetails.id, activeDetails.name)}
                      className={`h-7 px-2.5 text-xs gap-1 ${
                        isSelectedForMeeting
                          ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'bg-primary hover:bg-primary text-primary-foreground'
                      }`}
                    >
                      <Check className="h-3 w-3" />
                      <span>{isSelectedForMeeting ? '当前已选用' : '使用此模板'}</span>
                    </Button>
                  )}

                  {onSetDefaultTemplate && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isDefaultTemplate}
                      onClick={() => void onSetDefaultTemplate(activeDetails.id)}
                      className="h-7 px-2.5 text-xs gap-1"
                    >
                      <Star className={`h-3 w-3 ${isDefaultTemplate ? 'fill-amber-400 text-amber-500' : ''}`} />
                      <span>{isDefaultTemplate ? '默认模板' : '设为默认'}</span>
                    </Button>
                  )}

                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={duplicating}
                    onClick={() => void handleDuplicate()}
                    className="h-7 px-2 text-xs gap-1"
                    title="复制一份作为新的自定义模板"
                  >
                    {duplicating ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>复制</span>
                  </Button>

                  {activeDetails.is_builtin && activeDetails.is_customized && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={resetting}
                      onClick={() => void handleResetToDefault()}
                      className="h-7 px-2 text-xs gap-1 text-amber-700 dark:text-amber-300 border-amber-500/40 hover:bg-amber-500/10"
                      title="移除自定义修改并恢复内置默认框架"
                    >
                      {resetting ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <RotateCcw className="h-3 w-3" />
                      )}
                      <span>恢复默认</span>
                    </Button>
                  )}

                  {!activeDetails.is_builtin && (
                    confirmDeleteId === activeDetails.id ? (
                      <div className="inline-flex items-center gap-1 rounded-md border border-red-500/40 bg-red-500/10 px-1.5 py-0.5">
                        <span className="text-[11px] text-red-700 dark:text-red-300">确认删除？</span>
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          disabled={deleting}
                          onClick={() => void handleDelete(activeDetails.id)}
                          className="h-6 px-2 text-[11px]"
                        >
                          {deleting ? <Loader2 className="h-3 w-3 animate-spin" /> : '删除'}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setConfirmDeleteId(null)}
                          className="h-6 px-1.5 text-[11px]"
                        >
                          取消
                        </Button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setConfirmDeleteId(activeDetails.id)}
                        className="h-7 px-2 text-xs gap-1 text-red-600 dark:text-red-400 border-red-500/30 hover:bg-red-500/10"
                        title="删除此自定义模板"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>删除</span>
                      </Button>
                    )
                  )}
                </div>
              )}
            </div>

            {/* Body Content */}
            {loadingDetails ? (
              <div className="flex-1 flex items-center justify-center text-xs text-muted-foreground gap-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>正在加载模板框架…</span>
              </div>
            ) : loadError ? (
              <div className="p-5">
                <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{loadError}</span>
                </div>
              </div>
            ) : mode === 'preview' ? (
              /* ==================== PREVIEW MODE ==================== */
              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                {/* Summary Header + Preview Format Toggle */}
                <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-border">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-sm font-semibold text-foreground">
                        {draft.name.trim() || '未命名模板'}
                      </h3>
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                        共 {draft.sections.length} 个输出章节
                      </span>
                      {isCreatingNew ? (
                        <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-signal-ink">
                          新建草稿预览
                        </span>
                      ) : isDirty ? (
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                          未保存修改预览
                        </span>
                      ) : activeDetails?.is_builtin ? (
                        <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                          {activeDetails.is_customized ? '内置模板（已自定义）' : '内置模板'}
                        </span>
                      ) : (
                        <span className="rounded-[2px] bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-signal-ink">
                          自定义模板
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {draft.description.trim() || '暂无模板说明'}
                    </p>
                  </div>

                  <div className="inline-flex items-center rounded-md border border-border bg-muted/30 p-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setPreviewStyle('visual')}
                      className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                        previewStyle === 'visual'
                          ? 'bg-background text-foreground shadow-sm'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      <LayoutList className="h-3 w-3" />
                      <span>结构预览</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewStyle('markdown')}
                      className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                        previewStyle === 'markdown'
                          ? 'bg-background text-foreground shadow-sm'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      <Code2 className="h-3 w-3" />
                      <span>Markdown 框架</span>
                    </button>
                  </div>
                </div>

                {previewStyle === 'visual' ? (
                  /* Simulated Output Document Outline */
                  <div className="rounded-lg border border-border bg-muted/20 p-4 space-y-4">
                    <div className="border-b border-border/80 pb-2.5">
                      <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                        AI 输出摘要框架示意
                      </div>
                      <div className="text-base font-bold text-foreground mt-0.5">
                        # [AI 自动生成的会议标题]
                      </div>
                    </div>

                    <div className="space-y-3">
                      {draft.sections.map((section, idx) => {
                        const itemFmt = getEffectiveItemFormat(section);
                        const tableHeaders = parseMarkdownTableHeaders(itemFmt);
                        const formatBadge = getSectionFormatBadge(section);

                        return (
                          <div
                            key={`${idx}-${section.title}`}
                            className="rounded-lg border border-border/80 bg-background p-3.5 space-y-2.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[11px] font-semibold text-signal-ink">
                                  {idx + 1}
                                </span>
                                <h4 className="text-sm font-semibold text-foreground truncate">
                                  {section.title.trim() || '未命名章节'}
                                </h4>
                              </div>
                              <span className="shrink-0 rounded border border-border bg-muted/50 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                                {formatBadge}
                              </span>
                            </div>

                            {/* Format-specific visual skeleton */}
                            {tableHeaders ? (
                              <div className="overflow-x-auto rounded-md border border-border">
                                <table className="w-full text-xs border-collapse">
                                  <thead>
                                    <tr className="bg-muted/60 border-b border-border">
                                      {tableHeaders.map((header) => (
                                        <th
                                          key={header}
                                          className="px-2.5 py-1.5 text-left font-medium text-foreground whitespace-nowrap"
                                        >
                                          {header}
                                        </th>
                                      ))}
                                    </tr>
                                  </thead>
                                  <tbody>
                                    <tr className="border-b border-border/60 text-muted-foreground">
                                      {tableHeaders.map((header) => (
                                        <td key={header} className="px-2.5 py-1.5 text-[11px] italic">
                                          示例内容…
                                        </td>
                                      ))}
                                    </tr>
                                    <tr className="text-muted-foreground/75">
                                      {tableHeaders.map((header) => (
                                        <td key={header} className="px-2.5 py-1.5 text-[11px] italic">
                                          …
                                        </td>
                                      ))}
                                    </tr>
                                  </tbody>
                                </table>
                              </div>
                            ) : itemFmt ? (
                              <ul className="space-y-1 pl-4 list-disc text-xs text-muted-foreground font-mono">
                                <li>{itemFmt}</li>
                                <li className="opacity-70">…</li>
                              </ul>
                            ) : section.format === 'list' ? (
                              <ul className="space-y-1 pl-4 list-disc text-xs text-muted-foreground">
                                <li>按会议内容提炼的核心要点 1…</li>
                                <li>按会议内容提炼的核心要点 2…</li>
                              </ul>
                            ) : section.format === 'paragraph' ? (
                              <div className="rounded-md bg-muted/40 px-3 py-2 text-xs text-muted-foreground leading-relaxed">
                                依据会议讨论生成的结构化段落正文内容（自动提炼上下文与核心结论）…
                              </div>
                            ) : (
                              <div className="inline-flex items-center rounded-md border border-dashed border-border bg-muted/30 px-2.5 py-1 text-xs text-muted-foreground">
                                [单行字段值]
                              </div>
                            )}

                            {/* Section LLM instruction hint */}
                            <p className="text-[11px] text-muted-foreground pt-1 border-t border-border/50 leading-relaxed">
                              <span className="font-medium text-foreground/80">生成指引：</span>
                              {section.instruction.trim() || '（未填写写作指令）'}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  /* Raw Markdown Framework View */
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-muted-foreground">
                        最终输出将遵循以下 Markdown 章节结构与表格格式：
                      </span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void handleCopyMarkdown()}
                        className="h-7 px-2.5 text-xs gap-1"
                      >
                        {copiedMarkdown ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                            <span>已复制</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>复制框架</span>
                          </>
                        )}
                      </Button>
                    </div>
                    <pre className="rounded-lg border border-border bg-muted/40 p-4 text-xs font-mono text-foreground whitespace-pre-wrap leading-relaxed overflow-x-auto">
                      {previewMarkdown}
                    </pre>
                  </div>
                )}
              </div>
            ) : (
              /* ==================== EDIT / CREATE MODE ==================== */
              <div className="flex-1 flex flex-col overflow-hidden">
                <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                  {!isCreatingNew && activeDetails?.is_builtin && (
                    <div className="rounded-lg border border-primary/25 bg-primary/10 px-3 py-2 text-xs text-signal-ink">
                      正在编辑内置模板「{activeDetails.name}」。保存后将作为个人自定义版本优先生效，随时可通过顶部「恢复默认」还原。
                    </div>
                  )}

                  {/* Name & Description */}
                  <div className="grid grid-cols-1 gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="tpl-name" className="text-xs font-medium">
                        模板名称
                      </Label>
                      <Input
                        id="tpl-name"
                        value={draft.name}
                        onChange={(e) =>
                          updateDraft((prev) => ({ ...prev, name: e.target.value }))
                        }
                        placeholder="例如：产品需求评审纪要、客户复盘模板"
                        className="h-8 text-xs"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="tpl-desc" className="text-xs font-medium">
                        模板说明
                      </Label>
                      <Textarea
                        id="tpl-desc"
                        rows={2}
                        value={draft.description}
                        onChange={(e) =>
                          updateDraft((prev) => ({ ...prev, description: e.target.value }))
                        }
                        placeholder="简要说明该模板的适用场景与输出重点"
                        className="text-xs resize-y"
                      />
                    </div>
                  </div>

                  {/* Sections Editor */}
                  <div className="space-y-2.5 pt-2 border-t border-border">
                    <div className="flex items-center justify-between">
                      <Label className="text-xs font-semibold text-foreground">
                        输出章节框架（共 {draft.sections.length} 节）
                      </Label>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={addSection}
                        className="h-7 px-2.5 text-xs gap-1"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>添加章节</span>
                      </Button>
                    </div>

                    <div className="space-y-3">
                      {draft.sections.map((section, idx) => {
                        const itemFmt = getEffectiveItemFormat(section);
                        return (
                          <div
                            key={idx}
                            className="rounded-lg border border-border bg-muted/20 p-3 space-y-2.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-primary/15 text-[11px] font-semibold text-signal-ink">
                                  {idx + 1}
                                </span>
                                <span className="text-xs font-medium text-foreground">
                                  {section.title.trim() || `章节 ${idx + 1}`}
                                </span>
                              </div>
                              <div className="flex items-center gap-1">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="h-6 w-6"
                                  disabled={idx === 0}
                                  onClick={() => moveSection(idx, -1)}
                                  title="上移章节"
                                  aria-label={`上移第 ${idx + 1} 章节`}
                                >
                                  <ArrowUp className="h-3.5 w-3.5" />
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="h-6 w-6"
                                  disabled={idx === draft.sections.length - 1}
                                  onClick={() => moveSection(idx, 1)}
                                  title="下移章节"
                                  aria-label={`下移第 ${idx + 1} 章节`}
                                >
                                  <ArrowDown className="h-3.5 w-3.5" />
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="h-6 w-6"
                                  onClick={() => duplicateSection(idx)}
                                  title="复制此章节"
                                  aria-label={`复制第 ${idx + 1} 章节`}
                                >
                                  <Copy className="h-3.5 w-3.5" />
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="h-6 w-6 text-red-600 dark:text-red-400 hover:bg-red-500/10"
                                  disabled={draft.sections.length <= 1}
                                  onClick={() => removeSection(idx)}
                                  title={
                                    draft.sections.length <= 1
                                      ? '模板至少需要保留一个章节'
                                      : '删除此章节'
                                  }
                                  aria-label={`删除第 ${idx + 1} 章节`}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                              <div className="sm:col-span-2 space-y-1">
                                <Label className="text-[11px] text-muted-foreground">
                                  章节标题
                                </Label>
                                <Input
                                  value={section.title}
                                  onChange={(e) =>
                                    updateSection(idx, { title: e.target.value })
                                  }
                                  placeholder="例如：核心结论、关键决议、行动项"
                                  className="h-8 text-xs bg-background"
                                />
                              </div>

                              <div className="space-y-1">
                                <Label className="text-[11px] text-muted-foreground">
                                  输出格式
                                </Label>
                                <Select
                                  value={section.format}
                                  onValueChange={(value) =>
                                    updateSection(idx, {
                                      format: value as TemplateSectionFormat,
                                    })
                                  }
                                >
                                  <SelectTrigger className="h-8 text-xs bg-background">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {SECTION_FORMAT_OPTIONS.map((opt) => (
                                      <SelectItem key={opt.value} value={opt.value}>
                                        {opt.label}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                            </div>

                            <div className="space-y-1">
                              <Label className="text-[11px] text-muted-foreground">
                                AI 提取与写作指令
                              </Label>
                              <Textarea
                                rows={2}
                                value={section.instruction}
                                onChange={(e) =>
                                  updateSection(idx, { instruction: e.target.value })
                                }
                                placeholder="告诉 AI 这个章节需要提取哪些信息、按什么结构组织"
                                className="text-xs resize-y bg-background"
                              />
                            </div>

                            {(section.format === 'list' || Boolean(itemFmt)) && (
                              <div className="space-y-1.5">
                                <div className="flex flex-wrap items-center justify-between gap-1.5">
                                  <Label className="text-[11px] text-muted-foreground">
                                    列表项 / 表格格式（可选，支持 Markdown 表格表头）
                                  </Label>
                                  <div className="flex flex-wrap items-center gap-1">
                                    {TABLE_FORMAT_PRESETS.map((preset) => (
                                      <button
                                        key={preset.label}
                                        type="button"
                                        onClick={() =>
                                          updateSection(idx, {
                                            format: 'list',
                                            item_format: preset.value,
                                            example_item_format: null,
                                          })
                                        }
                                        className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground hover:border-primary/30 hover:text-signal-ink dark:hover:text-signal-ink cursor-pointer"
                                      >
                                        +{preset.label}
                                      </button>
                                    ))}
                                    {itemFmt && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          updateSection(idx, {
                                            item_format: null,
                                            example_item_format: null,
                                          })
                                        }
                                        className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-red-600 cursor-pointer"
                                      >
                                        清空
                                      </button>
                                    )}
                                  </div>
                                </div>
                                <Textarea
                                  rows={2}
                                  value={itemFmt}
                                  onChange={(e) =>
                                    updateSection(idx, {
                                      item_format: e.target.value || null,
                                      example_item_format: null,
                                    })
                                  }
                                  placeholder="留空则默认按普通要点列表输出；填写 Markdown 表格表头可指定表格列"
                                  className="text-xs font-mono resize-y bg-background"
                                />
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={addSection}
                      className="w-full h-8 text-xs border-dashed gap-1"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>新增章节</span>
                    </Button>
                  </div>
                </div>

                {/* Sticky Save Bar */}
                <div className="px-5 py-2.5 border-t border-border bg-muted/25 flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    {validationError ? (
                      <span className="text-xs text-red-600 dark:text-red-400 flex items-center gap-1">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{validationError}</span>
                      </span>
                    ) : isDirty ? (
                      <span className="text-xs text-amber-700 dark:text-amber-300">
                        有尚未保存的修改，可切换「框架预览」实时查看效果
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        已保存最新框架
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {isDirty && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={saving}
                        onClick={handleRevertDraft}
                        className="h-8 text-xs"
                      >
                        还原
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      disabled={saving || (!isDirty && !isCreatingNew)}
                      onClick={() => void handleSave()}
                      className="h-8 px-3 text-xs bg-primary hover:bg-primary text-primary-foreground gap-1.5"
                    >
                      {saving ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="h-3.5 w-3.5" />
                      )}
                      <span>{isCreatingNew ? '保存自定义模板' : '保存修改'}</span>
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        <DialogFooter className="shrink-0 px-5 py-2.5 border-t border-border bg-muted/15 flex-row items-center justify-between sm:justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            共 {templates.length} 个可用摘要模板（修改会保存在本机应用数据目录）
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
