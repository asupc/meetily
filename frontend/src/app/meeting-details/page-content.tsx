"use client";
import { useState, useEffect, useRef, useCallback } from 'react';
import { FileText, Sparkles, Cpu } from 'lucide-react';
import { motion } from 'framer-motion';
import { MeetingSummary, SummaryProcessResponse, TranscriptSegmentData } from '@/types';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { AudioPlayer, type AudioPlayerHandle } from '@/components/AudioPlayer';
import { TranscriptPanel } from '@/components/MeetingDetails/TranscriptPanel';
import { SummaryPanel } from '@/components/MeetingDetails/SummaryPanel';
import { MeetingDetailsSplitView, type MeetingDetailsTab } from '@/components/MeetingDetails/MeetingDetailsSplitView';
import { ModelConfig } from '@/components/ModelSettingsModal';

// Custom hooks
import { useMeetingData } from '@/hooks/meeting-details/useMeetingData';
import { useSummaryGeneration } from '@/hooks/meeting-details/useSummaryGeneration';
import { useSummaryModelOptions } from '@/hooks/meeting-details/useSummaryModelOptions';
import { useTemplates } from '@/hooks/meeting-details/useTemplates';
import { useCopyOperations } from '@/hooks/meeting-details/useCopyOperations';
import { useMeetingOperations } from '@/hooks/meeting-details/useMeetingOperations';
import { useConfig } from '@/contexts/ConfigContext';
import {
  composeSummaryContextPrompt,
  EMPTY_SUMMARY_CONTEXT,
  listMeetingSpeakers,
  readReferenceFiles,
  readSpeakerNames,
  readSummaryContext,
  type ReferenceFileText,
  type SummaryContext,
} from '@/lib/meeting-notes';
import {
  SummarySpeedMode,
  mergeModelOptions,
  readRememberedSummaryModel,
  writeRememberedSummaryModel,
} from '@/lib/summary-preferences';
import { SpeakerManagerDialog } from '@/components/MeetingDetails/SpeakerManagerDialog';
import { SummaryContextDialog } from '@/components/MeetingDetails/SummaryContextDialog';

export default function PageContent({
  meeting,
  summaryData,
  initialSummary,
  onMeetingUpdated,
  onRefetchTranscripts,
  // Pagination props for efficient transcript loading
  segments,
  hasMore,
  isLoadingMore,
  totalCount,
  loadedCount,
  onLoadMore,
}: {
  meeting: any;
  summaryData: MeetingSummary | null;
  initialSummary: SummaryProcessResponse | null;
  onMeetingUpdated?: () => Promise<void>;
  onRefetchTranscripts?: () => Promise<void>;
  // Pagination props
  segments?: any[];
  hasMore?: boolean;
  isLoadingMore?: boolean;
  totalCount?: number;
  loadedCount?: number;
  onLoadMore?: () => void;
}) {
  console.log('📄 PAGE CONTENT: Initializing with data:', {
    meetingId: meeting.id,
    summaryDataKeys: summaryData ? Object.keys(summaryData) : null,
    transcriptsCount: meeting.transcripts?.length
  });

  // State
  const isRecording = false;
  const [activeTab, setActiveTab] = useState<MeetingDetailsTab>('transcript');
  const [showTranscriptPane, setShowTranscriptPane] = useState<boolean>(true);
  const [showSummaryPane, setShowSummaryPane] = useState<boolean>(true);
  const [speakerNames, setSpeakerNames] = useState<Record<string, string>>({});
  const [speakerDialogOpen, setSpeakerDialogOpen] = useState(false);

  // Load speaker display names (speaker id → name) for transcript labels.
  const loadSpeakerNames = useCallback(async () => {
    try {
      const names = await readSpeakerNames(meeting.id);
      setSpeakerNames(names);
    } catch (error) {
      console.warn('Failed to load speaker names:', error);
    }
  }, [meeting.id]);

  useEffect(() => {
    void loadSpeakerNames();
  }, [loadSpeakerNames]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem('meetily.meetingDetails.paneVisibility.v1');
      if (!raw) return;
      const parsed = JSON.parse(raw) as { transcript?: boolean; summary?: boolean };
      const nextT = parsed.transcript !== false;
      const nextS = parsed.summary !== false;
      if (nextT || nextS) {
        setShowTranscriptPane(nextT);
        setShowSummaryPane(nextS);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  const updatePaneVisibility = useCallback((nextTranscript: boolean, nextSummary: boolean) => {
    if (!nextTranscript && !nextSummary) return;
    setShowTranscriptPane(nextTranscript);
    setShowSummaryPane(nextSummary);
    try {
      localStorage.setItem(
        'meetily.meetingDetails.paneVisibility.v1',
        JSON.stringify({ transcript: nextTranscript, summary: nextSummary }),
      );
    } catch {
      // Ignore storage errors
    }
  }, []);

  const handleToggleTranscriptPane = useCallback(() => {
    if (showTranscriptPane && !showSummaryPane) {
      updatePaneVisibility(false, true);
      return;
    }
    updatePaneVisibility(!showTranscriptPane, showSummaryPane);
  }, [showTranscriptPane, showSummaryPane, updatePaneVisibility]);

  const handleToggleSummaryPane = useCallback(() => {
    if (!showTranscriptPane && showSummaryPane) {
      updatePaneVisibility(true, false);
      return;
    }
    updatePaneVisibility(showTranscriptPane, !showSummaryPane);
  }, [showTranscriptPane, showSummaryPane, updatePaneVisibility]);

  // Ref to store the modal open function from SummaryGeneratorButtonGroup
  const openModelSettingsRef = useRef<(() => void) | null>(null);
  const autoSwitchedSummaryMeetingIdsRef = useRef(new Set<string>());
  const manuallySelectedTabMeetingIdsRef = useRef(new Set<string>());

  // Summary context (topics / participants / background / references)
  const [summaryContext, setSummaryContext] = useState<SummaryContext>(EMPTY_SUMMARY_CONTEXT);
  const [contextDialogOpen, setContextDialogOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    readSummaryContext(meeting.id)
      .then((context) => {
        if (cancelled) return;
        setSummaryContext(context);
      })
      .catch((error) => console.warn('Failed to load summary context:', error));
    return () => {
      cancelled = true;
    };
  }, [meeting.id]);

  // Sidebar context
  const { serverAddress } = useSidebar();

  // Get model config from ConfigContext
  const { modelConfig, setModelConfig, isModelConfigLoading } = useConfig();

  // Model chosen for this meeting's summary (one-off selection; defaults to global default model)
  const [selectedSummaryModel, setSelectedSummaryModel] = useState<string>(
    () => readRememberedSummaryModel(meeting.id) || modelConfig.model || ''
  );
  useEffect(() => {
    setSelectedSummaryModel(readRememberedSummaryModel(meeting.id) || modelConfig.model || '');
    // Only re-initialise when switching meetings
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meeting.id]);
  useEffect(() => {
    const remembered = readRememberedSummaryModel(meeting.id);
    if (remembered) setSelectedSummaryModel(remembered);
    else if (modelConfig.model) setSelectedSummaryModel(modelConfig.model);
  }, [modelConfig.model, meeting.id]);

  const handleSelectSummaryModel = useCallback((m: string) => {
    setSelectedSummaryModel(m);
    if (m.trim()) writeRememberedSummaryModel(meeting.id, m);
  }, [meeting.id]);

  const {
    models: summaryModelOptions,
    fetchRemoteModels: fetchSummaryModelOptions,
  } = useSummaryModelOptions(selectedSummaryModel || modelConfig.model);

  // Custom hooks
  const meetingData = useMeetingData({ meeting, summaryData, onMeetingUpdated });
  const templates = useTemplates();

  // Callback to register the modal open function
  const handleRegisterModalOpen = (openFn: () => void) => {
    console.log('📝 Registering modal open function in PageContent');
    openModelSettingsRef.current = openFn;
  };

  // Callback to trigger modal open (called from error handler)
  const handleOpenModelSettings = () => {
    console.log('🔔 Opening model settings from PageContent');
    if (openModelSettingsRef.current) {
      openModelSettingsRef.current();
    } else {
      console.warn('⚠️ Modal open function not yet registered');
    }
  };

  // Save model config to backend database and sync via event
  const handleSaveModelConfig = async (config?: ModelConfig) => {
    if (!config) return;
    try {
      await invoke('api_save_model_config', {
        provider: config.provider,
        model: config.model,
        whisperModel: config.whisperModel,
        apiKey: config.apiKey ?? null,
        ollamaEndpoint: config.ollamaEndpoint ?? null,
      });

      // Emit event so ConfigContext and other listeners stay in sync
      const { emit } = await import('@tauri-apps/api/event');
      await emit('model-config-updated', config);

      toast.success('模型设置已保存');
    } catch (error) {
      console.error('Failed to save model config:', error);
      toast.error('保存模型设置失败');
    }
  };

  const summaryGeneration = useSummaryGeneration({
    initialSummary,
    meeting,
    transcripts: meetingData.transcripts,
    modelConfig: modelConfig,
    isModelConfigLoading,
    selectedTemplate: templates.selectedTemplate,
    onMeetingUpdated,
    updateMeetingTitle: meetingData.updateMeetingTitle,
    setAiSummary: meetingData.setAiSummary,
    onOpenModelSettings: handleOpenModelSettings,
    selectedSummaryModel,
    readReferences: async (paths: string[]) => {
      const texts = await readReferenceFiles(paths);
      return texts
        .filter((file) => !file.error && file.text.trim())
        .map((file) => `### ${file.name}\n${file.text.trim()}`)
        .join('\n\n');
    },
  });

  // Generate a summary using the dialog-provided context plus speaker roster
  // and the contents of any attached reference files.
  const handleGenerateWithContext = useCallback(
    async (context: SummaryContext, modelOverride?: string, speedMode?: SummarySpeedMode) => {
      setSummaryContext(context);
      let roster: Awaited<ReturnType<typeof listMeetingSpeakers>> = [];
      try {
        roster = await listMeetingSpeakers(meeting.id);
      } catch (error) {
        console.warn('Failed to load speaker roster for summary context:', error);
      }

      let referenceTexts: ReferenceFileText[] = [];
      if (context.referenceFiles.length > 0) {
        try {
          referenceTexts = await readReferenceFiles(
            context.referenceFiles.map((file) => file.path)
          );
          const failed = referenceTexts.filter((file) => file.error);
          if (failed.length > 0) {
            toast.warning(`部分参考文件未能读取：${failed.map((file) => file.name).join('、')}`);
          }
        } catch (error) {
          console.error('Failed to read reference files:', error);
          toast.warning('读取参考文件失败，将仅使用其它上下文生成');
        }
      }

      // Reference text goes into the prompt and also to the backend so the
      // chunk pass (long local transcripts) can correct terminology too.
      const referenceContext = referenceTexts
        .filter((file) => !file.error && file.text.trim())
        .map((file) => `### ${file.name}\n${file.text.trim()}`)
        .join('\n\n');

      await summaryGeneration.handleGenerateSummary(
        composeSummaryContextPrompt(context, roster, referenceTexts),
        referenceContext,
        context.referenceFiles.map((file) => file.path),
        modelOverride,
        speedMode
      );
    },
    [meeting.id, summaryGeneration]
  );

  const copyOperations = useCopyOperations({
    meeting,
    transcripts: meetingData.transcripts,
    meetingTitle: meetingData.meetingTitle,
    aiSummary: meetingData.aiSummary,
    blockNoteSummaryRef: meetingData.blockNoteSummaryRef,
  });

  const meetingOperations = useMeetingOperations({
    meeting,
  });

  useEffect(() => {
    if (
      (meetingData.aiSummary || summaryGeneration.summaryStatus === 'completed')
      && !autoSwitchedSummaryMeetingIdsRef.current.has(meeting.id)
      && !manuallySelectedTabMeetingIdsRef.current.has(meeting.id)
    ) {
      autoSwitchedSummaryMeetingIdsRef.current.add(meeting.id);
      setActiveTab('summary');
    }
  }, [meeting.id, meetingData.aiSummary, summaryGeneration.summaryStatus]);

  const audioPlayerRef = useRef<AudioPlayerHandle>(null);

  const handleTranscriptSegmentClick = useCallback((segment: TranscriptSegmentData) => {
    audioPlayerRef.current?.seekAndPlay(segment.timestamp);
  }, []);

  const isSummaryBusy =
    summaryGeneration.summaryStatus === 'processing'
    || summaryGeneration.summaryStatus === 'summarizing'
    || summaryGeneration.summaryStatus === 'regenerating';

  const modelSlot = summaryModelOptions.length > 0 ? (
    <Select
      value={selectedSummaryModel || undefined}
      onValueChange={handleSelectSummaryModel}
      disabled={isSummaryBusy}
    >
      <SelectTrigger
        className="h-8 w-[132px] @[34rem]:w-[168px] text-xs bg-background border-border gap-1.5 px-2.5"
        title={`本次摘要使用的模型：${selectedSummaryModel}`}
      >
        <Cpu className="h-3.5 w-3.5 text-primary shrink-0" />
        <SelectValue placeholder="选择模型" />
      </SelectTrigger>
      <SelectContent align="end">
        {mergeModelOptions(summaryModelOptions, selectedSummaryModel).map((m) => (
          <SelectItem key={m} value={m} className="text-xs">
            {m}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  ) : undefined;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.2, ease: 'easeOut' }}
      className="flex flex-col h-full min-w-0 bg-background overflow-hidden"
    >
      <div className="shrink-0 px-3 pt-3">
      <AudioPlayer
        ref={audioPlayerRef}
        meetingId={meeting.id}
        rightSlot={
          <div className="hidden md:flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleToggleTranscriptPane}
              aria-pressed={showTranscriptPane}
              title={showTranscriptPane ? '隐藏转录面板' : '显示转录面板'}
              className={`hw-key inline-flex items-center gap-2 h-8 px-2.5 text-xs font-medium ${
                showTranscriptPane
                  ? '!border-primary/50 text-foreground'
                  : 'text-muted-foreground'
              }`}
            >
              <span className={`hw-led !w-1.5 !h-1.5 ${showTranscriptPane ? 'bg-primary' : 'bg-border'}`} />
              <FileText className="w-3.5 h-3.5" />
              <span>转录</span>
            </button>
            <button
              type="button"
              onClick={handleToggleSummaryPane}
              aria-pressed={showSummaryPane}
              title={showSummaryPane ? '隐藏摘要面板' : '显示摘要面板'}
              className={`hw-key inline-flex items-center gap-2 h-8 px-2.5 text-xs font-medium ${
                showSummaryPane
                  ? '!border-primary/50 text-foreground'
                  : 'text-muted-foreground'
              }`}
            >
              <span className={`hw-led !w-1.5 !h-1.5 ${showSummaryPane ? 'bg-primary' : 'bg-border'}`} />
              <Sparkles className="w-3.5 h-3.5" />
              <span>AI 摘要</span>
            </button>
          </div>
        }
      />
      </div>
      <div className="flex flex-1 min-w-0 overflow-hidden">
        <MeetingDetailsSplitView
          activeTab={activeTab}
          showTranscript={showTranscriptPane}
          showSummary={showSummaryPane}
          onTabChange={(tab) => {
            manuallySelectedTabMeetingIdsRef.current.add(meeting.id);
            setActiveTab(tab);
          }}
          transcript={
            <TranscriptPanel
              transcripts={meetingData.transcripts}
              onCopyTranscript={copyOperations.handleCopyTranscript}
              onOpenMeetingFolder={meetingOperations.handleOpenMeetingFolder}
              isRecording={isRecording}
              disableAutoScroll={true}
              usePagination={true}
              segments={segments}
              hasMore={hasMore}
              isLoadingMore={isLoadingMore}
              totalCount={totalCount}
              loadedCount={loadedCount}
              onLoadMore={onLoadMore}
              meetingId={meeting.id}
              meetingFolderPath={meeting.folder_path}
              onRefetchTranscripts={onRefetchTranscripts}
              onAutoSummaryRequested={handleGenerateWithContext}
              onSegmentClick={!isRecording ? handleTranscriptSegmentClick : undefined}
              speakerNames={speakerNames}
              onManageSpeakers={() => setSpeakerDialogOpen(true)}
            />
          }
          summary={
            <SummaryPanel
              meeting={meeting}
              meetingTitle={meetingData.meetingTitle}
              summaryRef={meetingData.blockNoteSummaryRef}
              isSaving={meetingData.isSaving}
              isSummaryDirty={meetingData.isSummaryDirty}
              onSaveAll={meetingData.saveAllChanges}
              onCopySummary={copyOperations.handleCopySummary}
              aiSummary={meetingData.aiSummary}
              summaryStatus={summaryGeneration.summaryStatus}
              summaryTiming={summaryGeneration.summaryTiming}
              summaryProgressLabel={summaryGeneration.summaryProgressLabel}
              summaryStartedAt={summaryGeneration.summaryStartedAt}
              modelSlot={modelSlot}
              transcripts={meetingData.transcripts}
              modelConfig={modelConfig}
              setModelConfig={setModelConfig}
              onSaveModelConfig={handleSaveModelConfig}
              onGenerateSummary={summaryGeneration.handleGenerateSummary}
              onRequestGenerate={() => setContextDialogOpen(true)}
              onStopGeneration={summaryGeneration.handleStopGeneration}
              onSaveSummary={meetingData.handleSaveSummary}
              onSummaryChange={meetingData.handleSummaryChange}
              onDirtyChange={meetingData.setIsSummaryDirty}
              summaryError={summaryGeneration.summaryError}
              onRegenerateSummary={summaryGeneration.handleRegenerateSummary}
              getSummaryStatusMessage={summaryGeneration.getSummaryStatusMessage}
              availableTemplates={templates.availableTemplates}
              selectedTemplate={templates.selectedTemplate}
              onTemplateSelect={templates.handleTemplateSelection}
              isModelConfigLoading={isModelConfigLoading}
              onOpenModelSettings={handleRegisterModalOpen}
            />
          }
        />
      </div>

      <SpeakerManagerDialog
        open={speakerDialogOpen}
        onOpenChange={setSpeakerDialogOpen}
        meetingId={meeting.id}
        speakerNames={speakerNames}
        onNamesChanged={setSpeakerNames}
      />

      <SummaryContextDialog
        open={contextDialogOpen}
        onOpenChange={setContextDialogOpen}
        meetingId={meeting.id}
        initialContext={summaryContext}
        isSubmitting={
          summaryGeneration.summaryStatus === 'processing'
          || summaryGeneration.summaryStatus === 'summarizing'
          || summaryGeneration.summaryStatus === 'regenerating'
        }
        onSubmit={handleGenerateWithContext}
        modelOptions={summaryModelOptions}
        selectedModel={selectedSummaryModel}
        onSelectModel={handleSelectSummaryModel}
        onFetchRemoteModels={fetchSummaryModelOptions}
      />
    </motion.div>
  );
}
