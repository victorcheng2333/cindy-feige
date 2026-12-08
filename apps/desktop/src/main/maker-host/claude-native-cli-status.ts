import type { ClaudeCliLoginStatus } from '@cindy/maker-core/claude-cli-login-status';
export type { ClaudeCliLoginStatus } from '@cindy/maker-core/claude-cli-login-status';

let revision = 0;
const revisions = new Map<string, number>();
export function claudeCliLoginRevision(configDir?: string): number { return revisions.get(configDir ?? '') ?? 0; }
let loginStatusRevision = 0;

const statuses = new Map<string, { status: ClaudeCliLoginStatus; at: number }>();
const statusListeners = new Map<(status: ClaudeCliLoginStatus, configDir?: string) => void, boolean>();
let onListenerError: (error: unknown) => void = () => {};

export function peekClaudeCliLoginStatus(configDir?: string): ClaudeCliLoginStatus | null {
  return statuses.get(configDir ?? '')?.status ?? null;
}

export function peekClaudeCliLoginStatusRevision(): number {
  return loginStatusRevision;
}

export function isClaudeCliLoginStatusFresh(maxAgeMs: number, configDir?: string): boolean {
  const cached = statuses.get(configDir ?? '');
  return !!cached && Date.now() - cached.at <= maxAgeMs;
}

export function onClaudeCliLoginStatusChange(
  listener: (status: ClaudeCliLoginStatus, configDir?: string) => void,
  options: { includeDisplayNameChanges?: boolean } = {},
): () => void {
  statusListeners.set(listener, options.includeDisplayNameChanges !== false);
  return () => statusListeners.delete(listener);
}

export function setClaudeCliLoginStatusListenerErrorHandler(handler: (error: unknown) => void): void {
  onListenerError = handler;
}

export function isSameClaudeCliLoginStatus(a: ClaudeCliLoginStatus | null, b: ClaudeCliLoginStatus): boolean {
  return (
    a !== null &&
    a.loggedIn === b.loggedIn &&
    a.notSubscription === b.notSubscription &&
    a.email === b.email &&
    a.orgId === b.orgId &&
    a.orgName === b.orgName &&
    a.loginExpiresAt === b.loginExpiresAt &&
    a.subscriptionType === b.subscriptionType &&
    a.planTier === b.planTier &&
    a.authMethod === b.authMethod &&
    a.longLivedToken === b.longLivedToken &&
    a.longLivedTokenVersion === b.longLivedTokenVersion &&
    a.storedLogin === b.storedLogin
  );
}

export function publishClaudeCliLoginStatus(status: ClaudeCliLoginStatus, configDir?: string): void {
  const previous = peekClaudeCliLoginStatus(configDir);
  const loginChanged = !isSameClaudeCliLoginStatus(previous, status);
  const changed = loginChanged || previous?.planDisplayName !== status.planDisplayName;
  statuses.set(configDir ?? '', { status, at: Date.now() });
  if (loginChanged && configDir === undefined) loginStatusRevision += 1;
  if (!changed) return;
  if (!previous || previous.loggedIn !== status.loggedIn || previous.email !== status.email ||
      previous.orgId !== status.orgId || previous.authMethod !== status.authMethod)
    revisions.set(configDir ?? '', ++revision);
  for (const [listener, includeDisplayNameChanges] of statusListeners) {
    if (!loginChanged && !includeDisplayNameChanges) continue;
    try {
      if (configDir === undefined) listener(status);
      else listener(status, configDir);
    } catch (err) {
      onListenerError(err);
    }
  }
}

export function resetClaudeCliLoginStatusForTest(): void {
  statuses.clear();
  revisions.clear();
  revision++;
  loginStatusRevision = 0;
  statusListeners.clear();
}
