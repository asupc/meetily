'use client';

import React, { createContext, useContext, useState, useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { invoke } from '@tauri-apps/api/core';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { recordingService } from '@/services/recordingService';
import type { SummaryProcessResponse } from '@/types';
import {
  AutoGroupBy,
  DEFAULT_GROUPING_CONFIG,
  loadGroupingConfig,
  saveGroupingConfig,
  SidebarGroupingConfig,
} from '@/lib/sidebar-grouping';
import { toast } from 'sonner';



interface SidebarItem {
  id: string;
  title: string;
  type: 'folder' | 'file';
  children?: SidebarItem[];
}

export interface CurrentMeeting {
  id: string;
  title: string;
  created_at?: string;
}

// Search result type for transcript search
interface TranscriptSearchResult {
  id: string;
  title: string;
  matchContext: string;
  timestamp: string;
}

interface SummaryPoll {
  processId: string;
  timer: NodeJS.Timeout;
  inFlight: boolean;
}

interface SidebarContextType {
  currentMeeting: CurrentMeeting | null;
  setCurrentMeeting: (meeting: CurrentMeeting | null) => void;
  sidebarItems: SidebarItem[];
  isCollapsed: boolean;
  doodlePath: string | null;
  doodleDate: string | null;
  toggleCollapse: () => void;
  meetings: CurrentMeeting[];
  setMeetings: (meetings: CurrentMeeting[]) => void;
  isMeetingActive: boolean;
  setIsMeetingActive: (active: boolean) => void;
  handleRecordingToggle: () => void;
  searchTranscripts: (query: string) => Promise<void>;
  searchResults: TranscriptSearchResult[];
  isSearching: boolean;
  setServerAddress: (address: string) => void;
  serverAddress: string;
  transcriptServerAddress: string;
  setTranscriptServerAddress: (address: string) => void;
  // Summary polling management
  startSummaryPolling: (
    meetingId: string,
    processId: string,
    onUpdate: (result: SummaryProcessResponse) => void | Promise<void>
  ) => void;
  stopSummaryPolling: (meetingId: string, processId?: string) => void;
  // Refetch meetings from backend
  refetchMeetings: () => Promise<void>;

  // Sidebar note grouping (manual folders + single active auto period rule)
  groupingConfig: SidebarGroupingConfig;
  isGroupingLoaded: boolean;
  addManualGroup: (name: string) => string;
  renameManualGroup: (groupId: string, name: string) => void;
  deleteManualGroup: (groupId: string) => void;
  setAutoGroupBy: (mode: AutoGroupBy) => void;
  assignMeetingToGroup: (meetingId: string, groupId: string | null) => void;

}

const SidebarContext = createContext<SidebarContextType | null>(null);

export const useSidebar = () => {
  const context = useContext(SidebarContext);
  if (!context) {
    throw new Error('useSidebar must be used within a SidebarProvider');
  }
  return context;
};

export function SidebarProvider({ children }: { children: React.ReactNode }) {
  const [currentMeeting, setCurrentMeeting] = useState<CurrentMeeting | null>({ id: 'intro-call', title: '+ 新建会议' });
  const SIDEBAR_COLLAPSED_STORAGE_KEY = 'meetily.sidebar.collapsed.v1';
  const [isCollapsed, setIsCollapsed] = useState(false);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY);
      if (saved === 'true' || saved === 'false') {
        setIsCollapsed(saved === 'true');
      }
    } catch {
      // Ignore storage access errors
    }
  }, []);
  const [doodlePath, setDoodlePath] = useState<string | null>(null);
  const [doodleDate, setDoodleDate] = useState<string | null>(null);
  const [meetings, setMeetings] = useState<CurrentMeeting[]>([]);
  const [groupingConfig, setGroupingConfig] = useState<SidebarGroupingConfig>(DEFAULT_GROUPING_CONFIG);
  const [isGroupingLoaded, setIsGroupingLoaded] = useState(false);
  const [sidebarItems, setSidebarItems] = useState<SidebarItem[]>([]);
  const [isMeetingActive, setIsMeetingActive] = useState(false);
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [serverAddress, setServerAddress] = useState('');
  const [transcriptServerAddress, setTranscriptServerAddress] = useState('');
  const summaryPollsRef = React.useRef(new Map<string, SummaryPoll>());

  // Use recording state from RecordingStateContext (single source of truth)
  const { isRecording } = useRecordingState();

  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    const sync = () => {
      invoke<string | null>('doodle_sync').then(path => {
        setDoodlePath(path);
        setDoodleDate(new Date().toISOString().slice(0, 10));
      }).catch(() => setDoodlePath(null));
    };
    const onVisibility = () => { if (document.visibilityState === 'visible') sync(); };
    sync();
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // Extract fetchMeetings as a reusable function
  const fetchMeetings = React.useCallback(async () => {
    if (serverAddress) {
      try {
        const meetings = await invoke('api_get_meetings') as Array<{ id: string, title: string, created_at?: string }>;
        const transformedMeetings = meetings.map((meeting: any) => ({
          id: meeting.id,
          title: meeting.title,
          created_at: meeting.created_at
        }));
        setMeetings(transformedMeetings);
      } catch (error) {
        console.error('Error fetching meetings:', error);
        setMeetings([]);
      }
    }
  }, [serverAddress]);

  useEffect(() => {
    fetchMeetings();
  }, [serverAddress, fetchMeetings]);

  // Refresh sidebar meetings immediately when backend persists a recording on stop
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;

    recordingService.onRecordingStopped((payload) => {
      if (payload.meeting_id) {
        void fetchMeetings();
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    }).catch((error) => {
      console.error('Failed to setup sidebar recording-stopped listener:', error);
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [fetchMeetings]);

  useEffect(() => {
    const fetchSettings = async () => {
      setServerAddress('http://localhost:5167');
      setTranscriptServerAddress('http://127.0.0.1:8178/stream');
    };
    fetchSettings();
  }, []);

  const baseItems: SidebarItem[] = [
    {
      id: 'meetings',
      title: '会议笔记',
      type: 'folder' as const,
      children: [
        ...meetings.map(meeting => ({ id: meeting.id, title: meeting.title, type: 'file' as const }))
      ]
    },
  ];


  const toggleCollapse = () => {
    setIsCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage write errors
      }
      return next;
    });
  };

  // Load sidebar grouping config from local plugin-store
  useEffect(() => {
    let cancelled = false;
    void loadGroupingConfig().then((config) => {
      if (!cancelled) {
        setGroupingConfig(config);
        setIsGroupingLoaded(true);
      }
    });
    return () => { cancelled = true; };
  }, []);

  const persistGroupingConfig = React.useCallback((next: SidebarGroupingConfig) => {
    setGroupingConfig(next);
    void saveGroupingConfig(next).catch(() => {
      toast.error('分组配置保存失败，重启后可能丢失本次修改');
    });
  }, []);

  const addManualGroup = React.useCallback((name: string): string => {
    const id = `grp-${crypto.randomUUID()}`;
    const newGroup = { id, name: name.trim(), createdAt: new Date().toISOString() };
    persistGroupingConfig({
      ...groupingConfig,
      // 新建的手动分组排在最上面，保证立即可见
      manualGroups: [newGroup, ...groupingConfig.manualGroups],
    });
    return id;
  }, [groupingConfig, persistGroupingConfig]);

  const renameManualGroup = React.useCallback((groupId: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    persistGroupingConfig({
      ...groupingConfig,
      manualGroups: groupingConfig.manualGroups.map((g) =>
        g.id === groupId ? { ...g, name: trimmed } : g
      ),
    });
  }, [groupingConfig, persistGroupingConfig]);

  const deleteManualGroup = React.useCallback((groupId: string) => {
    const nextAssignments: Record<string, string> = {};
    for (const [meetingId, gid] of Object.entries(groupingConfig.assignments)) {
      if (gid !== groupId) nextAssignments[meetingId] = gid;
    }
    persistGroupingConfig({
      ...groupingConfig,
      manualGroups: groupingConfig.manualGroups.filter((g) => g.id !== groupId),
      assignments: nextAssignments,
    });
  }, [groupingConfig, persistGroupingConfig]);

  const setAutoGroupBy = React.useCallback((mode: AutoGroupBy) => {
    persistGroupingConfig({ ...groupingConfig, autoGroupBy: mode });
  }, [groupingConfig, persistGroupingConfig]);

  const assignMeetingToGroup = React.useCallback((meetingId: string, groupId: string | null) => {
    const nextAssignments = { ...groupingConfig.assignments };
    if (groupId && groupingConfig.manualGroups.some((g) => g.id === groupId)) {
      nextAssignments[meetingId] = groupId;
    } else {
      delete nextAssignments[meetingId];
    }
    persistGroupingConfig({ ...groupingConfig, assignments: nextAssignments });
  }, [groupingConfig, persistGroupingConfig]);

  // Update current meeting when on home page
  useEffect(() => {
    if (pathname === '/') {
      setCurrentMeeting({ id: 'intro-call', title: '+ 新建会议' });
    }
    setSidebarItems(baseItems);
  }, [pathname]);

  // Update sidebar items when meetings change
  useEffect(() => {
    setSidebarItems(baseItems);
  }, [meetings]);

  // Function to handle recording toggle from sidebar
  const handleRecordingToggle = () => {
    if (!isRecording) {
      // Check if already on home page
      if (pathname === '/') {
        // Already on home - trigger recording directly via custom event
        console.log('Triggering recording from sidebar (already on home page)');
        window.dispatchEvent(new CustomEvent('start-recording-from-sidebar'));
      } else {
        // Not on home - navigate and use auto-start mechanism
        console.log('Navigating to home page with auto-start flag');
        sessionStorage.setItem('autoStartRecording', 'true');
        router.push('/');
      }
    }
    // The actual recording start/stop is handled in the Home component
  };

  // Function to search through meeting transcripts
  const searchTranscripts = async (query: string) => {
    if (!query.trim()) {
      setSearchResults([]);
      return;
    }

    try {
      setIsSearching(true);


      const results = await invoke('api_search_transcripts', { query }) as TranscriptSearchResult[];
      setSearchResults(results);
    } catch (error) {
      console.error('Error searching transcripts:', error);
      setSearchResults([]);
    } finally {
      setIsSearching(false);
    }
  };

  // Summary polling management
  const stopSummaryPolling = React.useCallback((meetingId: string, processId?: string) => {
    const poll = summaryPollsRef.current.get(meetingId);
    if (!poll || (processId && poll.processId !== processId)) {
      return;
    }
    clearInterval(poll.timer);
    summaryPollsRef.current.delete(meetingId);
  }, []);

  const startSummaryPolling = React.useCallback((
    meetingId: string,
    processId: string,
    onUpdate: (result: SummaryProcessResponse) => void | Promise<void>
  ) => {
    stopSummaryPolling(meetingId);
    let pollCount = 0;
    // 按真实经过时间而非轮询次数判断超时，避免慢请求或长会议两阶段流程被误判超时。
    const timeoutMs = 30 * 60 * 1000;
    const deadlineMs = Date.now() + timeoutMs;
    const poll = async () => {
      const entry = summaryPollsRef.current.get(meetingId);
      if (!entry || entry.processId !== processId || entry.inFlight) {
        return;
      }
      entry.inFlight = true;
      try {
        pollCount += 1;
        if (Date.now() >= deadlineMs) {
          // 超时先取消后端任务并清理 DB 中的 pending 状态，避免前端报错后后台继续空跑。
          await invoke('api_cancel_summary', { meetingId, processId }).catch(() => {});
          if (summaryPollsRef.current.get(meetingId) !== entry) {
            return;
          }
          await onUpdate({
            status: 'error',
            meetingName: null,
            meeting_id: meetingId,
            start: processId,
            end: null,
            data: null,
            error: '摘要生成超过 30 分钟仍未完成，已停止本次任务。请重试或检查模型配置。',
          });
          if (summaryPollsRef.current.get(meetingId) === entry) {
            stopSummaryPolling(meetingId, processId);
          }
          return;
        }

        const result = await invoke<SummaryProcessResponse>('api_get_summary', { meetingId });
        const current = summaryPollsRef.current.get(meetingId);
        if (current !== entry || result.start !== processId) {
          return;
        }
        await onUpdate(result);
        if (summaryPollsRef.current.get(meetingId) !== entry) return;
        if (
          result.status === 'completed'
          || result.status === 'error'
          || result.status === 'failed'
          || result.status === 'cancelled'
          || (result.status === 'idle' && pollCount > 1)
        ) {
          stopSummaryPolling(meetingId, processId);
        }
      } catch (error) {
        const current = summaryPollsRef.current.get(meetingId);
        if (current !== entry) {
          return;
        }
        try {
          await onUpdate({
            status: 'error',
            meetingName: null,
            meeting_id: meetingId,
            start: processId,
            end: null,
            data: null,
            error: error instanceof Error ? error.message : '未知错误',
          });
        } catch (callbackError) {
          console.error('Failed to handle summary polling error:', callbackError);
        } finally {
          if (summaryPollsRef.current.get(meetingId) === entry) {
            stopSummaryPolling(meetingId, processId);
          }
        }
      } finally {
        const current = summaryPollsRef.current.get(meetingId);
        if (current === entry) {
          current.inFlight = false;
        }
      }
    };

    const timer = setInterval(() => void poll(), 5000);
    summaryPollsRef.current.set(meetingId, { processId, timer, inFlight: false });
  }, [stopSummaryPolling]);

  useEffect(() => () => {
    summaryPollsRef.current.forEach(({ timer }) => clearInterval(timer));
    summaryPollsRef.current.clear();
  }, []);



  return (
    <SidebarContext.Provider value={{
      currentMeeting,
      setCurrentMeeting,
      sidebarItems,
      isCollapsed,
      doodlePath,
      doodleDate,
      toggleCollapse,
      meetings,
      setMeetings,
      isMeetingActive,
      setIsMeetingActive,
      handleRecordingToggle,
      searchTranscripts,
      searchResults,
      isSearching,
      setServerAddress,
      serverAddress,
      transcriptServerAddress,
      setTranscriptServerAddress,
      startSummaryPolling,
      stopSummaryPolling,
      refetchMeetings: fetchMeetings,
      groupingConfig,
      isGroupingLoaded,
      addManualGroup,
      renameManualGroup,
      deleteManualGroup,
      setAutoGroupBy,
      assignMeetingToGroup,

    }}>
      {children}
    </SidebarContext.Provider>
  );
}
