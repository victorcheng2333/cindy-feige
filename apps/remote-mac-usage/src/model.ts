import { selectCodexUsageForModel } from '../../../packages/maker-shared/src/codexUsageBuckets';
import { formatClaudeSubscriptionPlanLabel, formatCodexPlanLabel } from '../../../packages/maker-shared/src/subscriptionPlanLabel';

export interface Quota { minutes: number | null; remaining: number; resetsAt: number | null; label?: string }
export interface Account {
  id: string; providerId: string; name: string; service: 'Claude' | 'ChatGPT' | 'Antigravity'; plan: string;
  windows: Quota[]; updatedAt: number | null; failed: boolean; error?: string; identity?: string;
}
export interface ProviderEntry { id: string; name: string; service: Account['service']; accounts?: string[] }
export interface Device {
  deviceId: string; name: string; online: boolean; remoteControlEnabled: boolean;
  platform: string; accounts: Account[]; providers: ProviderEntry[]; error: string | null; checkedAt: number | null;
}
export type LoginView =
  | { kind: 'idle' | 'browser' }
  | { kind: 'connections'; choices: { id: string; name: string }[] }
  | { kind: 'accounts'; choices: { id: string; name: string }[] }
  | { kind: 'verification'; target: string };
export interface Snapshot {
  signedIn: boolean; busy: boolean; error: string | null; login: LoginView;
  devices: Device[]; updatedAt: number | null; demo: boolean; selectedDeviceIds: string[]; deviceOrder: string[];
  disabledProviders: string[];
}
export type Command =
  | { kind: 'state' | 'refresh' | 'cancel' | 'logout' | 'hide' | 'quit' }
  | { kind: 'sso'; org: string }
  | { kind: 'select-devices' | 'reorder-devices'; deviceIds: string[] }
  | { kind: 'set-provider-enabled'; providerId: string; enabled: boolean }
  | { kind: 'connection' | 'account'; id: string }
  | { kind: 'send-code'; identifier: string }
  | { kind: 'verify-code'; identifier: string; code: string }
  | { kind: 'sso-send-code' }
  | { kind: 'sso-verify'; code: string };
export interface Bridge {
  command(command: Command): Promise<Snapshot>;
  subscribe(listener: (state: Snapshot) => void): () => void;
}
declare global { interface Window { cat: Bridge } }

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const text = (s: unknown, fallback = '') => typeof s === 'string' ? s.slice(0, 200) : fallback;
const timestamp = (n: unknown) => finite(n) && n > 0 ? n : null;
export function composeViewerName(computer: string | null | undefined): string {
  const clean = (computer ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  if (!clean) return '猫猫 Mac';
  let name = '猫猫 · ';
  for (const ch of clean) {
    if (name.length + ch.length > 64) break;
    name += ch;
  }
  return name.trimEnd();
}
export function parseDevices(raw: unknown, selfId: string): Device[] {
  const list = record(raw).devices;
  if (!Array.isArray(list)) throw Error('电脑列表格式不正确');
  return list.flatMap(value => {
    const d = record(value);
    if (typeof d.deviceId !== 'string' || d.deviceId === selfId || d.deviceId.startsWith('quota-cat-') || ['ios', 'android'].includes(String(d.platform))) return [];
    return [{ deviceId: d.deviceId, name: text(d.name, '未命名电脑'), platform: text(d.platform),
      online: d.online === true, remoteControlEnabled: d.remoteControlEnabled === true && d.controlEnabled !== false,
      accounts: [], providers: [], error: null, checkedAt: null }];
  });
}
export function subscriptionProviders(raw: unknown): Record<string, unknown>[] {
  const providers = record(raw).providers;
  if (!Array.isArray(providers)) throw Error('电脑未返回账号列表');
  return providers.map(record).filter(p => p.connected === true && !p.removed && !p.suspended && !p.subscriptionPoolAlias &&
    typeof p.id === 'string' && record(p.auth).method === 'oauth' &&
    (!p.access || record(p.access).kind === 'subscription') &&
    (['claude', 'codex'].includes(String(record(p.auth).native)) ||
      ['anthropic', 'openai'].includes(String(p.id)) ||
      ['anthropic', 'openai'].includes(String(p.subscriptionAccountPool ?? p.subscriptionPool ?? ''))));
}
export function emptyAccount(p: Record<string, unknown>): Account {
  if (p.id === 'antigravity') return { id: 'antigravity', providerId: 'antigravity', name: 'Agy', service: 'Antigravity', plan: '', windows: [], updatedAt: null, failed: false };
  const poolKind = p.subscriptionAccountPool ?? p.subscriptionPool;
  const openai = record(p.auth).native === 'codex' || p.id === 'openai' || poolKind === 'openai';
  return { id: String(p.id), providerId: String(p.id), name: text(p.name, openai ? 'ChatGPT' : 'Claude'), service: openai ? 'ChatGPT' : 'Claude',
    plan: '', windows: [], updatedAt: null, failed: false };
}
export function parseAccount(p: Record<string, unknown>, payload: unknown): Account {
  const a = emptyAccount(p), raw = record(payload);
  if (a.service === 'Antigravity') {
    if (raw.providerId !== 'antigravity') throw Error('Antigravity account mismatch');
    if (raw.status === 'ready') {
      const snapshot = record(raw.snapshot);
      a.updatedAt = timestamp(snapshot.fetchedAtMs);
      const seen = new Set<string>();
      if (Array.isArray(snapshot.windows)) for (const item of snapshot.windows.slice(0, 32)) {
        const w = record(item), group = text(w.group).trim(), minutes = w.minutes;
        if (!group || (minutes !== 300 && minutes !== 10080) ||
          !finite(w.remaining) || w.remaining < 0 || w.remaining > 100) continue;
        const key = JSON.stringify([group, minutes]);
        if (seen.has(key)) continue;
        seen.add(key);
        const reset = timestamp(w.resetsAtMs);
        a.windows.push({ minutes, label: group, remaining: w.remaining, resetsAt: reset === null ? null : reset / 1000 });
      }
    }
    return a.windows.length ? a : { ...a, failed: true, error: '暂未读到 agy 额度，请确认远端 CLI 已登录且能联网。' };
  }
  const builtin = a.service === 'Claude' ? 'anthropic' : 'openai';
  if ((raw.providerId !== undefined && raw.providerId !== a.id) || (a.id !== builtin && raw.providerId !== a.id))
    throw Error('远端版本无法区分这个独立账号，请更新远端 Cindy');
  const add = (used: unknown, minutes: number | null, reset: unknown, label?: string) => {
    if (!finite(used)) return;
    a.windows.push({ minutes, remaining: Math.max(0, Math.min(100, 100 - used)), resetsAt: timestamp(reset), label });
  };
  if (a.service === 'Claude') {
    a.plan = formatClaudeSubscriptionPlanLabel(raw.subscriptionType, raw.planTier, raw.planDisplayName) ?? '';
    a.updatedAt = timestamp(raw.updatedAt);
    for (const [key, minutes] of [['fiveHour', 300], ['sevenDay', 10080]] as const) {
      const w = record(raw[key]); add(w.utilization, minutes, w.resetsAt);
    }
    if (Array.isArray(raw.scoped)) for (const value of raw.scoped) {
      const w = record(value); add(w.utilization, 10080, w.resetsAt, text(w.modelDisplayName, '模型专项'));
    }
  } else {
    const selected = selectCodexUsageForModel({ fallback: record(raw.rateLimits),
      byLimitId: raw.rateLimitsByLimitId && typeof raw.rateLimitsByLimitId === 'object' ? raw.rateLimitsByLimitId as Record<string, object> : undefined });
    const bucket = record(selected);
    a.plan = formatCodexPlanLabel(record(raw.account).planType) ?? '';
    a.updatedAt = timestamp(bucket.updatedAt);
    for (const key of ['primary', 'secondary']) {
      const w = record(bucket[key]);
      add(w.usedPercent, finite(w.windowMinutes) && w.windowMinutes > 0 ? w.windowMinutes : null, w.resetsAt);
    }
  }
  return a;
}
export function currentQuota(q: Quota | undefined, now = Date.now()): q is Quota {
  return !!q && (q.resetsAt === null || q.resetsAt * 1000 > now);
}
export function quotaLabel(q: Quota): string {
  const period = q.minutes === 10080 ? '每周' : q.minutes === null ? '周期未知' : q.minutes % 60 === 0 ? `${q.minutes / 60} 小时` : `${q.minutes} 分钟`;
  return q.label && q.minutes === null ? q.label : q.label ? `${q.label} · ${period}` : period;
}
export function missingResetText(q: Quota): string {
  return q.remaining === 100 ? '当前未使用 · 来源未返回重置时间' : '来源未返回重置时间';
}
export function validateCommand(value: unknown): Command {
  const c = record(value), kind = c.kind;
  if (typeof kind !== 'string') throw Error('操作格式不正确');
  const fields: Record<string, string[]> = { state: [], refresh: [], cancel: [], logout: [], hide: [], quit: [], sso: ['org'],
    connection: ['id'], account: ['id'], 'send-code': ['identifier'], 'verify-code': ['identifier', 'code'],
    'sso-send-code': [], 'sso-verify': ['code'], 'select-devices': ['deviceIds'], 'reorder-devices': ['deviceIds'],
    'set-provider-enabled': ['providerId', 'enabled'] };
  if (!Object.hasOwn(fields, kind)) throw Error('不支持的操作');
  if (Object.keys(c).some(k => k !== 'kind' && !fields[kind].includes(k))) throw Error('操作格式不正确');
  for (const key of fields[kind]) {
    if (key === 'enabled') {
      if (typeof c[key] !== 'boolean') throw Error('操作格式不正确');
      continue;
    }
    if ((kind === 'select-devices' || kind === 'reorder-devices') && key === 'deviceIds') {
      if (!Array.isArray(c[key]) || !c[key].every(id => typeof id === 'string' && id.trim() && id.length <= 254)) throw Error('请选择有效的电脑');
      continue;
    }
    if (typeof c[key] !== 'string' || !c[key].trim() || c[key].length > 254) throw Error('请填写有效的登录信息');
  }
  return c as unknown as Command;
}

export const SERVICE_LABEL: Record<Account['service'], string> = { Claude: 'Claude', ChatGPT: 'ChatGPT', Antigravity: 'Agy' };
const BUILTIN_PROVIDERS: Record<string, ProviderEntry> = {
  anthropic: { id: 'anthropic', name: 'Claude', service: 'Claude' },
  openai: { id: 'openai', name: 'ChatGPT', service: 'ChatGPT' },
  antigravity: { id: 'antigravity', name: 'Agy', service: 'Antigravity' },
};
export interface ProviderRow extends ProviderEntry { accounts: string[]; deviceNames: string[]; enabled: boolean; locked: boolean }
export function accountLabel(provider: Pick<ProviderEntry, 'name'>, account: Pick<Account, 'name' | 'plan' | 'identity'>): string | null {
  const prefix = `${provider.name} · `;
  const stripped = account.name.startsWith(prefix) ? account.name.slice(prefix.length).trim() : '';
  const who = stripped || (account.name !== provider.name ? account.name : '');
  const identity = account.identity?.trim() && account.identity.trim() !== who ? account.identity.trim() : '';
  const parts = [who, identity, account.plan.trim()].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}
export function withAccountLabels(entries: ProviderEntry[], accounts: Account[], previous: ProviderEntry[]): ProviderEntry[] {
  return entries.map(entry => {
    const own = accounts.filter(a => a.providerId === entry.id);
    const labels = own.length ? [...new Set(own.map(a => accountLabel(entry, a)).filter((l): l is string => !!l))]
      : previous.find(p => p.id === entry.id)?.accounts ?? [];
    return { ...entry, accounts: labels };
  });
}
export function providerRows(snapshot: Pick<Snapshot, 'devices' | 'disabledProviders'>): ProviderRow[] {
  const disabled = new Set(snapshot.disabledProviders ?? []);
  const rows = new Map<string, ProviderRow>();
  for (const device of snapshot.devices) for (const p of device.providers ?? []) {
    const row = rows.get(p.id) ?? { ...p, accounts: [], deviceNames: [], enabled: !disabled.has(p.id), locked: false };
    if (!row.deviceNames.includes(device.name)) row.deviceNames.push(device.name);
    for (const label of p.accounts ?? []) if (!row.accounts.includes(label)) row.accounts.push(label);
    rows.set(p.id, row);
  }
  for (const id of disabled) {
    if (!rows.has(id) && Object.hasOwn(BUILTIN_PROVIDERS, id)) rows.set(id, { ...BUILTIN_PROVIDERS[id], accounts: [], deviceNames: [], enabled: false, locked: false });
  }
  const rank = { Claude: 0, ChatGPT: 1, Antigravity: 2 };
  const list = [...rows.values()].sort((a, b) => rank[a.service] - rank[b.service]);
  const enabled = list.filter(row => row.enabled);
  if (enabled.length === 1) enabled[0].locked = true;
  return list;
}
export function visibleAccounts(device: Device, disabledProviders: readonly string[] | undefined): Account[] {
  const disabled = new Set(disabledProviders ?? []);
  return device.accounts.filter(account => !disabled.has(account.providerId ?? account.id));
}

export function poolPercent(value: number): string {
  const bounded = Math.max(0, Math.min(100, value));
  if (bounded > 0 && bounded < 0.1) return '<0.1';
  if (bounded > 99.9 && bounded < 100) return '>99.9';
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(bounded);
}
