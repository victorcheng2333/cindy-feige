import type { RemoteSessionListItem } from '@cindy/maker-shared/session-list';

export const MARK_ALL_READ_CONCURRENCY = 4;

type MarkAllReadCandidate = Pick<RemoteSessionListItem, 'session' | 'pendingInteractionCount' | 'scheduleInfo' | 'liveActivity'>;

export function isMarkAllReadCandidate(item: MarkAllReadCandidate): boolean {
  if (item.pendingInteractionCount > 0) return false;
  return (item.scheduleInfo?.unreadCount ?? 0) > 0 || item.liveActivity?.attention === true;
}

export function selectMarkAllReadItems<T extends MarkAllReadCandidate>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    if (!isMarkAllReadCandidate(item)) continue;
    const session = item.session as { id: string; deviceLinkDeviceId?: string | null; canonicalDeviceId?: string | null };
    const key = `${session.deviceLinkDeviceId ?? session.canonicalDeviceId ?? ''}:${session.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      await worker(item);
    }
  });
  await Promise.all(lanes);
}
