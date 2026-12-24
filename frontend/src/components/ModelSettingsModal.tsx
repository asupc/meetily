'use client';

import { useState, useEffect, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useOptionalConfig } from '@/contexts/ConfigContext';
import {
  CustomServiceProtocol,
  ModelConfig,
  protocolToProvider,
  resolveCustomProtocol,
} from '@/services/configService';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  RefreshCw,
  Server,
  XCircle,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { mergeModelOptions } from '@/lib/summary-preferences';

export type { ModelConfig, CustomServiceProtocol };

interface ModelSettingsModalProps {
  modelConfig: ModelConfig;
  setModelConfig: (config: ModelConfig | ((prev: ModelConfig) => ModelConfig)) => void;
  onSave: (config: ModelConfig) => void | Promise<void>;
  skipInitialFetch?: boolean;
  layout?: 'inline' | 'dialog';
}

export function previewResolvedEndpointUrl(
  protocol: CustomServiceProtocol,
  endpoint: string
): string | null {
  const trimmed = endpoint.trim().replace(/\/+$/, '');
  if (!trimmed || (!trimmed.startsWith('http://') && !trimmed.startsWith('https://'))) {
    return null;
  }
  if (protocol === 'anthropic') {
    if (trimmed.endsWith('/messages')) return trimmed;
    if (trimmed.endsWith('/v1')) return `${trimmed}/messages`;
    return `${trimmed}/v1/messages`;
  }
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  return `${trimmed}/chat/completions`;
}

export function ModelSettingsModal({
  modelConfig: propsModelConfig,
  setModelConfig: propsSetModelConfig,
  onSave,
  skipInitialFetch = false,
}: ModelSettingsModalProps) {
  const configContext = useOptionalConfig();
  const modelConfig = configContext?.modelConfig || propsModelConfig;
  const setModelConfig = configContext?.setModelConfig || propsSetModelConfig;

  const initialProtocol = resolveCustomProtocol(
    modelConfig.provider,
    modelConfig.customProtocol
  );

  const [protocol, setProtocol] = useState<CustomServiceProtocol>(initialProtocol);
  const [endpoint, setEndpoint] = useState<string>(modelConfig.customOpenAIEndpoint || '');
  const [modelName, setModelName] = useState<string>(
    modelConfig.customOpenAIModel ||
      (modelConfig.provider === 'custom-openai' || modelConfig.provider === 'custom-anthropic'
        ? modelConfig.model
        : '') ||
      ''
  );
  const [apiKey, setApiKey] = useState<string>(modelConfig.customOpenAIApiKey || '');
  const [showApiKey, setShowApiKey] = useState<boolean>(false);
  const [maxTokens, setMaxTokens] = useState<string>(modelConfig.maxTokens?.toString() || '');
  const [temperature, setTemperature] = useState<string>(
    modelConfig.temperature?.toString() || ''
  );
  const [topP, setTopP] = useState<string>(modelConfig.topP?.toString() || '');
  const [isAdvancedOpen, setIsAdvancedOpen] = useState<boolean>(false);
  const [isTestingConnection, setIsTestingConnection] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [candidateModels, setCandidateModels] = useState<string[]>(() =>
    modelConfig.availableModels?.length
      ? modelConfig.availableModels
      : modelName.trim()
        ? [modelName.trim()]
        : []
  );
  const [isFetchingModels, setIsFetchingModels] = useState<boolean>(false);
  const [modelsMessage, setModelsMessage] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  // Sync local form fields when parent/context updates custom config
  useEffect(() => {
    const resolvedProto = resolveCustomProtocol(
      modelConfig.provider,
      modelConfig.customProtocol
    );
    setProtocol(resolvedProto);
    if (modelConfig.customOpenAIEndpoint !== undefined) {
      setEndpoint(modelConfig.customOpenAIEndpoint || '');
    }
    if (modelConfig.customOpenAIModel !== undefined) {
      setModelName(modelConfig.customOpenAIModel || '');
    } else if (
      (modelConfig.provider === 'custom-openai' || modelConfig.provider === 'custom-anthropic') &&
      modelConfig.model
    ) {
      setModelName(modelConfig.model);
    }
    if (modelConfig.customOpenAIApiKey !== undefined) {
      setApiKey(modelConfig.customOpenAIApiKey || '');
    }
    if (modelConfig.maxTokens !== undefined) {
      setMaxTokens(modelConfig.maxTokens !== null ? String(modelConfig.maxTokens) : '');
    }
    if (modelConfig.temperature !== undefined) {
      setTemperature(modelConfig.temperature !== null ? String(modelConfig.temperature) : '');
    }
    if (modelConfig.topP !== undefined) {
      setTopP(modelConfig.topP !== null ? String(modelConfig.topP) : '');
    }
    if (modelConfig.availableModels !== undefined) {
      setCandidateModels(modelConfig.availableModels);
    }
  }, [
    modelConfig.provider,
    modelConfig.customProtocol,
    modelConfig.customOpenAIEndpoint,
    modelConfig.customOpenAIModel,
    modelConfig.customOpenAIApiKey,
    modelConfig.maxTokens,
    modelConfig.temperature,
    modelConfig.topP,
    modelConfig.model,
    modelConfig.availableModels,
  ]);

  // Load saved custom service config directly if parent didn't pre-load it
  useEffect(() => {
    if (skipInitialFetch) return;
    let cancelled = false;
    const loadCustomConfig = async () => {
      try {
        const customConfig = (await invoke('api_get_custom_openai_config')) as {
          protocol?: string | null;
          endpoint?: string | null;
          model?: string | null;
          apiKey?: string | null;
          maxTokens?: number | null;
          temperature?: number | null;
          topP?: number | null;
          models?: string[] | null;
        } | null;
        if (cancelled || !customConfig) return;
        const resolvedProto = resolveCustomProtocol(modelConfig.provider, customConfig.protocol);
        setProtocol(resolvedProto);
        setEndpoint(customConfig.endpoint || '');
        setModelName(customConfig.model || '');
        setCandidateModels(
          customConfig.models?.length
            ? customConfig.models
            : customConfig.model
              ? [customConfig.model]
              : []
        );
        setApiKey(customConfig.apiKey || '');
        setMaxTokens(customConfig.maxTokens != null ? String(customConfig.maxTokens) : '');
        setTemperature(customConfig.temperature != null ? String(customConfig.temperature) : '');
        setTopP(customConfig.topP != null ? String(customConfig.topP) : '');
      } catch (err) {
        console.error('Failed to fetch custom LLM config:', err);
      }
    };
    void loadCustomConfig();
    return () => {
      cancelled = true;
    };
  }, [skipInitialFetch]);

  const resolvedUrlPreview = useMemo(
    () => previewResolvedEndpointUrl(protocol, endpoint),
    [protocol, endpoint]
  );

  const endpointHasSchemeError =
    endpoint.trim().length > 0 &&
    !endpoint.trim().startsWith('http://') &&
    !endpoint.trim().startsWith('https://');

  const isFormInvalid =
    !endpoint.trim() || !modelName.trim() || endpointHasSchemeError;

  const parseOptionalInt = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = parseInt(trimmed, 10);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const parseOptionalFloat = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = parseFloat(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const handleTestConnection = async () => {
    if (isFormInvalid) {
      toast.error('请先填写有效的端点 URL 和模型名称');
      return;
    }

    setIsTestingConnection(true);
    setTestResult(null);
    try {
      const result = await invoke<{ status: string; message: string }>(
        'api_test_custom_openai_connection',
        {
          protocol,
          endpoint: endpoint.trim(),
          apiKey: apiKey.trim() || null,
          model: modelName.trim(),
        }
      );
      const msg = result?.message || '连接测试成功';
      setTestResult({ ok: true, message: msg });
      toast.success(msg);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      setTestResult({ ok: false, message: errorMsg });
      toast.error(errorMsg);
    } finally {
      setIsTestingConnection(false);
    }
  };

  const handleFetchModels = async () => {
    if (!endpoint.trim() || endpointHasSchemeError) {
      toast.error('请先填写有效的端点 URL');
      return;
    }
    setIsFetchingModels(true);
    setModelsMessage(null);
    try {
      const fetched = await invoke<string[]>('api_list_custom_models', {
        protocol,
        endpoint: endpoint.trim(),
        apiKey: apiKey.trim() || null,
      });
      if (!fetched || fetched.length === 0) {
        setModelsMessage('服务端未返回可用模型，可手动填写模型名称。');
        return;
      }
      setCandidateModels((prev) => mergeModelOptions([...prev, ...fetched], modelName.trim() || fetched[0]));
      if (!modelName.trim()) {
        setModelName(fetched[0]);
      }
      setModelsMessage(`已从服务端获取 ${fetched.length} 个模型。点击下方标签可切换默认模型，点 × 移除不需要的候选。`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setModelsMessage(msg);
      toast.error('拉取模型列表失败', { description: msg });
    } finally {
      setIsFetchingModels(false);
    }
  };

  const handleSave = async () => {
    if (isFormInvalid) {
      toast.error('请填写有效的端点 URL 和模型名称');
      return;
    }

    const parsedMaxTokens = parseOptionalInt(maxTokens);
    const parsedTemperature = parseOptionalFloat(temperature);
    const parsedTopP = parseOptionalFloat(topP);
    const maxTemp = protocol === 'anthropic' ? 1.0 : 2.0;

    if (parsedTemperature !== null && (parsedTemperature < 0 || parsedTemperature > maxTemp)) {
      toast.error(`温度（Temperature）必须在 0.0 到 ${maxTemp.toFixed(1)} 之间`);
      return;
    }
    if (parsedTopP !== null && (parsedTopP < 0 || parsedTopP > 1)) {
      toast.error('Top P 必须在 0.0 到 1.0 之间');
      return;
    }
    if (parsedMaxTokens !== null && parsedMaxTokens < 1) {
      toast.error('最大 Token 数必须至少为 1');
      return;
    }

    setIsSaving(true);
    try {
      const cleanModels = mergeModelOptions(candidateModels, modelName.trim());
      await invoke('api_save_custom_openai_config', {
        protocol,
        endpoint: endpoint.trim(),
        apiKey: apiKey.trim() || null,
        model: modelName.trim(),
        models: cleanModels,
        maxTokens: parsedMaxTokens,
        temperature: parsedTemperature,
        topP: parsedTopP,
      });

      const provider = protocolToProvider(protocol);
      const updatedConfig: ModelConfig = {
        ...modelConfig,
        provider,
        model: modelName.trim(),
        apiKey: null,
        customProtocol: protocol,
        customOpenAIEndpoint: endpoint.trim(),
        customOpenAIModel: modelName.trim(),
        customOpenAIApiKey: apiKey.trim() || null,
        maxTokens: parsedMaxTokens,
        temperature: parsedTemperature,
        topP: parsedTopP,
        availableModels: cleanModels,
      };

      setModelConfig(updatedConfig);

      if (typeof window !== 'undefined' && updatedConfig.model) {
        try {
          const map = JSON.parse(localStorage.getItem('providerModelMap') || '{}');
          map[provider] = updatedConfig.model;
          localStorage.setItem('providerModelMap', JSON.stringify(map));
        } catch {
          // ignore localStorage errors
        }
      }

      await onSave(updatedConfig);
    } catch (err) {
      console.error('Failed to save custom LLM config:', err);
      const msg = err instanceof Error ? err.message : String(err);
      toast.error('保存自定义模型配置失败', { description: msg });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Protocol Selector */}
      <div className="space-y-2">
        <Label className="text-sm font-medium text-foreground flex items-center gap-1.5">
          <Server className="h-3.5 w-3.5 text-muted-foreground" />
          <span>自定义服务接口协议</span>
        </Label>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => {
              setProtocol('openai');
              setTestResult(null);
            }}
            className={cn(
              'text-left rounded-lg border p-3 transition-colors cursor-pointer',
              protocol === 'openai'
                ? 'border-primary bg-primary/10'
                : 'border-border bg-background hover:border-foreground/30'
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-foreground">OpenAI 协议</span>
              <span
                className={cn(
                  'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                  protocol === 'openai'
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-muted-foreground/40'
                )}
              >
                {protocol === 'openai' && <Check className="h-2.5 w-2.5" />}
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
              兼容 Chat Completions（/chat/completions），适用于 OpenAI、DeepSeek、Qwen、vLLM、OneAPI 等服务
            </p>
          </button>

          <button
            type="button"
            onClick={() => {
              setProtocol('anthropic');
              setTestResult(null);
            }}
            className={cn(
              'text-left rounded-lg border p-3 transition-colors cursor-pointer',
              protocol === 'anthropic'
                ? 'border-primary bg-primary/10'
                : 'border-border bg-background hover:border-foreground/30'
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-foreground">Anthropic 协议</span>
              <span
                className={cn(
                  'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                  protocol === 'anthropic'
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-muted-foreground/40'
                )}
              >
                {protocol === 'anthropic' && <Check className="h-2.5 w-2.5" />}
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
              兼容 Messages API（/v1/messages），适用于 Claude 官方、代理中转及兼容 Anthropic 协议的服务
            </p>
          </button>
        </div>
      </div>

      {/* Custom Service Endpoint & Credentials */}
      <div className="space-y-4 border-t border-border pt-4">
        <div className="space-y-1">
          <Label htmlFor="custom-endpoint">端点 URL *</Label>
          <Input
            id="custom-endpoint"
            value={endpoint}
            onChange={(e) => {
              setEndpoint(e.target.value);
              setTestResult(null);
            }}
            placeholder={
              protocol === 'anthropic'
                ? 'https://api.anthropic.com 或 https://your-proxy.example.com/v1'
                : 'https://api.openai.com/v1 或 http://localhost:8000/v1'
            }
            className={cn(endpointHasSchemeError && 'border-red-500')}
          />
          {endpointHasSchemeError ? (
            <p className="text-xs text-red-600 dark:text-red-400">
              端点 URL 必须以 http:// 或 https:// 开头
            </p>
          ) : resolvedUrlPreview ? (
            <p className="text-xs text-muted-foreground break-all">
              实际请求地址：<code className="px-1 py-0.5 rounded bg-muted text-foreground">{resolvedUrlPreview}</code>
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              {protocol === 'anthropic'
                ? '填写 Base URL（自动补全 /v1/messages），也可直接填写完整消息接口地址'
                : '填写 Base URL（自动补全 /chat/completions），也可直接填写完整对话接口地址'}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="custom-model">默认模型名称 *</Label>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs gap-1.5"
              onClick={() => void handleFetchModels()}
              disabled={isFetchingModels || !endpoint.trim() || endpointHasSchemeError}
            >
              <RefreshCw className={cn('h-3 w-3', isFetchingModels && 'animate-spin')} />
              {isFetchingModels ? '拉取中…' : '拉取供应商模型'}
            </Button>
          </div>
          <Input
            id="custom-model"
            value={modelName}
            onChange={(e) => {
              setModelName(e.target.value);
              setTestResult(null);
            }}
            placeholder={
              protocol === 'anthropic'
                ? '例如：claude-sonnet-4-5-20250929、claude-3-5-sonnet-latest'
                : '例如：gpt-4o、deepseek-chat、qwen-max'
            }
          />
          <p className="text-xs text-muted-foreground">
            默认使用的模型标识；下方候选模型会在「生成摘要」弹窗和模型下拉框中供你按需选用。
          </p>

          {candidateModels.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <span className="text-xs text-muted-foreground">候选模型（{candidateModels.length} 个，点击设为默认）：</span>
              <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto custom-scrollbar rounded-md border border-border/70 bg-muted/20 p-2">
                {candidateModels.map((m) => {
                  const isDefault = m === modelName.trim();
                  return (
                    <span
                      key={m}
                      className={cn(
                        'inline-flex items-center rounded-md border text-xs transition-colors',
                        isDefault
                          ? 'border-primary bg-primary/10 text-primary font-medium'
                          : 'border-border bg-background text-foreground hover:border-primary/50'
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setModelName(m);
                          setTestResult(null);
                        }}
                        className="px-2 py-1 cursor-pointer max-w-[260px] truncate"
                        title={isDefault ? `${m}（当前默认模型）` : `点击设为默认：${m}`}
                      >
                        {m}
                        {isDefault && <span className="ml-1.5 text-[10px] opacity-80">默认</span>}
                      </button>
                      <button
                        type="button"
                        onClick={() => setCandidateModels((prev) => prev.filter((x) => x !== m))}
                        className="pr-1.5 pl-0.5 py-1 text-muted-foreground hover:text-red-500 cursor-pointer"
                        aria-label={`移除候选模型 ${m}`}
                        title={`从候选列表移除 ${m}`}
                      >
                        ×
                      </button>
                    </span>
                  );
                })}
              </div>
            </div>
          )}
          {modelsMessage && (
            <p className="text-xs text-muted-foreground leading-relaxed">{modelsMessage}</p>
          )}
        </div>

        <div className="space-y-1">
          <Label htmlFor="custom-api-key">API 密钥（可选）</Label>
          <div className="relative">
            <Input
              id="custom-api-key"
              type={showApiKey ? 'text' : 'password'}
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value);
                setTestResult(null);
              }}
              placeholder="本地代理或无需鉴权的服务可留空"
              className="pr-10"
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setShowApiKey((prev) => !prev)}
              className="absolute inset-y-0 right-0 h-full px-2.5 text-muted-foreground hover:text-foreground"
              aria-label={showApiKey ? '隐藏 API 密钥' : '显示 API 密钥'}
            >
              {showApiKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            {protocol === 'anthropic'
              ? '将通过请求头 x-api-key 发送（同时附带 anthropic-version: 2023-06-01）'
              : '将通过请求头 Authorization: Bearer 发送'}
          </p>
        </div>

        {/* Advanced Options (Collapsible) */}
        <div className="rounded-lg border border-border/80 bg-muted/20 px-3 py-2">
          <button
            type="button"
            className="flex w-full items-center justify-between py-1 text-left cursor-pointer"
            onClick={() => setIsAdvancedOpen((prev) => !prev)}
          >
            <span className="text-xs font-medium text-foreground">高级采样参数（可选）</span>
            {isAdvancedOpen ? (
              <ChevronUp className="h-4 w-4 text-muted-foreground" />
            ) : (
              <ChevronDown className="h-4 w-4 text-muted-foreground" />
            )}
          </button>

          {isAdvancedOpen && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2.5 mt-2 border-t border-border/60">
              <div className="space-y-1">
                <Label htmlFor="custom-max-tokens" className="text-xs">
                  最大 Token 数
                </Label>
                <Input
                  id="custom-max-tokens"
                  type="number"
                  min="1"
                  value={maxTokens}
                  onChange={(e) => setMaxTokens(e.target.value)}
                  placeholder={protocol === 'anthropic' ? '默认 8192' : '例如 4096'}
                  className="h-8 text-xs bg-background"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="custom-temperature" className="text-xs">
                  温度（0.0 - {protocol === 'anthropic' ? '1.0' : '2.0'}）
                </Label>
                <Input
                  id="custom-temperature"
                  type="number"
                  step="0.1"
                  min="0"
                  max={protocol === 'anthropic' ? '1' : '2'}
                  value={temperature}
                  onChange={(e) => setTemperature(e.target.value)}
                  placeholder="例如 0.7"
                  className="h-8 text-xs bg-background"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="custom-top-p" className="text-xs">
                  Top P（0.0 - 1.0）
                </Label>
                <Input
                  id="custom-top-p"
                  type="number"
                  step="0.1"
                  min="0"
                  max="1"
                  value={topP}
                  onChange={(e) => setTopP(e.target.value)}
                  placeholder="例如 0.9"
                  className="h-8 text-xs bg-background"
                />
              </div>
            </div>
          )}
        </div>

        {/* Inline Connection Test Feedback */}
        {testResult && (
          <div
            className={cn(
              'flex items-start gap-2 rounded-lg border px-3 py-2 text-xs',
              testResult.ok
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
            )}
          >
            {testResult.ok ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
            )}
            <span className="break-all">{testResult.message}</span>
          </div>
        )}
      </div>

      {/* Footer Actions */}
      <div className="pt-4 border-t border-border flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void handleTestConnection()}
          disabled={isTestingConnection || isFormInvalid}
        >
          {isTestingConnection ? (
            <>
              <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
              正在测试连接…
            </>
          ) : (
            <>
              <CheckCircle2 className="mr-2 h-4 w-4" />
              测试连接
            </>
          )}
        </Button>

        <Button
          type="button"
          className={cn(
            'px-5 text-sm font-medium rounded-lg',
            isFormInvalid || isSaving
              ? 'bg-secondary text-muted-foreground border border-border cursor-not-allowed hover:bg-secondary'
              : 'bg-primary hover:bg-primary/90 text-primary-foreground'
          )}
          onClick={() => void handleSave()}
          disabled={isFormInvalid || isSaving}
        >
          {isSaving ? '正在保存…' : '保存配置'}
        </Button>
      </div>
    </div>
  );
}
