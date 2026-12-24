import React from 'react';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import type { PermissionRowProps } from '@/types/onboarding';

export function PermissionRow({ icon, title, description, status, isPending = false, onAction }: PermissionRowProps) {
  const isAuthorized = status === 'authorized';
  const isDenied = status === 'denied';
  const isChecking = isPending;

  const getButtonText = () => {
    if (isChecking) return '正在检查…';
    if (isDenied) return '打开设置';
    return '启用';
  };

  return (
    <div
      className={cn(
        'flex items-center justify-between rounded-[3px] border px-4 py-4',
        'transition-all duration-150',
        isAuthorized ? 'border-emerald-500/50 bg-emerald-500/[0.06]' : isDenied ? 'border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40' : 'bg-muted/40 border-border'
      )}
    >
      {/* Left side: Icon + Info */}
      <div className="flex items-center gap-3 flex-1 min-w-0">
        {/* Icon */}
        <div
          className={cn(
            'flex size-9 items-center justify-center rounded-[3px] flex-shrink-0',
            isAuthorized ? 'bg-emerald-500/15' : isDenied ? 'bg-red-100 dark:bg-red-950/60' : 'bg-card border border-border'
          )}
        >
          <div className={cn(isAuthorized ? 'text-foreground' : isDenied ? 'text-red-500' : 'text-muted-foreground')}>{icon}</div>
        </div>

        {/* Title + Description */}
        <div className="min-w-0 flex-1">
          <div className="font-medium truncate text-foreground">{title}</div>
          <div className="text-sm text-muted-foreground">
            {isAuthorized ? (
              <span className="text-green-600 dark:text-green-400 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                已授权
              </span>
            ) : isDenied ? (
              <span className="text-red-500 flex items-center gap-1">
                <XCircle className="w-3.5 h-3.5" />
                已拒绝，请在系统设置中授予权限
              </span>
            ) : (
              <span>{description}</span>
            )}
          </div>
        </div>
      </div>

      {/* Right side: Action button or checkmark */}
      <div className="flex items-center gap-2 flex-shrink-0 ml-3">
        {!isAuthorized && (
          <Button
            variant={isDenied ? "destructive" : "outline"}
            size="sm"
            onClick={onAction}
            disabled={isChecking}
            className="min-w-[100px]"
          >
            {isChecking && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {getButtonText()}
          </Button>
        )}
        {isAuthorized && (
          <div className="flex size-8 items-center justify-center rounded-full bg-green-100 dark:bg-green-950/60">
            <CheckCircle2 className="w-4 h-4 text-green-600 dark:text-green-400" />
          </div>
        )}
      </div>
    </div>
  );
}
