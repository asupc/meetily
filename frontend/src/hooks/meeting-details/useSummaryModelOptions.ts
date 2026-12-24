import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { CustomOpenAIConfig, CustomServiceProtocol } from '@/services/configService';
import { resolveCustomProtocol } from '@/services/configService';
import { mergeModelOptions } from '@/lib/summary-preferences';

export function useSummaryModelOptions(currentDefaultModel?: string | null) {
  const [savedModels, setSavedModels] = useState<string[]>([]);
  const [endpoint, setEndpoint] = useState<string>('');
  const [protocol, setProtocol] = useState<CustomServiceProtocol>('openai');
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [isFetchingRemote, setIsFetchingRemote] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const cfg = (await invoke('api_get_custom_openai_config')) as CustomOpenAIConfig | null;
        if (cancelled) return;
        if (cfg) {
          setEndpoint(cfg.endpoint || '');
          setProtocol(resolveCustomProtocol(null, cfg.protocol));
          setApiKey(cfg.apiKey || null);
          setSavedModels(cfg.models?.length ? cfg.models : cfg.model ? [cfg.model] : []);
        }
      } catch {
        // Ignore if custom config not available yet
      }
    };
    void load();

    let unlisten: (() => void) | undefined;
    import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen('model-config-updated', () => {
          void load();
        })
      )
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  const options = mergeModelOptions(savedModels, currentDefaultModel);

  const fetchRemoteModels = useCallback(async (): Promise<string[]> => {
    if (!endpoint.trim()) {
      throw new Error('尚未配置自定义服务端点，请先在「AI 模型」设置中填写端点。');
    }
    setIsFetchingRemote(true);
    setRemoteError(null);
    try {
      const fetched = await invoke<string[]>('api_list_custom_models', {
        protocol,
        endpoint: endpoint.trim(),
        apiKey: apiKey || null,
      });
      const merged = mergeModelOptions(fetched || [], currentDefaultModel);
      setSavedModels((prev) => mergeModelOptions([...prev, ...merged], currentDefaultModel));
      if (!merged.length) {
        setRemoteError('服务端未返回可用模型。');
      }
      return merged;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setRemoteError(msg);
      throw err;
    } finally {
      setIsFetchingRemote(false);
    }
  }, [apiKey, currentDefaultModel, endpoint, protocol]);

  return {
    models: options,
    fetchRemoteModels,
    isFetchingRemote,
    remoteError,
  };
}
