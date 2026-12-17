'use client';

import React, { createContext, useContext, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';

interface OnboardingStatus {
  version: string;
  completed: boolean;
  current_step: number;
  model_status: {
    parakeet: string;
    summary: string;
    selected_summary_model?: string;
  };
  last_updated: string;
}

async function initializeDatabase() {
  if (!await invoke<boolean>('check_first_launch')) return;

  // Check Homebrew (macOS only)
  if (typeof navigator !== 'undefined' && navigator.platform?.toLowerCase().includes('mac')) {
    const homebrewDbPath = '/usr/local/var/meetily/meeting_minutes.db';
    try {
      const homebrewCheck = await invoke<{ exists: boolean; size: number } | null>(
        'check_homebrew_database',
        { path: homebrewDbPath }
      );

      if (homebrewCheck?.exists) {
        console.log('[OnboardingContext] Found Homebrew database, importing');
        await invoke('import_and_initialize_database', { legacyDbPath: homebrewDbPath });
        return;
      }
    } catch (e) {
      console.log('[OnboardingContext] Homebrew check failed, continuing:', e);
    }
  }

  // Check default legacy database location
  try {
    const legacyPath = await invoke<string | null>('check_default_legacy_database');
    if (legacyPath) {
      console.log('[OnboardingContext] Found legacy database, importing');
      await invoke('import_and_initialize_database', { legacyDbPath: legacyPath });
      return;
    }
  } catch (e) {
    console.log('[OnboardingContext] Legacy check failed, continuing:', e);
  }

  // No legacy database found - initialize fresh
  console.log('[OnboardingContext] No legacy database found, initializing fresh');
  await invoke('initialize_fresh_database');
}

const OnboardingContext = createContext<(() => Promise<void>) | null>(null);

export function OnboardingProvider({ children }: { children: React.ReactNode }) {
  const databaseInitialization = useRef<Promise<void>>();

  const ensureDatabase = () => {
    databaseInitialization.current ??= initializeDatabase().catch(error => {
      databaseInitialization.current = undefined;
      throw error;
    });
    return databaseInitialization.current;
  };

  useEffect(() => {
    ensureDatabase().catch(error => console.error('Failed to initialize database:', error));
  }, []);

  const completeOnboarding = async () => {
    await ensureDatabase();
    const previous = await invoke<OnboardingStatus | null>('get_onboarding_status');
    await invoke('save_onboarding_status_cmd', {
      status: {
        version: previous?.version ?? '1.0',
        completed: true,
        current_step: 4,
        model_status: previous?.model_status ?? { parakeet: 'not_downloaded', summary: 'not_downloaded' },
        last_updated: new Date().toISOString(),
      },
    });
  };

  return <OnboardingContext.Provider value={completeOnboarding}>{children}</OnboardingContext.Provider>;
}

export function useCompleteOnboarding() {
  const completeOnboarding = useContext(OnboardingContext);
  if (!completeOnboarding) throw new Error('useCompleteOnboarding must be used within OnboardingProvider');
  return completeOnboarding;
}
