import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

import { LOGIN_COLORS } from '../loginDesignTokens';
import { useViewportSize } from '../LoginStage';
import { shibaStatusRect } from './shibaStageLayout';

export function ShibaSplashStatus({
  title,
  progress,
  details,
  skipTransition,
}: {
  title: string;
  progress: number | null;
  details?: ReactNode;
  skipTransition?: boolean;
}) {
  const { width, height } = useViewportSize();
  const rect = shibaStatusRect(width, height);
  return (
    <div
      data-testid="shiba-splash-status"
      className={cn(
        'pointer-events-none absolute flex flex-col gap-1.5 text-[var(--text-primary)]',
        rect.centered ? 'items-center text-center' : 'items-start',
      )}
      style={
        rect.centered
          ? { left: rect.x, top: rect.y, width: rect.width }
          : { left: rect.x, bottom: height - rect.y, width: rect.width }
      }
    >
      <span role="status" className="text-14 font-medium leading-snug">
        {title}
      </span>
      {progress !== null && (
        <>
          <div
            role="progressbar"
            aria-label={title}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress)}
            className="h-1 w-full max-w-[240px] overflow-hidden rounded-full"
            style={{ background: LOGIN_COLORS.splashProgressTrack }}
          >
            <div
              data-testid="shiba-splash-progress-fill"
              className={cn(
                'h-full rounded-full',
                !skipTransition &&
                  'transition-[width] duration-[var(--motion-base)] ease-[var(--motion-ease-out)] motion-reduce:transition-none',
              )}
              style={{ width: `${progress}%`, background: LOGIN_COLORS.brandAccent }}
            />
          </div>
          <div className="flex flex-wrap gap-x-1.5 text-12 tabular-nums">{details}</div>
        </>
      )}
    </div>
  );
}
