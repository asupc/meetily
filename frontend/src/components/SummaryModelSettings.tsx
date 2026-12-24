'use client';

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { ModelConfig, ModelSettingsModal } from '@/components/ModelSettingsModal';
import { SummaryLanguageSettings } from '@/components/SummaryLanguageSettings';
import { DiarizationModelSettings } from '@/components/DiarizationModelSettings';
import { SummaryTemplateManagerDialog } from '@/components/SummaryTemplateManagerDialog';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  DEFAULT_SUMMARY_TEMPLATE_ID,
  DEFAULT_WORKFLOW_PREFERENCES,
  WORKFLOW_PREFS_UPDATED_EVENT,
  WorkflowPreferences,
  loadWorkflowPreferences,
  saveWorkflowPreferences,
} from '@/lib/workflow-preferences';
import {
  SUMMARY_TEMPLATES_UPDATED_EVENT,
  SummaryTemplateInfo,
  listSummaryTemplates,
} from '@/lib/summary-templates';
import {
  isCustomSummaryProvider,
  protocolToProvider,
  resolveCustomProtocol,
} from '@/services/configService';
import { Bot, Eye, FileText, Pencil, Plus, Sparkles, Star } from 'lucide-react';

interface SummaryModelSettingsProps {
  refetchTrigger?: number; // Change this to trigger refetch
}

export function SummaryModelSettings({ refetchTrigger }: SummaryModelSettingsProps) {
  const [modelConfig, setModelConfig] = useState<ModelConfig>({
    provider: 'custom-openai',
    model: '',
    whisperModel: 'large-v3',
    apiKey: null,
    ollamaEndpoint: null,
    customProtocol: 'openai',
  });
  const [workflowPrefs, setWorkflowPrefs] = useState<WorkflowPreferences>(
    DEFAULT_WORKFLOW_PREFERENCES
  );
  const [savingWorkflow, setSavingWorkflow] = useState(false);
  const [availableTemplates, setAvailableTemplates] = useState<SummaryTemplateInfo[]>([]);
  const [templateManagerOpen, setTemplateManagerOpen] = useState(false);
  const [templateManagerInitialId, setTemplateManagerInitialId] = useState<string | null>(null);
  const [templateManagerMode, setTemplateManagerMode] = useState<'preview' | 'edit' | 'create'>('preview');

  const reloadTemplates = useCallback(async () => {
    try {
      const list = await listSummaryTemplates();
      setAvailableTemplates(list);
      setWorkflowPrefs((prev) => {
        if (list.length > 0 && !list.some((t) => t.id === prev.defaultSummaryTemplateId)) {
          const fallbackId =
            list.find((t) => t.id === DEFAULT_SUMMARY_TEMPLATE_ID)?.id ?? list[0].id;
          void saveWorkflowPreferences({ defaultSummaryTemplateId: fallbackId }).catch(() => {});
          return { ...prev, defaultSummaryTemplateId: fallbackId };
        }
        return prev;
      });
    } catch (err) {
      console.warn('Failed to load summary templates:', err);
    }
  }, []);

  useEffect(() => {
    void loadWorkflowPreferences().then(setWorkflowPrefs);
    void reloadTemplates();

    const handleWorkflowSync = (event: Event) => {
      const custom = event as CustomEvent<WorkflowPreferences>;
      if (custom.detail) setWorkflowPrefs(custom.detail);
    };
    const handleTemplatesSync = () => {
      void reloadTemplates();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(WORKFLOW_PREFS_UPDATED_EVENT, handleWorkflowSync);
      window.addEventListener(SUMMARY_TEMPLATES_UPDATED_EVENT, handleTemplatesSync);
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener(WORKFLOW_PREFS_UPDATED_EVENT, handleWorkflowSync);
        window.removeEventListener(SUMMARY_TEMPLATES_UPDATED_EVENT, handleTemplatesSync);
      }
    };
  }, [reloadTemplates]);

  const openTemplateManager = (
    templateId: string | null,
    mode: 'preview' | 'edit' | 'create' = 'preview'
  ) => {
    setTemplateManagerInitialId(templateId);
    setTemplateManagerMode(mode);
    setTemplateManagerOpen(true);
  };

  const handleAutoSummaryToggle = async (enabled: boolean) => {
    setSavingWorkflow(true);
    try {
      const next = await saveWorkflowPreferences({
        autoGenerateSummaryAfterTranscription: enabled,
      });
      setWorkflowPrefs(next);
      toast.success(enabled ? '已开启转录后自动生成摘要' : '已关闭转录后自动生成摘要');
    } catch (error) {
      console.error('Failed to save auto summary preference:', error);
      toast.error('保存偏好失败');
    } finally {
      setSavingWorkflow(false);
    }
  };

  const handleDefaultTemplateChange = async (templateId: string) => {
    setSavingWorkflow(true);
    try {
      const next = await saveWorkflowPreferences({
        defaultSummaryTemplateId: templateId,
      });
      setWorkflowPrefs(next);
      const selected = availableTemplates.find((t) => t.id === templateId);
      toast.success('默认摘要模板已保存', {
        description: selected ? `默认模板：${selected.name}` : undefined,
      });
    } catch (error) {
      console.error('Failed to save default summary template:', error);
      toast.error('保存默认模板失败');
    } finally {
      setSavingWorkflow(false);
    }
  };

  // Reusable fetch function
  const fetchModelConfig = useCallback(async () => {
    try {
      const data = await invoke('api_get_model_config') as any;
      if (data && data.provider !== null) {
        // Fetch Custom LLM service config (OpenAI or Anthropic protocol)
        if (isCustomSummaryProvider(data.provider)) {
          try {
            const customConfig = (await invoke('api_get_custom_openai_config')) as any;
            if (customConfig) {
              const protocol = resolveCustomProtocol(data.provider, customConfig.protocol);
              data.provider = protocolToProvider(protocol);
              data.customProtocol = protocol;
              data.customOpenAIEndpoint = customConfig.endpoint || null;
              data.customOpenAIModel = customConfig.model || null;
              data.customOpenAIApiKey = customConfig.apiKey || null;
              data.maxTokens = customConfig.maxTokens ?? null;
              data.temperature = customConfig.temperature ?? null;
              data.topP = customConfig.topP ?? null;
              data.model = customConfig.model || data.model;
              data.availableModels = customConfig.models?.length
                ? customConfig.models
                : customConfig.model
                  ? [customConfig.model]
                  : [];
            }
          } catch (err) {
            console.error('Failed to fetch custom LLM config:', err);
          }
        }
        setModelConfig(data);
      }
    } catch (error) {
      console.error('Failed to fetch model config:', error);
      toast.error('加载模型设置失败');
    }
  }, []);

  // Fetch on mount
  useEffect(() => {
    fetchModelConfig();
  }, [fetchModelConfig]);

  // Refetch when trigger changes (optional external control)
  useEffect(() => {
    if (refetchTrigger !== undefined && refetchTrigger > 0) {
      fetchModelConfig();
    }
  }, [refetchTrigger, fetchModelConfig]);

  // Listen for model config updates from other components
  useEffect(() => {
    const setupListener = async () => {
      const { listen } = await import('@tauri-apps/api/event');
      const unlisten = await listen<ModelConfig>('model-config-updated', (event) => {
        console.log('SummaryModelSettings received model-config-updated event:', event.payload);
        setModelConfig(event.payload);
      });

      return unlisten;
    };

    let cleanup: (() => void) | undefined;
    setupListener().then(fn => cleanup = fn);

    return () => {
      cleanup?.();
    };
  }, []);

  // Save handler
  const handleSaveModelConfig = async (config: ModelConfig) => {
    try {
      await invoke('api_save_model_config', {
        provider: config.provider,
        model: config.model,
        whisperModel: config.whisperModel,
        apiKey: config.apiKey,
        ollamaEndpoint: config.ollamaEndpoint,
      });

      setModelConfig(config);

      // Emit event to sync other components
      const { emit } = await import('@tauri-apps/api/event');
      await emit('model-config-updated', config);

      toast.success('模型设置已保存');
    } catch (error) {
      console.error('Error saving model config:', error);
      toast.error('保存模型设置失败');
    }
  };

  return (
    <div className="space-y-6">
      {/* Auto Summary & Default Template Card */}
      <div className="hw-panel p-5">
        <div className="flex items-start gap-3.5 mb-5">
          <div className="w-9 h-9 rounded-lg bg-emerald-500/15 border border-emerald-500/25 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-foreground">摘要自动化与默认模板</h3>
            <p className="text-sm text-muted-foreground mt-0.5">
              控制转录（及术语校准）完成后是否自动生成会议纪要，并指定默认摘要模板。
            </p>
          </div>
        </div>

        <div className="space-y-4">
          <div className="flex items-center justify-between gap-4 p-4 border border-border rounded-lg bg-muted/50">
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-foreground">
                转录（+校准）完成后自动生成摘要
              </div>
              <div className="text-xs text-muted-foreground mt-0.5">
                开启后，无论实时转录、录音后自动转录或手动转录，完成（及校准）后都会自动调用下方模型生成会议摘要
              </div>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <span
                className={`text-xs font-medium ${
                  workflowPrefs.autoGenerateSummaryAfterTranscription
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-muted-foreground'
                }`}
              >
                {workflowPrefs.autoGenerateSummaryAfterTranscription ? '已开启' : '已关闭'}
              </span>
              <Switch
                checked={workflowPrefs.autoGenerateSummaryAfterTranscription}
                onCheckedChange={(enabled) => void handleAutoSummaryToggle(enabled)}
                disabled={savingWorkflow}
              />
            </div>
          </div>

          {availableTemplates.length > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 border border-border rounded-lg bg-muted/50">
              <div className="min-w-0">
                <div className="text-sm font-medium text-foreground">默认摘要模板</div>
                <div className="text-xs text-muted-foreground mt-0.5">
                  自动生成摘要与新打开会议详情时默认使用的结构化模板
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <div className="w-56">
                  <Select
                    value={workflowPrefs.defaultSummaryTemplateId}
                    onValueChange={(value) => void handleDefaultTemplateChange(value)}
                    disabled={savingWorkflow}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="选择默认模板" />
                    </SelectTrigger>
                    <SelectContent>
                      {availableTemplates.map((template) => (
                        <SelectItem key={template.id} value={template.id}>
                          {template.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    openTemplateManager(workflowPrefs.defaultSummaryTemplateId, 'preview')
                  }
                  className="h-9 px-2.5 text-xs gap-1 shrink-0"
                  title="预览当前默认模板的输出框架"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>预览</span>
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Summary Templates Library & Framework Management Card */}
      <div className="hw-panel p-5">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 mb-5">
          <div className="flex items-start gap-3.5">
            <div className="w-9 h-9 rounded-lg bg-primary/10 border border-primary/25 flex items-center justify-center text-signal-ink shrink-0 mt-0.5">
              <FileText className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-foreground">摘要模板管理</h3>
              <p className="text-sm text-muted-foreground mt-0.5">
                预览每个模板的摘要输出框架，自由编辑内置或自定义模板的章节与提取要求，或创建新的自定义模板。
              </p>
            </div>
          </div>

          <Button
            type="button"
            size="sm"
            onClick={() => openTemplateManager(null, 'create')}
            className="h-8 px-3 text-xs bg-primary hover:bg-primary text-primary-foreground gap-1.5 shrink-0 self-start"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新建自定义模板</span>
          </Button>
        </div>

        {availableTemplates.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
            暂无可展示的摘要模板，点击上方「新建自定义模板」开始创建。
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {availableTemplates.map((template) => {
              const isDefault = workflowPrefs.defaultSummaryTemplateId === template.id;
              const isCustomOnly = template.is_builtin === false;
              const isModifiedBuiltin = Boolean(template.is_builtin && template.is_customized);

              return (
                <div
                  key={template.id}
                  className={`rounded-lg border p-3.5 flex flex-col justify-between gap-3 transition-colors ${
                    isDefault
                      ? 'border-primary/30 bg-primary/5'
                      : 'border-border bg-muted/25 hover:border-foreground/25'
                  }`}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                        <span className="text-sm font-medium text-foreground truncate">
                          {template.name}
                        </span>
                        {isDefault && (
                          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                            默认
                          </span>
                        )}
                        {isCustomOnly ? (
                          <span className="rounded-[2px] bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-signal-ink">
                            自定义
                          </span>
                        ) : isModifiedBuiltin ? (
                          <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                            内置·已自定义
                          </span>
                        ) : (
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            内置
                          </span>
                        )}
                      </div>
                      {typeof template.section_count === 'number' && (
                        <span className="text-[11px] text-muted-foreground shrink-0">
                          {template.section_count} 节
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">
                      {template.description}
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/60">
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => openTemplateManager(template.id, 'preview')}
                        className="h-7 px-2 text-xs gap-1"
                        aria-label={`预览 ${template.name} 框架`}
                      >
                        <Eye className="w-3 h-3" />
                        <span>预览框架</span>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => openTemplateManager(template.id, 'edit')}
                        className="h-7 px-2 text-xs gap-1"
                        aria-label={`编辑 ${template.name} 框架`}
                      >
                        <Pencil className="w-3 h-3" />
                        <span>编辑</span>
                      </Button>
                    </div>

                    {!isDefault && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={savingWorkflow}
                        onClick={() => void handleDefaultTemplateChange(template.id)}
                        className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground gap-1"
                      >
                        <Star className="w-3 h-3" />
                        <span>设为默认</span>
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <SummaryLanguageSettings />

      <DiarizationModelSettings />

      <div className="hw-panel p-5">
        <div className="flex items-start gap-3.5 mb-5">
          <div className="w-9 h-9 rounded-lg bg-primary/15 border border-primary/25 flex items-center justify-center text-signal-ink shrink-0 mt-0.5">
            <Bot className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-foreground">摘要模型配置</h3>
            <p className="text-sm text-muted-foreground mt-0.5">
              配置用于生成会议摘要与术语校对的自定义模型服务（支持 OpenAI 协议与 Anthropic 协议）。
            </p>
          </div>
        </div>

        <ModelSettingsModal
          modelConfig={modelConfig}
          setModelConfig={setModelConfig}
          onSave={handleSaveModelConfig}
          skipInitialFetch={true}
        />
      </div>

      <SummaryTemplateManagerDialog
        open={templateManagerOpen}
        onOpenChange={setTemplateManagerOpen}
        initialTemplateId={templateManagerInitialId}
        initialMode={templateManagerMode}
        defaultTemplateId={workflowPrefs.defaultSummaryTemplateId}
        onSetDefaultTemplate={handleDefaultTemplateChange}
        onTemplatesChanged={setAvailableTemplates}
      />
    </div>
  );
}
