"use client";

import { ModelConfig, ModelSettingsModal } from '@/components/ModelSettingsModal';
import { SummaryTemplateManagerDialog } from '@/components/SummaryTemplateManagerDialog';
import {
  Dialog,
  DialogContent,
  DialogTrigger,
  DialogTitle,
} from "@/components/ui/dialog"
import { VisuallyHidden } from "@/components/ui/visually-hidden"
import { Button } from '@/components/ui/button';
import { ButtonGroup } from '@/components/ui/button-group';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Sparkles,
  Settings,
  Loader2,
  FileText,
  Check,
  Square,
  Eye,
  SlidersHorizontal,
  Plus,
} from 'lucide-react';
import { useState, useEffect, ReactNode } from 'react';
import type { SummaryTemplateInfo } from '@/lib/summary-templates';

interface SummaryGeneratorButtonGroupProps {
  languageSlot?: ReactNode;
  modelConfig: ModelConfig;
  setModelConfig: (config: ModelConfig | ((prev: ModelConfig) => ModelConfig)) => void;
  onSaveModelConfig: (config?: ModelConfig) => Promise<void>;
  onGenerateSummary: () => Promise<void>;
  /** Opens the summary context dialog instead of generating immediately. */
  onRequestGenerate?: () => void;
  onStopGeneration: () => void;
  summaryStatus: 'idle' | 'processing' | 'summarizing' | 'regenerating' | 'completed' | 'error';
  availableTemplates: SummaryTemplateInfo[];
  selectedTemplate: string;
  onTemplateSelect: (templateId: string, templateName: string) => void;
  hasTranscripts?: boolean;
  hasSummary?: boolean;
  isModelConfigLoading?: boolean;
  onOpenModelSettings?: (openFn: () => void) => void;
}

export function SummaryGeneratorButtonGroup({
  modelConfig,
  setModelConfig,
  onSaveModelConfig,
  onGenerateSummary,
  onRequestGenerate,
  onStopGeneration,
  summaryStatus,
  availableTemplates,
  selectedTemplate,
  onTemplateSelect,
  hasTranscripts = true,
  hasSummary = false,
  isModelConfigLoading = false,
  onOpenModelSettings,
  languageSlot
}: SummaryGeneratorButtonGroupProps) {
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  const [templateManagerOpen, setTemplateManagerOpen] = useState(false);
  const [templateManagerInitialId, setTemplateManagerInitialId] = useState<string | null>(null);
  const [templateManagerMode, setTemplateManagerMode] = useState<'preview' | 'edit' | 'create'>('preview');

  // Expose the function to open the modal via callback registration
  useEffect(() => {
    if (onOpenModelSettings) {
      const openDialog = () => {
        console.log('📱 Opening model settings dialog via callback');
        setSettingsDialogOpen(true);
      };
      onOpenModelSettings(openDialog);
    }
  }, [onOpenModelSettings]);

  if (!hasTranscripts) {
    return null;
  }

  const isGenerating = summaryStatus === 'processing' || summaryStatus === 'summarizing' || summaryStatus === 'regenerating';
  const currentTemplateObj = availableTemplates.find((tpl) => tpl.id === selectedTemplate);

  const openTemplateManager = (
    templateId: string | null,
    mode: 'preview' | 'edit' | 'create' = 'preview'
  ) => {
    setTemplateManagerInitialId(templateId);
    setTemplateManagerMode(mode);
    setTemplateManagerOpen(true);
  };

  return (
    <>
      <ButtonGroup>
        {/* Generate Summary or Stop button */}
        {isGenerating ? (
          <Button
            variant="outline"
            size="sm"
            className="bg-gradient-to-r from-red-50 dark:from-red-950/40 to-orange-50 dark:to-orange-950/40 hover:from-red-100 dark:hover:from-red-900/50 hover:to-orange-100 dark:hover:to-orange-900/50 border-red-200 dark:border-red-900 px-3 gap-2"
            onClick={() => {
              onStopGeneration();
            }}
            title="停止生成摘要"
          >
            <Square size={18} fill="currentColor" />
            <span className="hidden @[24rem]:inline">停止</span>
          </Button>
        ) : (
          <Button
            variant="outline"
            size="sm"
            className="bg-gradient-to-r from-blue-50 dark:from-blue-950/40 to-purple-50 dark:to-purple-950/40 hover:from-blue-100 dark:hover:from-blue-900/50 hover:to-purple-100 dark:hover:to-purple-900/50 border-blue-200 dark:border-blue-900 px-3 gap-2"
            onClick={() => {
              if (onRequestGenerate) {
                onRequestGenerate();
              } else {
                void onGenerateSummary();
              }
            }}
            disabled={isModelConfigLoading}
            title={
              isModelConfigLoading
                ? '正在加载模型配置…'
                : hasSummary ? '重新生成 AI 摘要' : '生成 AI 摘要'
            }
          >
            {isModelConfigLoading ? (
              <>
                <Loader2 className="animate-spin" size={18} />
                <span className="hidden @[24rem]:inline">处理中…</span>
              </>
            ) : (
              <>
                <Sparkles size={18} />
                <span className="hidden @[24rem]:inline">{hasSummary ? '重新生成摘要' : '生成摘要'}</span>
              </>
            )}
          </Button>
        )}

        {languageSlot}

        {/* Settings button */}
        <Dialog open={settingsDialogOpen} onOpenChange={setSettingsDialogOpen}>
          <DialogTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              title="摘要设置"
            >
              <Settings />
              <span className="hidden @[40rem]:inline">AI 模型</span>
            </Button>
          </DialogTrigger>
          <DialogContent
            aria-describedby={undefined}
          >
            <VisuallyHidden>
              <DialogTitle>模型设置</DialogTitle>
            </VisuallyHidden>
            <ModelSettingsModal
              onSave={async (config) => {
                await onSaveModelConfig(config);
                setSettingsDialogOpen(false);
              }}
              modelConfig={modelConfig}
              setModelConfig={setModelConfig}
              skipInitialFetch={true}
              layout="dialog"
            />
          </DialogContent>
        </Dialog>

        {/* Template selector dropdown */}
        {availableTemplates.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                title={
                  currentTemplateObj
                    ? `摘要模板：${currentTemplateObj.name}`
                    : '选择摘要模板'
                }
              >
                <FileText />
                <span className="hidden @[40rem]:inline">模板</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              {availableTemplates.map((template) => (
                <DropdownMenuItem
                  key={template.id}
                  onClick={() => onTemplateSelect(template.id, template.name)}
                  title={template.description}
                  className="flex items-center justify-between gap-2 pr-1.5"
                >
                  <div className="min-w-0 flex items-center gap-1.5">
                    <span className="truncate">{template.name}</span>
                    {template.is_builtin === false && (
                      <span className="shrink-0 rounded bg-purple-500/15 px-1 py-0.5 text-[10px] font-medium text-purple-700 dark:text-purple-300">
                        自定义
                      </span>
                    )}
                    {template.is_builtin && template.is_customized && (
                      <span className="shrink-0 rounded bg-amber-500/15 px-1 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                        已改
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {selectedTemplate === template.id && (
                      <Check className="h-3.5 w-3.5 text-green-600 dark:text-green-400" />
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        openTemplateManager(template.id, 'preview');
                      }}
                      className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
                      title={`预览「${template.name}」的输出框架`}
                      aria-label={`预览 ${template.name} 框架`}
                    >
                      <Eye className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </DropdownMenuItem>
              ))}

              <DropdownMenuSeparator />

              <DropdownMenuItem
                onClick={() => openTemplateManager(selectedTemplate, 'preview')}
                className="flex items-center gap-2 text-blue-600 dark:text-blue-400"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>预览与管理模板框架…</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => openTemplateManager(null, 'create')}
                className="flex items-center gap-2"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>新建自定义模板…</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </ButtonGroup>

      <SummaryTemplateManagerDialog
        open={templateManagerOpen}
        onOpenChange={setTemplateManagerOpen}
        initialTemplateId={templateManagerInitialId}
        initialMode={templateManagerMode}
        selectedTemplateId={selectedTemplate}
        onSelectTemplate={(templateId, templateName) => {
          onTemplateSelect(templateId, templateName);
        }}
      />
    </>
  );
}
