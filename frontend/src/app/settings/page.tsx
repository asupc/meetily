'use client';

import React, { useState, useEffect } from 'react';
import { ArrowLeft, Settings2, Mic, Database as DatabaseIcon, SparkleIcon, FlaskConical } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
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
  { value: 'general', code: 'G-01', label: '通用', icon: Settings2 },
  { value: 'recording', code: 'R-02', label: '录音', icon: Mic },
  { value: 'Transcriptionmodels', code: 'T-03', label: '转录', icon: DatabaseIcon },
  { value: 'summaryModels', code: 'S-04', label: '摘要', icon: SparkleIcon },
  { value: 'beta', code: 'B-05', label: '测试功能', icon: FlaskConical }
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
    <Tabs value={activeTab} onValueChange={setActiveTab} className="h-full bg-background flex flex-col overflow-hidden">
      {/* 顶部机架铭牌栏 */}
      <div className="shrink-0 h-14 px-4 sm:px-5 bg-card/60 border-b border-border flex items-center gap-3">
        <button
          type="button"
          onClick={() => router.back()}
          className="hw-key h-8 px-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>返回</span>
        </button>
        <div className="h-5 w-px bg-border" />
        <div className="flex items-baseline gap-2.5 min-w-0">
          <h1 className="font-display text-lg font-bold tracking-tight text-foreground leading-none">设置</h1>
          <span className="hidden sm:inline font-mono text-[10px] tracking-[0.16em] text-muted-foreground">
            SYSTEM RACK · CONFIGURATION
          </span>
        </div>
      </div>

      {/* 主体：左侧模块开关轨 + 右侧参数面板 */}
      <div className="flex flex-1 min-h-0">
        <div className="w-44 sm:w-52 shrink-0 border-r border-border bg-sidebar/55 p-3 flex flex-col">
          <div className="px-2 pb-2.5 pt-1 hw-label">模块 · Modules</div>
          <TabsList className="flex flex-col items-stretch justify-start h-auto w-full gap-1 rounded-none border-0 bg-transparent p-0 text-muted-foreground">
            {TABS.map((tab) => {
              const Icon = tab.icon;
              return (
                <TabsTrigger
                  key={tab.value}
                  value={tab.value}
                  className="group w-full justify-start gap-2.5 h-10 px-2.5 rounded-[3px] border border-transparent font-sans text-[13px] font-medium text-muted-foreground shadow-none hover:bg-accent/70 hover:text-foreground data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:border-border data-[state=active]:shadow-[inset_3px_0_0_hsl(var(--primary))]"
                >
                  <Icon className="w-4 h-4 shrink-0 text-muted-foreground group-data-[state=active]:text-signal-ink" />
                  <span className="flex-1 text-left">{tab.label}</span>
                  <span className="font-mono text-[9px] tracking-wider text-muted-foreground/60">{tab.code}</span>
                </TabsTrigger>
              );
            })}
          </TabsList>

          <div className="mt-auto px-2 pt-3 border-t border-border/60 font-mono text-[9px] leading-relaxed tracking-wider text-muted-foreground/70">
            LOCAL CONFIG
            <br />
            SQLITE · PERSISTED
          </div>
        </div>

        <div className="flex-1 min-w-0 overflow-y-auto custom-scrollbar">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 py-5 pb-12">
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
      </div>
    </Tabs>
  );
}
