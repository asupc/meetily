import React from 'react';
import { Upload } from 'lucide-react';
import { getAudioFormatsDisplayList } from '@/constants/audioFormats';

interface ImportDropOverlayProps {
  visible: boolean;
}

export function ImportDropOverlay({ visible }: ImportDropOverlayProps) {
  if (!visible) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm
                 flex items-center justify-center pointer-events-none
                 transition-opacity duration-200"
    >
      <div className="rounded-[6px] border-2 border-dashed border-[#ff6b2c] bg-[#16181b]
                      px-16 py-12 text-center shadow-[0_24px_64px_rgba(0,0,0,0.5)]">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-[4px] bg-[#ff6b2c] text-[#16181b]">
          <Upload className="h-7 w-7" />
        </div>
        <p className="font-display text-xl font-semibold text-white">拖入音频文件以导入</p>
        <p className="mt-2 font-mono text-xs tracking-wider text-[#ff9b73]">{getAudioFormatsDisplayList()}</p>
      </div>
    </div>
  );
}
