import { partnerSessionIdentityKey } from '@cindy/maker-shared/partner-workspace-tasks';

interface PartnerShownSession {
  id: string;
  deviceLinkDeviceId?: string | null;
  status?: string;
  pinnedAt?: unknown;
}

interface PartnerRowSummary {
  sidebarTasks: readonly { session: PartnerShownSession }[];
}

export function partnerShownTaskKeys(summaries: Iterable<PartnerRowSummary>): string[] {
  const keys = new Set<string>();
  for (const summary of summaries) {
    for (const { session } of summary.sidebarTasks) {
      if (session.status !== 'active' || session.pinnedAt) continue;
      keys.add(partnerSessionIdentityKey(session));
    }
  }
  return [...keys].sort();
}

export function isTaskShownWithPartner(
  session: PartnerShownSession,
  shownKeys: ReadonlySet<string>,
): boolean {
  return session.status === 'active'
    && !session.pinnedAt
    && shownKeys.has(partnerSessionIdentityKey(session));
}

export function omitTasksShownWithPartner<T extends PartnerShownSession>(
  sessions: readonly T[],
  shownKeys: ReadonlySet<string>,
): readonly T[] {
  if (shownKeys.size === 0) return sessions;
  if (!sessions.some((session) => isTaskShownWithPartner(session, shownKeys))) return sessions;
  return sessions.filter((session) => !isTaskShownWithPartner(session, shownKeys));
}
