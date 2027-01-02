import { selectCodexUsageForModel } from '../../../packages/maker-shared/src/codexUsageBuckets';
import { formatClaudeSubscriptionPlanLabel, formatCodexPlanLabel } from '../../../packages/maker-shared/src/subscriptionPlanLabel';

export interface Quota { minutes: number | null; remaining: number; resetsAt: number | null; label?: string }
export interface Account {
  id: string; providerId: string; poolAccountId?: string; accountKey?: string; name: string;
  service: 'Claude' | 'ChatGPT' | 'Antigravity' | 'Plugin'; plan: string;
  windows: Quota[]; updatedAt: number | null; failed: boolean; error?: string; identity?: string; cached?: boolean;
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
  accounts?: Account[]; refreshingAccountIds?: string[];
  devices: Device[]; updatedAt: number | null; cachedAt?: number | null; demo: boolean; selectedDeviceIds: string[]; deviceOrder: string[];
  disabledProviders: string[];
}
export type Command =
  | { kind: 'state' | 'refresh' | 'cancel' | 'logout' | 'hide' | 'quit' }
  | { kind: 'refresh-account'; id: string }
  | { kind: 'reorder-accounts'; accountIds: string[] }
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
export function isAntigravityProviderId(id: string): boolean {
  return id === 'antigravity' || /^antigravity-[a-z0-9]{8}$/.test(id);
}
export function antigravityProviders(raw: unknown): Record<string, unknown>[] {
  const providers = record(raw).providers;
  const out: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  if (Array.isArray(providers)) {
    for (const value of providers) {
      const p = record(value);
      const id = typeof p.id === 'string' ? p.id : '';
      if (!isAntigravityProviderId(id)) continue;
      if (p.connected === true && !p.removed && !p.suspended && !p.subscriptionPoolAlias && !seen.has(id)) {
        seen.add(id);
        out.push(p);
      }
    }
  }
  if (!seen.has('antigravity')) out.unshift({ id: 'antigravity' });
  return out;
}
export function emptyAccount(p: Record<string, unknown>): Account {
  const id = typeof p.id === 'string' ? p.id : '';
  if (isAntigravityProviderId(id)) return { id, providerId: id, name: 'Antigravity', service: 'Antigravity', plan: '', windows: [], updatedAt: null, failed: false };
  const poolKind = p.subscriptionAccountPool ?? p.subscriptionPool;
  const openai = record(p.auth).native === 'codex' || id === 'openai' || poolKind === 'openai';
  return { id, providerId: id, name: text(p.name, openai ? 'Codex' : 'Claude'), service: openai ? 'ChatGPT' : 'Claude',
    plan: '', windows: [], updatedAt: null, failed: false };
}
export function providerIdentity(p: Record<string, unknown>): string | undefined {
  for (const key of ['subscriptionAccount', 'openAiAccount']) {
    const id = text(record(p[key]).identity).trim();
    if (id) return id;
  }
  return undefined;
}
export function providerAccountKey(p: Record<string, unknown>): string | undefined {
  const key = text(record(p.openAiAccount).accountKey).trim();
  return key || undefined;
}
export function parseAccount(p: Record<string, unknown>, payload: unknown): Account {
  const a = emptyAccount(p), raw = record(payload);
  if (a.service === 'Antigravity') {
    if (raw.providerId !== a.providerId && !(a.providerId === 'antigravity' && raw.providerId === 'antigravity'))
      throw Error('Antigravity account mismatch');
    const id = text(raw.identity).trim();
    if (id) a.identity = id;
    const plan = text(raw.plan).trim();
    if (plan) a.plan = plan.slice(0, 80);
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
    return a.windows.length ? a : { ...a, failed: true, error: '暂未读到 Antigravity 额度，请确认远端 CLI 已登录且能联网。' };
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
    const fp = text(raw.accountFingerprint).trim();
    if (fp && !fp.startsWith('home:')) a.accountKey = fp;
    const pid = providerIdentity(p);
    if (pid) a.identity = pid;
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
    const acc = record(raw.account);
    a.plan = formatCodexPlanLabel(acc.planType) ?? '';
    const email = text(acc.email).trim() || providerIdentity(p) || '';
    if (email) a.identity = email;
    const rawAccountId = text(acc.accountId).trim();
    const key = providerAccountKey(p) || rawAccountId;
    if (key) a.accountKey = key;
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
  const fields: Record<string, string[]> = { state: [], refresh: [], 'refresh-account': ['id'], cancel: [], logout: [], hide: [], quit: [], sso: ['org'],
    connection: ['id'], account: ['id'], 'send-code': ['identifier'], 'verify-code': ['identifier', 'code'],
    'sso-send-code': [], 'sso-verify': ['code'], 'select-devices': ['deviceIds'], 'reorder-devices': ['deviceIds'],
    'set-provider-enabled': ['providerId', 'enabled'], 'reorder-accounts': ['accountIds'] };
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
    if (key === 'accountIds') {
      if (!Array.isArray(c[key]) || c[key].length > 200 || !c[key].every(id => typeof id === 'string' && id && id.length <= 400)) throw Error('操作格式不正确');
      continue;
    }
    if (typeof c[key] !== 'string' || !c[key].trim() || c[key].length > 254) throw Error('请填写有效的登录信息');
  }
  return c as unknown as Command;
}

export const SERVICE_LABEL: Record<Account['service'], string> = { Claude: 'Claude', ChatGPT: 'ChatGPT', Antigravity: 'Agy', Plugin: 'Plugin' };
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
  const rank = { Claude: 0, ChatGPT: 1, Antigravity: 2, Plugin: 3 };
  const list = [...rows.values()].sort((a, b) => rank[a.service] - rank[b.service]);
  const enabled = list.filter(row => row.enabled);
  if (enabled.length === 1) enabled[0].locked = true;
  return list;
}
export function visibleAccounts(device: Device, disabledProviders: readonly string[] | undefined): Account[] {
  const disabled = new Set(disabledProviders ?? []);
  return device.accounts.filter(account => !disabled.has(account.providerId ?? account.id));
}

export function pluginEngineSlug(providerId: string): string {
  const withoutPrefix = providerId.startsWith('acp-plugin:') ? providerId.slice('acp-plugin:'.length) : providerId;
  const key = withoutPrefix.split('@')[0] ?? withoutPrefix;
  return key.replace(/^_ns__(?:local__)?/, '').toLowerCase();
}

export function rawAccountKey(deviceId: string, account: Account): string {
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
    return `codex:raw:${deviceId}:${account.id}`;
  }
  if (account.service === 'Plugin') {
    const slug = pluginEngineSlug(account.providerId);
    if (email) return `plugin:${slug}:email:${email}`;
    if (crossKey) return `plugin:${slug}:key:${crossKey}`;
    return `plugin:${slug}:raw:${deviceId}:${account.id}`;
  }
  if (email) return `agy:email:${email}`;
  if (crossKey) return `agy:key:${crossKey}`;
  return `agy:raw:${deviceId}:${account.id}`;
}
function windowsMatchSameAccount(raw: Account, identified: Account, now: number): boolean {
  if (raw.service !== identified.service) return false;
  const dated = (acc: Account) => acc.windows.filter(w => w.resetsAt !== null && currentQuota(w, now));
  const left = dated(raw), right = dated(identified);
  if (!left.length || !right.length) return false;
  const weeklyLeft = left.filter(w => w.minutes === 10080);
  const weeklyRight = right.filter(w => w.minutes === 10080);
  const source = weeklyLeft.length && weeklyRight.length ? weeklyLeft : left;
  let matched = 0;
  for (const w of source) {
    const sameSlot = right.filter(o => o.minutes === w.minutes && o.label === w.label);
    if (!sameSlot.length) continue;
    const fits = sameSlot.some(o =>
      w.resetsAt !== null && o.resetsAt !== null
      && Math.abs(w.resetsAt - o.resetsAt) <= 180
      && Math.abs(w.remaining - o.remaining) <= 3,
    );
    if (!fits) return false;
    matched++;
  }
  return matched > 0;
}
function isRawCanonicalKey(key: string): boolean {
  return key.startsWith('claude:raw:') || key.startsWith('codex:raw:') || key.startsWith('agy:raw:') || /^plugin:.+?:raw:/.test(key);
}
export function deduplicateAccounts(devices: readonly Device[], now = Date.now()): Account[] {
  const codexKeysByEmail = new Map<string, Set<string>>();
  for (const dev of devices) {
    if (!dev.online || !dev.remoteControlEnabled) continue;
    for (const acc of dev.accounts) {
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
  const groups = new Map<string, { deviceId: string; account: Account }[]>();
  for (const dev of devices) {
    if (!dev.online || !dev.remoteControlEnabled) continue;
    for (const acc of dev.accounts) {
      let key = rawAccountKey(dev.deviceId, acc);
      if (key.startsWith('codex:email:')) {
        const keys = codexKeysByEmail.get(key.slice('codex:email:'.length));
        if (keys?.size === 1) key = [...keys][0]!;
      }
      const list = groups.get(key) ?? [];
      list.push({ deviceId: dev.deviceId, account: acc });
      groups.set(key, list);
    }
  }
  const rawKeys = [...groups.keys()].filter(isRawCanonicalKey);
  const identifiedKeys = [...groups.keys()].filter(k => !isRawCanonicalKey(k));
  for (const rawKey of rawKeys) {
    const rawItems = groups.get(rawKey);
    const sample = rawItems?.[0]?.account;
    if (!sample) continue;
    const matches = identifiedKeys.filter(idKey =>
      groups.get(idKey)?.some(cand => windowsMatchSameAccount(sample, cand.account, now)),
    );
    if (matches.length === 1) {
      groups.get(matches[0]!)!.push(...rawItems!);
      groups.delete(rawKey);
    }
  }
  const rankAccount = (a: Account) => {
    const hasLive = !a.failed && a.windows.some(w => currentQuota(w, now)) ? 1 : 0;
    const hasAny = !a.failed && a.windows.length > 0 ? 1 : 0;
    const notFailed = a.failed ? 0 : 1;
    return [hasLive, hasAny, notFailed, a.updatedAt ?? -1, a.windows.length] as const;
  };
  const compareRank = (left: readonly number[], right: readonly number[]) => {
    for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return right[i]! - left[i]!;
    return 0;
  };
  const merged: Account[] = [];
  for (const [canonical, items] of groups) {
    items.sort((a, b) => compareRank(rankAccount(a.account), rankAccount(b.account))
      || a.deviceId.localeCompare(b.deviceId) || a.account.providerId.localeCompare(b.account.providerId));
    const winner: Account = { ...items[0]!.account, id: canonical };
    for (const { account: cand } of items.slice(1)) {
      if (!winner.identity && cand.identity) winner.identity = cand.identity;
      if (!winner.plan && cand.plan) winner.plan = cand.plan;
      if (!winner.accountKey && cand.accountKey) winner.accountKey = cand.accountKey;
      if (!winner.poolAccountId && cand.poolAccountId) winner.poolAccountId = cand.poolAccountId;
    }
    merged.push(winner);
  }
  const serviceRank: Record<Account['service'], number> = { Claude: 0, Antigravity: 1, ChatGPT: 2, Plugin: 3 };
  return merged.sort((a, b) => serviceRank[a.service] - serviceRank[b.service]
    || (a.identity ?? '').toLowerCase().localeCompare((b.identity ?? '').toLowerCase())
    || a.name.localeCompare(b.name)
    || a.id.localeCompare(b.id));
}
export function poolPercent(value: number): string {
  const bounded = Math.max(0, Math.min(100, value));
  if (bounded > 0 && bounded < 0.1) return '<0.1';
  if (bounded > 99.9 && bounded < 100) return '>99.9';
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(bounded);
}
