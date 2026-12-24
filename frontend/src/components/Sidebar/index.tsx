'use client';

import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { ChevronDown, ChevronRight, Settings, PanelLeftClose, PanelLeftOpen, Home, Trash2, Mic, Square, Plus, Pencil, NotebookPen, SearchIcon, X, Upload, Moon, Sun, Disc, Layers } from 'lucide-react';
import { useThemePreference } from '@/hooks/useSystemTheme';
import { useRouter, usePathname } from 'next/navigation';
import { useSidebar } from './SidebarProvider';
import type { CurrentMeeting } from '@/components/Sidebar/SidebarProvider';
import { ConfirmationModal } from '../ConfirmationModel/confirmation-modal';
import { ModelConfig } from '@/components/ModelSettingsModal';
import { SettingTabs } from '../SettingTabs';
import { TranscriptModelProps } from '@/components/TranscriptSettings';
import { invoke } from '@tauri-apps/api/core';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { toast } from 'sonner';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { useImportDialog } from '@/contexts/ImportDialogContext';
import { useConfig } from '@/contexts/ConfigContext';

import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog"
import { VisuallyHidden } from "@/components/ui/visually-hidden"

import { MessageToast } from '../MessageToast';
import Logo from '../Logo';
import { ComplianceNotification } from '../ComplianceNotification';
import { Input } from '../ui/input';
import { Button } from '../ui/button';
import { ThemeSwitcher } from '../ThemeSwitcher';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from '../ui/input-group';

interface SidebarItem {
  id: string;
  title: string;
  type: 'folder' | 'file';
  children?: SidebarItem[];
}

const Sidebar: React.FC = () => {
  const router = useRouter();
  const pathname = usePathname();
  const {
    currentMeeting,
    setCurrentMeeting,
    sidebarItems,
    isCollapsed,
    doodlePath,
    doodleDate,
    toggleCollapse,
    handleRecordingToggle,
    searchTranscripts,
    searchResults,
    isSearching,
    meetings,
    setMeetings,
    serverAddress
  } = useSidebar();

  // Get recording state from RecordingStateContext (single source of truth)
  const { isRecording } = useRecordingState();
  const { openImportDialog } = useImportDialog();
  const { betaFeatures } = useConfig();
  const { resolvedTheme, toggleTheme } = useThemePreference();
  const [themeIconDark, setThemeIconDark] = useState(false);
  useEffect(() => {
    setThemeIconDark(resolvedTheme === 'dark');
  }, [resolvedTheme]);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set(['meetings']));
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [showModelSettings, setShowModelSettings] = useState(false);
  const [modelConfig, setModelConfig] = useState<ModelConfig>({
    provider: 'ollama',
    model: '',
    whisperModel: '',
    apiKey: null,
    ollamaEndpoint: null
  });
  const [transcriptModelConfig, setTranscriptModelConfig] = useState<TranscriptModelProps>({
    provider: 'localWhisper',
    model: 'large-v3-turbo',
  });
  const [settingsSaveSuccess, setSettingsSaveSuccess] = useState<boolean | null>(null);

  // State for edit modal
  const [editModalState, setEditModalState] = useState<{ isOpen: boolean; meetingId: string | null; currentTitle: string }>({
    isOpen: false,
    meetingId: null,
    currentTitle: ''
  });
  const [editingTitle, setEditingTitle] = useState<string>('');

  // Ensure 'meetings' folder is always expanded
  useEffect(() => {
    if (!expandedFolders.has('meetings')) {
      const newExpanded = new Set(expandedFolders);
      newExpanded.add('meetings');
      setExpandedFolders(newExpanded);
    }
  }, [expandedFolders]);

  // useEffect(() => {
  //   if (settingsSaveSuccess !== null) {
  //     const timer = setTimeout(() => {
  //       setSettingsSaveSuccess(null);
  //     }, 3000);
  //   }
  // }, [settingsSaveSuccess]);


  const [deleteModalState, setDeleteModalState] = useState<{ isOpen: boolean; itemId: string | null }>({ isOpen: false, itemId: null });

  useEffect(() => {
    // Note: Don't set hardcoded defaults - let DB be the source of truth
    const fetchModelConfig = async () => {
      // Only make API call if serverAddress is loaded
      if (!serverAddress) {
        console.log('Waiting for server address to load before fetching model config');
        return;
      }

      try {
        const data = await invoke('api_get_model_config') as any;
        if (data && data.provider !== null) {
          // Fetch API key if not included and provider requires it
          if (data.provider !== 'ollama' && !data.apiKey) {
            try {
              const apiKeyData = await invoke('api_get_api_key', {
                provider: data.provider
              }) as string;
              data.apiKey = apiKeyData;
            } catch (err) {
              console.error('Failed to fetch API key:', err);
            }
          }
          setModelConfig(data);
        }
      } catch (error) {
        console.error('Failed to fetch model config:', error);
      }
    };

    fetchModelConfig();
  }, [serverAddress]);


  useEffect(() => {
    // Note: Don't set hardcoded defaults - let DB be the source of truth
    const fetchTranscriptSettings = async () => {
      // Only make API call if serverAddress is loaded
      if (!serverAddress) {
        console.log('Waiting for server address to load before fetching transcript settings');
        return;
      }

      try {
        const data = await invoke('api_get_transcript_config') as any;
        if (data && data.provider !== null) {
          setTranscriptModelConfig(data);
        }
      } catch (error) {
        console.error('Failed to fetch transcript settings:', error);
      }
    };
    fetchTranscriptSettings();
  }, [serverAddress]);

  // Listen for model config updates from other components
  useEffect(() => {
    const setupListener = async () => {
      const { listen } = await import('@tauri-apps/api/event');
      const unlisten = await listen<ModelConfig>('model-config-updated', (event) => {
        console.log('Sidebar received model-config-updated event:', event.payload);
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



  // Handle model config save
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
      console.log('Model config saved successfully');
      setSettingsSaveSuccess(true);

      // Emit event to sync other components
      const { emit } = await import('@tauri-apps/api/event');
      await emit('model-config-updated', config);
    } catch (error) {
      console.error('Error saving model config:', error);
      setSettingsSaveSuccess(false);
    }
  };

  const handleSaveTranscriptConfig = async (updatedConfig?: TranscriptModelProps) => {
    try {
      const configToSave = updatedConfig || transcriptModelConfig;
      const payload = {
        provider: configToSave.provider,
        model: configToSave.model,
        apiKey: configToSave.apiKey ?? null
      };
      console.log('Saving transcript config with payload:', payload);

      await invoke('api_save_transcript_config', {
        provider: payload.provider,
        model: payload.model,
        apiKey: payload.apiKey,
      });


      setSettingsSaveSuccess(true);
    } catch (error) {
      console.error('Failed to save transcript config:', error);
      setSettingsSaveSuccess(false);
    }
  };

  // Handle search input changes
  const handleSearchChange = useCallback(async (value: string) => {
    setSearchQuery(value);

    // If search query is empty, just return to normal view
    if (!value.trim()) return;

    // Search through transcripts
    await searchTranscripts(value);

    // Make sure the meetings folder is expanded when searching
    if (!expandedFolders.has('meetings')) {
      const newExpanded = new Set(expandedFolders);
      newExpanded.add('meetings');
      setExpandedFolders(newExpanded);
    }
  }, [expandedFolders, searchTranscripts]);

  // Combine search results with sidebar items
  const filteredSidebarItems = useMemo(() => {
    if (!searchQuery.trim()) return sidebarItems;

    // If we have search results, highlight matching meetings
    if (searchResults.length > 0) {
      // Get the IDs of meetings that matched in transcripts
      const matchedMeetingIds = new Set(searchResults.map(result => result.id));

      return sidebarItems
        .map(folder => {
          // Always include folders in the results
          if (folder.type === 'folder') {
            if (!folder.children) return folder;

            // Filter children based on search results or title match
            const filteredChildren = folder.children.filter(item => {
              // Include if the meeting ID is in our search results
              if (matchedMeetingIds.has(item.id)) return true;

              // Or if the title matches the search query
              return item.title.toLowerCase().includes(searchQuery.toLowerCase());
            });

            return {
              ...folder,
              children: filteredChildren
            };
          }

          // For non-folder items, check if they match the search
          return (matchedMeetingIds.has(folder.id) ||
            folder.title.toLowerCase().includes(searchQuery.toLowerCase()))
            ? folder : undefined;
        })
        .filter((item): item is SidebarItem => item !== undefined); // Type-safe filter
    } else {
      // Fall back to title-only filtering if no transcript results
      return sidebarItems
        .map(folder => {
          // Always include folders in the results
          if (folder.type === 'folder') {
            if (!folder.children) return folder;

            // Filter children based on search query
            const filteredChildren = folder.children.filter(item =>
              item.title.toLowerCase().includes(searchQuery.toLowerCase())
            );

            return {
              ...folder,
              children: filteredChildren
            };
          }

          // For non-folder items, check if they match the search
          return folder.title.toLowerCase().includes(searchQuery.toLowerCase()) ? folder : undefined;
        })
        .filter((item): item is SidebarItem => item !== undefined); // Type-safe filter
    }
  }, [sidebarItems, searchQuery, searchResults, expandedFolders]);


  const handleDelete = async (itemId: string) => {
    console.log('Deleting item:', itemId);
    const payload = {
      meetingId: itemId
    };

    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('api_delete_meeting', {
        meetingId: itemId,
      });
      console.log('Meeting deleted successfully');
      const updatedMeetings = meetings.filter((m: CurrentMeeting) => m.id !== itemId);
      setMeetings(updatedMeetings);

      // Show success toast
      toast.success("会议已删除", {
        description: "相关数据已全部删除"
      });

      // If deleting the active meeting, navigate to home
      if (currentMeeting?.id === itemId) {
        setCurrentMeeting({ id: 'intro-call', title: '+ 新建会议' });
        router.push('/');
      }
    } catch (error) {
      console.error('Failed to delete meeting:', error);
      toast.error("删除会议失败", {
        description: error instanceof Error ? error.message : String(error)
      });
    }
  };

  const handleDeleteConfirm = () => {
    if (deleteModalState.itemId) {
      handleDelete(deleteModalState.itemId);
    }
    setDeleteModalState({ isOpen: false, itemId: null });
  };

  // Handle modal editing of meeting names
  const handleEditStart = (meetingId: string, currentTitle: string) => {
    setEditModalState({
      isOpen: true,
      meetingId: meetingId,
      currentTitle: currentTitle
    });
    setEditingTitle(currentTitle);
  };

  const handleEditConfirm = async () => {
    const newTitle = editingTitle.trim();
    const meetingId = editModalState.meetingId;

    if (!meetingId) return;

    // Prevent empty titles
    if (!newTitle) {
      toast.error("会议标题不能为空");
      return;
    }

    try {
      await invoke('api_save_meeting_title', {
        meetingId: meetingId,
        title: newTitle,
      });

      // Update local state
      const updatedMeetings = meetings.map((m: CurrentMeeting) =>
        m.id === meetingId ? { ...m, title: newTitle } : m
      );
      setMeetings(updatedMeetings);

      // Update current meeting if it's the one being edited
      if (currentMeeting?.id === meetingId) {
        setCurrentMeeting({ id: meetingId, title: newTitle });
      }

      toast.success("会议标题已更新");

      // Close modal and reset state
      setEditModalState({ isOpen: false, meetingId: null, currentTitle: '' });
      setEditingTitle('');
    } catch (error) {
      console.error('Failed to update meeting title:', error);
      toast.error("更新会议标题失败", {
        description: error instanceof Error ? error.message : String(error)
      });
    }
  };

  const handleEditCancel = () => {
    setEditModalState({ isOpen: false, meetingId: null, currentTitle: '' });
    setEditingTitle('');
  };

  const toggleFolder = (folderId: string) => {
    // Normal toggle behavior for all folders
    const newExpanded = new Set(expandedFolders);
    if (newExpanded.has(folderId)) {
      newExpanded.delete(folderId);
    } else {
      newExpanded.add(folderId);
    }
    setExpandedFolders(newExpanded);
  };

  // Expose setShowModelSettings to window for Rust tray to call
  useEffect(() => {
    (window as any).openSettings = () => {
      setShowModelSettings(true);
    };

    // Cleanup on unmount
    return () => {
      delete (window as any).openSettings;
    };
  }, []);

  const renderCollapsedIcons = () => {
    if (!isCollapsed) return null;

    const isHomePage = pathname === '/';
    const isMeetingPage = pathname?.includes('/meeting-details');
    const isSettingsPage = pathname === '/settings';

    return (
      <TooltipProvider>
        <div className="flex flex-col items-center h-full py-3 justify-between">
          <div className="flex flex-col items-center gap-2">
            <div className="mb-1 flex h-10 w-10 items-center justify-center rounded-[4px] bg-[#16181b]">
              <Logo isCollapsed={isCollapsed} doodlePath={doodlePath} doodleDate={doodleDate} />
            </div>

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={toggleCollapse}
                  className="hw-key w-9 h-9 flex items-center justify-center text-muted-foreground hover:text-foreground"
                  aria-label="展开侧边栏"
                >
                  <PanelLeftOpen className="w-4 h-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">
                <p>展开侧边栏</p>
              </TooltipContent>
            </Tooltip>

            <div className="w-6 h-px bg-border my-1" />

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={handleRecordingToggle}
                  disabled={isRecording}
                  className={`w-10 h-10 flex items-center justify-center rounded-[3px] font-semibold transition-all ${
                    isRecording
                      ? 'bg-destructive text-destructive-foreground cursor-not-allowed animate-rec-pulse'
                      : 'bg-primary text-primary-foreground shadow-[0_2px_0_var(--key-primary-edge)] hover:bg-primary/90 active:translate-y-[2px] active:shadow-none'
                  }`}
                >
                  {isRecording ? (
                    <Square className="w-4 h-4" />
                  ) : (
                    <Mic className="w-4 h-4" />
                  )}
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">
                <p>{isRecording ? "正在录音…" : "开始录音"}</p>
              </TooltipContent>
            </Tooltip>

            {betaFeatures.importAndRetranscribe && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={() => openImportDialog()}
                    className="hw-key w-9 h-9 flex items-center justify-center text-muted-foreground hover:text-foreground"
                  >
                    <Upload className="w-4 h-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right">
                  <p>导入音频</p>
                </TooltipContent>
              </Tooltip>
            )}

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => router.push('/')}
                  aria-label="首页"
                  className={`w-9 h-9 rounded-[3px] flex items-center justify-center transition-colors ${
                    isHomePage
                      ? 'bg-primary/12 text-primary shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.35)]'
                      : 'text-muted-foreground hover:text-foreground hover:bg-accent'
                  }`}
                >
                  <Home className="w-4 h-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">
                <p>首页</p>
              </TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => {
                    if (isCollapsed) toggleCollapse();
                    toggleFolder('meetings');
                  }}
                  aria-label="会议笔记"
                  className={`w-9 h-9 rounded-[3px] flex items-center justify-center transition-colors ${
                    isMeetingPage
                      ? 'bg-primary/12 text-primary shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.35)]'
                      : 'text-muted-foreground hover:text-foreground hover:bg-accent'
                  }`}
                >
                  <Layers className="w-4 h-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">
                <p>会议笔记</p>
              </TooltipContent>
            </Tooltip>
          </div>

          <div className="flex flex-col items-center gap-1.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={toggleTheme}
                  className="w-9 h-9 rounded-[3px] flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
                  aria-label="切换浅色/深色主题"
                >
                  {themeIconDark ? (
                    <Sun className="w-4 h-4" />
                  ) : (
                    <Moon className="w-4 h-4" />
                  )}
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">
                <p>{resolvedTheme === 'dark' ? '切换为浅色主题' : '切换为深色主题'}</p>
              </TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => router.push('/settings')}
                  aria-label="设置"
                  className={`w-9 h-9 rounded-[3px] flex items-center justify-center transition-colors ${
                    isSettingsPage
                      ? 'bg-primary/12 text-primary shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.35)]'
                      : 'text-muted-foreground hover:text-foreground hover:bg-accent'
                  }`}
                >
                  <Settings className="w-4 h-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">
                <p>设置</p>
              </TooltipContent>
            </Tooltip>
          </div>
        </div>
      </TooltipProvider>
    );
  };

  // Find matching transcript snippet for a meeting item
  const findMatchingSnippet = (itemId: string) => {
    if (!searchQuery.trim() || !searchResults.length) return null;
    return searchResults.find(result => result.id === itemId);
  };

  const renderItem = (item: SidebarItem, depth = 0) => {
    const isExpanded = expandedFolders.has(item.id);
    const isActive = item.type === 'file' && currentMeeting?.id === item.id;
    const isMeetingItem = item.id.includes('-') && !item.id.startsWith('intro-call');

    // Check if this item has a matching transcript snippet
    const matchingResult = isMeetingItem ? findMatchingSnippet(item.id) : null;
    const hasTranscriptMatch = !!matchingResult;

    if (isCollapsed) return null;

    return (
      <div key={item.id}>
        <div
          className={`flex items-center transition-all duration-100 group ${
            item.type === 'folder' && depth === 0
              ? 'px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground mt-2'
              : `px-2.5 py-2 my-[3px] mx-1 rounded-[3px] text-xs border cursor-pointer ${
                  isActive
                    ? 'bg-card border-border text-foreground font-medium shadow-[inset_3px_0_0_hsl(var(--primary)),0_1px_0_rgba(0,0,0,0.04)]'
                    : hasTranscriptMatch
                      ? 'bg-primary/[0.07] border-primary/25 text-foreground'
                      : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-accent/80'
                }`
          }`}
          onClick={() => {
            if (item.type === 'folder') {
              toggleFolder(item.id);
            } else {
              setCurrentMeeting({ id: item.id, title: item.title });
              const basePath = item.id.startsWith('intro-call') ? '/' :
                item.id.includes('-') ? `/meeting-details?id=${item.id}` : `/notes/${item.id}`;
              router.push(basePath);
            }
          }}
        >
          {item.type === 'folder' ? (
            <>
              <Layers className="w-3 h-3 mr-1.5" />
              <span>{item.title}</span>
              <div className="ml-auto">
                {isExpanded ? (
                  <ChevronDown className="w-3.5 h-3.5 text-muted-foreground" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-muted-foreground" />
                )}
              </div>
              {searchQuery && item.id === 'meetings' && isSearching && (
                <span className="ml-2 text-[10px] font-mono text-primary animate-pulse">搜索中…</span>
              )}
            </>
          ) : (
            <div className="flex flex-col w-full min-w-0">
              <div className="flex items-center w-full gap-2 min-w-0">
                {isMeetingItem ? (
                  <Disc
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isActive ? 'text-primary' : 'text-muted-foreground/50'
                    }`}
                  />
                ) : (
                  <div className="flex-shrink-0 flex items-center justify-center w-4 h-4 rounded-[2px] bg-primary text-primary-foreground">
                    <Plus className="w-3 h-3" />
                  </div>
                )}
                <span className="flex-1 truncate leading-snug">{item.title}</span>
                {isMeetingItem && (
                  <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity duration-100 shrink-0">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleEditStart(item.id, item.title);
                      }}
                      className="p-1 rounded-[2px] text-muted-foreground hover:text-foreground hover:bg-accent flex-shrink-0"
                      aria-label="编辑会议标题"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeleteModalState({ isOpen: true, itemId: item.id });
                      }}
                      className="p-1 rounded-[2px] text-muted-foreground hover:text-destructive hover:bg-destructive/10 flex-shrink-0"
                      aria-label="删除会议"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>

              {/* Show transcript match snippet if available */}
              {hasTranscriptMatch && (
                <div className="mt-1.5 ml-5 text-[11px] text-muted-foreground bg-muted/80 px-2 py-1 rounded-[2px] border-l-2 border-primary line-clamp-2">
                  <span className="font-medium text-foreground">匹配：</span> {matchingResult.matchContext}
                </div>
              )}
            </div>
          )}
        </div>
        {item.type === 'folder' && isExpanded && item.children && (
          <div className="mt-0.5">
            {item.children.map(child => renderItem(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const isHomePage = pathname === '/';
  const isSettingsPage = pathname === '/settings';

  return (
    <div className="relative h-screen z-40 shrink-0">
      <div
        className={`h-screen bg-sidebar border-r border-border flex flex-col transition-[width] duration-200 ${
          isCollapsed ? 'w-[60px]' : 'w-[256px]'
 }`}
 >
 {/* Collapsed Mode */}
 {isCollapsed ? (
 renderCollapsedIcons()
 ) : (
 <>
 {/* Brand Nameplate */}
 <div className="px-3 pt-3 pb-2.5 shrink-0">
 <div className="rounded-[4px] bg-[#16181b] text-[#f5f4f0] px-2.5 py-2.5 flex items-center justify-between shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_1px_2px_rgba(0,0,0,0.25)]">
 <div className="flex items-center gap-2.5 min-w-0">
 <div className="w-7 h-7 rounded-[3px] bg-primary flex items-center justify-center gap-[2px] px-[5px] shrink-0 shadow-[inset_0_-2px_0_rgba(0,0,0,0.2)]">
 <span className="w-[2px] h-2 bg-[#16181b]" />
 <span className="w-[2px] h-3.5 bg-[#16181b]" />
 <span className="w-[2px] h-4 bg-[#16181b]" />
 <span className="w-[2px] h-2.5 bg-[#16181b]" />
 <span className="w-[2px] h-1.5 bg-[#16181b]" />
 </div>
 <div className="min-w-0">
 <div className="font-display text-[13px] font-bold tracking-[0.14em] leading-none">MEETILY</div>
 <div className="font-mono text-[9px] tracking-[0.12em] text-[#9da0a8] mt-1">本地优先 · LOCAL</div>
 </div>
 </div>
 <button
 type="button"
 onClick={toggleCollapse}
 title="折叠侧边栏"
 aria-label="折叠侧边栏"
 className="w-7 h-7 rounded-[3px] flex items-center justify-center text-[#9da0a8] hover:bg-white/10 transition-colors shrink-0"
 >
 <PanelLeftClose className="w-4 h-4" />
 </button>
 </div>
 </div>

 {/* Primary Actions */}
 <div className="px-3 pt-1 pb-2.5 space-y-2 shrink-0">
 <button
 type="button"
 onClick={handleRecordingToggle}
 disabled={isRecording}
 className={`w-full h-10 px-3 rounded-[3px] text-[13px] font-semibold flex items-center gap-2.5 transition-all ${
 isRecording
 ? 'bg-destructive text-destructive-foreground cursor-not-allowed animate-rec-pulse'
                    : 'bg-primary text-primary-foreground border border-primary shadow-[0_2px_0_var(--key-primary-edge)] hover:bg-primary/90 active:translate-y-[2px] active:shadow-none'
                }`}
              >
                {isRecording ? (
                  <>
                    <Square className="w-3.5 h-3.5" />
                    <span>录音进行中…</span>
                  </>
                ) : (
                  <>
                    <span className="flex h-4 w-4 items-center justify-center rounded-full bg-[#16181b]/90 text-primary">
                      <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                    </span>
                    <span>开始录音</span>
                    <span className="ml-auto font-mono text-[10px] font-semibold tracking-widest opacity-75">REC</span>
                  </>
                )}
              </button>

              {betaFeatures.importAndRetranscribe && (
                <button
                  type="button"
                  onClick={() => openImportDialog()}
                  className="hw-key w-full h-8 px-2.5 text-xs font-medium flex items-center justify-center gap-1.5 text-muted-foreground hover:text-foreground"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>导入音频</span>
                </button>
              )}
            </div>

            {/* Search */}
            <div className="px-3 pb-2.5 shrink-0">
              <InputGroup className="rounded-[3px] h-8">
                <InputGroupInput
                  placeholder="搜索会议或转录内容…"
                  value={searchQuery}
                  onChange={(e) => handleSearchChange(e.target.value)}
                  className="text-xs h-8"
                />
                <InputGroupAddon>
                  <SearchIcon className="w-3.5 h-3.5 text-muted-foreground" />
                </InputGroupAddon>
                {searchQuery && (
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton onClick={() => handleSearchChange('')}>
                      <X className="w-3.5 h-3.5" />
                    </InputGroupButton>
                  </InputGroupAddon>
                )}
              </InputGroup>
            </div>

            {/* Main Navigation & Meeting Tape Library */}
            <div className="flex-1 flex flex-col min-h-0 px-2 pt-1 border-t border-border/70">
              <div className="px-1 pt-2.5 pb-1.5 flex items-center justify-between shrink-0">
                <span className="hw-label">片库 · Tapes</span>
                <span className="font-mono text-[10px] text-muted-foreground/70 tabular-nums">
                  {String(meetings.length).padStart(2, '0')}
                </span>
              </div>

              <button
                type="button"
                onClick={() => router.push('/')}
                className={`flex items-center gap-2 px-2.5 h-8 rounded-[3px] text-xs font-medium border transition-colors shrink-0 mb-1 ${
                  isHomePage
                    ? 'bg-card border-border text-foreground shadow-[inset_3px_0_0_hsl(var(--primary))]'
                    : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-accent/80'
                }`}
              >
                <Home className="w-3.5 h-3.5 shrink-0" />
                <span>首页</span>
              </button>

              {/* Meeting Notes section header */}
              <div className="flex-shrink-0">
                {filteredSidebarItems.filter(item => item.type === 'folder').map(item => (
                  <div key={item.id} className="flex items-center px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground tracking-wide">
                    <NotebookPen className="w-3 h-3 mr-1.5" />
                    <span>{item.title}</span>
                    {searchQuery && item.id === 'meetings' && isSearching && (
                      <span className="ml-auto font-mono text-[10px] text-primary animate-pulse">搜索中…</span>
                    )}
                  </div>
                ))}
              </div>

              {/* Scrollable meeting items */}
              <div className="flex-1 overflow-y-auto custom-scrollbar min-h-0 pb-3">
                {filteredSidebarItems
                  .filter(item => item.type === 'folder' && expandedFolders.has(item.id) && item.children)
                  .map(item => (
                    <div key={`${item.id}-children`}>
                      {item.children!.map(child => renderItem(child, 1))}
                    </div>
                  ))}
              </div>
            </div>

            {/* Bottom Rack Utility */}
            <div className="p-2.5 border-t border-border shrink-0 space-y-2">
              <div className="px-2.5 py-1.5 rounded-[3px] bg-muted/80 border border-border flex items-center justify-between">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="hw-led bg-emerald-500 shadow-[0_0_5px_rgba(16,185,129,0.6)]" />
                  <span className="text-[11px] text-muted-foreground truncate">本地引擎 · 就绪</span>
                </div>
                <span className="text-muted-foreground/80 font-mono text-[10px]">v0.5.0</span>
              </div>
              <div className="flex items-center justify-between gap-1.5">
                <button
                  type="button"
                  onClick={() => router.push('/settings')}
                  className={`flex-1 h-8 px-2.5 rounded-[3px] text-xs font-medium flex items-center gap-2 transition-colors ${
                    isSettingsPage
                      ? 'bg-primary/12 text-primary shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.35)]'
                      : 'text-muted-foreground hover:text-foreground hover:bg-accent/80'
                  }`}
                >
                  <Settings className="w-3.5 h-3.5 shrink-0" />
                  <span>设置</span>
                </button>
                <ThemeSwitcher />
              </div>
            </div>
          </>
        )}
      </div>

      {/* Confirmation Modal for Delete */}
      <ConfirmationModal
        isOpen={deleteModalState.isOpen}
        text="确定要删除此会议吗？此操作无法撤销。"
        onConfirm={handleDeleteConfirm}
        onCancel={() => setDeleteModalState({ isOpen: false, itemId: null })}
      />

      {/* Edit Meeting Title Modal */}
      <Dialog open={editModalState.isOpen} onOpenChange={(open) => {
        if (!open) handleEditCancel();
      }}>
        <DialogContent className="sm:max-w-[425px]">
          <VisuallyHidden>
            <DialogTitle>编辑会议标题</DialogTitle>
          </VisuallyHidden>
          <div className="py-4">
            <div className="hw-label mb-2">Label · 标签重命名</div>
            <h3 className="font-display text-lg font-semibold mb-4">编辑会议标题</h3>
            <div className="space-y-4">
              <div>
                <label htmlFor="meeting-title" className="block text-xs font-medium text-foreground mb-2">
                  会议标题
                </label>
                <Input
                  id="meeting-title"
                  type="text"
                  value={editingTitle}
                  onChange={(e) => setEditingTitle(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      handleEditConfirm();
                    } else if (e.key === 'Escape') {
                      handleEditCancel();
                    }
                  }}
                  placeholder="输入会议标题"
                  autoFocus
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={handleEditCancel}>
              取消
            </Button>
            <Button onClick={handleEditConfirm}>
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Sidebar;
