import React from 'react';
import type { OnboardingContainerProps } from '@/types/onboarding';

export function OnboardingContainer({ title, description, children }: OnboardingContainerProps) {
  return (
    <div className="fixed inset-0 bg-muted flex items-center justify-center z-50 overflow-hidden">
      <div className="w-full max-w-2xl h-full max-h-screen flex flex-col px-6 py-6">
        {/* Header - Fixed */}
        <div className="mb-4 text-center space-y-3 flex-shrink-0">
          <h1 className="text-4xl font-semibold text-foreground animate-fade-in-up">{title}</h1>
          {description && (
            <p className="text-base text-muted-foreground max-w-md mx-auto animate-fade-in-up delay-75">
              {description}
            </p>
          )}
        </div>

        {/* Content - Scrollable */}
        <div className="flex-1 overflow-y-auto pr-2">
          <div className="space-y-6">{children}</div>
        </div>
      </div>
    </div>
  );
}
