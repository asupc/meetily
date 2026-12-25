import { ModelConfig, ModelSettingsModal } from "@/components/ModelSettingsModal";
import { invoke } from "@tauri-apps/api/core";
import { PreferenceSettings } from "@/components/PreferenceSettings";
import { DeviceSelection } from "@/components/DeviceSelection";
import { cachedDeviceLabel } from "@/lib/audioDevices";
import { LanguageSelection } from "@/components/LanguageSelection";
import { TranscriptSettings } from "@/components/TranscriptSettings";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ResizableModalCard } from "@/components/ui/resizable-dialog";
import { toast } from "sonner";
import { useConfig } from "@/contexts/ConfigContext";
import { useRecordingState } from "@/contexts/RecordingStateContext";

type modalType = "modelSettings" | "deviceSettings" | "languageSettings" | "modelSelector" | "errorAlert" | "chunkDropWarning";

/**
 * SettingsModals Component
 *
 * All settings modals consolidated into a single component.
 * Uses ConfigContext and RecordingStateContext internally - no prop drilling needed!
 */

interface SettingsModalsProps {
  modals: {
    modelSettings: boolean;
    deviceSettings: boolean;
    languageSettings: boolean;
    modelSelector: boolean;
    errorAlert: boolean;
    chunkDropWarning: boolean;
  };
  messages: {
    errorAlert: string;
    chunkDropWarning: string;
    modelSelector: string;
  };
  onClose: (name: modalType) => void;
}

export function SettingsModals({
  modals,
  messages,
  onClose,
}: SettingsModalsProps) {
  // Contexts
  const {
    modelConfig,
    setModelConfig,
    selectedDevices,
    setSelectedDevices,
    selectedLanguage,
    setSelectedLanguage,
    transcriptModelConfig,
    setTranscriptModelConfig,
    showConfidenceIndicator,
    toggleConfidenceIndicator,
  } = useConfig();

  const handleSaveModelConfig = async (config: ModelConfig) => {
    try {
      await invoke("api_save_model_config", {
        provider: config.provider,
        model: config.model,
        whisperModel: config.whisperModel,
        apiKey: config.apiKey ?? null,
        ollamaEndpoint: config.ollamaEndpoint ?? null,
      });
      setModelConfig(config);
      const { emit } = await import("@tauri-apps/api/event");
      await emit("model-config-updated", config);
      toast.success("摘要模型配置已保存");
    } catch (err) {
      console.error("Failed to save summary model config:", err);
      toast.error("保存摘要模型配置失败");
    }
  };

  const { isRecording } = useRecordingState();

  return <>
    {/* Legacy Settings Modal */}
    {modals.modelSettings && (
      <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
        <ResizableModalCard
          storageKey="settings-preferences"
          minWidth={480}
          minHeight={360}
          className="bg-background rounded-lg shadow-xl max-w-4xl w-full max-h-[90vh] overflow-hidden flex flex-col"
        >
          {/* Header */}
          <div className="flex shrink-0 justify-between items-center p-6 border-b">
            <h3 className="text-xl font-semibold text-foreground">偏好设置</h3>
            <button
              onClick={() => onClose("modelSettings")
              }
              className="text-muted-foreground hover:text-foreground"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          {/* Content - Scrollable */}
          <div className="flex-1 min-h-0 overflow-y-auto p-6 space-y-8">
            {/* General Preferences Section */}
            <PreferenceSettings />

            {/* Divider */}
            <div className="border-t pt-8">
              <h4 className="text-lg font-semibold text-foreground mb-4">摘要模型配置</h4>
              <ModelSettingsModal
                modelConfig={modelConfig}
                setModelConfig={setModelConfig}
                onSave={handleSaveModelConfig}
                skipInitialFetch={true}
              />
            </div>
          </div>

          {/* Footer */}
          <div className="border-t p-6 flex shrink-0 justify-end">
            <button
              onClick={() => onClose('modelSettings')}
              className="px-4 py-2 text-sm font-medium text-primary-foreground bg-primary rounded-md hover:bg-primary focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-primary"
            >
              完成
            </button>
          </div>
        </ResizableModalCard>
      </div>
    )}

    {/* Device Settings Modal */}
    {modals.deviceSettings && (
      <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
        <ResizableModalCard
          storageKey="settings-device"
          minWidth={340}
          minHeight={260}
          className="flex flex-col overflow-hidden bg-background rounded-lg p-6 max-w-md w-full mx-4 shadow-xl max-h-[85vh]"
        >
          <div className="flex shrink-0 justify-between items-center mb-4">
            <h3 className="text-lg font-semibold text-foreground">音频设备设置</h3>
            <button
              onClick={() => onClose('deviceSettings')}
              className="text-muted-foreground hover:text-foreground"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto">
            <DeviceSelection
              selectedDevices={selectedDevices}
              onDeviceChange={setSelectedDevices}
              disabled={isRecording}
            />
          </div>

          <div className="mt-6 flex shrink-0 justify-end">
            <button
              onClick={() => {
                const micDevice = selectedDevices.micDevice ? cachedDeviceLabel(selectedDevices.micDevice) : '默认';
                const systemDevice = selectedDevices.systemDevice ? cachedDeviceLabel(selectedDevices.systemDevice) : '默认';
                toast.success("已选择设备", {
                  description: `麦克风：${micDevice}，系统音频：${systemDevice}`
                });
                onClose('deviceSettings');
              }}
              className="px-4 py-2 text-sm font-medium text-primary-foreground bg-primary rounded-md hover:bg-primary focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-primary"
            >
              完成
            </button>
          </div>
        </ResizableModalCard>
      </div>
    )}

    {/* Language Settings Modal */}
    {modals.languageSettings && (
      <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
        <ResizableModalCard
          storageKey="settings-language"
          minWidth={340}
          minHeight={260}
          className="flex flex-col overflow-hidden bg-background rounded-lg p-6 max-w-md w-full mx-4 shadow-xl max-h-[85vh]"
        >
          <div className="flex shrink-0 justify-between items-center mb-4">
            <h3 className="text-lg font-semibold text-foreground">语言设置</h3>
            <button
              onClick={() => onClose('languageSettings')}
              className="text-muted-foreground hover:text-foreground"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto">
            <LanguageSelection
              selectedLanguage={selectedLanguage}
              onLanguageChange={setSelectedLanguage}
              disabled={isRecording}
              provider={transcriptModelConfig.provider}
            />
          </div>

          <div className="mt-6 flex shrink-0 justify-end">
            <button
              onClick={() => onClose('languageSettings')}
              className="px-4 py-2 text-sm font-medium text-primary-foreground bg-primary rounded-md hover:bg-primary focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-primary"
            >
              完成
            </button>
          </div>
        </ResizableModalCard>
      </div>
    )}

    {/* Model Selection Modal */}
    {modals.modelSelector && (
      <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
        <ResizableModalCard
          storageKey="settings-model-selector"
          minWidth={520}
          minHeight={400}
          className="bg-background rounded-lg max-w-4xl w-full mx-4 shadow-xl max-h-[90vh] flex flex-col overflow-hidden"
        >
          {/* Fixed Header */}
          <div className="flex shrink-0 justify-between items-center p-6 pb-4 border-b border-border">
            <h3 className="text-lg font-semibold text-foreground">
              {messages.modelSelector ? '需要设置语音识别' : '转录模型设置'}
            </h3>
            <button
              onClick={() => onClose('modelSelector')}
              className="text-muted-foreground hover:text-foreground"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          {/* Scrollable Content */}
          <div className="flex-1 min-h-0 overflow-y-auto p-6 pt-4">
            <TranscriptSettings
              transcriptModelConfig={transcriptModelConfig}
              setTranscriptModelConfig={setTranscriptModelConfig}
              onModelSelect={() => onClose('modelSelector')}
            />
          </div>

          {/* Fixed Footer */}
          <div className="p-6 pt-4 border-t border-border flex shrink-0 items-center justify-between">
            {/* Confidence Indicator Toggle */}
            <div className="flex items-center gap-3">
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={showConfidenceIndicator}
                  onChange={(e) => toggleConfidenceIndicator(e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-11 h-6 bg-border peer-focus:outline-none peer-focus:ring-2 peer-focus:ring-primary rounded-full peer peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-background after:border-border after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary"></div>
              </label>
              <div>
                <p className="text-sm font-medium text-foreground">显示置信度指示器</p>
                <p className="text-xs text-muted-foreground">用彩色圆点显示转录置信度</p>
              </div>
            </div>

            <button
              onClick={() => onClose('modelSelector')}
              className="px-4 py-2 text-sm font-medium text-foreground bg-muted rounded-md hover:bg-accent focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring"
            >
              {messages.modelSelector ? '取消' : '完成'}
            </button>
          </div>
        </ResizableModalCard>
      </div>
    )}

    {/* Error Alert Modal */}
    {modals.errorAlert && (
      <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
        <Alert className="max-w-md mx-4 border-red-200 bg-background shadow-xl dark:border-red-900">
          <AlertTitle className="text-red-800 dark:text-red-300">录音已停止</AlertTitle>
          <AlertDescription className="text-red-700 dark:text-red-300">
            {messages.errorAlert}
            <button
              onClick={() => onClose('errorAlert')}
              className="ml-2 text-red-600 dark:text-red-400 hover:text-red-800 dark:hover:text-red-300 underline"
            >
              关闭
            </button>
          </AlertDescription>
        </Alert>
      </div>
    )}

    {/* Chunk Drop Warning Modal */}
    {modals.chunkDropWarning && (
      <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
        <Alert className="max-w-lg mx-4 border-yellow-200 bg-background shadow-xl dark:border-yellow-900">
          <AlertTitle className="text-yellow-800 dark:text-yellow-300">转录性能警告</AlertTitle>
          <AlertDescription className="text-yellow-700 dark:text-yellow-300">
            {messages.chunkDropWarning}
            <button
              onClick={() => onClose('chunkDropWarning')}
              className="ml-2 text-yellow-600 dark:text-yellow-400 hover:text-yellow-800 dark:hover:text-yellow-300 underline"
            >
              关闭
            </button>
          </AlertDescription>
        </Alert>
      </div>
    )}
  </>
}
