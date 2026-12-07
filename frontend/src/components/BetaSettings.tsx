"use client"

import { Switch } from "./ui/switch"
import { FlaskConical, AlertCircle } from "lucide-react"
import { useConfig } from "@/contexts/ConfigContext"
import {
  BetaFeatureKey,
  BETA_FEATURE_NAMES,
  BETA_FEATURE_DESCRIPTIONS
} from "@/types/betaFeatures"

export function BetaSettings() {
  const { betaFeatures, toggleBetaFeature } = useConfig();

  // Define feature order for display (allows custom ordering)
  const featureOrder: BetaFeatureKey[] = ['importAndRetranscribe'];

  return (
    <div className="space-y-6">
      {/* Amber Warning Banner */}
      <div className="flex items-start gap-3 p-4 bg-amber-500/10 border border-amber-500/30 rounded-xl">
        <AlertCircle className="h-5 w-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
        <div className="text-sm text-amber-800 dark:text-amber-300">
          <p className="font-semibold">实验性测试功能</p>
          <p className="mt-1 text-xs leading-relaxed opacity-90">
            以下功能仍处于测试阶段，可能会出现偶发异常。欢迎开启体验并反馈使用问题。
          </p>
        </div>
      </div>

      {/* Dynamic Feature Toggles - Automatically renders all features */}
      {featureOrder.map((featureKey) => {
        const isEnabled = betaFeatures[featureKey];
        return (
          <div
            key={featureKey}
            className="bg-card rounded-xl border border-border p-6 shadow-sm"
          >
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-start gap-3.5 min-w-0 flex-1">
                <div className="w-9 h-9 rounded-lg bg-amber-500/15 border border-amber-500/25 flex items-center justify-center text-amber-600 dark:text-amber-400 shrink-0 mt-0.5">
                  <FlaskConical className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base font-semibold text-foreground">
                      {BETA_FEATURE_NAMES[featureKey]}
                    </h3>
                    <span className="px-2 py-0.5 text-xs font-medium bg-amber-500/15 border border-amber-500/30 text-amber-700 dark:text-amber-300 rounded-full">
                      BETA
                    </span>
                  </div>
                  <p className="text-sm text-muted-foreground mt-1">
                    {BETA_FEATURE_DESCRIPTIONS[featureKey]}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <span className={`text-xs font-medium ${isEnabled ? 'text-blue-600 dark:text-blue-400' : 'text-muted-foreground'}`}>
                  {isEnabled ? '已开启' : '已关闭'}
                </span>
                <Switch
                  checked={isEnabled}
                  onCheckedChange={(checked) => toggleBetaFeature(featureKey, checked)}
                />
              </div>
            </div>
          </div>
        );
      })}

      {/* Info Box */}
      <div className="p-4 bg-blue-500/10 border border-blue-500/25 rounded-xl">
        <p className="text-xs text-blue-800 dark:text-blue-300 leading-relaxed">
          <strong>说明：</strong>关闭测试功能后，相关入口会被隐藏，已有的会议记录与转录内容不会受到影响。
        </p>
      </div>
    </div>
  );
}
