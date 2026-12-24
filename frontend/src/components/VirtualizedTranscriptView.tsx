'use client';

import { useCallback, useRef, useReducer, startTransition, useEffect, useState, memo } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useAutoScroll } from "@/hooks/useAutoScroll";
import { useTranscriptStreaming } from "@/hooks/useTranscriptStreaming";
import { ConfidenceIndicator } from "./ConfidenceIndicator";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { motion } from "framer-motion";
import { TranscriptSegmentData } from "@/types";

export interface VirtualizedTranscriptViewProps {
    /** Transcript segments to display */
    segments: TranscriptSegmentData[];
    /** Whether recording is in progress */
    isRecording?: boolean;
    /** Whether recording is paused */
    isPaused?: boolean;
    /** Whether processing/finalizing transcription */
    isProcessing?: boolean;
    /** Whether stopping */
    isStopping?: boolean;
    /** Whether live transcription is active during recording */
    liveTranscription?: boolean;
    /** Enable streaming effect for latest segment */
    enableStreaming?: boolean;
    /** Show confidence indicators */
    showConfidence?: boolean;
    /** Completely disable auto-scroll behavior (for meeting details page) */
    disableAutoScroll?: boolean;

    // Pagination props (infinite scroll)
    hasMore?: boolean;
    isLoadingMore?: boolean;
    totalCount?: number;
    loadedCount?: number;
    onLoadMore?: () => void;

    /** Called when user clicks a transcript segment to jump/play audio at its timestamp */
    onSegmentClick?: (segment: TranscriptSegmentData) => void;
}

// Threshold for enabling virtualization (below this, use simple rendering)
const VIRTUALIZATION_THRESHOLD = 10;

// Helper function to format seconds as recording-relative time [MM:SS]
function formatRecordingTime(seconds: number | undefined): string {
    if (seconds === undefined) return '[--:--]';

    const totalSeconds = Math.floor(seconds);
    const minutes = Math.floor(totalSeconds / 60);
    const secs = totalSeconds % 60;

    return `[${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}]`;
}

// Helper function to remove filler words and repetitions
function cleanStopWords(text: string): string {
    const stopWords = ['uh', 'um', 'er', 'ah', 'hmm', 'hm', 'eh', 'oh'];

    let cleanedText = text;
    stopWords.forEach(word => {
        const pattern = new RegExp(`\\b${word}\\b[,\\s]*`, 'gi');
        cleanedText = cleanedText.replace(pattern, ' ');
    });

    return cleanedText.replace(/\s+/g, ' ').trim();
}

// Memoized transcript segment component
const TranscriptSegment = memo(function TranscriptSegment({
    segment,
    text,
    isStreaming,
    showConfidence,
    showSpeaker,
    onSegmentClick,
}: {
    segment: TranscriptSegmentData;
    text: string;
    isStreaming: boolean;
    showConfidence: boolean;
    showSpeaker: boolean;
    onSegmentClick?: (segment: TranscriptSegmentData) => void;
}) {
    const { id, timestamp, confidence, speaker, speakerName } = segment;
    const displayText = cleanStopWords(text) || (text.trim() === '' ? '[Silence]' : text);
    const isClickable = Boolean(onSegmentClick);

    const handleClick = () => {
        if (!onSegmentClick) return;
        const selection = typeof window !== 'undefined' ? window.getSelection?.()?.toString() : '';
        if (selection && selection.trim().length > 0) {
            return;
        }
        onSegmentClick(segment);
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (!onSegmentClick) return;
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onSegmentClick(segment);
        }
    };

    return (
        <div
            id={`segment-${id}`}
            className={
                isClickable
                    ? "group mb-1 rounded-[2px] px-3 py-2 border-l-2 border-transparent cursor-pointer transition-colors hover:bg-muted/70 hover:border-l-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/50"
                    : isStreaming
                        ? "group mb-1 rounded-[2px] px-3 py-2 bg-primary/[0.05] border-l-2 border-primary transition-colors"
                        : "group mb-1 rounded-[2px] px-3 py-2 border-l-2 border-transparent hover:bg-muted/45 hover:border-border transition-colors"
            }
            role={isClickable ? "button" : undefined}
            tabIndex={isClickable ? 0 : undefined}
            title={isClickable ? "点击跳转到该时间点播放音频" : undefined}
            onClick={isClickable ? handleClick : undefined}
            onKeyDown={isClickable ? handleKeyDown : undefined}
        >
            <div className="flex items-start gap-3">
                <Tooltip>
                    <TooltipTrigger asChild>
                        <span className="text-[11px] font-mono font-medium text-signal-ink mt-0.5 flex-shrink-0 min-w-[54px] tabular-nums tracking-tight">
                            {formatRecordingTime(timestamp)}
                        </span>
                    </TooltipTrigger>
                    <TooltipContent>
                        {confidence !== undefined && showConfidence && (
                            <ConfidenceIndicator confidence={confidence} showIndicator={showConfidence} />
                        )}
                    </TooltipContent>
                </Tooltip>
                <div className="flex-1 border-l border-border/60 pl-3.5 min-w-0">
                    {showSpeaker && speaker && (
                        <p className="mb-1 font-mono text-[11px] font-medium text-signal-ink">
                            {speakerName || `说话人 ${speaker}`}
                        </p>
                    )}
                    {isStreaming ? (
                        <div>
                            <p className="text-sm text-foreground leading-[1.75]">{displayText}</p>
                        </div>
                    ) : (
                        <p className="text-sm text-foreground leading-[1.75]">{displayText}</p>
                    )}
                </div>
            </div>
        </div>
    );
});

export const VirtualizedTranscriptView: React.FC<VirtualizedTranscriptViewProps> = ({
    segments,
    isRecording = false,
    isPaused = false,
    isProcessing = false,
    isStopping = false,
    liveTranscription = true,
    enableStreaming = false,
    showConfidence = true,
    disableAutoScroll = false,
    hasMore = false,
    isLoadingMore = false,
    totalCount = 0,
    loadedCount = 0,
    onLoadMore,
    onSegmentClick,
}) => {
    // Create scroll ref first - shared between virtualizer and auto-scroll hook
    const scrollRef = useRef<HTMLDivElement>(null);
    // Ref for infinite scroll trigger element
    const loadMoreTriggerRef = useRef<HTMLDivElement>(null);

    // Force re-render without flushSync (avoids React warning)
    const [, rerender] = useReducer((x: number) => x + 1, 0);

    // Setup virtualizer for efficient rendering of large lists
    const virtualizer = useVirtualizer({
        count: segments.length,
        getScrollElement: () => scrollRef.current,
        estimateSize: () => 60, // Estimated height per segment
        overscan: 10, // Render extra items above/below viewport
        onChange: () => {
            startTransition(() => {
                rerender();
            });
        },
    });

    // Custom hook for auto-scrolling (supports both virtualized and non-virtualized)
    useAutoScroll({
        scrollRef,
        segments,
        isRecording,
        isPaused,
        virtualizer,
        virtualizationThreshold: VIRTUALIZATION_THRESHOLD,
        disableAutoScroll,
    });

    // Streaming text effect hook (typewriter animation for new transcripts)
    const { streamingSegmentId, getDisplayText } = useTranscriptStreaming(
        segments,
        isRecording,
        enableStreaming
    );

    // Infinite scroll: IntersectionObserver to trigger loading more
    useEffect(() => {
        if (!onLoadMore || !hasMore || isLoadingMore || isRecording || segments.length === 0) {
            return;
        }

        const triggerElement = loadMoreTriggerRef.current;
        if (!triggerElement) return;

        const observer = new IntersectionObserver(
            (entries) => {
                if (entries[0].isIntersecting && hasMore && !isLoadingMore) {
                    onLoadMore();
                }
            },
            {
                root: null,
                rootMargin: '100px',
                threshold: 0,
            }
        );

        observer.observe(triggerElement);

        return () => observer.disconnect();
    }, [hasMore, isLoadingMore, onLoadMore, isRecording, segments.length]);

    // Scroll-based fallback for fast scrolling
    useEffect(() => {
        if (!onLoadMore || !hasMore || isLoadingMore || isRecording) return;

        const scrollElement = scrollRef.current;
        if (!scrollElement) return;

        let ticking = false;

        const handleScroll = () => {
            if (ticking || isLoadingMore || !hasMore) return;

            ticking = true;
            requestAnimationFrame(() => {
                const { scrollTop, scrollHeight, clientHeight } = scrollElement;
                const scrollBottom = scrollHeight - scrollTop - clientHeight;

                // Trigger load when within 200px of bottom
                if (scrollBottom < 200 && hasMore && !isLoadingMore) {
                    onLoadMore();
                }
                ticking = false;
            });
        };

        scrollElement.addEventListener('scroll', handleScroll, { passive: true });
        return () => scrollElement.removeEventListener('scroll', handleScroll);
    }, [onLoadMore, hasMore, isLoadingMore, isRecording]);

    // Use simple rendering for small lists, virtualization for large lists
    const useVirtualization = segments.length >= VIRTUALIZATION_THRESHOLD;

    return (
        <div ref={scrollRef} className="flex flex-col h-full overflow-y-auto custom-scrollbar px-3 py-2">
            {/* Content */}
            <div className={isRecording ? 'pt-1' : ''}>
            {segments.length === 0 ? (
                // Empty state — 仪器待机铭牌
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="mx-auto mt-10 max-w-md text-center"
                >
                    {isRecording ? (
                        <>
                            <div className="flex items-center justify-center mb-4">
                                <div className={`hw-led !w-3 !h-3 ${isPaused ? 'bg-amber-500' : 'bg-primary animate-led-blink'}`} />
                            </div>
                            <p className="font-mono text-xs tracking-[0.18em] text-muted-foreground mb-2">
                                {isPaused ? 'HOLD' : 'LISTENING'}
                            </p>
                            <p className="text-base font-semibold text-foreground">
                                {isPaused
                                    ? '录音已暂停'
                                    : liveTranscription
                                        ? '正在聆听语音…'
                                        : '正在录音（纯录音模式）'}
                            </p>
                            <p className="text-xs mt-2 text-muted-foreground">
                                {isPaused
                                    ? '点击继续以恢复录音'
                                    : liveTranscription
                                        ? '说话即可看到实时转录'
                                        : '录音结束后将保存到会议笔记'}
                            </p>
                        </>
                    ) : (
                        <div className="rounded-[4px] border border-border bg-card/70 px-6 py-8 shadow-[var(--panel-shadow)]">
                            {/* 磁带尺刻度装饰 */}
                            <div
                                className="h-3 w-full mb-6 opacity-45"
                                aria-hidden="true"
                                style={{
                                    backgroundImage:
                                        'repeating-linear-gradient(to right, hsl(var(--foreground)) 0, hsl(var(--foreground)) 1px, transparent 1px, transparent 8px)',
                                    maskImage: 'linear-gradient(to bottom, black 40%, transparent 40%), linear-gradient(to bottom, black 100%, transparent 100%)',
                                }}
                            />
                            <div className="hw-label mb-3">Standby · 磁带就绪</div>
                            <p className="font-display text-xl font-bold tracking-tight text-foreground">欢迎使用 Meetily！</p>
                            <p className="text-xs mt-2 text-muted-foreground">开始录音即可看到实时转录</p>
                            <div className="mt-5 inline-flex items-center gap-2 rounded-[2px] bg-muted px-2.5 py-1 font-mono text-[10px] tracking-wider text-muted-foreground">
                                <span className="hw-led !w-1.5 !h-1.5 bg-emerald-500" />
                                PRESS REC TO START
                            </div>
                        </div>
                    )}
                </motion.div>
            ) : useVirtualization ? (
                // Virtualized rendering for large lists
                <>
                    <div
                        style={{
                            height: virtualizer.getTotalSize(),
                            width: "100%",
                            position: "relative",
                        }}
                    >
                        {virtualizer.getVirtualItems().map((virtualRow) => {
                            const segment = segments[virtualRow.index];
                            const isStreaming = streamingSegmentId === segment.id;
                            const previousSpeaker = segments[virtualRow.index - 1]?.speaker;
                            const showSpeaker = Boolean(segment.speaker) && segment.speaker !== previousSpeaker;

                            return (
                                <div
                                    key={segment.id}
                                    data-index={virtualRow.index}
                                    ref={virtualizer.measureElement}
                                    style={{
                                        position: "absolute",
                                        top: 0,
                                        left: 0,
                                        width: "100%",
                                        transform: `translateY(${virtualRow.start}px)`,
                                    }}
                                >
                                    <TranscriptSegment
                                        segment={segment}
                                        text={getDisplayText(segment)}
                                        isStreaming={isStreaming}
                                        showConfidence={showConfidence}
                                        showSpeaker={showSpeaker}
                                        onSegmentClick={!isRecording ? onSegmentClick : undefined}
                                    />
                                </div>
                            );
                        })}
                    </div>

                    {/* Infinite scroll trigger and loading indicator */}
                    {(hasMore || isLoadingMore) && !isRecording && segments.length > 0 && (
                        <div ref={loadMoreTriggerRef} className="flex justify-center items-center py-4 mt-2">
                            {isLoadingMore ? (
                                <div className="flex items-center gap-2 text-muted-foreground">
                                    <div className="w-4 h-4 border-2 border-border border-t-primary rounded-full animate-spin" />
                                    <span className="text-sm">加载更多…</span>
                                </div>
                            ) : hasMore && totalCount > 0 ? (
                                <span className="text-sm text-muted-foreground">
                                    Showing {loadedCount} of {totalCount} segments
                                </span>
                            ) : null}
                        </div>
                    )}

                    {/* Listening indicator when recording */}
                    {!isStopping && isRecording && !isPaused && !isProcessing && segments.length > 0 && (
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="flex items-center gap-2 mt-4 text-muted-foreground"
                        >
                            <div className="hw-led !w-1.5 !h-1.5 bg-primary animate-led-blink"></div>
                            <span className="text-sm">聆听中…</span>
                        </motion.div>
                    )}
                </>
            ) : (
                // Simple rendering for small lists (better animations)
                <>
                    <div className="space-y-1">
                        {segments.map((segment, index) => {
                            const isStreaming = streamingSegmentId === segment.id;
                            const previousSpeaker = segments[index - 1]?.speaker;
                            const showSpeaker = Boolean(segment.speaker) && segment.speaker !== previousSpeaker;

                            return (
                                <motion.div
                                    key={segment.id}
                                    initial={{ opacity: 0, y: 5 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{ duration: 0.15 }}
                                >
                                    <TranscriptSegment
                                        segment={segment}
                                        text={getDisplayText(segment)}
                                        isStreaming={isStreaming}
                                        showConfidence={showConfidence}
                                        showSpeaker={showSpeaker}
                                        onSegmentClick={!isRecording ? onSegmentClick : undefined}
                                    />
                                </motion.div>
                            );
                        })}
                    </div>

                    {/* Infinite scroll trigger (for small lists that grow) */}
                    {(hasMore || isLoadingMore) && !isRecording && segments.length > 0 && (
                        <div ref={loadMoreTriggerRef} className="flex justify-center items-center py-4 mt-2">
                            {isLoadingMore ? (
                                <div className="flex items-center gap-2 text-muted-foreground">
                                    <div className="w-4 h-4 border-2 border-border border-t-primary rounded-full animate-spin" />
                                    <span className="text-sm">加载更多…</span>
                                </div>
                            ) : hasMore && totalCount > 0 ? (
                                <span className="text-sm text-muted-foreground">
                                    Showing {loadedCount} of {totalCount} segments
                                </span>
                            ) : null}
                        </div>
                    )}

                    {/* Listening indicator when recording */}
                    {!isStopping && isRecording && !isPaused && !isProcessing && segments.length > 0 && (
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            className="flex items-center gap-2 mt-4 text-muted-foreground"
                        >
                            <div className="hw-led !w-1.5 !h-1.5 bg-primary animate-led-blink"></div>
                            <span className="text-sm">聆听中…</span>
                        </motion.div>
                    )}
                </>
            )}
            </div>
        </div>
    );
};
