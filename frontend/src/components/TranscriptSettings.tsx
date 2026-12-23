import { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { Label } from './ui/label';
import { Eye, EyeOff, Lock, Unlock, Cpu, CheckCircle2, Sparkles, Loader2, RefreshCw } from 'lucide-react';
import { ModelManager } from './WhisperModelManager';
import { TerminologySelector } from './TerminologySelector';
import {
    DEFAULT_TERMINOLOGY_PREFERENCES,
    TerminologyPreferences,
    loadTerminologyPreferences,
    saveTerminologyPreferences,
} from '@/lib/terminology-preferences';
import {
    DEFAULT_QWEN_ASR_ENDPOINT,
    QwenAsrHealth,
    loadQwenAsrPreferences,
    saveQwenAsrPreferences,
} from '@/lib/qwen-asr-preferences';

export interface TranscriptModelProps {
    provider: 'localWhisper' | 'parakeet' | 'deepgram' | 'elevenLabs' | 'groq' | 'openai';
    model: string;
    apiKey?: string | null;
}

export interface TranscriptSettingsProps {
    transcriptModelConfig: TranscriptModelProps;
    setTranscriptModelConfig: (config: TranscriptModelProps) => void;
    onModelSelect?: () => void;
}

const PROVIDER_DISPLAY_NAMES: Record<TranscriptModelProps['provider'], string> = {
    parakeet: 'Parakeet',
    localWhisper: '本地 Whisper',
    deepgram: 'Deepgram',
    elevenLabs: 'ElevenLabs',
    groq: 'Groq',
    openai: 'OpenAI',
};

export function TranscriptSettings({ transcriptModelConfig, setTranscriptModelConfig, onModelSelect }: TranscriptSettingsProps) {
    const [apiKey, setApiKey] = useState<string | null>(transcriptModelConfig.apiKey || null);
    const [showApiKey, setShowApiKey] = useState<boolean>(false);
    const [isApiKeyLocked, setIsApiKeyLocked] = useState<boolean>(true);
    const [isLockButtonVibrating, setIsLockButtonVibrating] = useState<boolean>(false);
    type UiProvider = TranscriptModelProps['provider'] | 'qwen_asr';
    const [uiProvider, setUiProvider] = useState<UiProvider>(() => {
        const qwenPrefs = loadQwenAsrPreferences();
        if (qwenPrefs.preferredEngine === 'qwen_asr') {
            return 'qwen_asr';
        }
        return transcriptModelConfig.provider === 'parakeet' ? 'localWhisper' : transcriptModelConfig.provider;
    });
    const [qwenAsrEndpoint, setQwenAsrEndpoint] = useState<string>(() => loadQwenAsrPreferences().endpoint);
    const [qwenAsrHealth, setQwenAsrHealth] = useState<QwenAsrHealth | null>(null);
    const [qwenAsrError, setQwenAsrError] = useState<string | null>(null);
    const [checkingQwenAsr, setCheckingQwenAsr] = useState<boolean>(false);
    const [termPrefs, setTermPrefs] = useState<TerminologyPreferences>(DEFAULT_TERMINOLOGY_PREFERENCES);
    const [termSavedHint, setTermSavedHint] = useState<boolean>(false);
    const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        loadTerminologyPreferences().then(setTermPrefs);
        return () => {
            if (saveTimerRef.current) {
                clearTimeout(saveTimerRef.current);
            }
        };
    }, []);

    const handleTerminologyChange = (next: TerminologyPreferences) => {
        setTermPrefs(next);
        setTermSavedHint(false);
        if (saveTimerRef.current) {
            clearTimeout(saveTimerRef.current);
        }
        saveTimerRef.current = setTimeout(async () => {
            await saveTerminologyPreferences(next);
            setTermSavedHint(true);
            setTimeout(() => setTermSavedHint(false), 2000);
        }, 350);
    };

    const checkQwenAsrHealth = async (endpointOverride?: string) => {
        const target = (endpointOverride ?? qwenAsrEndpoint).trim() || DEFAULT_QWEN_ASR_ENDPOINT;
        setCheckingQwenAsr(true);
        setQwenAsrError(null);
        try {
            const health = await invoke<QwenAsrHealth>('check_qwen_asr_health_command', {
                endpoint: target,
            });
            setQwenAsrHealth(health);
            if (!health.ready && !health.loading) {
                setQwenAsrError(health.error || '服务未就绪');
            }
        } catch (err: unknown) {
            setQwenAsrHealth(null);
            setQwenAsrError(typeof err === 'string' ? err : err instanceof Error ? err.message : String(err));
        } finally {
            setCheckingQwenAsr(false);
        }
    };

    // Sync uiProvider when backend config changes (unless user explicitly selected Qwen3-ASR)
    useEffect(() => {
        const qwenPrefs = loadQwenAsrPreferences();
        if (qwenPrefs.preferredEngine === 'qwen_asr') {
            setUiProvider('qwen_asr');
            return;
        }
        setUiProvider(transcriptModelConfig.provider === 'parakeet' ? 'localWhisper' : transcriptModelConfig.provider);
    }, [transcriptModelConfig.provider]);

    useEffect(() => {
        if (uiProvider === 'qwen_asr') {
            void checkQwenAsrHealth();
        }
    }, [uiProvider]);

    useEffect(() => {
        if (transcriptModelConfig.provider === 'localWhisper' || transcriptModelConfig.provider === 'parakeet') {
            setApiKey(null);
        }
    }, [transcriptModelConfig.provider]);

    const fetchApiKey = async (provider: string) => {
        try {
            const data = await invoke('api_get_transcript_api_key', { provider }) as string;
            setApiKey(data || '');
        } catch (err) {
            console.error('Error fetching API key:', err);
            setApiKey(null);
        }
    };

    const modelOptions = {
        localWhisper: [], // Model selection handled by ModelManager component
        parakeet: [], // 仅保留配置类型兼容，不在界面提供
        deepgram: ['nova-2-phonecall'],
        elevenLabs: ['eleven_multilingual_v2'],
        groq: ['llama-3.3-70b-versatile'],
        openai: ['gpt-4o'],
    };

    const requiresApiKey =
        transcriptModelConfig.provider === 'deepgram' ||
        transcriptModelConfig.provider === 'elevenLabs' ||
        transcriptModelConfig.provider === 'openai' ||
        transcriptModelConfig.provider === 'groq';

    const handleInputClick = () => {
        if (isApiKeyLocked) {
            setIsLockButtonVibrating(true);
            setTimeout(() => setIsLockButtonVibrating(false), 500);
        }
    };

    const handleWhisperModelSelect = (modelName: string) => {
        // Always update config when model is selected, regardless of current provider
        // This ensures the model is set when user switches back
        setTranscriptModelConfig({
            ...transcriptModelConfig,
            provider: 'localWhisper', // Ensure provider is set correctly
            model: modelName
        });
        if (onModelSelect) {
            onModelSelect();
        }
    };

    return (
        <div className="space-y-6">
            {/* Engine Selector Card */}
            <div className="bg-card rounded-xl border border-border p-6 shadow-sm">
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-5">
                    <div className="flex items-start gap-3">
                        <div className="w-9 h-9 rounded-lg bg-blue-500/15 border border-blue-500/25 flex items-center justify-center text-blue-600 dark:text-blue-400 shrink-0 mt-0.5">
                            <Cpu className="w-4 h-4" />
                        </div>
                        <div>
                            <h3 className="text-base font-semibold text-foreground">转录引擎</h3>
                            <p className="text-sm text-muted-foreground mt-0.5">
                                选择本地离线语音转文字引擎，所有音频均在本机处理。
                            </p>
                        </div>
                    </div>

                    {uiProvider === 'qwen_asr' ? (
                        <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-500/10 border border-blue-500/25 text-xs font-medium text-blue-700 dark:text-blue-300 shrink-0">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            <span>
                                当前生效：本地 Qwen3-ASR · {qwenAsrHealth?.model ? qwenAsrHealth.model.split('/').pop() : '1.7B'}
                            </span>
                        </div>
                    ) : (
                        transcriptModelConfig.provider === 'localWhisper' && transcriptModelConfig.model && (
                            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-500/10 border border-blue-500/25 text-xs font-medium text-blue-700 dark:text-blue-300 shrink-0">
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                <span>
                                    当前生效：{PROVIDER_DISPLAY_NAMES[transcriptModelConfig.provider]} · {transcriptModelConfig.model}
                                </span>
                            </div>
                        )
                    )}
                </div>

                <div className="space-y-4">
                    <div>
                        <Label className="block text-sm font-medium text-foreground mb-2">
                            选择服务商
                        </Label>
                        <div className="flex flex-col sm:flex-row gap-3 max-w-xl">
                            <Select
                                value={uiProvider}
                                onValueChange={(value) => {
                                    const provider = value as UiProvider;
                                    setUiProvider(provider);
                                    if (provider === 'qwen_asr') {
                                        saveQwenAsrPreferences({
                                            endpoint: qwenAsrEndpoint,
                                            preferredEngine: 'qwen_asr',
                                        });
                                        return;
                                    }
                                    saveQwenAsrPreferences({
                                        endpoint: qwenAsrEndpoint,
                                        preferredEngine: 'whisper',
                                    });
                                    if (provider !== 'localWhisper' && provider !== 'parakeet') {
                                        fetchApiKey(provider);
                                    }
                                }}
                            >
                                <SelectTrigger className="flex-1">
                                    <SelectValue placeholder="选择服务商" />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="localWhisper">🏠 本地 Whisper（高精度，支持中文）</SelectItem>
                                    <SelectItem value="qwen_asr">🧠 本地 Qwen3-ASR 1.7B（上下文与术语感知）</SelectItem>
                                    {/* <SelectItem value="deepgram">☁️ Deepgram（备用）</SelectItem>
                                    <SelectItem value="elevenLabs">☁️ ElevenLabs</SelectItem>
                                    <SelectItem value="groq">☁️ Groq</SelectItem>
                                    <SelectItem value="openai">☁️ OpenAI</SelectItem> */}
                                </SelectContent>
                            </Select>

                            {uiProvider !== 'localWhisper' && uiProvider !== 'parakeet' && uiProvider !== 'qwen_asr' && (
                                <Select
                                    value={transcriptModelConfig.model}
                                    onValueChange={(value) => {
                                        const model = value as TranscriptModelProps['model'];
                                        setTranscriptModelConfig({ ...transcriptModelConfig, provider: uiProvider, model });
                                    }}
                                >
                                    <SelectTrigger className="sm:w-56">
                                        <SelectValue placeholder="选择模型" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {modelOptions[uiProvider].map((model) => (
                                            <SelectItem key={model} value={model}>{model}</SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            )}
                        </div>
                    </div>

                    {uiProvider === 'qwen_asr' && (
                        <div className="max-w-xl pt-3 border-t border-border space-y-3">
                            <div>
                                <Label className="block text-sm font-medium text-foreground mb-1.5">
                                    本地 Qwen3-ASR 服务地址
                                </Label>
                                <div className="flex items-center gap-2">
                                    <Input
                                        type="text"
                                        value={qwenAsrEndpoint}
                                        onChange={(e) => {
                                            const nextEndpoint = e.target.value;
                                            setQwenAsrEndpoint(nextEndpoint);
                                            saveQwenAsrPreferences({
                                                endpoint: nextEndpoint,
                                                preferredEngine: 'qwen_asr',
                                            });
                                        }}
                                        placeholder={DEFAULT_QWEN_ASR_ENDPOINT}
                                        className="flex-1"
                                    />
                                    <Button
                                        type="button"
                                        variant="outline"
                                        onClick={() => checkQwenAsrHealth()}
                                        disabled={checkingQwenAsr}
                                        className="shrink-0"
                                    >
                                        {checkingQwenAsr ? (
                                            <Loader2 className="w-4 h-4 animate-spin mr-1.5" />
                                        ) : (
                                            <RefreshCw className="w-4 h-4 mr-1.5" />
                                        )}
                                        检测服务
                                    </Button>
                                </div>
                            </div>

                            {qwenAsrHealth?.ready ? (
                                <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
                                    已连接就绪 · 模型：{qwenAsrHealth.model}（设备：{qwenAsrHealth.device}）
                                </div>
                            ) : qwenAsrHealth?.loading ? (
                                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
                                    模型正在加载到显存中（{qwenAsrHealth.model}），请稍候再点“检测服务”。
                                </div>
                            ) : qwenAsrError ? (
                                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300 break-words">
                                    未连接到本地服务：{qwenAsrError}
                                </div>
                            ) : null}

                            <p className="text-xs text-muted-foreground leading-relaxed">
                                请先运行项目目录中的 <code className="px-1 py-0.5 rounded bg-muted text-foreground">services\qwen_asr_server\start_windows.bat</code> 启动本地推理服务。转录时会自动将下方配置的行业词表、会议主题背景与前文上下文直接注入声学解码，提升短读与异读术语准确率。
                            </p>
                        </div>
                    )}

                    {requiresApiKey && uiProvider !== 'qwen_asr' && (
                        <div className="max-w-xl pt-3 border-t border-border">
                            <Label className="block text-sm font-medium text-foreground mb-2">
                                API 密钥
                            </Label>
                            <div className="relative">
                                <Input
                                    type={showApiKey ? "text" : "password"}
                                    className={`pr-24 ${isApiKeyLocked ? 'opacity-70 cursor-not-allowed' : ''}`}
                                    value={apiKey || ''}
                                    onChange={(e) => setApiKey(e.target.value)}
                                    disabled={isApiKeyLocked}
                                    onClick={handleInputClick}
                                    placeholder="输入你的 API 密钥"
                                />
                                {isApiKeyLocked && (
                                    <div
                                        onClick={handleInputClick}
                                        className="absolute inset-0 flex items-center justify-center bg-muted/40 rounded-lg cursor-not-allowed"
                                    />
                                )}
                                <div className="absolute inset-y-0 right-0 pr-1 flex items-center">
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        onClick={() => setIsApiKeyLocked(!isApiKeyLocked)}
                                        className={`transition-colors duration-200 ${isLockButtonVibrating ? 'animate-vibrate text-red-500' : ''}`}
                                        title={isApiKeyLocked ? "解锁后可编辑" : "锁定以防止误改"}
                                    >
                                        {isApiKeyLocked ? <Lock className="h-4 w-4" /> : <Unlock className="h-4 w-4" />}
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        onClick={() => setShowApiKey(!showApiKey)}
                                    >
                                        {showApiKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                                    </Button>
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Industry Terminology & LLM Proofreading Card */}
            <div className="bg-card rounded-xl border border-border p-6 shadow-sm">
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-5">
                    <div className="flex items-start gap-3">
                        <div className="w-9 h-9 rounded-lg bg-purple-500/15 border border-purple-500/25 flex items-center justify-center text-purple-600 dark:text-purple-400 shrink-0 mt-0.5">
                            <Sparkles className="w-4 h-4" />
                        </div>
                        <div>
                            <h3 className="text-base font-semibold text-foreground">行业术语与转录校对</h3>
                            <p className="text-sm text-muted-foreground mt-0.5">
                                预先配置所属行业与常用术语，手动转录后自动纠正行业缩写与同音错别字，也可在会议页随时单独重新校对。
                            </p>
                        </div>
                    </div>

                    {termSavedHint && (
                        <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-500/10 border border-emerald-500/25 text-xs font-medium text-emerald-700 dark:text-emerald-300 shrink-0">
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            <span>已自动保存</span>
                        </div>
                    )}
                </div>

                <TerminologySelector
                    value={termPrefs}
                    onChange={handleTerminologyChange}
                    showAutoToggle={true}
                    compact={false}
                />
            </div>

            {uiProvider === 'localWhisper' && (
                <ModelManager
                    selectedModel={transcriptModelConfig.provider === 'localWhisper' ? transcriptModelConfig.model : undefined}
                    onModelSelect={handleWhisperModelSelect}
                    autoSave={true}
                />
            )}

        </div>
    );
}
