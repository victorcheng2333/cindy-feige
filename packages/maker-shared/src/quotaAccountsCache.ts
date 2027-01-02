import type { Account, AccountIssue, DeviceAccountsEntry, Quota } from './subscriptionQuotaAccounts.js';

const CACHE_VERSION = 1;
const MAX_ORDER_ENTRIES = 200;
const MAX_DEVICES = 64;
const MAX_ACCOUNTS_PER_DEVICE = 128;
const MAX_WINDOWS = 32;
const MAX_TEXT = 400;
const MAX_READING_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export type AccountOrderEntry = { id: string; alias?: string };
export type AccountOrder = readonly AccountOrderEntry[];
type Orderable = { id: string; service: string; identity?: string };

export type QuotaAccountsCache = {
  order: AccountOrderEntry[];
  updatedAtMs: number | null;
  devices: Array<Pick<DeviceAccountsEntry, 'deviceId' | 'accounts'>>;
};

function orderEntry(account: Orderable): AccountOrderEntry {
  const email = account.identity?.trim().toLowerCase();
  return email ? { id: account.id, alias: `${account.service}:${email}` } : { id: account.id };
}

function savedPositions(accounts: readonly Orderable[], order: AccountOrder): Map<string, number> {
  const positions = new Map<string, number>();
  const taken = new Set<number>();
  const byId = new Map(order.map((entry, index) => [entry.id, index]));
  for (const account of accounts) {
    const index = byId.get(account.id);
    if (index === undefined) continue;
    positions.set(account.id, index);
    taken.add(index);
  }
  for (const account of accounts) {
    if (positions.has(account.id)) continue;
    const { alias } = orderEntry(account);
    if (!alias) continue;
    const index = order.findIndex((entry, i) => entry.alias === alias && !taken.has(i));
    if (index < 0) continue;
    positions.set(account.id, index);
    taken.add(index);
  }
  return positions;
}

export function applyAccountOrder<T extends Orderable>(accounts: readonly T[], order: AccountOrder): T[] {
  if (!order.length) return [...accounts];
  const positions = savedPositions(accounts, order);
  return accounts
    .map((account, index) => ({ account, index, position: positions.get(account.id) ?? order.length }))
    .sort((a, b) => a.position - b.position || a.index - b.index)
    .map(({ account }) => account);
}

export function mergeAccountOrder(
  accounts: readonly Orderable[],
  requestedIds: readonly string[],
  previous: AccountOrder,
): AccountOrderEntry[] {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const ids = new Set([...requestedIds.filter((id) => byId.has(id)), ...byId.keys()]);
  const next = [...ids].map((id) => orderEntry(byId.get(id)!));
  const visibleAt = new Map([...savedPositions(accounts, previous)].map(([id, index]) => [index, id]));
  let anchor: string | null = null;
  previous.forEach((entry, index) => {
    const visibleId = visibleAt.get(index);
    if (visibleId === undefined) {
      const at = anchor === null ? 0 : next.findIndex((item) => item.id === anchor) + 1;
      next.splice(at, 0, entry);
    }
    anchor = visibleId ?? entry.id;
  });
  return next.slice(0, MAX_ORDER_ENTRIES);
}

export function moveAccountId(ids: readonly string[], from: number, to: number): string[] {
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  if (moved !== undefined) next.splice(Math.max(0, Math.min(next.length, to)), 0, moved);
  return next;
}

export function keepLastReadings(previous: readonly Account[], next: readonly Account[]): Account[] {
  const before = new Map(previous.map((account) => [account.id, account]));
  const differs = (a: string | undefined, b: string | undefined) =>
    !!a && !!b && a.trim().toLowerCase() !== b.trim().toLowerCase();
  return next.map((account) => {
    const last = before.get(account.id);
    if (
      !last?.windows.length ||
      last.failed ||
      account.windows.length ||
      account.issue === 'signed-out' ||
      differs(last.identity, account.identity) ||
      differs(last.accountKey, account.accountKey)
    ) {
      return account;
    }
    const { cached: _cached, ...reading } = last;
    return {
      ...reading,
      ...account,
      identity: account.identity ?? last.identity,
      accountKey: account.accountKey ?? last.accountKey,
      plan: account.plan || last.plan,
      windows: last.windows,
      updated: last.updated,
      failed: false,
      issue: 'stale-reading' as const,
    };
  });
}

export function markCached(accounts: readonly Account[]): Account[] {
  return accounts.map((account) => ({ ...account, cached: true as const }));
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() && value.length <= MAX_TEXT ? value : undefined;
const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const list = (value: unknown, limit: number): unknown[] => (Array.isArray(value) ? value.slice(0, limit) : []);

const SERVICES: readonly string[] = ['Claude', 'ChatGPT', 'Antigravity', 'Plugin'] satisfies Account['service'][];
const ISSUES: readonly string[] = ['signed-out', 'unavailable', 'agy-unavailable', 'stale-reading'] satisfies AccountIssue[];

function parseQuota(value: unknown): Quota[] {
  const raw = asRecord(value);
  const left = finite(raw.left);
  if (left === null) return [];
  const label = text(raw.label);
  return [{ minutes: finite(raw.minutes), left, reset: finite(raw.reset), ...(label ? { label } : {}) }];
}

function parseAccount(value: unknown): Account[] {
  const raw = asRecord(value);
  const id = text(raw.id);
  if (!id || !SERVICES.includes(raw.service as string)) return [];
  const masked = asRecord(raw.maskedIdentity);
  const maskedEmail = text(masked.email);
  const maskedId = text(masked.accountId);
  const account: Account = {
    id,
    service: raw.service as Account['service'],
    name: text(raw.name) ?? '',
    plan: text(raw.plan) ?? '',
    windows: list(raw.windows, MAX_WINDOWS).flatMap(parseQuota),
    updated: finite(raw.updated),
    failed: raw.failed === true,
    ...(maskedEmail && maskedId ? { maskedIdentity: { email: maskedEmail, accountId: maskedId } } : {}),
    ...(ISSUES.includes(raw.issue as string) ? { issue: raw.issue as AccountIssue } : {}),
  };
  for (const key of ['providerId', 'poolAccountId', 'accountKey', 'identity'] as const) {
    const field = text(raw[key]);
    if (field) account[key] = field;
  }
  return [account];
}

export function serializeQuotaAccountsCache(cache: QuotaAccountsCache): string {
  return JSON.stringify({
    version: CACHE_VERSION,
    order: cache.order,
    updatedAtMs: cache.updatedAtMs,
    devices: cache.devices.map(({ deviceId, accounts }) => ({ deviceId, accounts })),
  });
}

export function parseQuotaAccountsCache(serialized: string | null, now = Date.now()): QuotaAccountsCache | null {
  if (!serialized) return null;
  let raw: Record<string, unknown>;
  try {
    raw = asRecord(JSON.parse(serialized));
  } catch {
    return null;
  }
  if (raw.version !== CACHE_VERSION) return null;
  const order = list(raw.order, MAX_ORDER_ENTRIES).flatMap((value): AccountOrderEntry[] => {
    const entry = asRecord(value);
    const id = text(entry.id);
    const alias = text(entry.alias);
    return id ? [alias ? { id, alias } : { id }] : [];
  });
  const updatedAtMs = finite(raw.updatedAtMs);
  const usable = updatedAtMs !== null && now - updatedAtMs <= MAX_READING_AGE_MS;
  return {
    order,
    updatedAtMs: usable ? Math.min(updatedAtMs, now) : null,
    devices: usable
      ? list(raw.devices, MAX_DEVICES).flatMap((value) => {
          const entry = asRecord(value);
          const deviceId = text(entry.deviceId);
          return deviceId
            ? [{ deviceId, accounts: list(entry.accounts, MAX_ACCOUNTS_PER_DEVICE).flatMap(parseAccount) }]
            : [];
        })
      : [],
  };
}
