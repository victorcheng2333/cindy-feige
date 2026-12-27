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
import {
  applyAccountOrder,
  keepLastReadings,
  markCached,
  mergeAccountOrder,
  parseQuotaAccountsCache,
  serializeQuotaAccountsCache,
  type AccountOrder,
} from "../../../packages/maker-shared/src/quotaAccountsCache";
import { deleteQuotaCache, readQuotaCache, writeQuotaCache } from "./quotaCache";
import {
  deduplicateAccounts,
  readDeviceAccounts,
  refreshCandidates,
  refreshDeviceAccount,
  SUBSCRIPTION_ACCOUNTS_CHANNEL,
  type Account as SharedAccount,
  type AccountIssue,
  type DeviceAccountsEntry,
} from "../../../packages/maker-shared/src/subscriptionQuotaAccounts";

export {
  codexAccountDisplayKey,
  deduplicateAccounts,
  isCurrentQuota,
  resolveAccountGroups,
} from "../../../packages/maker-shared/src/subscriptionQuotaAccounts";
export type { Quota } from "../../../packages/maker-shared/src/subscriptionQuotaAccounts";

const SESSION_KEY = "usage-cn-session";
const LAST_DEVICE_KEY = "usage-cn-last-device-v1";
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

const ISSUE_TEXT: Record<AccountIssue, string> = {
  "signed-out": "这个账号需要在远端 Cindy 重新登录。",
  unavailable: "暂未读到这个账号的额度。",
  "agy-unavailable": "暂未读到 Antigravity 额度，请确认远端 CLI 已登录且能联网。",
  "stale-reading": "本次刷新失败，显示上次读取的额度。",
};

export type Account = SharedAccount & { error?: string };

function withIssueText(account: SharedAccount): Account {
  const { error: _previous, ...rest } = account as Account;
  return rest.issue ? { ...rest, error: ISSUE_TEXT[rest.issue] } : rest;
}

export type Overview = {
  accounts: Account[];
  updatedAtMs: number | null;
  cachedAtMs: number | null;
};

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
  private accountOrder: AccountOrder = [];
  private updatedAtMs: number | null = null;
  private cachedSince: number | null = null;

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
      this.clearReadings();
      this.tokens = tokens;
      this.restoreReadings();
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
      return;
    }
    this.restoreReadings();
  }

  private clearReadings() {
    this.agyByDevice.clear();
    this.deviceSnapshots.clear();
    this.accountOrder = [];
    this.updatedAtMs = null;
    this.cachedSince = null;
  }

  private restoreReadings() {
    const ownerId = this.tokens?.membership.id;
    const cached = ownerId ? parseQuotaAccountsCache(readQuotaCache(ownerId)) : null;
    if (!cached) return;
    this.accountOrder = cached.order;
    this.updatedAtMs = this.cachedSince = cached.updatedAtMs;
    for (const { deviceId, accounts } of cached.devices) {
      this.deviceSnapshots.set(deviceId, {
        deviceId,
        online: true,
        remoteControlEnabled: true,
        accounts: markCached(accounts).map(withIssueText),
      });
      const agy = accounts.filter(
        (a) => a.service === "Antigravity" && !a.failed && a.windows.length > 0,
      );
      if (agy.length) this.agyByDevice.set(deviceId, agy);
    }
  }

  private saveReadings() {
    const ownerId = this.tokens?.membership.id;
    if (!ownerId || this.loggingOut) return;
    writeQuotaCache(
      ownerId,
      serializeQuotaAccountsCache({
        order: [...this.accountOrder],
        updatedAtMs: this.updatedAtMs,
        devices: [...this.deviceSnapshots.values()],
      }),
    );
  }

  overview(): Overview {
    const entries = [...this.deviceSnapshots.values()];
    const live = entries.some((e) => e.online && e.remoteControlEnabled);
    const accounts = applyAccountOrder(
      deduplicateAccounts(
        live
          ? entries
          : entries.map((e) => ({ ...e, online: true, remoteControlEnabled: true })),
      ),
      this.accountOrder,
    );
    return {
      accounts,
      updatedAtMs: this.updatedAtMs,
      cachedAtMs: accounts.some((a) => a.cached) ? this.cachedSince : null,
    };
  }

  reorderAccounts(accountIds: readonly string[]): Overview {
    this.accountOrder = mergeAccountOrder(
      this.overview().accounts,
      accountIds,
      this.accountOrder,
    );
    this.saveReadings();
    return this.overview();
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
      deleteQuotaCache();
      this.clearReadings();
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
          appVersion: "0.2.1",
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
        appVersion: "0.2.1",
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
    const { accounts, agyCache } = await readDeviceAccounts(
      read,
      catalog,
      this.agyByDevice.get(device),
    );
    if (generation !== this.generation) throw Error("连接已结束");
    if (agyCache) this.agyByDevice.set(device, agyCache);
    else this.agyByDevice.delete(device);
    return accounts.map(withIssueText);
  }

  async usageAll(
    onProgress?: (overview: Overview) => void,
  ): Promise<Overview & { onlineDevices: number; devices: Device[] }> {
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
      if (this.overview().cachedAtMs === null) this.cachedSince = this.updatedAtMs;
      for (const entry of this.deviceSnapshots.values())
        entry.accounts = markCached(entry.accounts);
      return { ...this.overview(), onlineDevices: 0, devices };
    }
    onProgress?.(this.overview());
    await this.connect();
    if (generation !== this.generation) throw Error("连接已结束");

    let cursor = 0;
    let answered = false;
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
              accounts: keepLastReadings(
                this.deviceSnapshots.get(target.deviceId)?.accounts ?? [],
                list,
              ).map(withIssueText),
            });
            answered = true;
            onProgress?.(this.overview());
          } catch {
            if (generation !== this.generation) return;
          }
        }
      }),
    );
    if (generation !== this.generation) throw Error("连接已结束");
    if (answered) {
      this.updatedAtMs = Date.now();
      this.saveReadings();
    }
    return {
      ...this.overview(),
      onlineDevices: targets.length,
      devices,
    };
  }

  async refreshAccount(accountId: string): Promise<Overview> {
    const generation = this.generation;
    const candidates = refreshCandidates(
      [...this.deviceSnapshots.values()],
      accountId,
    );
    if (!candidates.length) {
      return this.usageAll();
    }
    const link = await this.connect();
    for (const { deviceId, account: source } of candidates) {
      if (generation !== this.generation) throw Error("连接已结束");
      const ok = await this.refreshSingleAccountOnDevice(
        link,
        deviceId,
        source,
        generation,
      );
      if (ok) {
        this.updatedAtMs = Date.now();
        this.saveReadings();
        break;
      }
    }
    if (generation !== this.generation) throw Error("连接已结束");
    return this.overview();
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

    const entry = this.deviceSnapshots.get(deviceId);
    const next = await refreshDeviceAccount(
      invoke,
      source,
      entry?.accounts ?? [],
    );
    if (!next) return false;
    if (entry) entry.accounts = keepLastReadings(entry.accounts, next).map(withIssueText);
    return true;
  }
}
