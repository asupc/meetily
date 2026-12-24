'use client';

import { useState, useEffect, useCallback } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { ModelConfig, ModelSettingsModal } from '@/components/ModelSettingsModal';
import { SummaryLanguageSettings } from '@/components/SummaryLanguageSettings';
import { DiarizationModelSettings } from '@/components/DiarizationModelSettings';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  DEFAULT_WORKFLOW_PREFERENCES,
  WORKFLOW_PREFS_UPDATED_EVENT,
  WorkflowPreferences,
  loadWorkflowPreferences,
  saveWorkflowPreferences,
} from '@/lib/workflow-preferences';
import { Bot, Sparkles } from 'lucide-react';

interface SummaryModelSettingsProps {
  refetchTrigger?: number; // Change this to trigger refetch
}

export function SummaryModelSettings({ refetchTrigger }: SummaryModelSettingsProps) {
  const [modelConfig, setModelConfig] = useState<ModelConfig>({
    provider: 'ollama',
    model: 'llama3.2:latest',
    whisperModel: 'large-v3',
    apiKey: null,
    ollamaEndpoint: null
  });
  const [workflowPrefs, setWorkflowPrefs] = useState<WorkflowPreferences>(
    DEFAULT_WORKFLOW_PREFERENCES
  );
  const [savingWorkflow, setSavingWorkflow] = useState(false);
  const [availableTemplates, setAvailableTemplates] = useState<
    Array<{ id: string; name: string; description: string }>
  >([]);

  useEffect(() => {
    void loadWorkflowPreferences().then(setWorkflowPrefs);
    void invoke<Array<{ id: string; name: string; description: string }>>('api_list_templates')
      .then(setAvailableTemplates)
      .catch((err) => console.warn('Failed to load summary templates:', err));

    const handleWorkflowSync = (event: Event) => {
      const custom = event as CustomEvent<WorkflowPreferences>;
      if (custom.detail) setWorkflowPrefs(custom.detail);
    };
    if (typeof window !== 'undefined') {
      window.addEventListener(WORKFLOW_PREFS_UPDATED_EVENT, handleWorkflowSync);
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener(WORKFLOW_PREFS_UPDATED_EVENT, handleWorkflowSync);
      }
    };
  }, []);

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
        // Fetch API key if not included and provider requires it
        if (data.provider !== 'ollama' && data.provider !== 'builtin-ai' && !data.apiKey) {
          try {
            const apiKeyData = await invoke('api_get_api_key', {
              provider: data.provider
            }) as string;
            data.apiKey = apiKeyData;
          } catch (err) {
            console.error('Failed to fetch API key:', err);
          }
        }
        // Fetch Custom OpenAI config if that's the active provider
        if (data.provider === 'custom-openai') {
          try {
            const customConfig = (await invoke('api_get_custom_openai_config')) as any;
            if (customConfig) {
              data.customOpenAIDisplayName = customConfig.displayName || null;
              data.customOpenAIEndpoint = customConfig.endpoint || null;
              data.customOpenAIModel = customConfig.model || null;
              data.customOpenAIApiKey = customConfig.apiKey || null;
              data.maxTokens = customConfig.maxTokens || null;
              data.temperature = customConfig.temperature || null;
              data.topP = customConfig.topP || null;
              // For custom-openai, model field should match customOpenAIModel
              data.model = customConfig.model || data.model;
            }
          } catch (err) {
            console.error('Failed to fetch custom OpenAI config:', err);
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
      <div className="bg-card rounded-xl border border-border p-6 shadow-sm">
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
              <div className="sm:w-60 shrink-0">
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
            </div>
          )}
        </div>
      </div>

      <SummaryLanguageSettings />

      <DiarizationModelSettings />

      <div className="bg-card rounded-xl border border-border p-6 shadow-sm">
        <div className="flex items-start gap-3.5 mb-5">
          <div className="w-9 h-9 rounded-lg bg-blue-500/15 border border-blue-500/25 flex items-center justify-center text-blue-600 dark:text-blue-400 shrink-0 mt-0.5">
            <Bot className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-base font-semibold text-foreground">摘要模型配置</h3>
            <p className="text-sm text-muted-foreground mt-0.5">
              配置用于生成会议摘要的本地或云端大语言模型。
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
    </div>
  );
}
