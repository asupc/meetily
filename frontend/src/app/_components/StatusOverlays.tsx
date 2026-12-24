interface StatusOverlaysProps {
  isProcessing: boolean;      // Processing transcription after recording stops
  isSaving: boolean;          // Saving transcript to database
  sidebarCollapsed?: boolean; // 保留兼容旧调用，新布局不再依赖侧边栏宽度偏移
}

function StatusOverlay({ show, message }: { show: boolean; message: string }) {
  if (!show) return null;

  return (
    <div className="flex items-center gap-2.5 rounded-[3px] bg-[#16181b] text-[#f5f4f0] border border-[#34373d] px-3 py-2 shadow-[0_4px_16px_rgba(0,0,0,0.25)]">
      <div className="h-3 w-3 animate-spin rounded-[1px] border-2 border-primary border-t-transparent" />
      <span className="text-xs font-medium">{message}</span>
    </div>
  );
}

// Main exported component - renders processing/saving status plates at bottom-right of workbench
export function StatusOverlays({ isProcessing, isSaving }: StatusOverlaysProps) {
  if (!isProcessing && !isSaving) return null;

  return (
    <div className="pointer-events-none absolute bottom-5 right-5 z-20 flex flex-col items-end gap-2">
      <StatusOverlay show={isProcessing} message="正在完成转录…" />
      <StatusOverlay show={isSaving} message="正在保存转录…" />
    </div>
  );
}
