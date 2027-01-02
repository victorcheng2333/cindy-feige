import { selectCodexUsageForModel } from './codexUsageBuckets.js';
import { formatClaudeSubscriptionPlanLabel, formatCodexPlanLabel } from './subscriptionPlanLabel.js';

const DEFAULT_ACCOUNT_USAGE_SCOPE = 'default-subscription-account';
export const SUBSCRIPTION_ACCOUNTS_CHANNEL = 'maker:subscription-accounts';
const PLUGIN_ENGINES_LIST_CHANNEL = 'maker:list-plugin-engines';
const PLUGIN_ENGINE_USAGE_CHANNEL = 'maker:get-plugin-engine-usage';
const MAX_POOL_ACCOUNTS = 64;

export type AccountIssue = 'signed-out' | 'unavailable' | 'agy-unavailable' | 'stale-reading';

export type Quota = {
  minutes: number | null;
  left: number;
  reset: number | null;
  label?: string;
};

export type Account = {
  id: string;
  providerId?: string;
  poolAccountId?: string;
  accountKey?: string;
  name: string;
  plan: string;
  service: 'Claude' | 'ChatGPT' | 'Antigravity' | 'Plugin';
  identity?: string;
  maskedIdentity?: { email: string; accountId: string };
  issue?: AccountIssue;
  windows: Quota[];
  updated: number | null;
  failed: boolean;
  cached?: true;
};

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
];

function sha256Hex(input: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    let code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(++i);
      code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
    }
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code < 0x10000)
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
  }
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  bytes.push(
    (hi >>> 24) & 0xff,
    (hi >>> 16) & 0xff,
    (hi >>> 8) & 0xff,
    hi & 0xff,
    (lo >>> 24) & 0xff,
    (lo >>> 16) & 0xff,
    (lo >>> 8) & 0xff,
    lo & 0xff,
  );
  let h0 = 0x6a09e667,
    h1 = 0xbb67ae85,
    h2 = 0x3c6ef372,
    h3 = 0xa54ff53a,
    h4 = 0x510e527f,
    h5 = 0x9b05688c,
    h6 = 0x1f83d9ab,
    h7 = 0x5be0cd19;
  const w = new Array<number>(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      w[i] = ((bytes[j]! << 24) | (bytes[j + 1]! << 16) | (bytes[j + 2]! << 8) | bytes[j + 3]!) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0,
      b = h1,
      c = h2,
      d = h3,
      e = h4,
      f = h5,
      g = h6,
      h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, '0')).join('');
}

export function codexAccountDisplayKey(email: string, workspaceId: string): string | undefined {
  const cleanEmail = email.trim().toLowerCase();
  const cleanWorkspace = workspaceId.trim();
  if (!cleanEmail || !cleanWorkspace) return undefined;
  return sha256Hex(JSON.stringify(['openai', cleanEmail, cleanWorkspace]));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function trimmedText(value: unknown, limit = 80): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, limit) : undefined;
}

function positiveTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function providerPoolKind(p: Record<string, unknown>): 'anthropic' | 'openai' | null {
  const kind = p.subscriptionAccountPool ?? p.subscriptionPool;
  return kind === 'anthropic' || kind === 'openai' ? kind : null;
}

function readsSubscriptionPool(p: Record<string, unknown>): boolean {
  const id = typeof p.id === 'string' ? p.id : '';
  return id === 'anthropic' || id === 'openai' || providerPoolKind(p) !== null || p.subscriptionPool === true;
}

function providerIdentity(p: Record<string, unknown>): string | undefined {
  for (const key of ['subscriptionAccount', 'openAiAccount']) {
    const id = trimmedText(asRecord(p[key]).identity, 200);
    if (id) return id;
  }
  return undefined;
}

function providerAccountKey(p: Record<string, unknown>): string | undefined {
  return trimmedText(asRecord(p.openAiAccount).accountKey, 200);
}

const MASKED_EMAIL = /^([^@*]{1,2})\*{3}(@.+)$/;

function matchesMaskedEmail(masked: string, email: string): boolean {
  const parts = MASKED_EMAIL.exec(masked.toLowerCase());
  const full = email.trim().toLowerCase();
  return !!parts && full.startsWith(parts[1]!) && full.slice(full.indexOf('@')) === parts[2];
}

function parseCodexAccount(
  base: Account,
  raw: Record<string, unknown>,
  enforceProviderId: boolean,
  fallbackIdentity?: string,
  fallbackAccountKey?: string,
): Account {
  if (
    enforceProviderId &&
    ((raw.providerId !== undefined && raw.providerId !== base.id) ||
      (base.id !== 'openai' && raw.providerId !== base.id))
  ) {
    throw Error('unsupported account scope');
  }
  const bucket = asRecord(
    selectCodexUsageForModel({
      fallback: raw.rateLimits,
      byLimitId: raw.rateLimitsByLimitId,
      appServerBuckets: raw.appServerBuckets,
    }),
  );
  const accObj = asRecord(raw.account);
  const reportedEmail = trimmedText(accObj.email, 200);
  const reportedAccountId = trimmedText(accObj.accountId, 200);
  const masked = !!reportedEmail && MASKED_EMAIL.test(reportedEmail);
  const email = (masked ? undefined : reportedEmail) ?? fallbackIdentity;
  const rawAccountId = masked || reportedAccountId?.startsWith('…') ? undefined : reportedAccountId;
  const accountKey =
    fallbackAccountKey ??
    (email && rawAccountId ? codexAccountDisplayKey(email, rawAccountId) : undefined) ??
    rawAccountId;
  const account: Account = {
    ...base,
    windows: [],
    plan: formatCodexPlanLabel(accObj.planType) ?? '',
    ...(email ? { identity: email } : {}),
    ...(masked ? { maskedIdentity: { email: reportedEmail, accountId: reportedAccountId ?? '' } } : {}),
    ...(accountKey ? { accountKey } : {}),
    updated: positiveTimestamp(bucket.updatedAt) ?? Date.now(),
    failed: false,
  };
  for (const key of ['primary', 'secondary']) {
    const w = asRecord(bucket[key]);
    if (typeof w.usedPercent !== 'number' || !Number.isFinite(w.usedPercent)) continue;
    account.windows.push({
      minutes:
        typeof w.windowMinutes === 'number' && Number.isFinite(w.windowMinutes) && w.windowMinutes > 0
          ? w.windowMinutes
          : null,
      left: Math.max(0, Math.min(100, 100 - w.usedPercent)),
      reset: typeof w.resetsAt === 'number' && Number.isFinite(w.resetsAt) ? w.resetsAt : null,
    });
  }
  return account;
}

function parseClaudeAccount(
  base: Account,
  raw: Record<string, unknown>,
  enforceProviderId: boolean,
  fallbackIdentity?: string,
): Account {
  if (enforceProviderId && base.id !== 'anthropic' && raw.providerId !== base.id) {
    throw Error('unsupported account scope');
  }
  const fp = trimmedText(raw.accountFingerprint, 200);
  const accountKey = fp && !fp.startsWith('home:') ? fp : undefined;
  const account: Account = {
    ...base,
    windows: [],
    plan: formatClaudeSubscriptionPlanLabel(raw.subscriptionType, raw.planTier, raw.planDisplayName) ?? '',
    ...(fallbackIdentity ? { identity: fallbackIdentity } : {}),
    ...(accountKey ? { accountKey } : {}),
    updated: positiveTimestamp(raw.updatedAt),
    failed: false,
  };
  const add = (w: unknown, minutes: number, label?: string) => {
    const row = asRecord(w);
    if (typeof row.utilization === 'number' && Number.isFinite(row.utilization)) {
      account.windows.push({
        minutes,
        label,
        left: Math.max(0, Math.min(100, 100 - row.utilization)),
        reset: typeof row.resetsAt === 'number' ? row.resetsAt : null,
      });
    }
  };
  add(raw.fiveHour, 300);
  add(raw.sevenDay, 10080);
  if (Array.isArray(raw.scoped)) {
    for (const w of raw.scoped) {
      add(w, 10080, trimmedText(asRecord(w).modelDisplayName) ?? 'Model');
    }
  }
  return account;
}

function pluginEngineKeyFromProviderId(providerId: string): string | null {
  if (!providerId.startsWith('acp-plugin:')) return null;
  const rest = providerId.slice('acp-plugin:'.length).split('@')[0] ?? '';
  return rest.trim() ? rest.trim() : null;
}

function pluginEngineSlug(providerId: string): string {
  const key = pluginEngineKeyFromProviderId(providerId) ?? providerId;
  return key.replace(/^_ns__(?:local__)?/, '').toLowerCase();
}

function parsePluginEngineUsage(base: Account, usage: Record<string, unknown>): Account {
  const account: Account = {
    ...base,
    windows: [],
    updated: positiveTimestamp(usage.updatedAt),
    failed: false,
  };
  const seen = new Set<string>();
  const windows = Array.isArray(usage.windows) ? usage.windows.slice(0, 32) : [];
  for (const item of windows) {
    const w = asRecord(item);
    const remaining = w.remainingPercent;
    if (typeof remaining !== 'number' || !Number.isFinite(remaining) || remaining < 0 || remaining > 100) {
      continue;
    }
    const rawMinutes =
      typeof w.windowMinutes === 'number' && Number.isSafeInteger(w.windowMinutes) && w.windowMinutes > 0
        ? w.windowMinutes
        : null;
    if (base.service === 'Antigravity') {
      if (rawMinutes !== 300 && rawMinutes !== 10080) continue;
      const rawLabel = trimmedText(w.label, 200) ?? '';
      const splitAt = rawLabel.lastIndexOf(' · ');
      const group = (splitAt >= 0 ? rawLabel.slice(0, splitAt) : rawLabel).trim();
      if (!group) continue;
      const key = JSON.stringify([group, rawMinutes]);
      if (seen.has(key)) continue;
      seen.add(key);
      const resetMs = positiveTimestamp(w.resetsAt);
      account.windows.push({
        minutes: rawMinutes,
        label: group,
        left: remaining,
        reset: resetMs === null ? null : resetMs / 1000,
      });
      continue;
    }
    const rawLabel = trimmedText(w.label, 200) ?? '';
    const redundant =
      rawMinutes !== null &&
      ['weekly', 'week', '7d', 'monthly', 'month', '30d', 'daily', 'day', '24h', '5h', 'five_hour', 'plan'].includes(
        rawLabel.toLowerCase(),
      );
    const label = redundant || !rawLabel ? undefined : rawLabel;
    const key = JSON.stringify([label ?? '', rawMinutes]);
    if (seen.has(key)) continue;
    seen.add(key);
    const resetMs = positiveTimestamp(w.resetsAt);
    account.windows.push({
      minutes: rawMinutes,
      ...(label ? { label } : {}),
      left: remaining,
      reset: resetMs === null ? null : resetMs / 1000,
    });
  }
  return account;
}

function parsePoolMembers(base: Account, rawPool: unknown): Account[] | null {
  const pool = asRecord(rawPool);
  if (!base.id || pool.providerId !== base.id || pool.configured === false || !Array.isArray(pool.accounts)) {
    return null;
  }
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  const out: Account[] = [];
  for (const item of pool.accounts.slice(0, MAX_POOL_ACCOUNTS)) {
    const member = asRecord(item);
    const accountId = trimmedText(member.id, 200);
    if (!accountId || seenIds.has(accountId)) continue;
    const identity = trimmedText(member.identity, 200);
    if (
      accountId === 'default' &&
      member.status === 'signed-out' &&
      (member.running === 0 || member.running === undefined) &&
      !identity
    ) {
      continue;
    }
    const rawKey = trimmedText(member.accountKey, 200);
    const accountKey = rawKey && !rawKey.startsWith('home:') ? rawKey : undefined;
    if (accountKey && seenKeys.has(accountKey)) continue;
    seenIds.add(accountId);
    if (accountKey) seenKeys.add(accountKey);

    const usage = asRecord(member.usage);
    let account: Account | null = null;
    if (base.service === 'Claude' && usage.claude && typeof usage.claude === 'object') {
      try {
        account = parseClaudeAccount(base, { ...asRecord(usage.claude), providerId: base.id }, false);
      } catch {
        account = null;
      }
    } else if (base.service === 'ChatGPT' && usage.codex && typeof usage.codex === 'object') {
      const codex = asRecord(usage.codex);
      try {
        account = parseCodexAccount(
          base,
          {
            providerId: base.id,
            appServerBuckets: codex.buckets ?? null,
            account: { planType: codex.planType ?? null },
          },
          false,
        );
      } catch {
        account = null;
      }
    } else if ((base.service === 'Antigravity' || base.service === 'Plugin') && usage.plugin && typeof usage.plugin === 'object') {
      account = parsePluginEngineUsage(base, asRecord(usage.plugin));
    }

    const next: Account = account ?? { ...base, windows: [] };
    next.id = `${base.id}:${accountId}`;
    next.providerId = base.providerId ?? base.id;
    next.poolAccountId = accountId;
    if (accountKey) next.accountKey = accountKey;
    const who = trimmedText(member.label) ?? identity;
    next.name = who ? `${base.name} · ${who}` : base.name;
    const plan =
      base.service === 'Claude'
        ? formatClaudeSubscriptionPlanLabel(member.plan, member.planTier, member.planDisplayName)
        : base.service === 'ChatGPT'
          ? formatCodexPlanLabel(member.planType ?? member.plan)
          : (trimmedText(member.planDisplayName) ?? trimmedText(member.plan));
    if (plan) next.plan = plan;
    if (identity) next.identity = identity;
    if (!next.windows.length) {
      next.failed = true;
      next.issue = member.status === 'signed-out' ? 'signed-out' : 'unavailable';
    }
    out.push(next);
  }
  return out.length ? out : null;
}

function splitPool(members: Account[] | null): {
  pool: Account[] | null;
  single: Account | null;
} {
  if (!members || !members.length) return { pool: null, single: null };
  if (members.length >= 2) return { pool: members, single: null };
  return { pool: null, single: members[0]! };
}

function readySinglePoolAccount(base: Account, single: Account | null): Account | null {
  if (!single || single.failed || !single.windows.length) return null;
  return {
    ...single,
    id: base.id,
    providerId: base.providerId ?? base.id,
    name: base.name,
  };
}

function withPoolDetails(
  account: Account,
  single: Account | null,
  fallbackIdentity?: string,
  fallbackAccountKey?: string,
): Account {
  const next = { ...account };
  if (!next.identity && single?.identity) next.identity = single.identity;
  if (!next.identity && fallbackIdentity) next.identity = fallbackIdentity;
  if (!next.accountKey && single?.accountKey) next.accountKey = single.accountKey;
  if (!next.accountKey && fallbackAccountKey) next.accountKey = fallbackAccountKey;
  if (!next.poolAccountId && single?.poolAccountId) next.poolAccountId = single.poolAccountId;
  if (single?.plan) next.plan = single.plan;
  return next;
}

export function isCurrentQuota(q: Quota | undefined, now = Date.now()): boolean {
  return !!q && (q.reset === null || q.reset * 1000 > now);
}

function rawAccountKey(deviceId: string, account: Account): string {
  const email = account.identity?.trim().toLowerCase() ?? '';
  const key = account.accountKey?.trim() ?? '';
  const crossKey = key && !key.startsWith('home:') ? key : '';
  if (account.service === 'Claude') {
    if (email) return `claude:email:${email}`;
    if (crossKey) return `claude:key:${crossKey}`;
    return `claude:raw:${deviceId}:${account.id}`;
  }
  if (account.service === 'ChatGPT') {
    if (crossKey) return `codex:key:${crossKey}`;
    if (email) return `codex:email:${email}`;
    if (account.maskedIdentity?.accountId) {
      return `codex:masked:${account.maskedIdentity.email.toLowerCase()}:${account.maskedIdentity.accountId}`;
    }
    return `codex:raw:${deviceId}:${account.id}`;
  }
  if (account.service === 'Plugin') {
    const slug = pluginEngineSlug(account.providerId ?? account.id);
    if (email) return `plugin:${slug}:email:${email}`;
    if (crossKey) return `plugin:${slug}:key:${crossKey}`;
    return `plugin:${slug}:raw:${deviceId}:${account.id}`;
  }
  if (email) return `agy:email:${email}`;
  if (crossKey) return `agy:key:${crossKey}`;
  return `agy:raw:${deviceId}:${account.id}`;
}

function isRawCanonicalKey(key: string): boolean {
  return /^(?:(?:claude|codex|agy):raw|codex:masked):/.test(key) || /^plugin:.+?:raw:/.test(key);
}

function windowsMatchSameAccount(raw: Account, identified: Account, now: number): boolean {
  if (raw.service !== identified.service) return false;
  const hint = raw.maskedIdentity?.email;
  const hinted = !!hint && !!identified.identity;
  if (hinted && !matchesMaskedEmail(hint, identified.identity!)) return false;
  const dated = (acc: Account) => acc.windows.filter((w) => w.reset !== null && isCurrentQuota(w, now));
  const left = dated(raw);
  const right = dated(identified);
  if (!left.length || !right.length) return false;
  const weeklyLeft = left.filter((w) => w.minutes === 10080);
  const weeklyRight = right.filter((w) => w.minutes === 10080);
  const source = weeklyLeft.length && weeklyRight.length ? weeklyLeft : left;
  let matched = 0;
  for (const w of source) {
    const sameSlot = right.filter((o) => o.minutes === w.minutes && o.label === w.label);
    if (!sameSlot.length) continue;
    const fits = sameSlot.some(
      (o) =>
        w.reset !== null &&
        o.reset !== null &&
        Math.abs(w.reset - o.reset) <= 180 &&
        (hinted || Math.abs(w.left - o.left) <= 3),
    );
    if (!fits) return false;
    matched++;
  }
  return matched > 0;
}

export type DeviceAccountsEntry = {
  deviceId: string;
  online: boolean;
  remoteControlEnabled: boolean;
  accounts: readonly Account[];
};

export function resolveAccountGroups(
  entries: readonly DeviceAccountsEntry[],
  now = Date.now(),
): Map<string, Array<{ deviceId: string; account: Account }>> {
  const codexKeysByEmail = new Map<string, Set<string>>();
  for (const entry of entries) {
    if (!entry.online || !entry.remoteControlEnabled) continue;
    for (const acc of entry.accounts) {
      if (acc.service !== 'ChatGPT') continue;
      const email = acc.identity?.trim().toLowerCase();
      const key = acc.accountKey?.trim();
      if (email && key) {
        const set = codexKeysByEmail.get(email) ?? new Set<string>();
        set.add(`codex:key:${key}`);
        codexKeysByEmail.set(email, set);
      }
    }
  }
  const groups = new Map<string, Array<{ deviceId: string; account: Account }>>();
  for (const entry of entries) {
    if (!entry.online || !entry.remoteControlEnabled) continue;
    for (const acc of entry.accounts) {
      let key = rawAccountKey(entry.deviceId, acc);
      if (key.startsWith('codex:email:')) {
        const keys = codexKeysByEmail.get(key.slice('codex:email:'.length));
        if (keys?.size === 1) key = [...keys][0]!;
      }
      const list = groups.get(key) ?? [];
      list.push({ deviceId: entry.deviceId, account: acc });
      groups.set(key, list);
    }
  }
  const rawKeys = [...groups.keys()].filter(isRawCanonicalKey);
  const identifiedKeys = [...groups.keys()].filter((k) => !isRawCanonicalKey(k));
  for (const rawKey of rawKeys) {
    const rawItems = groups.get(rawKey);
    const sample = rawItems?.[0]?.account;
    if (!sample) continue;
    const matches = identifiedKeys.filter((idKey) =>
      groups.get(idKey)?.some((cand) => windowsMatchSameAccount(sample, cand.account, now)),
    );
    if (matches.length === 1) {
      groups.get(matches[0]!)!.push(...rawItems!);
      groups.delete(rawKey);
    }
  }
  return groups;
}

export function deduplicateAccounts(entries: readonly DeviceAccountsEntry[], now = Date.now()): Account[] {
  const groups = resolveAccountGroups(entries, now);
  const rank = (a: Account) => {
    const hasLive = !a.failed && a.windows.some((w) => isCurrentQuota(w, now)) ? 1 : 0;
    const hasAny = !a.failed && a.windows.length > 0 ? 1 : 0;
    const notFailed = a.failed ? 0 : 1;
    return [hasLive, hasAny, notFailed, a.cached ? 0 : 1, a.updated ?? -1, a.windows.length] as const;
  };
  const compareRank = (left: readonly number[], right: readonly number[]): number => {
    for (let i = 0; i < left.length; i++) {
      if (left[i] !== right[i]) return right[i]! - left[i]!;
    }
    return 0;
  };
  const merged: Account[] = [];
  for (const [canonical, items] of groups) {
    items.sort(
      (a, b) =>
        compareRank(rank(a.account), rank(b.account)) ||
        a.deviceId.localeCompare(b.deviceId) ||
        (a.account.providerId ?? a.account.id).localeCompare(b.account.providerId ?? b.account.id),
    );
    const winner: Account = { ...items[0]!.account, id: canonical };
    for (const { account: cand } of items.slice(1)) {
      if (!winner.identity && cand.identity) winner.identity = cand.identity;
      if (!winner.plan && cand.plan) winner.plan = cand.plan;
      if (!winner.accountKey && cand.accountKey) winner.accountKey = cand.accountKey;
      if (!winner.poolAccountId && cand.poolAccountId) winner.poolAccountId = cand.poolAccountId;
    }
    merged.push(winner);
  }
  const serviceOrder: Record<Account['service'], number> = {
    Claude: 0,
    Antigravity: 1,
    ChatGPT: 2,
    Plugin: 3,
  };
  return merged.sort(
    (a, b) =>
      serviceOrder[a.service] - serviceOrder[b.service] ||
      (a.identity ?? '').toLowerCase().localeCompare((b.identity ?? '').toLowerCase()) ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  );
}

const positiveTime = (value: unknown) =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value > 0 &&
  Number.isFinite(new Date(value).getTime())
    ? value
    : null;

export function isAntigravityProviderId(id: string): boolean {
  return id === 'antigravity' || /^antigravity-[a-z0-9]{8}$/.test(id);
}

export function antigravityAccount(value: unknown, expectedProviderId = 'antigravity'): Account | null {
  const raw = asRecord(value);
  if (raw.providerId !== expectedProviderId || raw.connected !== true) return null;
  const identity =
    typeof raw.identity === 'string' && raw.identity.trim() ? raw.identity.trim().slice(0, 200) : undefined;
  const plan = typeof raw.plan === 'string' && raw.plan.trim() ? raw.plan.trim().slice(0, 80) : '';
  const account: Account = {
    id: expectedProviderId,
    providerId: expectedProviderId,
    name: 'Antigravity',
    service: 'Antigravity',
    plan,
    ...(identity ? { identity } : {}),
    windows: [],
    updated: null,
    failed: false,
  };
  const snapshot = asRecord(raw.snapshot);
  if (raw.status === 'ready' && Array.isArray(snapshot.windows)) {
    const seen = new Set<string>();
    for (const item of snapshot.windows.slice(0, 32)) {
      const row = asRecord(item),
        { minutes, remaining } = row;
      const group = typeof row.group === 'string' ? row.group.trim().slice(0, 80) : '';
      if (
        !group ||
        (minutes !== 300 && minutes !== 10080) ||
        typeof remaining !== 'number' ||
        !Number.isFinite(remaining) ||
        remaining < 0 ||
        remaining > 100
      ) {
        continue;
      }
      const key = JSON.stringify([group, minutes]);
      if (seen.has(key)) continue;
      seen.add(key);
      const reset = positiveTime(row.resetsAtMs);
      account.windows.push({
        minutes,
        label: group,
        left: remaining,
        reset: reset === null ? null : reset / 1000,
      });
    }
    account.updated = positiveTime(snapshot.fetchedAtMs);
  }
  if (!account.windows.length) {
    account.failed = true;
    account.issue = 'agy-unavailable';
  }
  return account;
}

export type QuotaRead = (channel: string, args?: unknown[]) => Promise<any>;

export async function readDeviceAccounts(
  read: QuotaRead,
  catalog: any,
  previousAgy?: Account[],
): Promise<{ accounts: Account[]; agyCache?: Account[] }> {
  const rawList = Array.isArray(catalog?.providers) ? catalog.providers : [];
  const providers = rawList.filter(
    (p: any) =>
      p.connected &&
      !p.removed &&
      !p.suspended &&
      !p.subscriptionPoolAlias &&
      p.auth?.method === 'oauth' &&
      (!p.access || p.access.kind === 'subscription') &&
      (['claude', 'codex'].includes(p.auth.native) ||
        ['anthropic', 'openai'].includes(p.id) ||
        providerPoolKind(asRecord(p)) !== null),
  );
  const agyProviderIds: string[] = [];
  const seenAgy = new Set<string>();
  for (const p of rawList) {
    const id = typeof p?.id === 'string' ? p.id : '';
    if (
      isAntigravityProviderId(id) &&
      p.connected &&
      !p.removed &&
      !p.suspended &&
      !p.subscriptionPoolAlias &&
      !seenAgy.has(id)
    ) {
      seenAgy.add(id);
      agyProviderIds.push(id);
    }
  }
  if (!seenAgy.has('antigravity')) agyProviderIds.unshift('antigravity');

  const providerReads: Promise<Account[][]> = Promise.all(
    providers.map(async (p: any): Promise<Account[]> => {
      const rawProvider = asRecord(p);
      const poolKind = providerPoolKind(rawProvider);
      const isOpenAi = p.auth?.native === 'codex' || p.id === 'openai' || poolKind === 'openai';
      const base: Account = {
        id: p.id,
        providerId: p.id,
        name: p.name || (isOpenAi ? 'Codex' : 'Claude'),
        service: isOpenAi ? 'ChatGPT' : 'Claude',
        plan: '',
        windows: [],
        updated: null,
        failed: false,
      };
      const fallbackId = providerIdentity(rawProvider);
      const fallbackKey = providerAccountKey(rawProvider);
      let single: Account | null = null;
      if (readsSubscriptionPool(rawProvider)) {
        try {
          const rawPool = await read(SUBSCRIPTION_ACCOUNTS_CHANNEL, [
            { action: 'read', providerId: base.id },
          ]);
          const { pool, single: one } = splitPool(parsePoolMembers(base, rawPool));
          if (pool) return pool;
          const readySingle = readySinglePoolAccount(base, one);
          if (readySingle) {
            return [withPoolDetails(readySingle, null, fallbackId, fallbackKey)];
          }
          single = one;
        } catch {
          single = null;
        }
      }
      try {
        if (isOpenAi) {
          const raw = await read(
            'maker:usage:codex-rate-limits',
            p.id === 'openai' ? [p.id, DEFAULT_ACCOUNT_USAGE_SCOPE] : [p.id],
          );
          return [
            withPoolDetails(
              parseCodexAccount(base, asRecord(raw), true, fallbackId, fallbackKey),
              single,
              fallbackId,
              fallbackKey,
            ),
          ];
        }
        const raw = await read(
          'maker:usage:claude-subscription',
          p.id === 'anthropic' ? [p.id, false, DEFAULT_ACCOUNT_USAGE_SCOPE] : [p.id],
        );
        return [
          withPoolDetails(parseClaudeAccount(base, asRecord(raw), true, fallbackId), single, fallbackId),
        ];
      } catch {
        return [withPoolDetails({ ...base, failed: true }, single, fallbackId, fallbackKey)];
      }
    }),
  );

  const agyReads = Promise.all(
    agyProviderIds.map(async (agyId) => {
      const agyBase: Account = {
        id: agyId,
        providerId: agyId,
        name: 'Antigravity',
        service: 'Antigravity',
        plan: '',
        windows: [],
        updated: null,
        failed: false,
      };
      let agySingle: Account | null = null;
      try {
        const rawPool = await read(SUBSCRIPTION_ACCOUNTS_CHANNEL, [{ action: 'read', providerId: agyId }]);
        const { pool, single } = splitPool(parsePoolMembers(agyBase, rawPool));
        if (pool) {
          return {
            accounts: pool,
            failed: pool.every((m) => m.failed || !m.windows.length),
          };
        }
        const readySingle = readySinglePoolAccount(agyBase, single);
        if (readySingle) {
          return { accounts: [readySingle], failed: false };
        }
        agySingle = single;
      } catch {
        agySingle = null;
      }
      try {
        const legacyValue = await read(
          'maker:usage:antigravity-subscription',
          agyId === 'antigravity' ? [] : [agyId],
        );
        const agyRaw = antigravityAccount(legacyValue, agyId);
        if (!agyRaw) return { accounts: [] as Account[], failed: false };
        const merged = withPoolDetails(agyRaw, agySingle);
        return { accounts: [merged], failed: merged.failed };
      } catch (error: any) {
        return {
          accounts: [] as Account[],
          failed: error?.code !== 'CHANNEL_NOT_ALLOWED',
        };
      }
    }),
  );

  const pluginReads: Promise<Account[]> = (async () => {
    let rawEngines: unknown;
    try {
      rawEngines = await read(PLUGIN_ENGINES_LIST_CHANNEL, []);
    } catch {
      return [];
    }
    if (!Array.isArray(rawEngines)) return [];
    const seenIds = new Set<string>();
    const eligible: Array<{ key: string; providerId: string; name: string; hasAccounts: boolean }> = [];
    for (const item of rawEngines.slice(0, 64)) {
      const obj = asRecord(item);
      if (obj.reportsUsage !== true || obj.suspended === true || typeof obj.accountProviderOf === 'string') continue;
      if (asRecord(obj.availability).state === 'unavailable') continue;
      const key = typeof obj.key === 'string' && obj.key && !obj.key.includes('~') ? obj.key : '';
      const providerId = typeof obj.providerId === 'string' && obj.providerId.startsWith('acp-plugin:') ? obj.providerId : '';
      if (!key || !providerId || seenIds.has(providerId)) continue;
      seenIds.add(providerId);
      const methods = asRecord(obj.accounts).methods;
      eligible.push({
        key,
        providerId,
        name: trimmedText(obj.name, 80) ?? 'Plugin',
        hasAccounts: Array.isArray(methods) && methods.length > 0,
      });
    }
    const lists = await Promise.all(
      eligible.map(async (engine): Promise<Account[]> => {
        const base: Account = {
          id: engine.providerId,
          providerId: engine.providerId,
          name: engine.name,
          service: 'Plugin',
          plan: '',
          windows: [],
          updated: null,
          failed: false,
        };
        if (engine.hasAccounts) {
          try {
            const rawPool = await read(SUBSCRIPTION_ACCOUNTS_CHANNEL, [{ action: 'read', providerId: engine.providerId }]);
            const members = parsePoolMembers(base, rawPool);
            if (members?.length) return members;
          } catch {}
        }
        try {
          const rawUsage = await read(PLUGIN_ENGINE_USAGE_CHANNEL, [engine.key]);
          const parsed = parsePluginEngineUsage(base, asRecord(rawUsage));
          if (parsed.windows.length) return [parsed];
        } catch {}
        return [];
      }),
    );
    return lists.flat();
  })();

  const [providerGroups, agyResults, pluginAccounts] = await Promise.all([providerReads, agyReads, pluginReads]);
  const accounts: Account[] = providerGroups.flat();
  accounts.push(...pluginAccounts);
  const collectedAgy = agyResults.flatMap((r) => r.accounts);
  const validAgy = collectedAgy.filter((m) => !m.failed && m.windows.length > 0);
  const anyAgyFailed = agyResults.some((r) => r.failed);
  const previous = previousAgy;
  let agyCache = previousAgy;
  if (validAgy.length > 0) {
    agyCache = validAgy;
    accounts.push(...collectedAgy);
  } else if (previous?.length && (anyAgyFailed || collectedAgy.some((m) => m.failed))) {
    accounts.push(
      ...previous.map((member) => ({
        ...member,
        issue: 'stale-reading' as const,
      })),
    );
  } else {
    agyCache = undefined;
    accounts.push(...collectedAgy);
  }
  const order: Record<Account['service'], number> = { Claude: 0, Antigravity: 1, ChatGPT: 2, Plugin: 3 };
  return {
    accounts: accounts.sort((a, b) => order[a.service] - order[b.service]),
    agyCache,
  };
}

export function refreshCandidates(
  entries: readonly DeviceAccountsEntry[],
  accountId: string,
): Array<{ deviceId: string; account: Account }> {
  return [...(resolveAccountGroups(entries).get(accountId) ?? [])].sort(
    (a, b) =>
      Number(!b.account.failed) - Number(!a.account.failed) ||
      Number(!!b.account.poolAccountId) - Number(!!a.account.poolAccountId) ||
      (b.account.updated ?? 0) - (a.account.updated ?? 0) ||
      a.deviceId.localeCompare(b.deviceId),
  );
}

export async function refreshDeviceAccount(
  invoke: QuotaRead,
  source: Account,
  current: readonly Account[],
): Promise<Account[] | null> {
  const providerId = source.providerId ?? source.id;
  const base: Account = {
    id: providerId,
    providerId,
    name:
      source.service === 'Claude'
        ? 'Claude'
        : source.service === 'Antigravity'
          ? 'Antigravity'
          : source.service === 'Plugin'
            ? (source.name.split(' · ')[0]?.trim() || 'Plugin')
            : 'Codex',
    service: source.service,
    plan: '',
    windows: [],
    updated: null,
    failed: false,
  };

  if (source.poolAccountId) {
    let poolPayload: unknown = null;
    try {
      poolPayload = await invoke(SUBSCRIPTION_ACCOUNTS_CHANNEL, [
        {
          action: 'read',
          providerId,
          refreshUsageAccountId: source.poolAccountId,
        },
      ]);
    } catch {
      try {
        poolPayload = await invoke(SUBSCRIPTION_ACCOUNTS_CHANNEL, [{ action: 'read', providerId }]);
      } catch {
        poolPayload = null;
      }
    }
    const members = poolPayload ? parsePoolMembers(base, poolPayload) : null;
    if (members?.length) {
      const prevByPool = new Map<string, Account>();
      for (const a of current) {
        if ((a.providerId ?? a.id) === providerId && a.poolAccountId) {
          prevByPool.set(a.poolAccountId, a);
        }
      }
      const updatedMembers = members.map((m) => {
        const prev = m.poolAccountId ? prevByPool.get(m.poolAccountId) : undefined;
        if (!prev) return m;
        return {
          ...m,
          identity: m.identity ?? prev.identity,
          accountKey: m.accountKey ?? prev.accountKey,
          plan: m.plan || prev.plan,
        };
      });
      return [...current.filter((a) => (a.providerId ?? a.id) !== providerId), ...updatedMembers];
    }
  }

  let refreshed: Account | null = null;
  try {
    if (source.service === 'Claude') {
      const args =
        providerId === 'anthropic' ? ['anthropic', true, DEFAULT_ACCOUNT_USAGE_SCOPE] : [providerId, true];
      const raw = await invoke('maker:usage:claude-subscription', args);
      refreshed = parseClaudeAccount(base, asRecord(raw), true, source.identity);
    } else if (source.service === 'ChatGPT') {
      const args = providerId === 'openai' ? ['openai', DEFAULT_ACCOUNT_USAGE_SCOPE] : [providerId];
      const raw = await invoke('maker:usage:codex-rate-limits', args);
      refreshed = parseCodexAccount(base, asRecord(raw), true, source.identity, source.accountKey);
    } else if (source.service === 'Plugin') {
      const key = pluginEngineKeyFromProviderId(providerId);
      if (key) {
        const raw = await invoke(PLUGIN_ENGINE_USAGE_CHANNEL, [key, { forceRefresh: true }]);
        const parsed = parsePluginEngineUsage(base, asRecord(raw));
        refreshed = parsed.windows.length ? parsed : null;
      }
    } else {
      const args = providerId === 'antigravity' ? [] : [providerId];
      const raw = await invoke('maker:usage:antigravity-subscription', args);
      refreshed = antigravityAccount(raw, providerId);
    }
  } catch {
    return null;
  }
  if (!refreshed) return null;
  const merged: Account = {
    ...refreshed,
    id: source.id,
    providerId,
    identity: refreshed.identity ?? source.identity,
    accountKey: refreshed.accountKey ?? source.accountKey,
    poolAccountId: refreshed.poolAccountId ?? source.poolAccountId,
    plan: refreshed.plan || source.plan,
  };
  return current.some((a) => a.id === source.id)
    ? current.map((a) => (a.id === source.id ? merged : a))
    : [...current, merged];
}

export function poolPercent(value: number): string {
  const bounded = Math.max(0, Math.min(100, value));
  if (bounded > 0 && bounded < 0.1) return '<0.1';
  if (bounded > 99.9 && bounded < 100) return '>99.9';
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(bounded);
}

export function brandTitle(
  service: Account['service'],
  account?: Pick<Account, 'name' | 'providerId'>,
): string {
  if (service === 'Claude') return 'Claude';
  if (service === 'Antigravity') return 'Antigravity';
  if (service === 'Plugin') return account?.name.split(' · ')[0]?.trim() || 'Plugin';
  return 'Codex';
}

export function periodShort(minutes: number | null): string {
  if (minutes === 10080) return '7d';
  if (minutes === 300) return '5h';
  if (minutes === null) return '';
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

export function agyGroupShort(group: string): string {
  if (group === 'Gemini Models') return 'Gemini';
  if (group === 'Claude and GPT models') return 'Claude/GPT';
  return group;
}

export function rowLabel(a: Account, q: Quota): string {
  const period = periodShort(q.minutes);
  if (a.service === 'Antigravity') {
    const group = q.label ? agyGroupShort(q.label) : '';
    return group ? `${group} · ${period}` : period;
  }
  if (q.label) return `${period} · ${q.label}`;
  return period;
}

export function sortedWindows(a: Account): Quota[] {
  if (a.service === 'Antigravity') {
    const groupRank = (label?: string) => {
      const lower = (label ?? '').toLowerCase();
      if (lower.includes('gemini')) return 0;
      if (lower.includes('claude')) return 1;
      return 2;
    };
    return [...a.windows].sort(
      (left, right) =>
        groupRank(left.label) - groupRank(right.label) ||
        (left.label ?? '').localeCompare(right.label ?? '') ||
        (left.minutes ?? Infinity) - (right.minutes ?? Infinity),
    );
  }
  return [...a.windows].sort((left, right) => {
    const leftScoped = left.label ? 1 : 0;
    const rightScoped = right.label ? 1 : 0;
    return (
      leftScoped - rightScoped ||
      (left.minutes ?? Infinity) - (right.minutes ?? Infinity) ||
      (left.label ?? '').localeCompare(right.label ?? '')
    );
  });
}

export function formatPercent(a: Account, remaining: number): string {
  const clamped = Math.max(0, Math.min(100, remaining));
  if ((a.service === 'Antigravity' || a.service === 'Plugin') && Math.abs(clamped - Math.round(clamped)) >= 0.05) {
    return `${poolPercent(clamped)}%`;
  }
  return `${Math.round(clamped)}%`;
}

export function subtitleOf(a: Account): string {
  const email = a.identity?.trim() || a.maskedIdentity?.email;
  if (email) return email;
  const brand = brandTitle(a.service, a);
  const generic = new Set(['Claude', 'Codex', 'ChatGPT', 'Antigravity', 'Agy', brand]);
  const name = a.name.trim();
  if (!name || generic.has(name)) return '';
  for (const prefix of ['Claude · ', 'Codex · ', 'ChatGPT · ', 'Antigravity · ', 'Agy · ', `${brand} · `]) {
    if (name.startsWith(prefix)) return name.slice(prefix.length).trim();
  }
  return name;
}
