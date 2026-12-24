'use client';

import React, { useState, useEffect } from 'react';
import { ArrowLeft, Settings2, Mic, Database as DatabaseIcon, SparkleIcon, FlaskConical } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import { motion } from 'framer-motion';
import { TranscriptSettings } from '@/components/TranscriptSettings';
import { RecordingSettings } from '@/components/RecordingSettings';
import { PreferenceSettings } from '@/components/PreferenceSettings';
import { SummaryModelSettings } from '@/components/SummaryModelSettings';
import { BetaSettings } from '@/components/BetaSettings';
import { useConfig } from '@/contexts/ConfigContext';
import { DEFAULT_WHISPER_MODEL } from '@/constants/modelDefaults';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';

// Tabs configuration (constant)
const TABS = [
  { value: 'general', label: '通用', icon: Settings2 },
  { value: 'recording', label: '录音', icon: Mic },
  { value: 'Transcriptionmodels', label: '转录', icon: DatabaseIcon },
  { value: 'summaryModels', label: '摘要', icon: SparkleIcon },
  { value: 'beta', label: '测试功能', icon: FlaskConical }
] as const;

export default function SettingsPage() {
  const router = useRouter();
  const { transcriptModelConfig, setTranscriptModelConfig } = useConfig();

  const [activeTab, setActiveTab] = useState('general');

  // Allow deep-linking to a specific settings tab via ?tab=<tabValue>
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const requestedTab = new URLSearchParams(window.location.search).get('tab');
    if (requestedTab && TABS.some((tab) => tab.value === requestedTab)) {
      setActiveTab(requestedTab);
    }
  }, []);

  // Load saved transcript configuration on mount
  useEffect(() => {
    const loadTranscriptConfig = async () => {
      try {
        const config = await invoke('api_get_transcript_config') as any;
        if (config) {
          console.log('Loaded saved transcript config:', config);
          setTranscriptModelConfig({
            provider: config.provider || 'localWhisper',
            model: config.model || DEFAULT_WHISPER_MODEL,
            apiKey: config.apiKey || null
          });
        }
      } catch (error) {
        console.error('Failed to load transcript config:', error);
      }
    };
    loadTranscriptConfig();
  }, [setTranscriptModelConfig]);

  return (
    <Tabs value={activeTab} onValueChange={setActiveTab} className="h-screen bg-background flex flex-col">
      {/* Fixed Header + Integrated Segmented Navigation */}
      <div className="sticky top-0 z-20 bg-card/95 backdrop-blur-md border-b border-border">
        <div className="max-w-4xl mx-auto px-6 pt-5 pb-4">
          <div className="flex items-center justify-between gap-4 mb-4">
            <div className="flex items-center gap-3.5">
              <button
                type="button"
                onClick={() => router.back()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-card dark:bg-secondary/70 text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-accent hover:border-foreground/30 transition-colors"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>返回</span>
              </button>
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-foreground leading-tight">设置</h1>
                <p className="text-xs text-muted-foreground mt-0.5">
                  管理应用偏好、录音设备、本地转录引擎与 AI 摘要模型
                </p>
              </div>
            </div>
          </div>

          {/* Segmented Pill Tabs */}
          <TabsList className="w-full sm:w-auto inline-flex flex-wrap sm:flex-nowrap items-center gap-1 p-1 rounded-xl bg-muted dark:bg-background/80 border border-border h-auto">
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.value;
              return (
                <TabsTrigger
                  key={tab.value}
                  value={tab.value}
                  className="relative flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors bg-transparent border-0 shadow-none data-[state=active]:bg-transparent data-[state=active]:shadow-none text-muted-foreground hover:text-foreground data-[state=active]:text-blue-600 dark:data-[state=active]:text-blue-400"
                >
                  {isActive && (
                    <motion.div
                      layoutId="settings-active-pill"
                      className="absolute inset-0 rounded-lg bg-card dark:bg-secondary border border-border shadow-sm"
                      transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                    />
                  )}
                  <Icon className="w-4 h-4 relative z-10 shrink-0" />
                  <span className="relative z-10">{tab.label}</span>
                </TabsTrigger>
              );
            })}
          </TabsList>
        </div>
      </div>

      {/* Scrollable Content */}
      <div className="flex-1 overflow-y-auto custom-scrollbar">
        <div className="max-w-4xl mx-auto px-6 py-6 pb-12">
          <TabsContent value="general" className="mt-0 focus-visible:outline-none">
            <PreferenceSettings />
          </TabsContent>
          <TabsContent value="recording" className="mt-0 focus-visible:outline-none">
            <RecordingSettings onNavigateTab={setActiveTab} />
          </TabsContent>
          <TabsContent value="Transcriptionmodels" className="mt-0 focus-visible:outline-none">
            <TranscriptSettings
              transcriptModelConfig={transcriptModelConfig}
              setTranscriptModelConfig={setTranscriptModelConfig}
            />
          </TabsContent>
          <TabsContent value="summaryModels" className="mt-0 focus-visible:outline-none">
            <SummaryModelSettings />
          </TabsContent>
          <TabsContent value="beta" className="mt-0 focus-visible:outline-none">
            <BetaSettings />
          </TabsContent>
        </div>
      </div>
    </Tabs>
  );
}
