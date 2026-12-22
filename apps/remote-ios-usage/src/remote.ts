import { antigravityAccount, isAntigravityProviderId } from "./antigravityQuota";
import {
  CindyAuthClient,
  AuthApiError,
  tokenPairSchema,
  type AuthTokenPair,
} from "../../../packages/auth-client/src/index";
import {
  DeviceLinkClient,
  PROTOCOL_VERSION,
} from "../../../packages/device-link/src/index";
import * as SecureStore from "expo-secure-store";
import endpoints from "../../../config/endpoint.json";
import { createRnWebSocket } from "./socket";
import { selectCodexUsageForModel } from "../../../packages/maker-shared/src/codexUsageBuckets";
import {
  formatClaudeSubscriptionPlanLabel,
  formatCodexPlanLabel,
} from "../../../packages/maker-shared/src/subscriptionPlanLabel";

const SESSION_KEY = "usage-cn-session";
const LAST_DEVICE_KEY = "usage-cn-last-device-v1";
const DEFAULT_ACCOUNT_USAGE_SCOPE = "default-subscription-account";
const SUBSCRIPTION_ACCOUNTS_CHANNEL = "maker:subscription-accounts";
const MAX_POOL_ACCOUNTS = 64;
const MAX_CONCURRENT_DEVICES = 6;

let storageQueue: Promise<unknown> = Promise.resolve();
function store(action: () => Promise<void>) {
  const result = storageQueue.catch(() => {}).then(action);
  storageQueue = result;
  return result;
}

export type Device = {
  deviceId: string;
  name: string;
  online: boolean;
  remoteControlEnabled: boolean;
  platform: string;
};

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
  service: "Claude" | "ChatGPT" | "Antigravity";
  identity?: string;
  error?: string;
  windows: Quota[];
  updated: number | null;
  failed: boolean;
};

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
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
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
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
      w[i] =
        ((bytes[j]! << 24) |
          (bytes[j + 1]! << 16) |
          (bytes[j + 2]! << 8) |
          bytes[j + 3]!) >>>
        0;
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
  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, "0"))
    .join("");
}

export function codexAccountDisplayKey(
  email: string,
  workspaceId: string,
): string | undefined {
  const cleanEmail = email.trim().toLowerCase();
  const cleanWorkspace = workspaceId.trim();
  if (!cleanEmail || !cleanWorkspace) return undefined;
  return sha256Hex(JSON.stringify(["openai", cleanEmail, cleanWorkspace]));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function trimmedText(value: unknown, limit = 80): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, limit) : undefined;
}

function positiveTimestamp(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function providerPoolKind(
  p: Record<string, unknown>,
): "anthropic" | "openai" | null {
  const kind = p.subscriptionAccountPool ?? p.subscriptionPool;
  return kind === "anthropic" || kind === "openai" ? kind : null;
}

function readsSubscriptionPool(p: Record<string, unknown>): boolean {
  const id = typeof p.id === "string" ? p.id : "";
  return (
    id === "anthropic" ||
    id === "openai" ||
    providerPoolKind(p) !== null ||
    p.subscriptionPool === true
  );
}

function providerIdentity(p: Record<string, unknown>): string | undefined {
  for (const key of ["subscriptionAccount", "openAiAccount"]) {
    const id = trimmedText(asRecord(p[key]).identity, 200);
    if (id) return id;
  }
  return undefined;
}

function providerAccountKey(p: Record<string, unknown>): string | undefined {
  return trimmedText(asRecord(p.openAiAccount).accountKey, 200);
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
      (base.id !== "openai" && raw.providerId !== base.id))
  ) {
    throw Error("账号作用域不支持");
  }
  const bucket = asRecord(
    selectCodexUsageForModel({
      fallback: raw.rateLimits,
      byLimitId: raw.rateLimitsByLimitId,
      appServerBuckets: raw.appServerBuckets,
    }),
  );
  const accObj = asRecord(raw.account);
  const email = trimmedText(accObj.email, 200) ?? fallbackIdentity;
  const rawAccountId = trimmedText(accObj.accountId, 200);
  const accountKey =
    fallbackAccountKey ??
    (email && rawAccountId ? codexAccountDisplayKey(email, rawAccountId) : undefined) ??
    rawAccountId;
  const account: Account = {
    ...base,
    windows: [],
    plan: formatCodexPlanLabel(accObj.planType) ?? "",
    ...(email ? { identity: email } : {}),
    ...(accountKey ? { accountKey } : {}),
    updated: positiveTimestamp(bucket.updatedAt) ?? Date.now(),
    failed: false,
  };
  for (const key of ["primary", "secondary"]) {
    const w = asRecord(bucket[key]);
    if (typeof w.usedPercent !== "number" || !Number.isFinite(w.usedPercent))
      continue;
    account.windows.push({
      minutes:
        typeof w.windowMinutes === "number" &&
        Number.isFinite(w.windowMinutes) &&
        w.windowMinutes > 0
          ? w.windowMinutes
          : null,
      left: Math.max(0, Math.min(100, 100 - w.usedPercent)),
      reset:
        typeof w.resetsAt === "number" && Number.isFinite(w.resetsAt)
          ? w.resetsAt
          : null,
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
  if (
    enforceProviderId &&
    base.id !== "anthropic" &&
    raw.providerId !== base.id
  ) {
    throw Error("账号作用域不支持");
  }
  const fp = trimmedText(raw.accountFingerprint, 200);
  const accountKey = fp && !fp.startsWith("home:") ? fp : undefined;
  const account: Account = {
    ...base,
    windows: [],
    plan:
      formatClaudeSubscriptionPlanLabel(
        raw.subscriptionType,
        raw.planTier,
        raw.planDisplayName,
      ) ?? "",
    ...(fallbackIdentity ? { identity: fallbackIdentity } : {}),
    ...(accountKey ? { accountKey } : {}),
    updated: positiveTimestamp(raw.updatedAt),
    failed: false,
  };
  const add = (w: unknown, minutes: number, label?: string) => {
    const row = asRecord(w);
    if (
      typeof row.utilization === "number" &&
      Number.isFinite(row.utilization)
    ) {
      account.windows.push({
        minutes,
        label,
        left: Math.max(0, Math.min(100, 100 - row.utilization)),
        reset: typeof row.resetsAt === "number" ? row.resetsAt : null,
      });
    }
  };
  add(raw.fiveHour, 300);
  add(raw.sevenDay, 10080);
  if (Array.isArray(raw.scoped)) {
    for (const w of raw.scoped) {
      add(w, 10080, trimmedText(asRecord(w).modelDisplayName) ?? "模型专项");
    }
  }
  return account;
}

function parsePluginEngineUsage(
  base: Account,
  usage: Record<string, unknown>,
): Account {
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
    const minutes = w.windowMinutes;
    if (minutes !== 300 && minutes !== 10080) continue;
    const rawLabel = trimmedText(w.label, 200) ?? "";
    const splitAt = rawLabel.lastIndexOf(" · ");
    const group = (splitAt >= 0 ? rawLabel.slice(0, splitAt) : rawLabel).trim();
    const remaining = w.remainingPercent;
    if (
      !group ||
      typeof remaining !== "number" ||
      !Number.isFinite(remaining) ||
      remaining < 0 ||
      remaining > 100
    ) {
      continue;
    }
    const key = JSON.stringify([group, minutes]);
    if (seen.has(key)) continue;
    seen.add(key);
    const resetMs = positiveTimestamp(w.resetsAt);
    account.windows.push({
      minutes,
      label: group,
      left: remaining,
      reset: resetMs === null ? null : resetMs / 1000,
    });
  }
  return account;
}

function parsePoolMembers(base: Account, rawPool: unknown): Account[] | null {
  const pool = asRecord(rawPool);
  if (
    !base.id ||
    pool.providerId !== base.id ||
    pool.configured === false ||
    !Array.isArray(pool.accounts)
  ) {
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
      accountId === "default" &&
      member.status === "signed-out" &&
      (member.running === 0 || member.running === undefined) &&
      !identity
    ) {
      continue;
    }
    const rawKey = trimmedText(member.accountKey, 200);
    const accountKey = rawKey && !rawKey.startsWith("home:") ? rawKey : undefined;
    if (accountKey && seenKeys.has(accountKey)) continue;
    seenIds.add(accountId);
    if (accountKey) seenKeys.add(accountKey);

    const usage = asRecord(member.usage);
    let account: Account | null = null;
    if (
      base.service === "Claude" &&
      usage.claude &&
      typeof usage.claude === "object"
    ) {
      try {
        account = parseClaudeAccount(
          base,
          { ...asRecord(usage.claude), providerId: base.id },
          false,
        );
      } catch {
        account = null;
      }
    } else if (
      base.service === "ChatGPT" &&
      usage.codex &&
      typeof usage.codex === "object"
    ) {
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
    } else if (
      base.service === "Antigravity" &&
      usage.plugin &&
      typeof usage.plugin === "object"
    ) {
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
      base.service === "Claude"
        ? formatClaudeSubscriptionPlanLabel(
            member.plan,
            member.planTier,
            member.planDisplayName,
          )
        : base.service === "ChatGPT"
          ? formatCodexPlanLabel(member.planType ?? member.plan)
          : (trimmedText(member.planDisplayName) ?? trimmedText(member.plan));
    if (plan) next.plan = plan;
    if (identity) next.identity = identity;
    if (!next.windows.length) {
      next.failed = true;
      next.error =
        member.status === "signed-out"
          ? "这个账号需要在远端 Cindy 重新登录。"
          : "暂未读到这个账号的额度。";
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

function readySinglePoolAccount(
  base: Account,
  single: Account | null,
): Account | null {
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
  if (!next.poolAccountId && single?.poolAccountId)
    next.poolAccountId = single.poolAccountId;
  if (single?.plan) next.plan = single.plan;
  return next;
}

export function isCurrentQuota(q: Quota | undefined, now = Date.now()): boolean {
  return !!q && (q.reset === null || q.reset * 1000 > now);
}

function rawAccountKey(deviceId: string, account: Account): string {
  const email = account.identity?.trim().toLowerCase() ?? "";
  const key = account.accountKey?.trim() ?? "";
  const crossKey = key && !key.startsWith("home:") ? key : "";
  if (account.service === "Claude") {
    if (email) return `claude:email:${email}`;
    if (crossKey) return `claude:key:${crossKey}`;
    return `claude:raw:${deviceId}:${account.id}`;
  }
  if (account.service === "ChatGPT") {
    if (crossKey) return `codex:key:${crossKey}`;
    if (email) return `codex:email:${email}`;
    return `codex:raw:${deviceId}:${account.id}`;
  }
  if (email) return `agy:email:${email}`;
  if (crossKey) return `agy:key:${crossKey}`;
  return `agy:raw:${deviceId}:${account.id}`;
}

function isRawCanonicalKey(key: string): boolean {
  return (
    key.startsWith("claude:raw:") ||
    key.startsWith("codex:raw:") ||
    key.startsWith("agy:raw:")
  );
}

function windowsMatchSameAccount(
  raw: Account,
  identified: Account,
  now: number,
): boolean {
  if (raw.service !== identified.service) return false;
  const dated = (acc: Account) =>
    acc.windows.filter((w) => w.reset !== null && isCurrentQuota(w, now));
  const left = dated(raw);
  const right = dated(identified);
  if (!left.length || !right.length) return false;
  const weeklyLeft = left.filter((w) => w.minutes === 10080);
  const weeklyRight = right.filter((w) => w.minutes === 10080);
  const source = weeklyLeft.length && weeklyRight.length ? weeklyLeft : left;
  let matched = 0;
  for (const w of source) {
    const sameSlot = right.filter(
      (o) => o.minutes === w.minutes && o.label === w.label,
    );
    if (!sameSlot.length) continue;
    const fits = sameSlot.some(
      (o) =>
        w.reset !== null &&
        o.reset !== null &&
        Math.abs(w.reset - o.reset) <= 180 &&
        Math.abs(w.left - o.left) <= 3,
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
      if (acc.service !== "ChatGPT") continue;
      const email = acc.identity?.trim().toLowerCase();
      const key = acc.accountKey?.trim();
      if (email && key) {
        const set = codexKeysByEmail.get(email) ?? new Set<string>();
        set.add(`codex:key:${key}`);
        codexKeysByEmail.set(email, set);
      }
    }
  }
  const groups = new Map<
    string,
    Array<{ deviceId: string; account: Account }>
  >();
  for (const entry of entries) {
    if (!entry.online || !entry.remoteControlEnabled) continue;
    for (const acc of entry.accounts) {
      let key = rawAccountKey(entry.deviceId, acc);
      if (key.startsWith("codex:email:")) {
        const keys = codexKeysByEmail.get(key.slice("codex:email:".length));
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
      groups
        .get(idKey)
        ?.some((cand) => windowsMatchSameAccount(sample, cand.account, now)),
    );
    if (matches.length === 1) {
      groups.get(matches[0]!)!.push(...rawItems!);
      groups.delete(rawKey);
    }
  }
  return groups;
}

export function deduplicateAccounts(
  entries: readonly DeviceAccountsEntry[],
  now = Date.now(),
): Account[] {
  const groups = resolveAccountGroups(entries, now);
  const rank = (a: Account) => {
    const hasLive =
      !a.failed && a.windows.some((w) => isCurrentQuota(w, now)) ? 1 : 0;
    const hasAny = !a.failed && a.windows.length > 0 ? 1 : 0;
    const notFailed = a.failed ? 0 : 1;
    return [hasLive, hasAny, notFailed, a.updated ?? -1, a.windows.length] as const;
  };
  const compareRank = (
    left: readonly number[],
    right: readonly number[],
  ): number => {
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
        (a.account.providerId ?? a.account.id).localeCompare(
          b.account.providerId ?? b.account.id,
        ),
    );
    const winner: Account = { ...items[0]!.account, id: canonical };
    for (const { account: cand } of items.slice(1)) {
      if (!winner.identity && cand.identity) winner.identity = cand.identity;
      if (!winner.plan && cand.plan) winner.plan = cand.plan;
      if (!winner.accountKey && cand.accountKey)
        winner.accountKey = cand.accountKey;
      if (!winner.poolAccountId && cand.poolAccountId)
        winner.poolAccountId = cand.poolAccountId;
    }
    merged.push(winner);
  }
  const serviceOrder: Record<Account["service"], number> = {
    Claude: 0,
    Antigravity: 1,
    ChatGPT: 2,
  };
  return merged.sort(
    (a, b) =>
      serviceOrder[a.service] - serviceOrder[b.service] ||
      (a.identity ?? "").toLowerCase().localeCompare((b.identity ?? "").toLowerCase()) ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  );
}

export class Remote {
  tokens: AuthTokenPair | null = null;
  link: DeviceLinkClient | null = null;
  generation = 0;
  private refreshedAt = 0;
  private loggingOut = false;
  private refreshing: Promise<string> | null = null;
  private agyByDevice = new Map<string, Account[]>();
  private openedDevices = new Set<string>();
  private deviceSnapshots = new Map<string, DeviceAccountsEntry>();

  constructor(readonly auth: CindyAuthClient) {}

  async rememberDevice(deviceId: string | null) {
    const ownerId = this.tokens?.membership.id,
      generation = this.generation;
    if (!ownerId || this.loggingOut) throw Error("请先登录");
    await store(async () => {
      if (
        this.loggingOut ||
        generation !== this.generation ||
        this.tokens?.membership.id !== ownerId
      )
        throw Error("连接已结束");
      await SecureStore.setItemAsync(
        LAST_DEVICE_KEY,
        JSON.stringify({ ownerId, deviceId }),
        {
          keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
        },
      );
    });
    if (generation !== this.generation) throw Error("连接已结束");
  }

  async readLastDevice(): Promise<string | null> {
    const ownerId = this.tokens?.membership.id,
      generation = this.generation;
    if (!ownerId || this.loggingOut) return null;
    await storageQueue.catch(() => {});
    const saved = await SecureStore.getItemAsync(LAST_DEVICE_KEY);
    if (
      !saved ||
      generation !== this.generation ||
      this.tokens?.membership.id !== ownerId ||
      this.loggingOut
    )
      return null;
    try {
      const value = JSON.parse(saved);
      return value?.ownerId === ownerId &&
        typeof value.deviceId === "string" &&
        value.deviceId.length > 0 &&
        value.deviceId.length <= 256
        ? value.deviceId
        : null;
    } catch {
      return null;
    }
  }

  async saveSession(tokens: AuthTokenPair, generation = this.generation) {
    if (this.loggingOut) throw Error("正在退出登录，请稍后");
    if (generation !== this.generation) throw Error("登录已取消");
    await store(() =>
      SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(tokens), {
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
      }),
    );
    if (generation !== this.generation) throw Error("登录已取消");
    if (this.tokens?.membership.id !== tokens.membership.id) {
      this.agyByDevice.clear();
      this.deviceSnapshots.clear();
    }
    this.tokens = tokens;
    this.refreshedAt = Date.now();
  }

  async restoreSession() {
    await storageQueue.catch(() => {});
    const saved = await SecureStore.getItemAsync(SESSION_KEY);
    if (!saved) return;
    try {
      this.tokens = tokenPairSchema.parse(JSON.parse(saved));
    } catch {
      await store(() => SecureStore.deleteItemAsync(SESSION_KEY));
    }
  }

  disconnect() {
    this.generation++;
    this.openedDevices.clear();
    this.link?.stop();
    this.link = null;
  }

  async accessToken(force = false): Promise<string> {
    if (this.loggingOut) throw Error("正在退出登录，请稍后");
    if (!this.tokens) throw Error("请先登录");
    if (!force && Date.now() - this.refreshedAt < 5 * 60_000)
      return this.tokens.accessToken;
    if (this.refreshing) return this.refreshing;
    const generation = this.generation,
      refreshToken = this.tokens.refreshToken;
    const pending = (async () => {
      try {
        const tokens = await this.auth.refresh(refreshToken);
        await this.saveSession(tokens, generation);
        return tokens.accessToken;
      } catch (error) {
        if (
          generation === this.generation &&
          error instanceof AuthApiError &&
          (error.statusCode === 401 ||
            ["INVALID_REFRESH_TOKEN", "SESSION_REVOKED"].includes(error.code))
        )
          await this.logout();
        throw error;
      }
    })();
    this.refreshing = pending;
    try {
      return await pending;
    } finally {
      if (this.refreshing === pending) this.refreshing = null;
    }
  }

  static async create() {
    let id = await SecureStore.getItemAsync("usage-device");
    if (!id) {
      id = `usage-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      await SecureStore.setItemAsync("usage-device", id);
    }
    const remote = new Remote(
      new CindyAuthClient({
        baseUrl: endpoints.authApiBaseUrl,
        region: "cn",
        deviceId: id,
        clientType: "mobile",
        locale: "zh-CN",
        fetch,
      }),
    );
    await remote.restoreSession();
    return remote;
  }

  async logout() {
    if (this.loggingOut) throw Error("正在退出登录，请稍后");
    this.loggingOut = true;
    this.generation++;
    this.openedDevices.clear();
    this.link?.stop();
    this.link = null;
    try {
      await store(async () => {
        await SecureStore.deleteItemAsync(LAST_DEVICE_KEY);
        await SecureStore.deleteItemAsync(SESSION_KEY);
      });
      this.agyByDevice.clear();
      this.deviceSnapshots.clear();
      this.tokens = null;
      this.refreshedAt = 0;
    } catch {
      throw Error("退出登录未完成，无法清除本机登录记录，请重试。");
    } finally {
      this.loggingOut = false;
    }
  }

  async devices(): Promise<Device[]> {
    if (!this.tokens) throw Error("请先登录");
    const response = await fetch(
      `${endpoints.deviceLinkApiBaseUrl}/api/device-link/devices`,
      {
        headers: { Authorization: `Bearer ${await this.accessToken()}` },
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!response.ok)
      throw Error(
        response.status === 401 ? "登录已过期，请重新登录" : "设备列表读取失败",
      );
    return (await response.json()).devices.filter(
      (d: Device) =>
        !["ios", "android"].includes(d.platform) &&
        typeof d.deviceId === "string" &&
        !d.deviceId.startsWith("quota-cat-"),
    );
  }

  async connect() {
    if (this.loggingOut) throw Error("正在退出登录，请稍后");
    if (!this.link) {
      this.link = new DeviceLinkClient({
        getWsUrl: () =>
          endpoints.deviceLinkApiBaseUrl.replace("https:", "wss:") +
          "/api/device-link/ws",
        getToken: async () => (this.tokens ? this.accessToken() : null),
        getHello: () => ({
          deviceName: "猫猫 iOS",
          platform: "ios",
          appVersion: "0.2.0",
          remoteControlEnabled: false,
          busy: false,
        }),
        createWebSocket: createRnWebSocket,
      });
      this.link.start();
    }
    await this.link.waitUntilOnline(15000);
    return this.link;
  }

  private async openPeer(
    link: DeviceLinkClient,
    device: string,
    generation: number,
    forceReopen: boolean,
  ) {
    if (generation !== this.generation) throw Error("连接已结束");
    const ready =
      typeof (link as { isLinkReady?: (peer: string) => boolean }).isLinkReady ===
      "function"
        ? (link as { isLinkReady: (peer: string) => boolean }).isLinkReady(device)
        : true;
    if (!forceReopen && this.openedDevices.has(device) && ready) return;
    await link.openLink(
      device,
      {
        controllerName: "猫猫 iOS",
        protocolVersion: PROTOCOL_VERSION,
        appVersion: "0.2.0",
      },
      15000,
    );
    if (generation !== this.generation) throw Error("连接已结束");
    this.openedDevices.add(device);
  }

  async usage(device: string): Promise<Account[]> {
    const generation = this.generation;
    const link = await this.connect();
    await this.openPeer(link, device, generation, false);
    const read = async (channel: string, args: unknown[] = []) => {
      if (generation !== this.generation) throw Error("连接已结束");
      const timeoutMs =
        channel === "maker:usage:antigravity-subscription" ||
        channel === SUBSCRIPTION_ACCOUNTS_CHANNEL
          ? 25000
          : 15000;
      const result = await link.invoke(device, { channel, args }, timeoutMs);
      if (generation !== this.generation) throw Error("连接已结束");
      if (!result.ok)
        throw Object.assign(
          Error("电脑未能返回用量，请确认版本和远程连接权限"),
          { code: result.error?.code },
        );
      return result.result as any;
    };
    let catalog: any;
    try {
      catalog = await read("maker:provider:list");
    } catch (err: any) {
      if (generation !== this.generation) throw err;
      const code = err?.code;
      if (
        code === "LINK_NOT_OPEN" ||
        code === "NOT_LINKED" ||
        code === "NOT_CONNECTED"
      ) {
        this.openedDevices.delete(device);
        await this.openPeer(link, device, generation, true);
        catalog = await read("maker:provider:list");
      } else {
        this.openedDevices.delete(device);
        throw err;
      }
    }
    const rawList = Array.isArray(catalog?.providers) ? catalog.providers : [];
    const providers = rawList.filter(
      (p: any) =>
        p.connected &&
        !p.removed &&
        !p.suspended &&
        !p.subscriptionPoolAlias &&
        p.auth?.method === "oauth" &&
        (!p.access || p.access.kind === "subscription") &&
        (["claude", "codex"].includes(p.auth.native) ||
          ["anthropic", "openai"].includes(p.id) ||
          providerPoolKind(asRecord(p)) !== null),
    );
    const agyProviderIds: string[] = [];
    const seenAgy = new Set<string>();
    for (const p of rawList) {
      const id = typeof p?.id === "string" ? p.id : "";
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
    if (!seenAgy.has("antigravity")) agyProviderIds.unshift("antigravity");

    const providerReads: Promise<Account[][]> = Promise.all(
      providers.map(async (p: any): Promise<Account[]> => {
        const rawProvider = asRecord(p);
        const poolKind = providerPoolKind(rawProvider);
        const isOpenAi =
          p.auth?.native === "codex" ||
          p.id === "openai" ||
          poolKind === "openai";
        const base: Account = {
          id: p.id,
          providerId: p.id,
          name: p.name || (isOpenAi ? "Codex" : "Claude"),
          service: isOpenAi ? "ChatGPT" : "Claude",
          plan: "",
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
              { action: "read", providerId: base.id },
            ]);
            const { pool, single: one } = splitPool(
              parsePoolMembers(base, rawPool),
            );
            if (pool) return pool;
            const readySingle = readySinglePoolAccount(base, one);
            if (readySingle) {
              return [
                withPoolDetails(readySingle, null, fallbackId, fallbackKey),
              ];
            }
            single = one;
          } catch {
            single = null;
          }
        }
        try {
          if (isOpenAi) {
            const raw = await read(
              "maker:usage:codex-rate-limits",
              p.id === "openai" ? [p.id, DEFAULT_ACCOUNT_USAGE_SCOPE] : [p.id],
            );
            return [
              withPoolDetails(
                parseCodexAccount(
                  base,
                  asRecord(raw),
                  true,
                  fallbackId,
                  fallbackKey,
                ),
                single,
                fallbackId,
                fallbackKey,
              ),
            ];
          }
          const raw = await read(
            "maker:usage:claude-subscription",
            p.id === "anthropic"
              ? [p.id, false, DEFAULT_ACCOUNT_USAGE_SCOPE]
              : [p.id],
          );
          return [
            withPoolDetails(
              parseClaudeAccount(base, asRecord(raw), true, fallbackId),
              single,
              fallbackId,
            ),
          ];
        } catch {
          return [
            withPoolDetails(
              { ...base, failed: true },
              single,
              fallbackId,
              fallbackKey,
            ),
          ];
        }
      }),
    );

    const agyReads = Promise.all(
      agyProviderIds.map(async (agyId) => {
        const agyBase: Account = {
          id: agyId,
          providerId: agyId,
          name: "Antigravity",
          service: "Antigravity",
          plan: "",
          windows: [],
          updated: null,
          failed: false,
        };
        let agySingle: Account | null = null;
        try {
          const rawPool = await read(SUBSCRIPTION_ACCOUNTS_CHANNEL, [
            { action: "read", providerId: agyId },
          ]);
          const { pool, single } = splitPool(
            parsePoolMembers(agyBase, rawPool),
          );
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
            "maker:usage:antigravity-subscription",
            agyId === "antigravity" ? [] : [agyId],
          );
          const agyRaw = antigravityAccount(legacyValue, agyId);
          if (!agyRaw) return { accounts: [] as Account[], failed: false };
          const merged = withPoolDetails(agyRaw, agySingle);
          return { accounts: [merged], failed: merged.failed };
        } catch (error: any) {
          return {
            accounts: [] as Account[],
            failed: error?.code !== "CHANNEL_NOT_ALLOWED",
          };
        }
      }),
    );

    const [providerGroups, agyResults] = await Promise.all([
      providerReads,
      agyReads,
    ]);
    if (generation !== this.generation) throw Error("连接已结束");
    const accounts: Account[] = providerGroups.flat();
    const collectedAgy = agyResults.flatMap((r) => r.accounts);
    const validAgy = collectedAgy.filter((m) => !m.failed && m.windows.length > 0);
    const anyAgyFailed = agyResults.some((r) => r.failed);
    const previous = this.agyByDevice.get(device);
    if (validAgy.length > 0) {
      this.agyByDevice.set(device, validAgy);
      accounts.push(...collectedAgy);
    } else if (previous?.length && (anyAgyFailed || collectedAgy.some((m) => m.failed))) {
      accounts.push(
        ...previous.map((member) => ({
          ...member,
          error: "本次刷新失败，显示上次读取的额度。",
        })),
      );
    } else {
      this.agyByDevice.delete(device);
      accounts.push(...collectedAgy);
    }
    const order = { Claude: 0, Antigravity: 1, ChatGPT: 2 };
    return accounts.sort((a, b) => order[a.service] - order[b.service]);
  }

  async usageAll(
    onProgress?: (accounts: Account[]) => void,
  ): Promise<{ accounts: Account[]; onlineDevices: number; devices: Device[] }> {
    const generation = this.generation;
    const devices = await this.devices();
    if (generation !== this.generation) throw Error("连接已结束");
    const liveIds = new Set(devices.map((d) => d.deviceId));
    for (const id of [...this.deviceSnapshots.keys()]) {
      if (!liveIds.has(id)) this.deviceSnapshots.delete(id);
    }
    for (const d of devices) {
      const prev = this.deviceSnapshots.get(d.deviceId);
      this.deviceSnapshots.set(d.deviceId, {
        deviceId: d.deviceId,
        online: d.online,
        remoteControlEnabled: d.remoteControlEnabled,
        accounts: prev?.accounts ?? [],
      });
    }
    const targets = devices.filter((d) => d.online && d.remoteControlEnabled);
    if (!targets.length) {
      return { accounts: [], onlineDevices: 0, devices };
    }
    await this.connect();
    if (generation !== this.generation) throw Error("连接已结束");

    let cursor = 0;
    const workers = Math.min(MAX_CONCURRENT_DEVICES, targets.length);
    await Promise.all(
      Array.from({ length: workers }, async () => {
        while (cursor < targets.length) {
          const target = targets[cursor++]!;
          if (generation !== this.generation) return;
          try {
            const list = await this.usage(target.deviceId);
            if (generation !== this.generation) return;
            this.deviceSnapshots.set(target.deviceId, {
              deviceId: target.deviceId,
              online: true,
              remoteControlEnabled: true,
              accounts: list,
            });
            onProgress?.(deduplicateAccounts([...this.deviceSnapshots.values()]));
          } catch {
            if (generation !== this.generation) return;
          }
        }
      }),
    );
    if (generation !== this.generation) throw Error("连接已结束");
    return {
      accounts: deduplicateAccounts([...this.deviceSnapshots.values()]),
      onlineDevices: targets.length,
      devices,
    };
  }

  async refreshAccount(accountId: string): Promise<Account[]> {
    const generation = this.generation;
    const groups = resolveAccountGroups([...this.deviceSnapshots.values()]);
    const candidates = [...(groups.get(accountId) ?? [])];
    if (!candidates.length) {
      return (await this.usageAll()).accounts;
    }
    candidates.sort(
      (a, b) =>
        Number(!b.account.failed) - Number(!a.account.failed) ||
        Number(!!b.account.poolAccountId) - Number(!!a.account.poolAccountId) ||
        (b.account.updated ?? 0) - (a.account.updated ?? 0) ||
        a.deviceId.localeCompare(b.deviceId),
    );
    const link = await this.connect();
    for (const { deviceId, account: source } of candidates) {
      if (generation !== this.generation) throw Error("连接已结束");
      const ok = await this.refreshSingleAccountOnDevice(
        link,
        deviceId,
        source,
        generation,
      );
      if (ok) break;
    }
    if (generation !== this.generation) throw Error("连接已结束");
    return deduplicateAccounts([...this.deviceSnapshots.values()]);
  }

  private async refreshSingleAccountOnDevice(
    link: DeviceLinkClient,
    deviceId: string,
    source: Account,
    generation: number,
  ): Promise<boolean> {
    try {
      await this.openPeer(link, deviceId, generation, false);
    } catch {
      return false;
    }
    const invoke = async (channel: string, args: unknown[] = []) => {
      if (generation !== this.generation) throw Error("连接已结束");
      const timeoutMs =
        channel === "maker:usage:antigravity-subscription" ||
        channel === SUBSCRIPTION_ACCOUNTS_CHANNEL
          ? 25000
          : 15000;
      const first = await link.invoke(deviceId, { channel, args }, timeoutMs);
      if (first.ok) return first.result;
      const code: string | undefined = first.error?.code;
      if (
        code === "LINK_NOT_OPEN" ||
        code === "NOT_LINKED" ||
        code === "NOT_CONNECTED"
      ) {
        this.openedDevices.delete(deviceId);
        await this.openPeer(link, deviceId, generation, true);
        const retry = await link.invoke(deviceId, { channel, args }, timeoutMs);
        if (retry.ok) return retry.result;
        throw Object.assign(Error("refresh failed"), { code: retry.error?.code });
      }
      throw Object.assign(Error("refresh failed"), { code });
    };

    const providerId = source.providerId ?? source.id;
    const base: Account = {
      id: providerId,
      providerId,
      name:
        source.service === "Claude"
          ? "Claude"
          : source.service === "Antigravity"
            ? "Antigravity"
            : "Codex",
      service: source.service,
      plan: "",
      windows: [],
      updated: null,
      failed: false,
    };

    if (source.poolAccountId) {
      let poolPayload: unknown = null;
      try {
        poolPayload = await invoke(SUBSCRIPTION_ACCOUNTS_CHANNEL, [
          {
            action: "read",
            providerId,
            refreshUsageAccountId: source.poolAccountId,
          },
        ]);
      } catch {
        try {
          poolPayload = await invoke(SUBSCRIPTION_ACCOUNTS_CHANNEL, [
            { action: "read", providerId },
          ]);
        } catch {
          poolPayload = null;
        }
      }
      const members = poolPayload ? parsePoolMembers(base, poolPayload) : null;
      if (members?.length) {
        const entry = this.deviceSnapshots.get(deviceId);
        if (entry) {
          const prevByPool = new Map<string, Account>();
          for (const a of entry.accounts) {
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
          entry.accounts = [
            ...entry.accounts.filter((a) => (a.providerId ?? a.id) !== providerId),
            ...updatedMembers,
          ];
        }
        return true;
      }
    }

    let refreshed: Account | null = null;
    try {
      if (source.service === "Claude") {
        const args =
          providerId === "anthropic"
            ? ["anthropic", true, DEFAULT_ACCOUNT_USAGE_SCOPE]
            : [providerId, true];
        const raw = await invoke("maker:usage:claude-subscription", args);
        refreshed = parseClaudeAccount(base, asRecord(raw), true, source.identity);
      } else if (source.service === "ChatGPT") {
        const args =
          providerId === "openai"
            ? ["openai", DEFAULT_ACCOUNT_USAGE_SCOPE]
            : [providerId];
        const raw = await invoke("maker:usage:codex-rate-limits", args);
        refreshed = parseCodexAccount(
          base,
          asRecord(raw),
          true,
          source.identity,
          source.accountKey,
        );
      } else {
        const args = providerId === "antigravity" ? [] : [providerId];
        const raw = await invoke("maker:usage:antigravity-subscription", args);
        refreshed = antigravityAccount(raw, providerId);
      }
    } catch {
      return false;
    }
    if (!refreshed) return false;
    const merged: Account = {
      ...refreshed,
      id: source.id,
      providerId,
      identity: refreshed.identity ?? source.identity,
      accountKey: refreshed.accountKey ?? source.accountKey,
      poolAccountId: refreshed.poolAccountId ?? source.poolAccountId,
      plan: refreshed.plan || source.plan,
    };
    const entry = this.deviceSnapshots.get(deviceId);
    if (entry) {
      const exists = entry.accounts.some((a) => a.id === source.id);
      entry.accounts = exists
        ? entry.accounts.map((a) => (a.id === source.id ? merged : a))
        : [...entry.accounts, merged];
    }
    return true;
  }
}
