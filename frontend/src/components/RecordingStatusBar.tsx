'use client';

import { motion } from 'framer-motion';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import { useEffect, useState } from 'react';

interface RecordingStatusBarProps {
  isPaused?: boolean;
}

export const RecordingStatusBar: React.FC<RecordingStatusBarProps> = ({ isPaused = false }) => {
  const { activeDuration } = useRecordingState();

  const [displaySeconds, setDisplaySeconds] = useState(0);

  useEffect(() => {
    if (activeDuration !== null) {
      setDisplaySeconds(Math.floor(activeDuration));
    }
  }, [activeDuration]);

  const formatDuration = (seconds: number): string => {
    const h = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    return `${h.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: -8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -8 }}
      transition={{ duration: 0.18 }}
      className="flex items-center justify-between gap-3 px-3 py-1.5 bg-muted/70 border border-border rounded-[3px]"
    >
      <div className="flex items-center gap-2">
        <span className={`hw-led ${isPaused ? 'bg-amber-500' : 'bg-primary animate-led-blink'}`} />
        <span className="hw-label text-foreground/80">{isPaused ? 'HOLD · 已暂停' : 'RUN · 走带中'}</span>
      </div>
      <span className="font-mono text-xs tabular-nums font-semibold text-signal-ink">
        {formatDuration(displaySeconds)}
      </span>
    </motion.div>
  );
};
