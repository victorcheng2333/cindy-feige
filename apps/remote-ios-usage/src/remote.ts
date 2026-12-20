import { antigravityAccount } from "./antigravityQuota";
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
  name: string;
  plan: string;
  service: "Claude" | "ChatGPT" | "Antigravity";
  identity?: string;
  error?: string;
  windows: Quota[];
  updated: number | null;
  failed: boolean;
};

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

function providerPoolKind(p: Record<string, unknown>): "anthropic" | "openai" | null {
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

function parseCodexAccount(
  base: Account,
  raw: Record<string, unknown>,
  enforceProviderId: boolean,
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
  const account: Account = {
    ...base,
    windows: [],
    plan: formatCodexPlanLabel(asRecord(raw.account).planType) ?? "",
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
): Account {
  if (
    enforceProviderId &&
    base.id !== "anthropic" &&
    raw.providerId !== base.id
  ) {
    throw Error("账号作用域不支持");
  }
  const account: Account = {
    ...base,
    windows: [],
    plan:
      formatClaudeSubscriptionPlanLabel(
        raw.subscriptionType,
        raw.planTier,
        raw.planDisplayName,
      ) ?? "",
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
    const accountKey = trimmedText(member.accountKey, 200);
    if (accountKey && seenKeys.has(accountKey)) continue;
    seenIds.add(accountId);
    if (accountKey) seenKeys.add(accountKey);

    const usage = asRecord(member.usage);
    let account: Account | null = null;
    if (base.service === "Claude" && usage.claude && typeof usage.claude === "object") {
      try {
        account = parseClaudeAccount(
          base,
          { ...asRecord(usage.claude), providerId: base.id },
          false,
        );
      } catch {
        account = null;
      }
    } else if (base.service === "ChatGPT" && usage.codex && typeof usage.codex === "object") {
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
    } else if (base.service === "Antigravity" && usage.plugin && typeof usage.plugin === "object") {
      account = parsePluginEngineUsage(base, asRecord(usage.plugin));
    }

    const next: Account = account ?? { ...base, windows: [] };
    next.id = `${base.id}:${accountId}`;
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
          : trimmedText(member.planDisplayName) ?? trimmedText(member.plan);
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

function splitPool(members: Account[] | null): { pool: Account[] | null; single: Account | null } {
  if (!members || !members.length) return { pool: null, single: null };
  if (members.length >= 2) return { pool: members, single: null };
  return { pool: null, single: members[0]! };
}

function readySinglePoolAccount(base: Account, single: Account | null): Account | null {
  if (!single || single.failed || !single.windows.length) return null;
  return { ...single, id: base.id, name: base.name };
}

function withPoolDetails(account: Account, single: Account | null, fallbackIdentity?: string): Account {
  const next = { ...account };
  if (!next.identity && single?.identity) next.identity = single.identity;
  if (!next.identity && fallbackIdentity) next.identity = fallbackIdentity;
  if (single?.plan) next.plan = single.plan;
  return next;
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
  constructor(readonly auth: CindyAuthClient) {}
  async rememberDevice(deviceId: string | null) {
    const ownerId = this.tokens?.membership.id, generation = this.generation;
    if (!ownerId || this.loggingOut) throw Error("请先登录");
    await store(async () => {
      if (this.loggingOut || generation !== this.generation || this.tokens?.membership.id !== ownerId)
        throw Error("连接已结束");
      await SecureStore.setItemAsync(LAST_DEVICE_KEY, JSON.stringify({ ownerId, deviceId }), {
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
      });
    });
    if (generation !== this.generation) throw Error("连接已结束");
  }
  async readLastDevice(): Promise<string | null> {
    const ownerId = this.tokens?.membership.id, generation = this.generation;
    if (!ownerId || this.loggingOut) return null;
    await storageQueue.catch(() => {});
    const saved = await SecureStore.getItemAsync(LAST_DEVICE_KEY);
    if (!saved || generation !== this.generation || this.tokens?.membership.id !== ownerId || this.loggingOut) return null;
    try {
      const value = JSON.parse(saved);
      return value?.ownerId === ownerId && typeof value.deviceId === "string" && value.deviceId.length > 0 && value.deviceId.length <= 256
        ? value.deviceId : null;
    } catch { return null; }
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
    if (this.tokens?.membership.id !== tokens.membership.id) this.agyByDevice.clear();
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
          appVersion: "0.1.0",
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
  async usage(device: string): Promise<Account[]> {
    const generation = this.generation;
    const link = await this.connect();
    const ensureOpen = async (forceReopen: boolean) => {
      if (generation !== this.generation) throw Error("连接已结束");
      const ready = typeof (link as { isLinkReady?: (peer: string) => boolean }).isLinkReady === "function"
        ? (link as { isLinkReady: (peer: string) => boolean }).isLinkReady(device)
        : true;
      if (!forceReopen && this.openedDevices.has(device) && ready) return;
      await link.openLink(
        device,
        {
          controllerName: "猫猫 iOS",
          protocolVersion: PROTOCOL_VERSION,
          appVersion: "0.1.0",
        },
        15000,
      );
      if (generation !== this.generation) throw Error("连接已结束");
      this.openedDevices.add(device);
    };
    await ensureOpen(false);
    const read = async (channel: string, args: unknown[] = []) => {
      if (generation !== this.generation) throw Error("连接已结束");
      const result = await link.invoke(device, { channel, args }, 15000);
      if (generation !== this.generation) throw Error("连接已结束");
      if (!result.ok) throw Object.assign(Error("电脑未能返回用量，请确认版本和远程连接权限"), { code: result.error?.code });
      return result.result as any;
    };
    let catalog: any;
    try {
      catalog = await read("maker:provider:list");
    } catch (err: any) {
      if (generation !== this.generation) throw err;
      const code = err?.code;
      if (code === "LINK_NOT_OPEN" || code === "NOT_LINKED" || code === "NOT_CONNECTED") {
        this.openedDevices.delete(device);
        await ensureOpen(true);
        catalog = await read("maker:provider:list");
      } else {
        this.openedDevices.delete(device);
        throw err;
      }
    }
    const providers = (catalog.providers as any[]).filter(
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
    const providerReads: Promise<Account[][]> = Promise.all(
      providers.map(async (p): Promise<Account[]> => {
        const rawProvider = asRecord(p);
        const poolKind = providerPoolKind(rawProvider);
        const isOpenAi =
          p.auth?.native === "codex" ||
          p.id === "openai" ||
          poolKind === "openai";
        const base: Account = {
          id: p.id,
          name: p.name || (isOpenAi ? "ChatGPT" : "Claude"),
          service: isOpenAi ? "ChatGPT" : "Claude",
          plan: "",
          windows: [],
          updated: null,
          failed: false,
        };
        let single: Account | null = null;
        if (readsSubscriptionPool(rawProvider)) {
          try {
            const rawPool = await read(SUBSCRIPTION_ACCOUNTS_CHANNEL, [
              { action: "read", providerId: base.id },
            ]);
            const { pool, single: one } = splitPool(parsePoolMembers(base, rawPool));
            if (pool) return pool;
            const readySingle = readySinglePoolAccount(base, one);
            if (readySingle) {
              return [withPoolDetails(readySingle, null, providerIdentity(rawProvider))];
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
                parseCodexAccount(base, asRecord(raw), true),
                single,
                providerIdentity(rawProvider),
              ),
            ];
          }
          const raw = await read(
            "maker:usage:claude-subscription",
            p.id === "anthropic" ? [p.id, false, DEFAULT_ACCOUNT_USAGE_SCOPE] : [p.id],
          );
          return [
            withPoolDetails(
              parseClaudeAccount(base, asRecord(raw), true),
              single,
              providerIdentity(rawProvider),
            ),
          ];
        } catch {
          return [
            withPoolDetails(
              { ...base, failed: true },
              single,
              providerIdentity(rawProvider),
            ),
          ];
        }
      }),
    );
    const agyBase: Account = {
      id: "antigravity",
      name: "Agy",
      service: "Antigravity",
      plan: "",
      windows: [],
      updated: null,
      failed: false,
    };
    const agyRead = (async (): Promise<{
      pool: Account[] | null;
      single: Account | null;
      legacyValue: unknown;
      legacyFailed: boolean;
    }> => {
      let agySingle: Account | null = null;
      try {
        const rawPool = await read(SUBSCRIPTION_ACCOUNTS_CHANNEL, [
          { action: "read", providerId: "antigravity" },
        ]);
        const { pool, single } = splitPool(parsePoolMembers(agyBase, rawPool));
        if (pool) {
          return { pool, single: null, legacyValue: null, legacyFailed: false };
        }
        const readySingle = readySinglePoolAccount(agyBase, single);
        if (readySingle) {
          return { pool: [readySingle], single: null, legacyValue: null, legacyFailed: false };
        }
        agySingle = single;
      } catch {
        agySingle = null;
      }
      return read("maker:usage:antigravity-subscription").then(
        value => ({ pool: null, single: agySingle, legacyValue: value, legacyFailed: false }),
        error => ({
          pool: null,
          single: agySingle,
          legacyValue: null,
          legacyFailed: error?.code !== "CHANNEL_NOT_ALLOWED",
        }),
      );
    })();
    const [providerGroups, agyResult] = await Promise.all([providerReads, agyRead]);
    if (generation !== this.generation) throw Error("连接已结束");
    const accounts: Account[] = providerGroups.flat();
    const previous = this.agyByDevice.get(device);
    if (agyResult.pool) {
      const validMembers = agyResult.pool.filter(member => !member.failed && member.windows.length > 0);
      if (validMembers.length > 0) {
        this.agyByDevice.set(device, validMembers);
        accounts.push(...agyResult.pool);
      } else if (previous?.length) {
        accounts.push(
          ...previous.map(member => ({
            ...member,
            error: "本次刷新失败，显示上次读取的额度。",
          })),
        );
      } else {
        this.agyByDevice.delete(device);
        accounts.push(...agyResult.pool);
      }
    } else {
      const agyRaw = antigravityAccount(agyResult.legacyValue);
      const agy = agyRaw ? withPoolDetails(agyRaw, agyResult.single) : null;
      if (agy && !agy.failed) {
        this.agyByDevice.set(device, [agy]);
        accounts.push(agy);
      } else if (previous?.length && (agyResult.legacyFailed || agy?.failed)) {
        accounts.push(
          ...previous.map(member => ({
            ...member,
            error: "本次刷新失败，显示上次读取的额度。",
          })),
        );
      } else {
        this.agyByDevice.delete(device);
        if (agy) accounts.push(agy);
      }
    }
    const order = { Claude: 0, ChatGPT: 1, Antigravity: 2 };
    return accounts.sort((a, b) => order[a.service] - order[b.service]);
  }
}
