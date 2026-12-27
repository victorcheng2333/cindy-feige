import { beforeEach, expect, it, vi } from "vitest";
const vault = vi.hoisted(() => new Map<string, string>());
vi.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: "device-only",
  getItemAsync: vi.fn(async (key: string) => vault.get(key) ?? null),
  setItemAsync: vi.fn(async (key: string, value: string) => {
    vault.set(key, value);
  }),
  deleteItemAsync: vi.fn(async (key: string) => {
    vault.delete(key);
  }),
}));
const files = vi.hoisted(() => new Map<string, string>());
vi.mock("expo-file-system", () => ({
  Paths: { document: "doc" },
  File: class {
    path: string;
    constructor(...parts: string[]) {
      this.path = parts.join("/");
    }
    get exists() {
      return files.has(this.path);
    }
    textSync() {
      return files.get(this.path)!;
    }
    write(value: string) {
      files.set(this.path, value);
    }
    delete() {
      files.delete(this.path);
    }
  },
}));
beforeEach(() => {
  vault.clear();
  files.clear();
});
import { Remote } from "./remote";
import * as SecureStore from "expo-secure-store";
import {
  AuthApiError,
  type CindyAuthClient,
} from "../../../packages/auth-client/src/index";
const make = () => {
  const r = new Remote({} as CindyAuthClient);
  const invoke = vi.fn();
  r.connect = vi.fn(async () => ({ openLink: vi.fn(), invoke }) as any);
  return { r, invoke };
};
it.each([
  ["anthropic", "claude", ["anthropic", false, "default-subscription-account"]],
  ["openai", "codex", ["openai", "default-subscription-account"]],
] as const)("reads the %s default account quota when pool scheduling is paused", async (id, native, args) => {
  const { r, invoke } = make();
  invoke.mockImplementation(async (_device, request) => {
    if (request.channel === "maker:provider:list") return {
      ok: true, result: { providers: [{ id, connected: true, auth: { method: "oauth", native } }] },
    };
    const payload = native === "claude"
      ? { providerId: id, fiveHour: { utilization: 32 } }
      : { providerId: id, rateLimits: { primary: { usedPercent: 32, windowMinutes: 300 } } };
    return { ok: true, result: JSON.stringify(request.args) === JSON.stringify(args) ? payload : null };
  });
  const accounts = await r.usage("mac");
  expect(accounts[0]).toMatchObject({ id, failed: false, windows: [{ minutes: 300, left: 68 }] });
});
it("keeps two Claude accounts separate and rejects an unscoped legacy reply", async () => {
  const { r, invoke } = make();
  invoke.mockImplementation(async (_d, p) => ({
    ok: true,
    result:
      p.channel === "maker:provider:list"
        ? {
            providers: ["a", "b"].map((id) => ({
              id,
              name: id,
              connected: true,
              auth: { method: "oauth", native: "claude" },
            })),
          }
        : p.args[0] === "a"
          ? {
              providerId: "a",
              fiveHour: { utilization: 78 },
              sevenDay: { utilization: 28 },
            }
          : { fiveHour: { utilization: 0 } },
  }));
  const result = await r.usage("mac");
  expect(result[0].windows.map((w) => w.left)).toEqual([22, 72]);
  expect(result[1]).toMatchObject({ failed: true, windows: [] });
});
it("fails the catalog read rather than presenting a fake empty success", async () => {
  const { r, invoke } = make();
  invoke.mockResolvedValue({ ok: false });
  await expect(r.usage("mac")).rejects.toThrow();
});
it("does not send a new invoke after logout during connection", async () => {
  const { r, invoke } = make();
  r.connect = vi.fn(async () => {
    await r.logout();
    return { openLink: vi.fn(), invoke } as any;
  });
  await expect(r.usage("mac")).rejects.toThrow("连接已结束");
  expect(invoke).not.toHaveBeenCalled();
});

const tokens = {
  accessToken: "test-access",
  refreshToken: "test-refresh",
  membership: {
    id: "member",
    kind: "org" as const,
    role: "member" as const,
    displayName: "Test",
    email: null,
    orgId: "xd",
    orgName: "XD",
  },
};
it("keeps logout retryable when keychain deletion fails, then removes the saved login on retry", async () => {
  const remote = new Remote({} as CindyAuthClient);
  await remote.saveSession(tokens);
  vi.mocked(SecureStore.deleteItemAsync).mockRejectedValueOnce(
    new Error("keychain unavailable"),
  );
  await expect(remote.logout()).rejects.toThrow("退出登录未完成");
  expect(remote.tokens).toEqual(tokens);
  expect(vault.has("usage-cn-session")).toBe(true);
  await remote.logout();
  expect(remote.tokens).toBeNull();
  const restarted = new Remote({} as CindyAuthClient);
  await restarted.restoreSession();
  expect(restarted.tokens).toBeNull();
});
it("restores login before network access and keeps it after disconnect/back", async () => {
  const auth = { refresh: vi.fn() } as unknown as CindyAuthClient;
  const r = new Remote(auth);
  await r.saveSession(tokens);
  r.disconnect();
  const restarted = new Remote(auth);
  await restarted.restoreSession();
  expect(restarted.tokens).toEqual(tokens);
  expect(auth.refresh).not.toHaveBeenCalled();
  await restarted.logout();
  const afterLogout = new Remote(auth);
  await afterLogout.restoreSession();
  expect(afterLogout.tokens).toBeNull();
});
it("retains login on transient refresh failure but clears a definitively rejected refresh token", async () => {
  const auth = {
    refresh: vi.fn().mockRejectedValue(new Error("network")),
  } as unknown as CindyAuthClient;
  const r = new Remote(auth);
  await r.saveSession(tokens);
  await expect(r.accessToken(true)).rejects.toThrow("network");
  expect(r.tokens).toEqual(tokens);
  expect(vault.has("usage-cn-session")).toBe(true);
  vi.mocked(auth.refresh).mockRejectedValue(
    new AuthApiError("INVALID_REFRESH_TOKEN", 401, "invalid"),
  );
  await expect(r.accessToken(true)).rejects.toThrow();
  expect(r.tokens).toBeNull();
  expect(vault.has("usage-cn-session")).toBe(false);
});
it("does not resurrect a login when a late refresh completes after logout", async () => {
  let finish!: (value: typeof tokens) => void;
  const auth = {
    refresh: vi.fn(
      () =>
        new Promise<typeof tokens>((resolve) => {
          finish = resolve;
        }),
    ),
  } as unknown as CindyAuthClient;
  const r = new Remote(auth);
  await r.saveSession(tokens);
  const pending = r.accessToken(true);
  const rejected = expect(pending).rejects.toThrow("取消");
  await r.logout();
  finish({ ...tokens, accessToken: "late" });
  await rejected;
  expect(r.tokens).toBeNull();
  expect(vault.has("usage-cn-session")).toBe(false);
});
it("reads ChatGPT generic quota instead of the most recent model-specific bucket and isolates custom accounts", async () => {
  const { r, invoke } = make();
  const generic = {
    primary: { usedPercent: 32, windowMinutes: 300 },
    secondary: { usedPercent: 0, windowMinutes: 10080 },
  };
  const special = { primary: { usedPercent: 99, windowMinutes: 60 } };
  invoke.mockImplementation(async (_d, p) => ({
    ok: true,
    result:
      p.channel === "maker:provider:list"
        ? {
            providers: ["openai", "second"].map((id) => ({
              id,
              connected: true,
              auth: { method: "oauth", native: "codex" },
            })),
          }
        : p.args[0] === "second"
          ? { providerId: "openai", rateLimits: generic }
          : {
              account: { planType: "pro" },
              rateLimits: special,
              rateLimitsByLimitId: { codex: generic, special },
            },
  }));
  const result = await r.usage("mac");
  expect(result[0]).toMatchObject({
    service: "ChatGPT",
    plan: "Pro",
    failed: false,
  });
  expect(result[0].windows.map((w) => [w.minutes, w.left])).toEqual([
    [300, 68],
    [10080, 100],
  ]);
  expect(result[1]).toMatchObject({ failed: true, windows: [] });
  const quotaCalls = invoke.mock.calls
    .filter((c) => !["maker:provider:list", "maker:subscription-accounts"].includes(c[1].channel))
    .map((c) => c[1]);
  expect(quotaCalls).toHaveLength(3);
  expect(quotaCalls).toEqual(
    expect.arrayContaining([
      { channel: "maker:usage:codex-rate-limits", args: ["openai", "default-subscription-account"] },
      { channel: "maker:usage:codex-rate-limits", args: ["second"] },
      { channel: "maker:usage:antigravity-subscription", args: [] },
    ]),
  );
});

it("groups Anthropic accounts before OpenAI while retaining order within each service", async () => {
  const { r, invoke } = make();
  const providers = [
    ["openai", "codex"],
    ["claude-b", "claude"],
    ["openai-other", "codex"],
    ["claude-a", "claude"],
  ].map(([id, native]) => ({
    id,
    connected: true,
    auth: { method: "oauth", native },
  }));
  invoke.mockImplementation(async (_d, p) => ({
    ok: true,
    result:
      p.channel === "maker:provider:list"
        ? { providers }
        : { providerId: p.args[0] ?? "openai" },
  }));
  expect((await r.usage("mac")).map((account) => account.id)).toEqual([
    "claude-b",
    "claude-a",
    "openai",
    "openai-other",
  ]);
});

it("blocks a new refresh while keychain deletion is pending so logout cannot resurrect the session", async () => {
  const auth = {
    refresh: vi.fn().mockResolvedValue(tokens),
  } as unknown as CindyAuthClient;
  const remote = new Remote(auth);
  await remote.saveSession(tokens);
  let finish!: () => void, entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  vi.mocked(SecureStore.deleteItemAsync).mockImplementationOnce(
    (key) =>
      new Promise<void>((resolve) => {
        finish = () => {
          vault.delete(key);
          resolve();
        };
        entered();
      }),
  );
  const logout = remote.logout();
  await started;
  await expect(remote.accessToken(true)).rejects.toThrow("正在退出登录");
  await expect(remote.saveSession(tokens)).rejects.toThrow("正在退出登录");
  await expect(remote.connect()).rejects.toThrow("正在退出登录");
  expect(auth.refresh).not.toHaveBeenCalled();
  finish();
  await logout;
  const restarted = new Remote(auth);
  await restarted.restoreSession();
  expect(restarted.tokens).toBeNull();
});

it("hides Mac quota viewers by device identity while keeping real offline and disabled computers", async () => {
  const remote = new Remote({} as CindyAuthClient);
  await remote.saveSession(tokens);
  const device = (deviceId: string) => ({ deviceId, name: "Mac", platform: "darwin", online: true, remoteControlEnabled: true });
  const fetcher = vi.fn(async () => ({ ok: true, json: async () => ({ devices: [
    { ...device("quota-cat-a"), name: "猫猫 Mac", remoteControlEnabled: false },
    { ...device("quota-cat-b"), name: "Renamed viewer", online: false },
    { ...device("real-disabled"), name: "猫猫 Mac", remoteControlEnabled: false },
    { ...device("real-offline"), online: false },
    { ...device("phone"), platform: "ios" },
  ] }) }));
  vi.stubGlobal("fetch", fetcher);
  try {
    const devices = await remote.devices();
    expect(devices.map(d => d.deviceId)).toEqual(["real-disabled", "real-offline"]);
    expect(devices[0].remoteControlEnabled).toBe(false);
    expect(devices[1].online).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});

it("restores the last device across instances and remembers an explicit return to Home", async () => {
  const remote = new Remote({} as CindyAuthClient);
  await remote.saveSession(tokens);
  await remote.rememberDevice("my-mac");
  const restarted = new Remote({} as CindyAuthClient);
  await restarted.restoreSession();
  expect(await restarted.readLastDevice()).toBe("my-mac");
  await restarted.rememberDevice(null);
  const home = new Remote({} as CindyAuthClient);
  await home.restoreSession();
  expect(await home.readLastDevice()).toBeNull();
});

it("does not restore another account's device and clears the record on logout", async () => {
  const remote = new Remote({} as CindyAuthClient);
  await remote.saveSession(tokens);
  await remote.rememberDevice("my-mac");
  await remote.saveSession({ ...tokens, membership: { ...tokens.membership, id: "other" } });
  expect(await remote.readLastDevice()).toBeNull();
  await remote.logout();
  await remote.saveSession(tokens);
  expect(await remote.readLastDevice()).toBeNull();
});

it("ignores corrupt route data without discarding the saved login", async () => {
  const remote = new Remote({} as CindyAuthClient);
  await remote.saveSession(tokens);
  vault.set("usage-cn-last-device-v1", "invalid-json");
  expect(await remote.readLastDevice()).toBeNull();
  expect(remote.tokens).toEqual(tokens);
});

it("loads agy periods through the dedicated read without adding absent windows", async () => {
  const { r, invoke } = make();
  invoke.mockImplementation(async (_d, request) => ({ ok: true, result:
    request.channel === "maker:provider:list" ? { providers: [] }
      : request.channel === "maker:usage:antigravity-subscription"
        ? { providerId: "antigravity", connected: true, status: "ready", snapshot: {
          fetchedAtMs: 1793750400000,
          windows: [
            { group: "Gemini Models", minutes: 300, remaining: 92.5, resetsAtMs: 4102444800000 },
            { group: "Gemini Models", minutes: 10080, remaining: 72, resetsAtMs: null },
            { group: "Claude and GPT models", minutes: 10080, remaining: 0, resetsAtMs: null },
          ],
        } } : {} }));
  expect((await r.usage("mac"))[0]).toMatchObject({ service: "Antigravity", failed: false, windows: [
    { label: "Gemini Models", minutes: 300, left: 92.5, reset: 4102444800 },
    { label: "Gemini Models", minutes: 10080, left: 72, reset: null },
    { label: "Claude and GPT models", minutes: 10080, left: 0, reset: null },
  ] });

  invoke.mockImplementation(async (_device, request) => (
    request.channel === "maker:usage:antigravity-subscription"
      ? { ok: false, error: { code: "IPC_ERROR", message: "temporary failure" } }
      : { ok: true, result: { providers: [] } }
  ));
  expect((await r.usage("mac"))[0]).toMatchObject({
    service: "Antigravity", failed: false, updated: 1793750400000,
    error: "本次刷新失败，显示上次读取的额度。",
  });
  expect(await r.usage("another-mac")).toEqual([]);
});


it("does not allow a queued route write to survive logout", async () => {
  const remote = new Remote({} as CindyAuthClient);
  await remote.saveSession(tokens);
  const pending = remote.rememberDevice("my-mac");
  const rejected = expect(pending).rejects.toThrow("连接已结束");
  await remote.logout(); await rejected;
  await remote.saveSession(tokens);
  expect(await remote.readLastDevice()).toBeNull();
});

it("reads providers and agy in parallel, reuses healthy peer links, and reopens once on stale link error", async () => {
  const r = new Remote({} as CindyAuthClient);
  const openLink = vi.fn(async () => {});
  let inFlight = 0;
  let maxInFlight = 0;
  let failListOnce = true;
  const invoke = vi.fn(async (_device: string, request: { channel: string; args: unknown[] }) => {
    if (request.channel === "maker:provider:list") {
      if (failListOnce) {
        failListOnce = false;
        return { ok: false, error: { code: "LINK_NOT_OPEN", message: "stale" } };
      }
      return {
        ok: true,
        result: {
          providers: [
            { id: "anthropic", connected: true, auth: { method: "oauth", native: "claude" } },
            { id: "openai", connected: true, auth: { method: "oauth", native: "codex" } },
          ],
        },
      };
    }
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setImmediate(resolve));
    inFlight -= 1;
    if (request.channel === "maker:usage:claude-subscription") {
      return { ok: true, result: { providerId: "anthropic", fiveHour: { utilization: 10 } } };
    }
    if (request.channel === "maker:usage:codex-rate-limits") {
      return { ok: true, result: { providerId: "openai", rateLimits: { primary: { usedPercent: 20, windowMinutes: 300 } } } };
    }
    return {
      ok: true,
      result: {
        providerId: "antigravity",
        connected: true,
        status: "ready",
        snapshot: { fetchedAtMs: 1793750400000, windows: [{ group: "Gemini Models", minutes: 300, remaining: 90 }] },
      },
    };
  });
  r.connect = vi.fn(async () => ({ openLink, invoke }) as any);

  const first = await r.usage("mac");
  expect(first).toHaveLength(3);
  expect(maxInFlight).toBeGreaterThanOrEqual(2);
  expect(openLink).toHaveBeenCalledTimes(2);

  await r.usage("mac");
  expect(openLink).toHaveBeenCalledTimes(2);
});

it("splits custom subscription pools like claude-68 into separate account cards and hides aliases and unused defaults", async () => {
  const { r, invoke } = make();
  invoke.mockImplementation(async (_device: string, request: { channel: string; args: any[] }) => {
    if (request.channel === "maker:provider:list") {
      return {
        ok: true,
        result: {
          providers: [
            {
              id: "claude-68",
              name: "Claude-68",
              connected: true,
              subscriptionPool: "anthropic",
              subscriptionAccountPool: "anthropic",
              auth: { method: "oauth" },
            },
            {
              id: "claude-68-merged",
              name: "Claude-68 Legacy",
              connected: true,
              subscriptionPoolAlias: true,
              auth: { method: "oauth", native: "claude" },
            },
          ],
        },
      };
    }
    if (request.channel === "maker:subscription-accounts") {
      const providerId = request.args[0]?.providerId;
      if (providerId === "claude-68") {
        return {
          ok: true,
          result: {
            providerId: "claude-68",
            kind: "anthropic",
            configured: true,
            accounts: [
              { id: "default", status: "signed-out", running: 0 },
              {
                id: "acct-1",
                identity: "first@example.com",
                accountKey: "k1",
                plan: "max",
                planTier: "max_20x",
                status: "ready",
                running: 0,
                usage: {
                  claude: {
                    fiveHour: { utilization: 20, resetsAt: 4_000_000_000 },
                    sevenDay: { utilization: 35, resetsAt: 4_000_100_000 },
                  },
                },
              },
              {
                id: "acct-1-dup",
                identity: "first-dup@example.com",
                accountKey: "k1",
                status: "ready",
                running: 0,
              },
              {
                id: "acct-2",
                label: "二号机",
                identity: "second@example.com",
                accountKey: "k2",
                plan: "max",
                planDisplayName: "Ultra",
                status: "ready",
                running: 1,
                usage: {
                  claude: {
                    fiveHour: { utilization: 70, resetsAt: 4_000_000_000 },
                  },
                },
              },
            ],
          },
        };
      }
      return {
        ok: true,
        result: {
          providerId: "antigravity",
          configured: true,
          accounts: [
            {
              id: "g1",
              identity: "g1@gmail.com",
              status: "ready",
              running: 0,
              usage: {
                plugin: {
                  updatedAt: 1_793_750_400_000,
                  windows: [{ label: "Gemini Models · 5h", remainingPercent: 80, windowMinutes: 300 }],
                },
              },
            },
            {
              id: "g2",
              identity: "g2@gmail.com",
              status: "ready",
              running: 0,
              usage: {
                plugin: {
                  updatedAt: 1_793_750_400_000,
                  windows: [{ label: "Gemini Models · 7d", remainingPercent: 50, windowMinutes: 10080 }],
                },
              },
            },
          ],
        },
      };
    }
    return { ok: false, error: { code: "UNEXPECTED", message: request.channel } };
  });

  const accounts = await r.usage("m3air");
  expect(accounts.map((a) => ({ id: a.id, name: a.name, identity: a.identity, plan: a.plan, left: a.windows[0]?.left }))).toEqual([
    { id: "claude-68:acct-1", name: "Claude-68 · first@example.com", identity: "first@example.com", plan: "Max 20×", left: 80 },
    { id: "claude-68:acct-2", name: "Claude-68 · 二号机", identity: "second@example.com", plan: "Ultra", left: 30 },
    { id: "antigravity:g1", name: "Antigravity · g1@gmail.com", identity: "g1@gmail.com", plan: "", left: 80 },
    { id: "antigravity:g2", name: "Antigravity · g2@gmail.com", identity: "g2@gmail.com", plan: "", left: 50 },
  ]);
  expect(
    invoke.mock.calls.some((c) =>
      ["maker:usage:claude-subscription", "maker:usage:antigravity-subscription"].includes(c[1].channel),
    ),
  ).toBe(false);
});

it("deduplicates accounts across computers and supports single-card refresh with old-Cindy fallback", async () => {
  const { r, invoke } = make();
  r.devices = vi.fn(async () => [
    { deviceId: "m5", name: "M5", online: true, remoteControlEnabled: true, platform: "darwin" },
    { deviceId: "imac", name: "iMac", online: true, remoteControlEnabled: true, platform: "darwin" },
  ]);
  let claudeUsed = 20;
  let failForcedOnce = true;
  invoke.mockImplementation(async (device, request) => {
    if (request.channel === "maker:provider:list") {
      return {
        ok: true,
        result: {
          providers: [
            { id: "anthropic", name: "Claude", connected: true, auth: { method: "oauth", native: "claude" } },
            { id: "openai", name: "Codex", connected: true, auth: { method: "oauth", native: "codex" } },
          ],
        },
      };
    }
    if (request.channel === "maker:subscription-accounts") {
      const arg = request.args[0];
      if (arg.refreshUsageAccountId && failForcedOnce) {
        failForcedOnce = false;
        return { ok: false, error: { code: "INVALID_PARAMS", message: "old cindy" } };
      }
      if (device === "m5" && arg.providerId === "anthropic") {
        return {
          ok: true,
          result: {
            providerId: "anthropic",
            configured: true,
            accounts: [
              {
                id: "default",
                identity: "work@example.com",
                plan: "max",
                planTier: "max_20x",
                status: "ready",
                usage: {
                  claude: {
                    updatedAt: 2_000_000,
                    fiveHour: { utilization: claudeUsed, resetsAt: 4_000_000_000 },
                  },
                },
              },
            ],
          },
        };
      }
      if (device === "imac" && arg.providerId === "anthropic") {
        return {
          ok: true,
          result: {
            providerId: "anthropic",
            configured: true,
            accounts: [
              {
                id: "default",
                identity: "WORK@example.com",
                status: "ready",
                usage: {
                  claude: {
                    updatedAt: 1_000_000,
                    fiveHour: { utilization: 80, resetsAt: 4_000_000_000 },
                  },
                },
              },
            ],
          },
        };
      }
      if (device === "m5" && arg.providerId === "antigravity") {
        return {
          ok: true,
          result: {
            providerId: "antigravity",
            configured: true,
            accounts: [
              {
                id: "acct-1",
                identity: "feicheng@gmail.com",
                plan: "Google AI Pro",
                status: "ready",
                usage: {
                  plugin: {
                    updatedAt: 2_000_000,
                    windows: [
                      { label: "Gemini Models · 7d", remainingPercent: 99.6, windowMinutes: 10080, resetsAt: 4_102_444_800_000 },
                    ],
                  },
                },
              },
            ],
          },
        };
      }
      return { ok: false, error: { code: "CHANNEL_NOT_ALLOWED", message: "old" } };
    }
    if (request.channel === "maker:usage:antigravity-subscription") {
      return {
        ok: true,
        result: {
          providerId: "antigravity",
          connected: true,
          status: "ready",
          snapshot: {
            fetchedAtMs: 1_000_000,
            windows: [
              { group: "Gemini Models", minutes: 10080, remaining: 99.6, resetsAtMs: 4_102_444_830_000 },
            ],
          },
        },
      };
    }
    return {
      ok: true,
      result: {
        providerId: "openai",
        account: { email: "dev@example.com", accountId: "ws-1", planType: "pro" },
        rateLimits: {
          updatedAt: device === "m5" ? 2_000_000 : 1_000_000,
          primary: { usedPercent: device === "m5" ? 30 : 90, windowMinutes: 300, resetsAt: 4_000_000_000 },
        },
      },
    };
  });

  const all = await r.usageAll();
  expect(all.onlineDevices).toBe(2);
  expect(all.accounts.map((a) => [a.service, a.identity, a.windows[0]?.left])).toEqual([
    ["Claude", "work@example.com", 80],
    ["Antigravity", "feicheng@gmail.com", 99.6],
    ["ChatGPT", "dev@example.com", 70],
  ]);

  claudeUsed = 45;
  const refreshed = await r.refreshAccount(all.accounts[0]!.id);
  expect(refreshed.accounts[0]!.windows[0]!.left).toBe(55);
  expect(
    invoke.mock.calls.some(
      (c) =>
        c[1].channel === "maker:subscription-accounts" &&
        c[1].args[0]?.refreshUsageAccountId === "default",
    ),
  ).toBe(true);
});

it("restores the last readings and the saved order after a restart and forgets them on logout", async () => {
  vault.set("usage-cn-session", JSON.stringify(tokens));
  const open = async (deviceOnline: boolean) => {
    const { r, invoke } = make();
    await r.restoreSession();
    r.devices = vi.fn(async () => [
      { deviceId: "mac", name: "Mac", online: deviceOnline, remoteControlEnabled: true, platform: "darwin" },
    ]);
    invoke.mockImplementation(async (_device, request) => {
      if (request.channel === "maker:provider:list")
        return {
          ok: true,
          result: { providers: ["a", "b"].map((id) => ({
            id, name: id, connected: true, auth: { method: "oauth", native: "claude" },
            subscriptionAccount: { identity: `${id}@example.com` },
          })) },
        };
      if (request.channel === "maker:usage:claude-subscription")
        return { ok: true, result: { providerId: request.args[0], sevenDay: { utilization: 30, resetsAt: 4_000_000_000 } } };
      return { ok: false, error: { code: "CHANNEL_NOT_ALLOWED" } };
    });
    return r;
  };
  const emails = (accounts: { identity?: string }[]) => accounts.map((a) => a.identity);

  const first = await open(true);
  expect(first.overview().accounts).toEqual([]);
  const read = await first.usageAll();
  expect(emails(read.accounts)).toEqual(["a@example.com", "b@example.com"]);
  first.reorderAccounts(read.accounts.map((a) => a.id).reverse());

  const second = await open(false);
  const restored = second.overview();
  expect(emails(restored.accounts)).toEqual(["b@example.com", "a@example.com"]);
  expect(restored).toMatchObject({ cachedAtMs: read.updatedAtMs, accounts: [{ cached: true, windows: [{ left: 70 }] }, {}] });
  const offline = await second.usageAll();
  expect(offline).toMatchObject({ onlineDevices: 0, cachedAtMs: read.updatedAtMs });
  expect(emails(offline.accounts)).toEqual(["b@example.com", "a@example.com"]);

  const third = await open(true);
  const live = await third.usageAll();
  expect(emails(live.accounts)).toEqual(["b@example.com", "a@example.com"]);
  expect(live.cachedAtMs).toBeNull();
  await third.logout();
  expect(files.size).toBe(0);
  expect(third.overview().accounts).toEqual([]);
});
