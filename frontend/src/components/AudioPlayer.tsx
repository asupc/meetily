"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { Check, ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';

type MeetingAudio =
  | { status: 'unavailable' | 'needs_permission' }
  | { status: 'ready'; path: string };

type PlayerState = Exclude<MeetingAudio['status'], 'ready'>
  | 'loading' | 'read_failed' | 'playback_failed'
  | { src: string };

export const PLAYBACK_SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

const AUDIO_PROGRESS_STORAGE_KEY = 'meetily.audioPlaybackProgress.v1';
const AUDIO_SPEED_STORAGE_KEY = 'meetily.audioPlaybackRate.v1';
const MAX_STORED_MEETING_PROGRESS = 200;
const PROGRESS_SAVE_INTERVAL_MS = 1000;
const PROGRESS_END_THRESHOLD_SECONDS = 1;

interface StoredProgressEntry {
  time: number;
  updatedAt: number;
}

type StoredProgressMap = Record<string, StoredProgressEntry>;

function getStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function readProgressMap(): StoredProgressMap {
  const storage = getStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(AUDIO_PROGRESS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: StoredProgressMap = {};
    for (const [id, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        entry
        && typeof entry === 'object'
        && typeof (entry as StoredProgressEntry).time === 'number'
        && Number.isFinite((entry as StoredProgressEntry).time)
        && (entry as StoredProgressEntry).time > 0
      ) {
        const updatedAt = typeof (entry as StoredProgressEntry).updatedAt === 'number'
          && Number.isFinite((entry as StoredProgressEntry).updatedAt)
          ? (entry as StoredProgressEntry).updatedAt
          : 0;
        result[id] = { time: (entry as StoredProgressEntry).time, updatedAt };
      }
    }
    return result;
  } catch {
    return {};
  }
}

function loadSavedProgress(meetingId: string): number {
  const map = readProgressMap();
  return map[meetingId]?.time ?? 0;
}

function saveMeetingProgress(meetingId: string, time: number): void {
  const storage = getStorage();
  if (!storage || !meetingId) return;
  try {
    const map = readProgressMap();
    if (!Number.isFinite(time) || time <= 0) {
      if (!(meetingId in map)) return;
      delete map[meetingId];
    } else {
      map[meetingId] = { time, updatedAt: Date.now() };
      const entries = Object.entries(map);
      if (entries.length > MAX_STORED_MEETING_PROGRESS) {
        entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
        const trimmed: StoredProgressMap = {};
        for (const [id, entry] of entries.slice(0, MAX_STORED_MEETING_PROGRESS)) {
          trimmed[id] = entry;
        }
        storage.setItem(AUDIO_PROGRESS_STORAGE_KEY, JSON.stringify(trimmed));
        return;
      }
    }
    storage.setItem(AUDIO_PROGRESS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota / security errors
  }
}

function loadSavedPlaybackRate(): number {
  const storage = getStorage();
  if (!storage) return 1;
  try {
    const raw = storage.getItem(AUDIO_SPEED_STORAGE_KEY);
    if (!raw) return 1;
    const rate = Number(raw);
    if ((PLAYBACK_SPEED_OPTIONS as readonly number[]).includes(rate)) {
      return rate;
    }
  } catch {
    // Ignore storage errors
  }
  return 1;
}

function savePlaybackRate(rate: number): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(AUDIO_SPEED_STORAGE_KEY, String(rate));
  } catch {
    // Ignore storage errors
  }
}

function formatPlaybackRate(rate: number): string {
  return `${rate}x`;
}

export interface AudioPlayerHandle {
  seekAndPlay: (seconds: number) => boolean;
}

export interface AudioPlayerProps {
  meetingId: string;
  rightSlot?: ReactNode;
}

function clampSeekTime(seconds: number, duration?: number): number {
  const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  if (duration !== undefined && Number.isFinite(duration) && duration > 0) {
    return Math.min(safeSeconds, Math.max(0, duration - 0.1));
  }
  return safeSeconds;
}

export const AudioPlayer = forwardRef<AudioPlayerHandle, AudioPlayerProps>(function AudioPlayer(
  { meetingId, rightSlot },
  ref,
) {
  const [state, setState] = useState<PlayerState>('loading');
  const [permissionAttempt, setPermissionAttempt] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<number>(() => loadSavedPlaybackRate());
  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);

  const audioRef = useRef<HTMLAudioElement>(null);
  const speedMenuRef = useRef<HTMLDivElement>(null);
  const hasRestoredProgressRef = useRef(false);
  const pendingSeekRef = useRef<number | null>(null);
  const endedRef = useRef(false);
  const lastPersistedTimeRef = useRef(0);
  const lastPersistAtRef = useRef(0);

  const persistCurrentProgress = useCallback(
    (force = false, audioOverride?: HTMLAudioElement | null) => {
      const audio = audioOverride ?? audioRef.current;
      if (!audio || !hasRestoredProgressRef.current) return;
      const currentTime = audio.currentTime;
      if (!Number.isFinite(currentTime) || currentTime < 0) return;

      const duration = audio.duration;
      const reachedEnd =
        endedRef.current
        || audio.ended
        || (Number.isFinite(duration) && duration > 0 && currentTime >= duration - PROGRESS_END_THRESHOLD_SECONDS);
      const normalizedTime = reachedEnd ? 0 : currentTime;

      const now = Date.now();
      if (
        !force
        && Math.abs(normalizedTime - lastPersistedTimeRef.current) < 1
        && now - lastPersistAtRef.current < PROGRESS_SAVE_INTERVAL_MS
      ) {
        return;
      }

      lastPersistedTimeRef.current = normalizedTime;
      lastPersistAtRef.current = now;
      saveMeetingProgress(meetingId, normalizedTime);
    },
    [meetingId],
  );

  const applyPlaybackRateAndRestoreProgress = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;

    audio.playbackRate = playbackRate;

    if (pendingSeekRef.current !== null) {
      const targetTime = clampSeekTime(pendingSeekRef.current, audio.duration);
      pendingSeekRef.current = null;
      endedRef.current = false;
      audio.currentTime = targetTime;
      hasRestoredProgressRef.current = true;
      persistCurrentProgress(true, audio);
      void Promise.resolve(audio.play?.()).catch(() => {});
      return;
    }

    if (hasRestoredProgressRef.current) return;

    const savedTime = loadSavedProgress(meetingId);
    if (savedTime > 0) {
      const duration = audio.duration;
      if (Number.isFinite(duration) && duration > 0) {
        if (savedTime >= duration - PROGRESS_END_THRESHOLD_SECONDS) {
          audio.currentTime = 0;
          saveMeetingProgress(meetingId, 0);
        } else {
          audio.currentTime = Math.min(savedTime, Math.max(0, duration - 0.5));
        }
      } else {
        audio.currentTime = savedTime;
      }
    }

    hasRestoredProgressRef.current = true;
    lastPersistedTimeRef.current = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    lastPersistAtRef.current = Date.now();
  }, [meetingId, playbackRate, persistCurrentProgress]);

  useImperativeHandle(
    ref,
    () => ({
      seekAndPlay(seconds: number) {
        const targetTime = clampSeekTime(seconds);

        if (state === 'loading') {
          pendingSeekRef.current = targetTime;
          return true;
        }

        if (typeof state !== 'object') {
          return false;
        }

        const audio = audioRef.current;
        if (!audio) {
          pendingSeekRef.current = targetTime;
          return true;
        }

        // If metadata is not yet loaded on a real HTMLMediaElement (readyState === 0),
        // queue the seek so onLoadedMetadata/onCanPlay applies it once seekable.
        if (typeof audio.readyState === 'number' && audio.readyState === 0 && !hasRestoredProgressRef.current) {
          pendingSeekRef.current = targetTime;
          return true;
        }

        pendingSeekRef.current = null;
        endedRef.current = false;
        audio.playbackRate = playbackRate;
        audio.currentTime = clampSeekTime(targetTime, audio.duration);
        hasRestoredProgressRef.current = true;
        persistCurrentProgress(true, audio);
        void Promise.resolve(audio.play?.()).catch(() => {});
        return true;
      },
    }),
    [state, playbackRate, persistCurrentProgress],
  );

  useEffect(() => {
    let active = true;
    hasRestoredProgressRef.current = false;
    pendingSeekRef.current = null;
    endedRef.current = false;
    lastPersistedTimeRef.current = 0;
    lastPersistAtRef.current = 0;
    setSpeedMenuOpen(false);
    setState('loading');

    async function load() {
      try {
        const result = await invoke<MeetingAudio>('get_meeting_audio', {
          meetingId,
          confirm: permissionAttempt > 0,
        });
        if (!active) return;
        setState(result.status === 'ready' ? { src: convertFileSrc(result.path) } : result.status);
      } catch {
        if (active) setState('read_failed');
      }
    }

    void load();
    return () => { active = false; };
  }, [meetingId, permissionAttempt]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.playbackRate = playbackRate;
    }
  }, [playbackRate, state]);

  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      persistCurrentProgress(true, audio);
      audio?.pause();
    };
  }, [state, persistCurrentProgress]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return;
    }
    const handleBeforeUnload = () => {
      persistCurrentProgress(true);
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handleBeforeUnload);
    };
  }, [persistCurrentProgress]);

  useEffect(() => {
    if (!speedMenuOpen || typeof document === 'undefined') return;

    const handlePointerDown = (event: MouseEvent | PointerEvent) => {
      if (speedMenuRef.current && !speedMenuRef.current.contains(event.target as Node)) {
        setSpeedMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSpeedMenuOpen(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [speedMenuOpen]);

  const handleSelectPlaybackRate = (rate: number) => {
    setPlaybackRate(rate);
    savePlaybackRate(rate);
    if (audioRef.current) {
      audioRef.current.playbackRate = rate;
    }
    setSpeedMenuOpen(false);
  };

  return (
    <section
      aria-label={t('meeting.audioPlayback')}
      className="relative z-20 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border bg-card/95 backdrop-blur-sm px-5 py-2.5"
    >
      <span className="text-xs font-semibold tracking-wide text-muted-foreground">{t('meeting.audioPlayback')}</span>
      {typeof state === 'object' ? (
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 sm:max-w-xl">
          <audio
            ref={audioRef}
            aria-label={t('meeting.audioPlayback')}
            className="h-9 w-full min-w-0 flex-1"
            controls
            controlsList="noplaybackrate nodownload"
            preload="metadata"
            src={state.src}
            onLoadedMetadata={applyPlaybackRateAndRestoreProgress}
            onCanPlay={applyPlaybackRateAndRestoreProgress}
            onPlay={() => {
              endedRef.current = false;
              if (audioRef.current) {
                audioRef.current.playbackRate = playbackRate;
              }
            }}
            onTimeUpdate={() => persistCurrentProgress(false)}
            onSeeked={() => {
              endedRef.current = false;
              persistCurrentProgress(true);
            }}
            onPause={() => persistCurrentProgress(true)}
            onEnded={() => {
              endedRef.current = true;
              lastPersistedTimeRef.current = 0;
              lastPersistAtRef.current = Date.now();
              saveMeetingProgress(meetingId, 0);
            }}
            onError={() => setState('playback_failed')}
          />
          <div ref={speedMenuRef} className="relative shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={t('meeting.audioPlaybackSpeed')}
              aria-haspopup="menu"
              aria-expanded={speedMenuOpen}
              className="h-8 min-w-[4.5rem] gap-1 px-2.5 text-xs tabular-nums"
              onClick={() => setSpeedMenuOpen((open) => !open)}
            >
              <span>{formatPlaybackRate(playbackRate)}</span>
              <ChevronDown className="h-3.5 w-3.5 opacity-70" />
            </Button>
            {speedMenuOpen && (
              <div
                role="menu"
                aria-label={t('meeting.audioPlaybackSpeed')}
                className="absolute right-0 top-full z-50 mt-1.5 min-w-[7.5rem] rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-lg"
              >
                {PLAYBACK_SPEED_OPTIONS.map((rate) => {
                  const selected = rate === playbackRate;
                  return (
                    <button
                      key={rate}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      className={`flex w-full items-center justify-between gap-2 rounded-sm px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent hover:text-accent-foreground ${
                        selected ? 'bg-accent/70 font-medium text-accent-foreground' : 'text-popover-foreground'
                      }`}
                      onClick={() => handleSelectPlaybackRate(rate)}
                    >
                      <span className="tabular-nums">
                        {formatPlaybackRate(rate)}
                        {rate === 1 ? ` (${t('meeting.audioPlaybackSpeedNormal')})` : ''}
                      </span>
                      {selected && <Check className="h-3.5 w-3.5 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        <span role="status" className="text-sm text-muted-foreground">
          {t(({
            loading: 'meeting.audioLoading',
            unavailable: 'meeting.audioUnavailable',
            needs_permission: 'meeting.audioNeedsPermission',
            read_failed: 'meeting.audioReadFailed',
            playback_failed: 'meeting.audioPlaybackFailed',
          } as const)[state])}
        </span>
      )}
      {state === 'needs_permission' && (
        <Button type="button" variant="outline" size="sm" onClick={() => {
          setState('loading');
          setPermissionAttempt((attempt) => attempt + 1);
        }}>
          {t('meeting.audioAllowPlayback')}
        </Button>
      )}
      {rightSlot && (
        <div className="ml-auto flex items-center shrink-0">
          {rightSlot}
        </div>
      )}
    </section>
  );
});
