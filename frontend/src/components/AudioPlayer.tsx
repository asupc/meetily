"use client";

import { useEffect, useRef, useState } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';

type MeetingAudio =
  | { status: 'unavailable' | 'needs_permission' }
  | { status: 'ready'; path: string };

type PlayerState = Exclude<MeetingAudio['status'], 'ready'>
  | 'loading' | 'read_failed' | 'playback_failed'
  | { src: string };

export function AudioPlayer({ meetingId }: { meetingId: string }) {
  const [state, setState] = useState<PlayerState>('loading');
  const [permissionAttempt, setPermissionAttempt] = useState(0);
  const audioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    let active = true;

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
    return () => { audio?.pause(); };
  }, [state]);

  return (
    <section aria-label={t('meeting.audioPlayback')} className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-background px-4 py-2">
      <span className="text-sm font-medium text-foreground">{t('meeting.audioPlayback')}</span>
      {typeof state === 'object' ? (
        <audio
          ref={audioRef}
          aria-label={t('meeting.audioPlayback')}
          className="h-9 w-full min-w-0 sm:max-w-lg sm:flex-1"
          controls
          preload="metadata"
          src={state.src}
          onError={() => setState('playback_failed')}
        />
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
    </section>
  );
}
