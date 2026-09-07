'use client';

import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import type { SaveState } from '@/lib/hooks/use-auto-save-state';

interface SaveIndicatorProps {
  state: SaveState;
  className?: string;
}

/**
 * Save-state affordance for the auto-saving detail panes (desktop headers and
 * `MobileEntityDetailLayout`). Idle keeps the "Saved" label mounted at zero
 * opacity so it fades out instead of popping, and so the header doesn't reflow.
 */
export function SaveIndicator({ state, className }: SaveIndicatorProps) {
  const t = useTranslations('common');
  const isSaving = state === 'saving';
  const isIdle = state === 'idle';

  return (
    <span
      role="status"
      aria-live="polite"
      aria-hidden={isIdle}
      className={cn(
        'flex shrink-0 items-center gap-1.5 text-[11px] leading-none text-muted-foreground',
        'transition-opacity duration-300 pointer-events-none select-none',
        isIdle ? 'opacity-0' : 'opacity-100',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'h-1.5 w-1.5 rounded-full',
          isSaving ? 'bg-muted-foreground/60 animate-pulse' : 'bg-emerald-500',
        )}
      />
      {isSaving ? t('saving') : t('saved')}
    </span>
  );
}
