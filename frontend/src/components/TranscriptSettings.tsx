import { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { Label } from './ui/label';
import { Eye, EyeOff, Lock, Unlock, Cpu, CheckCircle2, Sparkles, Globe } from 'lucide-react';
import { ModelManager } from './WhisperModelManager';
import { TerminologySelector } from './TerminologySelector';
import { QwenAsrManagerPanel } from './QwenAsrManagerPanel';
import { useOptionalConfig } from '@/contexts/ConfigContext';
import { LANGUAGES } from '@/constants/languages';
import { toast } from 'sonner';
import {
    DEFAULT_TERMINOLOGY_PREFERENCES,
    TERMINOLOGY_PREFS_UPDATED_EVENT,
    TerminologyPreferences,
    loadTerminologyPreferences,
    saveTerminologyPreferences,
} from '@/lib/terminology-preferences';
import {
    QwenAsrManagerStatus,
    loadQwenAsrPreferences,
    saveQwenAsrPreferences,
    syncQwenAsrPreferencesToStore,
} from '@/lib/qwen-asr-preferences';

export interface TranscriptModelProps {
    provider: 'localWhisper' | 'qwen_asr' | 'parakeet' | 'deepgram' | 'elevenLabs' | 'groq' | 'openai';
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
    qwen_asr: '本地 Qwen3-ASR',
    deepgram: 'Deepgram',
    elevenLabs: 'ElevenLabs',
    groq: 'Groq',
    openai: 'OpenAI',
};

export function TranscriptSettings({ transcriptModelConfig, setTranscriptModelConfig, onModelSelect }: TranscriptSettingsProps) {
    const configContext = useOptionalConfig();
    const [fallbackLanguage, setFallbackLanguage] = useState<string>(() => {
        if (typeof window !== 'undefined') {
            return localStorage.getItem('primaryLanguage') || 'zh';
        }
        return 'zh';
    });
    const selectedLanguage = configContext?.selectedLanguage ?? fallbackLanguage;
    const setSelectedLanguage = (lang: string) => {
        if (configContext) {
            configContext.setSelectedLanguage(lang);
            return;
        }
        setFallbackLanguage(lang);
        if (typeof window !== 'undefined') {
            localStorage.setItem('primaryLanguage', lang);
        }
        void invoke('set_language_preference', { language: lang }).catch(() => {});
    };
    const [apiKey, setApiKey] = useState<string | null>(transcriptModelConfig.apiKey || null);
    const [showApiKey, setShowApiKey] = useState<boolean>(false);
    const [isApiKeyLocked, setIsApiKeyLocked] = useState<boolean>(true);
    const [isLockButtonVibrating, setIsLockButtonVibrating] = useState<boolean>(false);
    type UiProvider = TranscriptModelProps['provider'];
    const [uiProvider, setUiProvider] = useState<UiProvider>(() => {
        if (transcriptModelConfig.provider === 'qwen_asr') {
            return 'qwen_asr';
        }
        const qwenPrefs = loadQwenAsrPreferences();
        if (qwenPrefs.preferredEngine === 'qwen_asr') {
            return 'qwen_asr';
        }
        return transcriptModelConfig.provider === 'parakeet' ? 'localWhisper' : transcriptModelConfig.provider;
    });
    const [qwenManagerStatus, setQwenManagerStatus] = useState<QwenAsrManagerStatus | null>(null);
    const [termPrefs, setTermPrefs] = useState<TerminologyPreferences>(DEFAULT_TERMINOLOGY_PREFERENCES);
    const [termSavedHint, setTermSavedHint] = useState<boolean>(false);
    const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        loadTerminologyPreferences().then((loaded) => {
            setTermPrefs((prev) =>
                prev.autoProofreadAfterTranscription === loaded.autoProofreadAfterTranscription &&
                prev.customTerms === loaded.customTerms &&
                prev.selectedIndustries.length === loaded.selectedIndustries.length &&
                prev.selectedIndustries.every((id, idx) => id === loaded.selectedIndustries[idx])
                    ? prev
                    : loaded
            );
        });
        const onTerminologyUpdated = (event: Event) => {
            const custom = event as CustomEvent<TerminologyPreferences>;
            if (custom.detail) {
                setTermPrefs(custom.detail);
            }
        };
        if (typeof window !== 'undefined') {
            window.addEventListener(TERMINOLOGY_PREFS_UPDATED_EVENT, onTerminologyUpdated);
        }
        return () => {
            if (typeof window !== 'undefined') {
                window.removeEventListener(TERMINOLOGY_PREFS_UPDATED_EVENT, onTerminologyUpdated);
            }
            if (saveTimerRef.current) {
                clearTimeout(saveTimerRef.current);
            }
        };
    }, []);

    // Keep backend SQLite transcript config aligned if user previously selected Qwen3-ASR in localStorage.
    useEffect(() => {
        const qwenPrefs = loadQwenAsrPreferences();
        if (qwenPrefs.preferredEngine === 'qwen_asr' && transcriptModelConfig.provider !== 'qwen_asr') {
            void syncQwenAsrPreferencesToStore(qwenPrefs);
            void invoke('api_save_transcript_config', {
                provider: 'qwen_asr',
                model: qwenPrefs.modelId,
                apiKey: null,
            })
                .then(() => {
                    setTranscriptModelConfig({
                        provider: 'qwen_asr',
                        model: qwenPrefs.modelId,
                        apiKey: null,
                    });
                })
                .catch((err) => console.warn('Failed to migrate qwen_asr transcript config to DB:', err));
        }
    }, [transcriptModelConfig.provider, setTranscriptModelConfig]);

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

    // Sync uiProvider when backend config changes (unless user explicitly selected Qwen3-ASR)
    useEffect(() => {
        if (transcriptModelConfig.provider === 'qwen_asr') {
            setUiProvider('qwen_asr');
            return;
        }
        const qwenPrefs = loadQwenAsrPreferences();
        if (qwenPrefs.preferredEngine === 'qwen_asr') {
            setUiProvider('qwen_asr');
            return;
        }
        setUiProvider(transcriptModelConfig.provider === 'parakeet' ? 'localWhisper' : transcriptModelConfig.provider);
    }, [transcriptModelConfig.provider]);

    useEffect(() => {
        if (
            transcriptModelConfig.provider === 'localWhisper' ||
            transcriptModelConfig.provider === 'parakeet' ||
            transcriptModelConfig.provider === 'qwen_asr'
        ) {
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
        qwen_asr: [], // Model selection handled by QwenAsrManagerPanel component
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

    const activeQwenModelShort = (
        qwenManagerStatus?.health?.model ||
        qwenManagerStatus?.model_id ||
        loadQwenAsrPreferences().modelId
    ).split('/').pop() || 'Qwen3-ASR-1.7B';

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
                                当前生效：本地 {activeQwenModelShort}
                                {qwenManagerStatus?.health?.ready ? '（服务已就绪）' : ''}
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
                                        const qwenPrefs = loadQwenAsrPreferences();
                                        saveQwenAsrPreferences({
                                            preferredEngine: 'qwen_asr',
                                        });
                                        setTranscriptModelConfig({
                                            provider: 'qwen_asr',
                                            model: qwenPrefs.modelId,
                                            apiKey: null,
                                        });
                                        void invoke('api_save_transcript_config', {
                                            provider: 'qwen_asr',
                                            model: qwenPrefs.modelId,
                                            apiKey: null,
                                        }).catch((err) => console.error('Failed to save qwen_asr transcript config:', err));
                                        return;
                                    }
                                    saveQwenAsrPreferences({
                                        preferredEngine: 'whisper',
                                    });
                                    if (provider === 'localWhisper') {
                                        const whisperModel =
                                            transcriptModelConfig.provider === 'localWhisper' && transcriptModelConfig.model
                                                ? transcriptModelConfig.model
                                                : 'large-v3-turbo';
                                        setTranscriptModelConfig({
                                            provider: 'localWhisper',
                                            model: whisperModel,
                                            apiKey: null,
                                        });
                                        void invoke('api_save_transcript_config', {
                                            provider: 'localWhisper',
                                            model: whisperModel,
                                            apiKey: null,
                                        }).catch((err) => console.error('Failed to save whisper transcript config:', err));
                                    } else if (provider !== 'parakeet') {
                                        fetchApiKey(provider);
                                    }
                                }}
                            >
                                <SelectTrigger className="flex-1">
                                    <SelectValue placeholder="选择服务商" />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="localWhisper">🏠 本地 Whisper（高精度，支持中文）</SelectItem>
                                    <SelectItem value="qwen_asr">🧠 本地 Qwen3-ASR（内置服务 · 上下文与术语感知）</SelectItem>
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
                        <QwenAsrManagerPanel onStatusChange={setQwenManagerStatus} />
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

            {/* Default Transcription Language Card */}
            <div className="bg-card rounded-xl border border-border p-6 shadow-sm">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-start gap-3">
                        <div className="w-9 h-9 rounded-lg bg-blue-500/15 border border-blue-500/25 flex items-center justify-center text-blue-600 dark:text-blue-400 shrink-0 mt-0.5">
                            <Globe className="w-4 h-4" />
                        </div>
                        <div>
                            <h3 className="text-base font-semibold text-foreground">默认转录语言</h3>
                            <p className="text-sm text-muted-foreground mt-0.5">
                                指定录音实时转录、录音后自动转录及手动转录的默认语音语言（支持中英混合自动识别）。
                            </p>
                        </div>
                    </div>

                    <div className="sm:w-56 shrink-0">
                        <Select
                            value={selectedLanguage || 'auto'}
                            onValueChange={(lang) => {
                                setSelectedLanguage(lang);
                                const label = LANGUAGES.find((item) => item.code === lang)?.name || lang;
                                toast.success('转录语言已更新', { description: `默认语言：${label}` });
                            }}
                        >
                            <SelectTrigger className="w-full">
                                <SelectValue placeholder="选择语言" />
                            </SelectTrigger>
                            <SelectContent className="max-h-64">
                                {LANGUAGES.filter((lang) =>
                                    uiProvider === 'qwen_asr' ? lang.code !== 'auto-translate' : true
                                ).map((lang) => (
                                    <SelectItem key={lang.code} value={lang.code}>
                                        {lang.name}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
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
                            <h3 className="text-base font-semibold text-foreground">行业术语与转录校准</h3>
                            <p className="text-sm text-muted-foreground mt-0.5">
                                所选行业与自定义术语会直接注入 Qwen3-ASR 上下文以提升专有名词识别率；开启自动校准后，还会在转录完成时调用摘要 LLM 做二次精准纠错。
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
