import React, { useEffect, useRef, useState } from "react";
import * as Haptics from "expo-haptics";
import {
  ActivityIndicator,
  AppState,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useColorScheme,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import {
  brandTitle,
  formatPercent,
  rowLabel,
  sortedWindows,
  subtitleOf,
} from "../../../packages/maker-shared/src/subscriptionQuotaAccounts";
import { applyAccountOrder, mergeAccountOrder, type AccountOrder } from "../../../packages/maker-shared/src/quotaAccountsCache";
import { AccountSortList } from "./AccountSortList";
import { BrandMark } from "./BrandMarks";
import {
  Remote,
  isCurrentQuota,
  type Account,
  type Overview,
  type Quota,
} from "./remote";
import { loginSso } from "./sso";
import type {
  LoginOutcome,
  SsoOrgDiscovery,
} from "../../../packages/auth-client/src/index";

function buildDemoAccounts(): Account[] {
  const now = Date.now();
  const reset = (hours: number) => now / 1000 + hours * 3600;
  return [
    {
      id: "claude:email:work@example.com",
      providerId: "anthropic",
      poolAccountId: "default",
      service: "Claude",
      name: "Claude",
      plan: "Max 20×",
      identity: "work@example.com",
      windows: [
        { minutes: 300, left: 100, reset: null },
        { minutes: 10080, left: 68, reset: reset(51) },
        { minutes: 10080, left: 84, reset: reset(51), label: "Sonnet" },
      ],
      updated: now,
      failed: false,
    },
    {
      id: "agy:email:victor@gmail.com",
      providerId: "antigravity",
      poolAccountId: "default",
      service: "Antigravity",
      name: "Antigravity",
      plan: "Google AI Ultra",
      identity: "victor@gmail.com",
      windows: [
        { minutes: 300, left: 99, reset: reset(4.4), label: "Gemini Models" },
        { minutes: 10080, left: 58, reset: reset(114), label: "Gemini Models" },
        { minutes: 300, left: 100, reset: null, label: "Claude and GPT models" },
        {
          minutes: 10080,
          left: 50,
          reset: reset(153),
          label: "Claude and GPT models",
        },
      ],
      updated: now,
      failed: false,
    },
    {
      id: "codex:email:personal@example.com",
      providerId: "openai",
      poolAccountId: "default",
      service: "ChatGPT",
      name: "Codex",
      plan: "Pro",
      identity: "personal@example.com",
      windows: [
        { minutes: 300, left: 26, reset: reset(3.1) },
        { minutes: 10080, left: 76, reset: reset(141) },
      ],
      updated: now,
      failed: false,
    },
  ];
}

function resetShort(q: Quota, now: number): string {
  if (q.reset !== null && q.reset * 1000 <= now) return "待刷新";
  if (q.reset === null) return "";
  const remainMs = q.reset * 1000 - now;
  if (remainMs < 60_000) return "<1m";
  const totalMinutes = Math.ceil(remainMs / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const mins = totalMinutes % 60;
  if (days >= 1) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours >= 1) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${mins}m`;
}

function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function formatReading(ms: number): string {
  const date = new Date(ms);
  return date.toDateString() === new Date().toDateString()
    ? formatClock(ms)
    : `${date.getMonth() + 1}/${date.getDate()} ${formatClock(ms)}`;
}

export default function App() {
  return (
    <SafeAreaProvider>
      <UsageApp />
    </SafeAreaProvider>
  );
}

function UsageApp() {
  const dark = useColorScheme() === "dark";
  const c = dark
    ? {
        bg: "#171716",
        card: "#232321",
        text: "#f2f1ec",
        label: "#e3e2dc",
        muted: "#a6a49d",
        line: "#343431",
        track: "#353532",
        bar: "#6ea2aa",
        barLow: "#df885e",
        stale: "#76746d",
        danger: "#e87c7c",
        inverse: "#171716",
      }
    : {
        bg: "#f5f4ef",
        card: "#ffffff",
        text: "#1f1f1d",
        label: "#32312e",
        muted: "#62615c",
        line: "#e4e2da",
        track: "#ebe9e3",
        bar: "#47757d",
        barLow: "#c66a3d",
        stale: "#a9a69c",
        danger: "#a83232",
        inverse: "#ffffff",
      };

  const [remote, setRemote] = useState<Remote | null>(null);
  const [signed, setSigned] = useState(false);
  const [demo, setDemo] = useState(false);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [onlineDevices, setOnlineDevices] = useState<number | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const [sorting, setSorting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const demoOrder = useRef<AccountOrder>([]);
  const [refreshingIds, setRefreshingIds] = useState<string[]>([]);
  const [identifier, setIdentifier] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [outcome, setOutcome] = useState<LoginOutcome | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [pulling, setPulling] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [org, setOrg] = useState("xd");
  const [ssoChoices, setSsoChoices] = useState<SsoOrgDiscovery | null>(null);
  const ssoAbort = useRef<AbortController | null>(null);
  const epoch = useRef(0);
  const reading = useRef<number | null>(null);
  const cooldown = useRef(0);

  useEffect(() => () => ssoAbort.current?.abort(), []);

  useEffect(() => {
    if (!signed && !demo) return;
    setNow(Date.now());
    const timer = setInterval(() => {
      if (AppState.currentState === "active") setNow(Date.now());
    }, 10000);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") setNow(Date.now());
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [signed, demo]);

  useEffect(() => setPulling(false), [signed, demo]);

  useEffect(() => {
    let live = true;
    void Remote.create()
      .then((r) => {
        if (!live) {
          r.disconnect();
          return;
        }
        setRemote(r);
        if (r.tokens) show(r.overview());
        setSigned(!!r.tokens);
        setRestoring(false);
      })
      .catch(() => {
        if (live) {
          setError("读取登录状态失败，请重启 App 重试");
          setRestoring(false);
        }
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => () => remote?.disconnect(), [remote]);

  const show = (overview: Overview) => {
    setAccounts(overview.accounts);
    setUpdatedAt(overview.updatedAtMs);
    setCachedAt(overview.cachedAtMs);
  };

  const run = async (fn: () => Promise<void>) => {
    const g = epoch.current;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      if (g === epoch.current) {
        setError(e instanceof Error ? e.message : "读取失败，请重试");
        if (signed && remote && !remote.tokens) {
          setSigned(false);
          setAccounts([]);
          setOnlineDevices(null);
          setUpdatedAt(null);
          setCachedAt(null);
        }
      }
    } finally {
      if (g === epoch.current) setBusy(false);
    }
  };

  const accept = async (o: LoginOutcome) => {
    if (o.status === "ok") {
      await remote!.saveSession(o);
      show(remote!.overview());
      setOutcome(null);
      setCode("");
      setSigned(true);
    } else if (
      o.status === "select_account" ||
      o.status === "sso_verification_required"
    ) {
      setOutcome(o);
    } else {
      throw Error(
        "此账号需要额外验证，当前版本暂不支持，请使用已绑定的手机号或邮箱。",
      );
    }
  };

  const startSso = async (connectionId: string) => {
    if (!remote) throw Error("正在初始化，请稍后");
    ssoAbort.current?.abort();
    const abort = new AbortController();
    ssoAbort.current = abort;
    const generation = epoch.current;
    try {
      const result = await loginSso(remote.auth, connectionId, abort.signal);
      if (!abort.signal.aborted && generation === epoch.current) {
        await accept(result);
      }
    } finally {
      if (ssoAbort.current === abort) ssoAbort.current = null;
    }
  };

  const refresh = async () => {
    const g = epoch.current;
    if (reading.current === g || demo || !remote) return;
    reading.current = g;
    try {
      await run(async () => {
        const result = await remote.usageAll((partial) => {
          if (g === epoch.current) {
            show(partial);
          }
        });
        if (g === epoch.current) {
          show(result);
          setOnlineDevices(result.onlineDevices);
        }
      });
    } finally {
      if (reading.current === g) reading.current = null;
    }
  };

  const refreshOne = async (accountId: string) => {
    if (refreshingIds.includes(accountId)) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    if (demo) {
      setRefreshingIds((prev) => [...prev, accountId]);
      setTimeout(() => {
        setRefreshingIds((prev) => prev.filter((id) => id !== accountId));
      }, 350);
      return;
    }
    if (!remote) return;
    const g = epoch.current;
    setRefreshingIds((prev) => [...prev, accountId]);
    setError("");
    try {
      const next = await remote.refreshAccount(accountId);
      if (g === epoch.current) {
        show(next);
      }
    } catch (e) {
      if (g === epoch.current) {
        setError(e instanceof Error ? e.message : "刷新失败，请重试");
      }
    } finally {
      if (g === epoch.current) {
        setRefreshingIds((prev) => prev.filter((id) => id !== accountId));
      }
    }
  };

  useEffect(() => {
    if (!signed || demo) return;
    void refresh();
    const timer = setInterval(() => {
      if (AppState.currentState === "active") void refresh();
    }, 30000);
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, [demo, remote, signed]);

  const clearLoginView = () => {
    setSigned(false);
    setDemo(false);
    setAccounts([]);
    setOnlineDevices(null);
    setUpdatedAt(null);
    setCachedAt(null);
    setSorting(false);
    demoOrder.current = [];
    setRefreshingIds([]);
    setOutcome(null);
    setSent(false);
    setCode("");
    setError("");
  };

  const logout = () => {
    epoch.current++;
    ssoAbort.current?.abort();
    void run(async () => {
      await remote?.logout();
      clearLoginView();
    });
  };

  const reorder = (ids: string[]) => {
    if (demo) {
      demoOrder.current = mergeAccountOrder(accounts, ids, demoOrder.current);
      setAccounts(applyAccountOrder(accounts, demoOrder.current));
    } else if (remote) {
      show(remote.reorderAccounts(ids));
    }
  };
  const sortable = accounts.length > 1;
  const sortMode = sorting && sortable;

  const txt = (s: string, style: any = {}, extraProps: any = {}) => (
    <Text
      style={[{ color: c.text, fontSize: 15, lineHeight: 21 }, style]}
      {...extraProps}
    >
      {s}
    </Text>
  );

  const pillButton = (title: string, onPress: () => void, primary = false) => (
    <Pressable
      accessibilityRole="button"
      disabled={busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.pillButton,
        {
          backgroundColor: primary ? c.text : c.card,
          borderColor: primary ? c.text : c.line,
          opacity: pressed || busy ? 0.55 : 1,
        },
      ]}
    >
      {txt(title, {
        color: primary ? c.inverse : c.text,
        fontWeight: "500",
        fontSize: 14,
      })}
    </Pressable>
  );

  const renderCard = (a: Account) => {
    const title = brandTitle(a.service, a);
    const subtitle = subtitleOf(a);
    const isRefreshing = refreshingIds.includes(a.id);
    const windows = sortedWindows(a);
    return (
      <View
        key={a.id}
        style={[
          styles.card,
          {
            backgroundColor: c.card,
            borderColor: dark ? c.line : "rgba(24,24,22,0.04)",
          },
        ]}
      >
        <View style={styles.cardHeader}>
          <View style={styles.cardTitleGroup}>
            <BrandMark service={a.service} color={c.text} size={17} />
            {txt(title, {
              fontSize: 16,
              lineHeight: 22,
              fontWeight: "600",
              letterSpacing: -0.2,
            })}
            {a.plan
              ? txt(a.plan, {
                  fontSize: 13.5,
                  lineHeight: 19,
                  color: c.muted,
                })
              : null}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`刷新 ${title}${subtitle ? ` (${subtitle})` : ""} 额度`}
            disabled={isRefreshing}
            onPress={() => void refreshOne(a.id)}
            hitSlop={8}
            style={({ pressed }) => [
              styles.cardRefreshBtn,
              { opacity: pressed || isRefreshing ? 0.45 : 1 },
            ]}
          >
            {isRefreshing ? (
              <ActivityIndicator size="small" color={c.muted} />
            ) : (
              txt("↻", { fontSize: 17, lineHeight: 20, color: c.muted })
            )}
          </Pressable>
        </View>
        {subtitle
          ? txt(
              subtitle,
              {
                marginTop: 2,
                marginLeft: 25,
                fontSize: 12.5,
                lineHeight: 17,
                color: c.muted,
              },
              { numberOfLines: 1, ellipsizeMode: "middle" },
            )
          : null}
        {windows.length ? (
          <View style={styles.quotaList}>
            {windows.map((q, index) => {
              const valid = !a.failed && isCurrentQuota(q, now);
              const remaining = valid ? Math.max(0, Math.min(100, q.left)) : 0;
              const pctText = valid ? formatPercent(a, remaining) : "—";
              const resetText = resetShort(q, now);
              const exhausted = valid && remaining <= 0;
              const low = valid && remaining > 0 && remaining <= 20;
              const fillColor = a.cached
                ? c.stale
                : exhausted
                ? c.danger
                : low
                  ? c.barLow
                  : c.bar;
              const pctColor = !valid || a.cached
                ? c.muted
                : exhausted
                  ? c.danger
                  : c.text;
              return (
                <View
                  key={`${q.label ?? "base"}-${q.minutes ?? "x"}-${index}`}
                  style={styles.quotaRow}
                >
                  {txt(
                    rowLabel(a, q),
                    {
                      flex: 1,
                      fontSize: 14.5,
                      lineHeight: 20,
                      color: c.label,
                    },
                    { numberOfLines: 1 },
                  )}
                  {resetText
                    ? txt(resetText, {
                        fontSize: 12.5,
                        lineHeight: 18,
                        color: c.muted,
                        fontVariant: ["tabular-nums"],
                        marginRight: 2,
                      })
                    : null}
                  <View
                    style={[styles.quotaTrack, { backgroundColor: c.track }]}
                  >
                    {valid && remaining > 0 ? (
                      <View
                        style={[
                          styles.quotaFill,
                          { width: `${remaining}%`, backgroundColor: fillColor },
                        ]}
                      />
                    ) : null}
                  </View>
                  {txt(pctText, {
                    width: 50,
                    textAlign: "right",
                    fontSize: 14.5,
                    lineHeight: 20,
                    fontWeight: "500",
                    color: pctColor,
                    fontVariant: ["tabular-nums"],
                  })}
                </View>
              );
            })}
          </View>
        ) : (
          txt(a.error || "暂未读到额度，可点击右上角刷新。", {
            marginTop: 12,
            fontSize: 13,
            color: c.muted,
          })
        )}
        {windows.length && a.error
          ? txt(a.error, { marginTop: 10, fontSize: 12, color: c.muted })
          : null}
      </View>
    );
  };

  if (restoring) {
    return (
      <SafeAreaView
        style={{
          flex: 1,
          backgroundColor: c.bg,
          justifyContent: "center",
          alignItems: "center",
          gap: 14,
        }}
      >
        <ActivityIndicator color={c.muted} />
        {txt("正在恢复登录", { color: c.muted, fontSize: 14 })}
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }}>
      <ScrollView
        contentContainerStyle={styles.page}
        keyboardShouldPersistTaps="handled"
        alwaysBounceVertical={signed || demo}
        scrollEnabled={!dragging}
        refreshControl={
          signed && !demo && !sortMode ? (
            <RefreshControl
              refreshing={pulling}
              tintColor={c.muted}
              colors={[c.muted]}
              onRefresh={() => {
                if (busy || reading.current === epoch.current) return;
                const generation = epoch.current;
                setPulling(true);
                void Haptics.impactAsync(
                  Haptics.ImpactFeedbackStyle.Light,
                ).catch(() => {});
                void refresh().finally(() => {
                  if (generation === epoch.current) setPulling(false);
                });
              }}
            />
          ) : undefined
        }
      >
        {signed || demo ? (
          <>
            <View style={styles.topbar}>
              {sortMode ? (
                <View style={styles.topbarSide} />
              ) : (
              <View style={styles.topbarSide}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="刷新全部额度"
                disabled={busy}
                onPress={() => {
                  if (demo) {
                    setAccounts(applyAccountOrder(buildDemoAccounts(), demoOrder.current));
                    setUpdatedAt(Date.now());
                    return;
                  }
                  void refresh();
                }}
                style={({ pressed }) => [
                  styles.circleBtn,
                  {
                    backgroundColor: c.card,
                    borderColor: dark ? c.line : "rgba(24,24,22,0.06)",
                    opacity: pressed || busy ? 0.55 : 1,
                  },
                ]}
              >
                {busy && !pulling ? (
                  <ActivityIndicator size="small" color={c.muted} />
                ) : (
                  txt("↻", { fontSize: 18, lineHeight: 20, color: c.text })
                )}
              </Pressable>
              {sortable ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="调整账号顺序"
                  onPress={() => setSorting(true)}
                  style={({ pressed }) => [
                    styles.circleBtn,
                    {
                      backgroundColor: c.card,
                      borderColor: dark ? c.line : "rgba(24,24,22,0.06)",
                      opacity: pressed ? 0.55 : 1,
                    },
                  ]}
                >
                  {txt("⇅", { fontSize: 16, lineHeight: 20, color: c.text })}
                </Pressable>
              ) : null}
              </View>
              )}
              {txt(sortMode ? "调整顺序" : "额度", {
                fontSize: 17,
                lineHeight: 22,
                fontWeight: "600",
                textAlign: "center",
              })}
              <View style={[styles.topbarSide, { justifyContent: "flex-end" }]}>
              <Pressable
                accessibilityRole="button"
                disabled={busy && !sortMode}
                onPress={sortMode ? () => setSorting(false) : demo ? clearLoginView : logout}
                style={({ pressed }) => [
                  styles.topPillBtn,
                  {
                    backgroundColor: c.card,
                    borderColor: dark ? c.line : "rgba(24,24,22,0.06)",
                    opacity: pressed || (busy && !sortMode) ? 0.55 : 1,
                  },
                ]}
              >
                {txt(sortMode ? "完成" : demo ? "退出演示" : "退出登录", {
                  fontSize: 13.5,
                  lineHeight: 18,
                  fontWeight: "500",
                  color: c.text,
                })}
              </Pressable>
              </View>
            </View>

            {demo ? (
              <View
                style={[
                  styles.banner,
                  {
                    backgroundColor: c.card,
                    borderColor: dark ? c.line : "rgba(24,24,22,0.04)",
                  },
                ]}
              >
                {txt("演示模式 · 以下数据均为虚构", {
                  fontSize: 12.5,
                  color: c.muted,
                })}
              </View>
            ) : null}

            {error ? (
              <View
                style={[
                  styles.banner,
                  {
                    backgroundColor: c.card,
                    borderColor: dark ? c.line : "rgba(24,24,22,0.04)",
                  },
                ]}
              >
                {txt(error, { fontSize: 13, color: c.danger })}
              </View>
            ) : null}

            {cachedAt !== null && accounts.length && !sortMode
              ? txt(
                  busy
                    ? `上次的额度 · ${formatReading(cachedAt)}，正在更新…`
                    : onlineDevices === 0
                      ? `电脑不在线，显示上次的额度 · ${formatReading(cachedAt)}`
                      : `上次的额度 · ${formatReading(cachedAt)}`,
                  {
                    fontSize: 12.5,
                    lineHeight: 18,
                    color: c.muted,
                    fontVariant: ["tabular-nums"],
                    marginLeft: 4,
                    marginBottom: 10,
                  },
                )
              : null}

            {sortMode ? (
              <AccountSortList
                accounts={accounts}
                colors={{ card: c.card, lifted: c.track, line: dark ? c.line : "rgba(24,24,22,0.04)", text: c.text, muted: c.muted }}
                onReorder={reorder}
                onDragging={setDragging}
              />
            ) : accounts.length ? (
              <View style={styles.cardList}>{accounts.map(renderCard)}</View>
            ) : (
              <View
                style={[
                  styles.emptyCard,
                  {
                    backgroundColor: c.card,
                    borderColor: dark ? c.line : "rgba(24,24,22,0.04)",
                  },
                ]}
              >
                {txt(
                  busy
                    ? "正在读取订阅额度…"
                    : onlineDevices === 0
                      ? "当前没有在线电脑"
                      : "还没有可显示的订阅账号",
                  {
                    fontSize: 15.5,
                    fontWeight: "500",
                    textAlign: "center",
                  },
                )}
                {txt(
                  busy
                    ? "正在汇总在线电脑上的 Claude、Antigravity 与 Codex 账号。"
                    : onlineDevices === 0
                      ? "在电脑上打开 Cindy 并开启远程连接后，这里的订阅额度会自动显示。"
                      : "在在线电脑的 Cindy 中登录 Claude、Antigravity 或 Codex 后会自动出现。",
                  {
                    marginTop: 6,
                    fontSize: 13,
                    color: c.muted,
                    textAlign: "center",
                  },
                )}
              </View>
            )}

            <View style={styles.footer}>
              {txt(
                sortMode
                  ? "按住拖动，松手自动保存"
                  : busy
                  ? "正在刷新…"
                  : updatedAt
                    ? `更新于 ${formatReading(updatedAt)}`
                    : "下拉刷新额度",
                { fontSize: 12, color: c.muted },
              )}
            </View>
          </>
        ) : (
          <View style={styles.loginWrap}>
            <View style={styles.loginHeader}>
              {txt("猫猫", { fontSize: 14, color: c.muted, fontWeight: "600" })}
              {txt("额度，抬眼就看到。", {
                fontSize: 26,
                lineHeight: 34,
                fontWeight: "600",
                textAlign: "center",
                marginTop: 8,
              })}
              {txt("按账号自动汇总，轻松看清剩余额度。", {
                fontSize: 14,
                color: c.muted,
                textAlign: "center",
                marginTop: 6,
              })}
            </View>

            {error ? (
              <View
                style={[
                  styles.banner,
                  {
                    backgroundColor: c.card,
                    borderColor: dark ? c.line : "rgba(24,24,22,0.04)",
                  },
                ]}
              >
                {txt(error, { fontSize: 13, color: c.danger })}
              </View>
            ) : null}

            <View
              style={[
                styles.card,
                {
                  backgroundColor: c.card,
                  borderColor: dark ? c.line : "rgba(24,24,22,0.04)",
                  gap: 12,
                },
              ]}
            >
              {!outcome ? (
                <>
                  {txt("企业 SSO", {
                    fontSize: 13,
                    color: c.muted,
                    fontWeight: "500",
                  })}
                  <TextInput
                    accessibilityLabel="企业标识"
                    placeholder="企业标识或域名"
                    placeholderTextColor={c.muted}
                    editable={!busy}
                    autoCapitalize="none"
                    autoCorrect={false}
                    value={org}
                    onChangeText={(value) => {
                      setOrg(value);
                      setSsoChoices(null);
                    }}
                    style={[
                      styles.input,
                      {
                        color: c.text,
                        borderColor: c.line,
                        backgroundColor: c.bg,
                      },
                    ]}
                  />
                  {pillButton(
                    busy ? "正在连接…" : "使用企业 SSO 登录",
                    () =>
                      void run(async () => {
                        if (!remote) throw Error("正在初始化，请稍后");
                        if (!org.trim()) throw Error("请输入企业标识");
                        const discovery = await remote.auth.discoverSsoOrg(
                          org.trim(),
                        );
                        if (discovery.connections.length === 1) {
                          await startSso(discovery.connections[0]!.connectionId);
                        } else {
                          setSsoChoices(discovery);
                        }
                      }),
                    true,
                  )}
                  {ssoChoices?.connections.map((connection) => (
                    <View key={connection.connectionId}>
                      {pillButton(connection.connectionName, () =>
                        void run(() => startSso(connection.connectionId)),
                      )}
                    </View>
                  ))}
                  {busy ? (
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => ssoAbort.current?.abort()}
                      style={styles.pillButton}
                    >
                      {txt("取消 SSO 登录", { fontSize: 14 })}
                    </Pressable>
                  ) : null}
                  <View
                    style={{
                      height: 1,
                      backgroundColor: c.line,
                      marginVertical: 4,
                    }}
                  />
                  {txt("或使用手机号 / 邮箱", { color: c.muted, fontSize: 13 })}
                </>
              ) : null}

              {outcome?.status === "sso_verification_required" ? (
                <>
                  {txt(`请输入发送到 ${outcome.targetMasked} 的验证码`)}
                  <TextInput
                    accessibilityLabel="SSO 验证码"
                    value={code}
                    onChangeText={setCode}
                    keyboardType="number-pad"
                    style={[
                      styles.input,
                      {
                        color: c.text,
                        borderColor: c.line,
                        backgroundColor: c.bg,
                      },
                    ]}
                  />
                  {pillButton("获取验证码", () =>
                    void run(() =>
                      remote!.auth.requestSsoVerificationCode(
                        outcome.verificationTicket,
                      ),
                    ),
                  )}
                  {pillButton(
                    "完成验证",
                    () =>
                      void run(async () =>
                        accept(
                          await remote!.auth.verifySsoVerification(
                            outcome.verificationTicket,
                            code.trim(),
                          ),
                        ),
                      ),
                    true,
                  )}
                </>
              ) : outcome?.status === "select_account" ? (
                outcome.accounts.map((a) => (
                  <View key={a.id}>
                    {pillButton(a.displayName || a.id, () =>
                      void run(() =>
                        remote!.auth
                          .selectAccount(outcome.loginTicket, a.id)
                          .then(accept),
                      ),
                    )}
                  </View>
                ))
              ) : (
                <>
                  <TextInput
                    accessibilityLabel="手机号或邮箱"
                    placeholder="手机号或邮箱"
                    placeholderTextColor={c.muted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    value={identifier}
                    onChangeText={(v) => {
                      setIdentifier(v);
                      setSent(false);
                      setCode("");
                    }}
                    style={[
                      styles.input,
                      {
                        color: c.text,
                        borderColor: c.line,
                        backgroundColor: c.bg,
                      },
                    ]}
                  />
                  {sent ? (
                    <TextInput
                      accessibilityLabel="验证码"
                      placeholder="验证码"
                      placeholderTextColor={c.muted}
                      value={code}
                      onChangeText={setCode}
                      keyboardType="number-pad"
                      textContentType="oneTimeCode"
                      style={[
                        styles.input,
                        {
                          color: c.text,
                          borderColor: c.line,
                          backgroundColor: c.bg,
                        },
                      ]}
                    />
                  ) : null}
                  {pillButton(
                    sent ? "登录并连接" : "获取验证码",
                    () =>
                      void run(async () => {
                        if (!remote) throw Error("正在初始化，请稍后");
                        const value = identifier.trim();
                        if (!value) throw Error("请输入手机号或邮箱");
                        const kind = value.includes("@") ? "email" : "phone";
                        if (sent) {
                          await accept(
                            await remote.auth.verifyCode(
                              kind,
                              value,
                              code.trim(),
                            ),
                          );
                        } else {
                          if (Date.now() < cooldown.current) {
                            throw Error("请稍后再获取验证码");
                          }
                          await remote.auth.requestCode(kind, value);
                          cooldown.current = Date.now() + 60000;
                          setSent(true);
                        }
                      }),
                    true,
                  )}
                </>
              )}

              {pillButton("先看看界面", () => {
                setDemo(true);
                setAccounts(buildDemoAccounts());
                setOnlineDevices(2);
                setUpdatedAt(Date.now());
                setError("");
              })}
              {txt(
                "订阅凭证留在电脑。登录状态加密保存在 iOS 钥匙串中，下次打开自动恢复。",
                { fontSize: 12.5, color: c.muted, lineHeight: 19 },
              )}
            </View>
            {txt("猫猫 iOS · 中国大陆版", {
              fontSize: 12,
              color: c.muted,
              textAlign: "center",
              marginTop: 14,
            })}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 32,
  },
  topbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 14,
  },
  topbarSide: {
    flex: 1,
    flexDirection: "row",
    gap: 8,
  },
  circleBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#181816",
    shadowOpacity: 0.05,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
  },
  topPillBtn: {
    minHeight: 38,
    paddingHorizontal: 14,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#181816",
    shadowOpacity: 0.05,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
  },
  banner: {
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 12,
  },
  cardList: {
    gap: 12,
  },
  card: {
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingVertical: 16,
    shadowColor: "#181816",
    shadowOpacity: 0.04,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 1 },
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  cardTitleGroup: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    flex: 1,
  },
  cardRefreshBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  quotaList: {
    marginTop: 14,
    gap: 11,
  },
  quotaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  quotaTrack: {
    width: 72,
    height: 5,
    borderRadius: 999,
    overflow: "hidden",
  },
  quotaFill: {
    height: 5,
    borderRadius: 999,
  },
  emptyCard: {
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingVertical: 28,
  },
  footer: {
    marginTop: 18,
    alignItems: "center",
  },
  loginWrap: {
    paddingTop: 16,
  },
  loginHeader: {
    alignItems: "center",
    marginBottom: 20,
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 15,
  },
  pillButton: {
    borderWidth: 1,
    borderRadius: 999,
    minHeight: 42,
    paddingHorizontal: 18,
    alignItems: "center",
    justifyContent: "center",
  },
});
