import React, { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Mic, Volume2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { OnboardingContainer } from '../OnboardingContainer';
import { PermissionRow } from '../shared';
import type { OnboardingPermissions, PermissionStatus } from '@/types/onboarding';

export function PermissionsStep({ onFinish, finishing }: { onFinish: () => void; finishing: boolean }) {
  const [permissions, setPermissions] = useState<OnboardingPermissions>({
    microphone: 'not_determined',
    systemAudio: 'not_determined',
  });
  const [isPending, setIsPending] = useState(false);

  const setPermissionStatus = (permission: keyof OnboardingPermissions, status: PermissionStatus) => {
    setPermissions(previous => ({ ...previous, [permission]: status }));
  };

  // Request microphone permission
  const handleMicrophoneAction = async () => {
    if (permissions.microphone === 'denied') {
      // Try to open system settings
      try {
        await invoke('open_system_settings');
      } catch {
        alert('请在“系统偏好设置 > 安全性与隐私 > 麦克风”中启用麦克风访问权限');
      }
      return;
    }

    setIsPending(true);
    try {
      console.log('[PermissionsStep] Triggering microphone permission...');
      const granted = await invoke<boolean>('trigger_microphone_permission');
      console.log('[PermissionsStep] Microphone permission result:', granted);

      if (granted) {
        setPermissionStatus('microphone', 'authorized');
      } else {
        // Permission was denied or dialog was dismissed
        setPermissionStatus('microphone', 'denied');
      }
    } catch (err) {
      console.error('[PermissionsStep] Failed to request microphone permission:', err);
      setPermissionStatus('microphone', 'denied');
    } finally {
      setIsPending(false);
    }
  };

  // Request system audio permission
  const handleSystemAudioAction = async () => {
    if (permissions.systemAudio === 'denied') {
      // Try to open system settings
      try {
        await invoke('open_system_settings');
      } catch {
        alert('请在“系统设置 → 隐私与安全性 → 音频捕获”中启用音频捕获权限');
      }
      return;
    }

    setIsPending(true);
    try {
      console.log('[PermissionsStep] Triggering Audio Capture permission...');
      // Backend creates Core Audio tap, captures audio, and verifies it's not silence
      // Returns true if permission granted and audio verified, false if denied (silence)
      const granted = await invoke<boolean>('trigger_system_audio_permission_command');
      console.log('[PermissionsStep] System audio permission result:', granted);

      if (granted) {
        setPermissionStatus('systemAudio', 'authorized');
        console.log('[PermissionsStep] Audio Capture permission verified - audio is not silence');
      } else {
        // Permission was denied (audio is silence)
        setPermissionStatus('systemAudio', 'denied');
        console.log('[PermissionsStep] Audio Capture permission denied - audio is silence');
      }
    } catch (err) {
      console.error('[PermissionsStep] Failed to request system audio permission:', err);
      setPermissionStatus('systemAudio', 'denied');
    } finally {
      setIsPending(false);
    }
  };

  const allPermissionsGranted =
    permissions.microphone === 'authorized' &&
    permissions.systemAudio === 'authorized';

  return (
    <OnboardingContainer
      title="授予权限"
      description="Meetily 需要访问麦克风和系统音频才能录制会议"
    >
      <div className="max-w-lg mx-auto space-y-6">
        {/* Permission Rows */}
        <div className="space-y-4">
          {/* Microphone */}
          <PermissionRow
            icon={<Mic className="w-5 h-5" />}
            title="麦克风"
            description="用于在会议中捕获你的声音"
            status={permissions.microphone}
            isPending={isPending || finishing}
            onAction={handleMicrophoneAction}
          />

          {/* System Audio */}
          <PermissionRow
            icon={<Volume2 className="w-5 h-5" />}
            title="系统音频"
            description="点击“启用”以授予音频捕获权限"
            status={permissions.systemAudio}
            isPending={isPending || finishing}
            onAction={handleSystemAudioAction}
          />
        </div>

        {/* Action Buttons */}
        <div className="flex flex-col gap-3 pt-4">
          <Button onClick={onFinish} disabled={isPending || finishing || !allPermissionsGranted} className="w-full h-11">
            完成设置
          </Button>

          <button
            onClick={onFinish}
            disabled={isPending || finishing}
            className="text-sm text-muted-foreground hover:text-foreground transition-colors"
          >
            稍后再设置
          </button>

          {!allPermissionsGranted && (
            <p className="text-xs text-center text-muted-foreground">
              没有权限将无法录音。你也可以稍后在设置中授予。
            </p>
          )}
        </div>
      </div>
    </OnboardingContainer>
  );
}
