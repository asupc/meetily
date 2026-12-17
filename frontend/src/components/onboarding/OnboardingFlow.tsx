import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useCompleteOnboarding } from '@/contexts/OnboardingContext';
import { WelcomeStep, PermissionsStep } from './steps';

interface OnboardingFlowProps {
  onComplete: () => void;
}

export function OnboardingFlow({ onComplete }: OnboardingFlowProps) {
  const completeOnboarding = useCompleteOnboarding();
  const [isMac, setIsMac] = useState<boolean | null>(null);
  const [showPermissions, setShowPermissions] = useState(false);
  const [finishing, setFinishing] = useState(false);

  useEffect(() => {
    import('@tauri-apps/plugin-os')
      .then(({ platform }) => setIsMac(platform() === 'macos'))
      .catch(() => setIsMac(navigator.userAgent.includes('Mac')));
  }, []);

  const finish = async () => {
    setFinishing(true);
    try {
      await completeOnboarding();
      onComplete();
    } catch (error) {
      console.error('Failed to complete onboarding:', error);
      toast.error('无法完成设置，请重试。');
      setFinishing(false);
    }
  };

  return showPermissions ? (
    <PermissionsStep onFinish={finish} finishing={finishing} />
  ) : (
    <WelcomeStep
      disabled={isMac === null || finishing}
      onContinue={() => isMac ? setShowPermissions(true) : void finish()}
    />
  );
}
