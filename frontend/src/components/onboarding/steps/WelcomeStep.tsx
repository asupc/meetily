import React from 'react';
import { Lock, Sparkles, Cpu } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { OnboardingContainer } from '../OnboardingContainer';

export function WelcomeStep({ onContinue, disabled }: { onContinue: () => void; disabled: boolean }) {
  const features = [
    {
      icon: Lock,
      title: '数据始终保存在你的设备上',
      code: 'SPEC-01',
    },
    {
      icon: Sparkles,
      title: '智能摘要与洞察',
      code: 'SPEC-02',
    },
    {
      icon: Cpu,
      title: '支持离线转录与摘要',
      code: 'SPEC-03',
    },
  ];

  return (
    <OnboardingContainer
      title="欢迎使用 Meetily"
      description="录制会议、转录音频和生成摘要。"
    >
      <div className="flex flex-col space-y-6">
        <div className="w-full rounded-[3px] border border-border divide-y divide-border overflow-hidden">
          {features.map((feature, index) => {
            const Icon = feature.icon;
            return (
              <div key={index} className="flex items-center gap-3.5 px-4 py-3.5 bg-muted/30">
                <span className="font-mono text-[10px] tracking-wider text-muted-foreground w-14 shrink-0">
                  {feature.code}
                </span>
                <div className="flex h-7 w-7 items-center justify-center rounded-[3px] bg-primary/12 text-signal-ink shrink-0">
                  <Icon className="w-3.5 h-3.5" />
                </div>
                <p className="text-sm font-medium text-foreground">{feature.title}</p>
              </div>
            );
          })}
        </div>

        {/* CTA Section */}
        <div className="w-full space-y-2.5">
          <Button
            onClick={onContinue}
            disabled={disabled}
            className="w-full h-11 text-sm"
          >
            开始使用
          </Button>
          <div className="flex justify-between font-mono text-[9px] tracking-[0.14em] text-muted-foreground/70 px-0.5">
            <span>LOCAL-FIRST AUDIO</span>
            <span>PRESS TO INITIALIZE</span>
          </div>
        </div>
      </div>
    </OnboardingContainer>
  );
}
