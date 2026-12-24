'use client';

import { useState } from 'react';
import { Globe, Pin } from 'lucide-react';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { LanguagePickerPopover } from '@/components/LanguagePickerPopover';
import { useRecentLanguages } from '@/hooks/useRecentLanguages';
import { labelForCode } from '@/lib/summary-languages';

export function SummaryLanguageSettings() {
  const { recents, pinned, addRecent, removeRecent, setPinned } = useRecentLanguages();
  const [pickerOpen, setPickerOpen] = useState(false);

  const togglePin = (code: string) => {
    setPinned(pinned === code ? null : code);
  };

  return (
    <div className="hw-panel p-5 relative">
      <div className="flex items-start gap-3.5 mb-4">
        <div className="w-9 h-9 rounded-lg bg-primary/15 border border-primary/25 flex items-center justify-center text-signal-ink shrink-0 mt-0.5">
          <Globe className="w-4 h-4" />
        </div>
        <div>
          <h3 className="text-base font-semibold text-foreground">摘要语言</h3>
          <p className="text-sm text-muted-foreground mt-0.5">
            固定一种语言作为新会议的默认摘要语言；未固定的语言会保留在摘要生成器中以便快速切换。
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {recents.map((code) => {
          const isPinned = pinned === code;
          return (
            <span
              key={code}
              className={`inline-flex items-center rounded-full border text-sm overflow-hidden transition-colors ${
                isPinned
                  ? 'bg-primary/15 border-primary/30 text-signal-ink'
                  : 'bg-secondary border-border text-foreground hover:border-foreground/30'
              }`}
            >
              <button
                type="button"
                aria-label={isPinned ? `取消固定 ${labelForCode(code)} 为默认` : `固定 ${labelForCode(code)} 为默认`}
                aria-pressed={isPinned}
                title={isPinned ? '点击取消默认语言' : '点击设为默认语言'}
                onClick={() => togglePin(code)}
                className={`flex items-center gap-1.5 pl-3 pr-2 py-1.5 hover:bg-accent/50 transition-colors ${
                  isPinned ? 'text-signal-ink font-medium' : 'text-foreground'
                }`}
              >
                <Pin
                  size={13}
                  className={isPinned ? 'text-signal-ink' : 'text-muted-foreground'}
                  fill={isPinned ? 'currentColor' : 'none'}
                />
                {labelForCode(code)}
              </button>
              <button
                type="button"
                aria-label={`移除 ${labelForCode(code)}`}
                onClick={() => removeRecent(code)}
                className={`pr-2.5 pl-1 py-1.5 leading-none transition-colors ${
                  isPinned
                    ? 'text-signal-ink hover:text-signal-ink dark:hover:text-signal-ink'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                ×
              </button>
            </span>
          );
        })}

        <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={recents.length >= 5}
              className="inline-flex items-center gap-1 rounded-full border border-dashed border-input bg-muted/50 px-3.5 py-1.5 text-sm text-muted-foreground hover:border-primary/30 hover:text-foreground hover:bg-accent/60 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
            >
              ＋ 添加语言
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-auto p-0 border-0 shadow-none bg-transparent">
            <LanguagePickerPopover
              mode="settings"
              value={null}
              onChange={(code) => {
                if (code) addRecent(code);
                setPickerOpen(false);
              }}
              onClose={() => setPickerOpen(false)}
            />
          </PopoverContent>
        </Popover>
      </div>

      <p className="text-xs text-muted-foreground mt-3.5">
        {pinned
          ? `当前默认：${labelForCode(pinned)}（再次点击可取消默认，最多保留 5 个快捷语言）`
          : '点击任意语言标签可将其设为默认摘要语言，最多支持 5 个快捷切换项。'}
      </p>
    </div>
  );
}
