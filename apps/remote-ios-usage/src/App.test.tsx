// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  tokens: {} as object | null,
  logout: vi.fn(),
  disconnect: vi.fn(),
  usageAll: vi.fn(),
  refreshAccount: vi.fn(),
  overview: vi.fn(),
  reorderAccounts: vi.fn(),
  impact: vi.fn(),
  appState: {
    currentState: "active" as string,
    listeners: [] as Array<(state: string) => void>,
  },
}));

vi.mock("expo-haptics", () => ({
  impactAsync: fake.impact,
  ImpactFeedbackStyle: { Light: "light" },
}));
vi.mock("./remote", () => ({
  Remote: { create: async () => fake },
  isCurrentQuota: (q: { reset: number | null } | undefined, now = Date.now()) =>
    !!q && (q.reset === null || q.reset * 1000 > now),
}));
vi.mock("./AccountSortList", () => ({
  AccountSortList: ({ accounts, onReorder }: any) => (
    <button onClick={() => onReorder(accounts.map((a: any) => a.id).reverse())}>
      测试排序
    </button>
  ),
}));
vi.mock("./sso", () => ({ loginSso: vi.fn() }));
vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return fake.appState.currentState;
    },
    addEventListener: (_event: string, handler: (state: string) => void) => {
      fake.appState.listeners.push(handler);
      return {
        remove: () => {
          fake.appState.listeners = fake.appState.listeners.filter(
            (item) => item !== handler,
          );
        },
      };
    },
  },
  ActivityIndicator: () => <span data-spinner="true" />,
  useColorScheme: () => "light",
  StyleSheet: { create: (styles: unknown) => styles },
  Text: ({ children }: any) => <span>{children}</span>,
  View: ({ children }: any) => <div>{children}</div>,
  ScrollView: ({ children, refreshControl }: any) => (
    <div>
      {refreshControl}
      {children}
    </div>
  ),
  RefreshControl: ({ onRefresh, refreshing }: any) => (
    <button data-refreshing={refreshing} onClick={onRefresh}>
      测试下拉
    </button>
  ),
  TextInput: () => null,
  Pressable: ({ children, onPress, disabled, accessibilityLabel }: any) => (
    <button
      aria-label={accessibilityLabel}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: any) => <div>{children}</div>,
  SafeAreaView: ({ children }: any) => <div>{children}</div>,
}));

import App from "./App";

let root: Root, host: HTMLDivElement;
const none = { accounts: [], updatedAtMs: null, cachedAtMs: null };

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  fake.appState.currentState = "active";
  fake.appState.listeners = [];
  fake.tokens = {};
  fake.logout.mockReset().mockImplementation(async () => {
    fake.tokens = null;
  });
  fake.disconnect.mockReset();
  fake.impact.mockReset().mockResolvedValue(undefined);
  fake.usageAll.mockReset().mockResolvedValue({
    onlineDevices: 2,
    updatedAtMs: Date.now(),
    cachedAtMs: null,
    devices: [],
    accounts: [
      {
        id: "claude:email:work@example.com",
        name: "Claude",
        service: "Claude",
        plan: "Max 20×",
        identity: "work@example.com",
        windows: [
          { minutes: 300, left: 100, reset: null },
          { minutes: 10080, left: 68, reset: Date.now() / 1000 + 86400 * 2 },
          {
            minutes: 10080,
            left: 84,
            reset: Date.now() / 1000 + 86400 * 2,
            label: "Sonnet",
          },
        ],
        failed: false,
        updated: Date.now(),
      },
      {
        id: "agy:email:victor@gmail.com",
        name: "Antigravity",
        service: "Antigravity",
        plan: "Google AI Ultra",
        identity: "victor@gmail.com",
        windows: [
          {
            minutes: 300,
            left: 99.6,
            reset: Date.now() / 1000 + 7200,
            label: "Gemini Models",
          },
          {
            minutes: 10080,
            left: 50,
            reset: Date.now() / 1000 + 86400 * 5,
            label: "Claude and GPT models",
          },
        ],
        failed: false,
        updated: Date.now(),
      },
    ],
  });
  fake.refreshAccount.mockReset().mockResolvedValue(none);
  fake.overview.mockReset().mockReturnValue(none);
  fake.reorderAccounts.mockReset();
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(() => act(() => root.unmount()));

const click = async (text: string) => {
  const button = Array.from(host.querySelectorAll("button")).find(
    (b) =>
      b.textContent?.includes(text) ||
      b.getAttribute("aria-label")?.includes(text),
  );
  expect(button).toBeTruthy();
  await act(async () => button!.click());
};

it("opens directly to deduplicated account cards with emails, plans, and compact quota rows", async () => {
  await act(async () => root.render(<App />));
  expect(host.textContent).toContain("额度");
  expect(host.textContent).toContain("Claude");
  expect(host.textContent).toContain("Max 20×");
  expect(host.textContent).toContain("work@example.com");
  expect(host.textContent).toContain("7d · Sonnet");
  expect(host.textContent).toContain("Antigravity");
  expect(host.textContent).toContain("Google AI Ultra");
  expect(host.textContent).toContain("victor@gmail.com");
  expect(host.textContent).toContain("Gemini · 5h");
  expect(host.textContent).toContain("99.6%");
  expect(host.textContent).toContain("Claude/GPT · 7d");
  expect(host.textContent).not.toContain("你的电脑");
});

it("refreshes a single card via refreshAccount with haptic feedback", async () => {
  fake.refreshAccount.mockResolvedValueOnce({ updatedAtMs: Date.now(), cachedAtMs: null, accounts: [
    {
      id: "claude:email:work@example.com",
      name: "Claude",
      service: "Claude",
      plan: "Max 20×",
      identity: "work@example.com",
      windows: [{ minutes: 300, left: 77, reset: Date.now() / 1000 + 3600 }],
      failed: false,
      updated: Date.now(),
    },
  ] });
  await act(async () => root.render(<App />));
  await click("刷新 Claude (work@example.com) 额度");
  expect(fake.refreshAccount).toHaveBeenCalledWith(
    "claude:email:work@example.com",
  );
  expect(fake.impact).toHaveBeenCalledWith("light");
  expect(host.textContent).toContain("77%");
});

it.each([false, true])(
  "handles pull-to-refresh with haptic feedback and settles the indicator (failure=%s)",
  async (fails) => {
    await act(async () => root.render(<App />));
    if (fails) fake.impact.mockRejectedValueOnce(Error("Haptics unavailable"));
    let finish!: () => void;
    fake.usageAll.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          finish = () =>
            fails
              ? reject(Error("刷新失败"))
              : resolve({
                  onlineDevices: 1,
                  updatedAtMs: Date.now(),
                  cachedAtMs: null,
                  devices: [],
                  accounts: [
                    {
                      id: "codex:email:dev@example.com",
                      name: "Codex",
                      service: "ChatGPT",
                      plan: "Pro",
                      identity: "dev@example.com",
                      windows: [
                        {
                          minutes: 10080,
                          left: 42,
                          reset: Date.now() / 1000 + 86400,
                        },
                      ],
                      failed: false,
                      updated: Date.now(),
                    },
                  ],
                });
        }),
    );
    await click("测试下拉");
    expect(host.querySelector('[data-refreshing="true"]')).not.toBeNull();
    const calls = fake.usageAll.mock.calls.length;
    await click("测试下拉");
    expect(fake.usageAll).toHaveBeenCalledTimes(calls);
    expect(fake.impact).toHaveBeenCalledExactlyOnceWith("light");
    await act(async () => finish());
    expect(host.querySelector('[data-refreshing="true"]')).toBeNull();
    expect(host.textContent).toContain(fails ? "刷新失败" : "dev@example.com");
  },
);

it("refreshes when returning to foreground and logs out cleanly", async () => {
  await act(async () => root.render(<App />));
  const before = fake.usageAll.mock.calls.length;
  await act(async () => {
    fake.appState.currentState = "active";
    for (const listener of fake.appState.listeners) listener("active");
  });
  expect(fake.usageAll.mock.calls.length).toBeGreaterThan(before);
  await click("退出登录");
  expect(fake.logout).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("使用企业 SSO 登录");
});

it("supports demo preview entry and exit without calling remote APIs", async () => {
  fake.tokens = null;
  await act(async () => root.render(<App />));
  await click("先看看界面");
  expect(host.textContent).toContain("演示模式");
  expect(host.textContent).toContain("work@example.com");
  expect(host.textContent).toContain("victor@gmail.com");
  expect(host.textContent).toContain("personal@example.com");
  expect(fake.usageAll).not.toHaveBeenCalled();
  await click("退出演示");
  expect(host.textContent).toContain("使用企业 SSO 登录");
});

it("shows empty online computer message and expired window waiting state", async () => {
  fake.usageAll.mockResolvedValueOnce({
    onlineDevices: 0,
    updatedAtMs: Date.now(),
    cachedAtMs: null,
    devices: [],
    accounts: [],
  });
  await act(async () => root.render(<App />));
  expect(host.textContent).toContain("当前没有在线电脑");

  fake.usageAll.mockResolvedValueOnce({
    onlineDevices: 1,
    updatedAtMs: Date.now(),
    cachedAtMs: null,
    devices: [],
    accounts: [
      {
        id: "claude:email:expired@example.com",
        name: "Claude",
        service: "Claude",
        plan: "Pro",
        identity: "expired@example.com",
        windows: [{ minutes: 300, left: 0, reset: Date.now() / 1000 - 60 }],
        failed: false,
        updated: Date.now(),
      },
    ],
  });
  await click("刷新全部额度");
  expect(host.textContent).toContain("待刷新");
  expect(host.textContent).toContain("—");
});

const lastReading = () => ({
  id: "claude:email:last@example.com",
  name: "Claude",
  service: "Claude",
  plan: "Max 5×",
  identity: "last@example.com",
  windows: [{ minutes: 10080, left: 42, reset: Date.now() / 1000 + 86400 }],
  failed: false,
  updated: Date.now(),
  cached: true,
});

it("shows the last reading at once after a restart and says it is not live yet", async () => {
  const last = { accounts: [lastReading()], updatedAtMs: Date.now(), cachedAtMs: Date.now() };
  fake.overview.mockReturnValue(last);
  let finish!: (value: unknown) => void;
  fake.usageAll.mockReset().mockImplementationOnce(
    () => new Promise((resolve) => (finish = resolve)),
  );
  await act(async () => root.render(<App />));
  expect(host.textContent).toContain("last@example.com");
  expect(host.textContent).toContain("42%");
  expect(host.textContent).toMatch(/上次的额度 · .+，正在更新/);
  await act(async () => finish({ ...last, onlineDevices: 0, devices: [] }));
  expect(host.textContent).toContain("电脑不在线，显示上次的额度");
  expect(host.textContent).not.toContain("当前没有在线电脑");
});

it("reorders accounts from the sorting view", async () => {
  await act(async () => root.render(<App />));
  const order = () => ["work@example.com", "victor@gmail.com"].map((e) => host.textContent!.indexOf(e));
  expect(order()[0]).toBeLessThan(order()[1]!);
  fake.reorderAccounts.mockImplementation((ids: string[]) => ({
    updatedAtMs: Date.now(),
    cachedAtMs: null,
    accounts: ids.map((id) => ({ ...lastReading(), cached: undefined, id, identity: id.split(":").pop() })),
  }));
  await click("调整账号顺序");
  await click("测试排序");
  expect(fake.reorderAccounts).toHaveBeenCalledWith([
    "agy:email:victor@gmail.com",
    "claude:email:work@example.com",
  ]);
  await click("完成");
  expect(order()[1]).toBeLessThan(order()[0]!);
});
