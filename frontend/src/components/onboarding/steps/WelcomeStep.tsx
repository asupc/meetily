import React from 'react';
import { Lock, Sparkles, Cpu } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { OnboardingContainer } from '../OnboardingContainer';

export function WelcomeStep({ onContinue, disabled }: { onContinue: () => void; disabled: boolean }) {
  const features = [
    {
      icon: Lock,
      title: '数据始终保存在你的设备上',
    },
    {
      icon: Sparkles,
      title: '智能摘要与洞察',
    },
    {
      icon: Cpu,
      title: '支持离线转录与摘要',
    },
  ];

  return (
    <OnboardingContainer
      title="欢迎使用 Meetily"
      description="录制会议、转录音频和生成摘要。"
    >
      <div className="flex flex-col items-center space-y-10">
        {/* Divider */}
        <div className="w-16 h-px bg-border" />

        {/* Features Card */}
        <div className="w-full max-w-md bg-background rounded-lg border border-border shadow-sm p-6 space-y-4">
          {features.map((feature, index) => {
            const Icon = feature.icon;
            return (
              <div key={index} className="flex items-start gap-3">
                <div className="flex-shrink-0 mt-0.5">
                  <div className="w-5 h-5 rounded-full bg-muted flex items-center justify-center">
                    <Icon className="w-3 h-3 text-foreground" />
                  </div>
                </div>
                <p className="text-sm text-foreground leading-relaxed">{feature.title}</p>
              </div>
            );
          })}
        </div>

        {/* CTA Section */}
        <div className="w-full max-w-xs space-y-3">
          <Button
            onClick={onContinue}
            disabled={disabled}
            className="w-full h-11 bg-foreground hover:bg-foreground/90 text-background"
          >
            开始使用
          </Button>
        </div>
      </div>
    </OnboardingContainer>
  );
}
