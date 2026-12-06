import { TriangleAlert, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

type VoiceInputStatusNoticeProps = {
  message: string;
  /** `info` is a passing explanation: no error icon, announced politely. */
  tone?: 'error' | 'info';
  actionLabel?: string;
  onAction?: () => void;
  actionDisabled?: boolean;
  /** When set, a trailing close button lets the user hide the notice right away. */
  onDismiss?: () => void;
  dismissLabel?: string;
  className?: string;
  maxWidthClassName?: string;
};

// A warning triangle rather than a circled X: next to a real close button, a
// circled X reads as "close" and users click it expecting the notice to go away.
export function VoiceInputStatusErrorIcon({ className }: { className?: string }) {
  return (
    <TriangleAlert
      className={cn('h-4 w-4 shrink-0 text-[var(--error-fg)]', className)}
      strokeWidth={2}
      aria-hidden="true"
    />
  );
}

export function VoiceInputStatusNotice({
  message,
  tone = 'error',
  actionLabel,
  onAction,
  actionDisabled = false,
  onDismiss,
  dismissLabel,
  className,
  maxWidthClassName = 'max-w-[640px]',
}: VoiceInputStatusNoticeProps) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'pointer-events-auto inline-flex items-center gap-2 rounded-full border border-[var(--cmd-palette-border)] bg-[var(--cmd-palette-bg)] px-4 py-2.5',
        'text-13 font-medium leading-snug text-[var(--cmd-palette-item-text)] shadow-[shadow:var(--shadow-menu)]',
        maxWidthClassName,
        className,
      )}
    >
      {tone === 'error' && <VoiceInputStatusErrorIcon />}
      <span className="min-w-0 max-w-[calc(100vw-96px)] break-words">
        {message}
      </span>
      {actionLabel && onAction && (
        <Button
          type="button"
          variant="secondary"
          size="xs"
          compact
          disabled={actionDisabled}
          onClick={onAction}
          className="ml-1 shrink-0 rounded-full"
        >
          {actionLabel}
        </Button>
      )}
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={dismissLabel}
          title={dismissLabel}
          className="-mr-1 shrink-0 rounded-full p-0.5 opacity-60 transition-opacity hover:opacity-100"
        >
          <X aria-hidden className="h-3.5 w-3.5" strokeWidth={2} />
        </button>
      )}
    </div>
  );
}
