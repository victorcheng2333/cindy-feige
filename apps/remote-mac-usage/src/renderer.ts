import {
  currentQuota,
  deduplicateAccounts,
  missingResetText,
  poolPercent,
  type Account,
  type Command,
  type Quota,
  type Snapshot,
} from './model';
import { applyAccountOrder, mergeAccountOrder, moveAccountId, type AccountOrder } from '../../../packages/maker-shared/src/quotaAccountsCache';
import { demoSnapshot } from './demo';

const root = document.getElementById('app')!;
let snapshot: Snapshot, latest: Snapshot, preview = false;
let demoRefreshingIds = new Set<string>();
let fields: Record<string, string> = { org: 'xd', identifier: '', code: '' };
let codeSent = false, uiError = '';
let sorting = false, held: Snapshot | null = null, localOrder: AccountOrder = [];
let drag: { row: HTMLElement; rows: HTMLElement[]; ids: string[]; from: number; to: number; step: number; startY: number; scrollY: number } | null = null;

const escape = (value: unknown) =>
  String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const button = (text: string, action: string, extra = '') =>
  `<button type="button" data-action="${action}" ${extra}>${escape(text)}</button>`;

const formatTime = (ms: number) =>
  new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });

const formatDateTime = (ms: number) =>
  new Date(ms).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

const formatReading = (ms: number) =>
  new Date(ms).toDateString() === new Date().toDateString() ? formatTime(ms) : formatDateTime(ms);

const SORT_SVG =
  '<svg class="icon-sort" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M7 4v16"/><path d="m3.5 7.5 3.5-3.5 3.5 3.5"/><path d="M17 20V4"/><path d="m13.5 16.5 3.5 3.5 3.5-3.5"/>'
  + '</svg>';

const GRIP_SVG =
  '<svg class="icon-grip" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" aria-hidden="true">'
  + '<path d="M5 9h14"/><path d="M5 15h14"/>'
  + '</svg>';

const HISTORY_SVG =
  '<svg class="icon-history" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M3 12a9 9 0 1 0 2.64-6.36"/><polyline points="3 3 3 9 9 9"/><path d="M12 7.5V12l3 2"/>'
  + '</svg>';

const REFRESH_SVG =
  '<svg class="icon-refresh" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M21 12a9 9 0 1 1-2.64-6.36"/>'
  + '<polyline points="21 3 21 9 15 9"/>'
  + '</svg>';

const CLAUDE_MARK_SVG =
  '<svg class="brand-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true">'
  + '<line x1="12" y1="2.5" x2="12" y2="21.5"/>'
  + '<line x1="2.5" y1="12" x2="21.5" y2="12"/>'
  + '<line x1="5.3" y1="5.3" x2="18.7" y2="18.7"/>'
  + '<line x1="18.7" y1="5.3" x2="5.3" y2="18.7"/>'
  + '<line x1="8.3" y1="3.2" x2="15.7" y2="20.8"/>'
  + '<line x1="20.8" y1="8.3" x2="3.2" y2="15.7"/>'
  + '</svg>';

const ANTIGRAVITY_MARK_SVG =
  '<svg class="brand-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">'
  + '<path d="M12 3.2c2.8 0 4 3.1 5 6.1 1.4 4.2 2.5 7.6 5.4 10.4h-1.5c-2.9 0-4.6-3.1-6.2-5.8-.9-1.4-1.7-2.1-2.7-2.1s-1.8.7-2.7 2.1c-1.6 2.7-3.3 5.8-6.2 5.8H1.6C4.5 16.9 5.6 13.5 7 9.3c1-3 2.2-6.1 5-6.1Z"/>'
  + '</svg>';

const CODEX_MARK_SVG =
  '<svg class="brand-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">'
  + '<path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.142-.08 4.778-2.758a.795.795 0 0 0 .393-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.495 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.787a4.49 4.49 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.674zm2.01-3.026l-.142-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.607 1.5-2.602-1.5z"/>'
  + '</svg>';

const GROK_MARK_SVG =
  '<svg class="brand-icon" viewBox="0 0 466.73 532.09" fill="currentColor" aria-hidden="true">'
  + '<path d="M457.43,125.94L244.42,2.96c-6.84-3.95-15.28-3.95-22.12,0L9.3,125.94c-5.75,3.32-9.3,9.46-9.3,16.11v247.99c0,6.65,3.55,12.79,9.3,16.11l213.01,122.98c6.84,3.95,15.28,3.95,22.12,0l213.01-122.98c5.75-3.32,9.3-9.46,9.3-16.11v-247.99c0-6.65-3.55-12.79-9.3-16.11h-.01ZM444.05,151.99l-205.63,356.16c-1.39,2.4-5.06,1.42-5.06-1.36v-233.21c0-4.66-2.49-8.97-6.53-11.31L24.87,145.67c-2.4-1.39-1.42-5.06,1.36-5.06h411.26c5.84,0,9.49,6.33,6.57,11.39h-.01Z"/>'
  + '</svg>';

const PLUGIN_MARK_SVG =
  '<svg class="brand-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z"/><path d="M12 12 20 7.5"/><path d="M12 12v9"/><path d="M12 12 4 7.5"/>'
  + '</svg>';

function pluginBrandTitle(a: Account): string {
  const head = a.name.split(' · ')[0]?.trim();
  return head || 'Plugin';
}

function brandMeta(a: Account) {
  if (a.service === 'Claude') return { title: 'Claude', icon: CLAUDE_MARK_SVG };
  if (a.service === 'Antigravity') return { title: 'Antigravity', icon: ANTIGRAVITY_MARK_SVG };
  if (a.service === 'Plugin') {
    const title = pluginBrandTitle(a);
    const isGrok = title.toLowerCase().includes('grok') || a.providerId.toLowerCase().includes('grok');
    return { title, icon: isGrok ? GROK_MARK_SVG : PLUGIN_MARK_SVG };
  }
  return { title: 'Codex', icon: CODEX_MARK_SVG };
}

function periodShort(minutes: number | null): string {
  if (minutes === 10080) return '7d';
  if (minutes === 300) return '5h';
  if (minutes === null) return '周期';
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

function agyGroupShort(group: string): string {
  if (group === 'Gemini Models') return 'Gemini';
  if (group === 'Claude and GPT models') return 'Claude/GPT';
  return group;
}

function rowLabel(a: Account, q: Quota): string {
  const period = periodShort(q.minutes);
  if (a.service === 'Antigravity') {
    const group = q.label ? agyGroupShort(q.label) : '';
    return group ? `${group} · ${period}` : period;
  }
  if (q.label) return `${period} · ${q.label}`;
  return period;
}

function resetInfo(q: Quota, now: number): { short: string; tip: string } {
  if (q.resetsAt !== null && q.resetsAt * 1000 <= now) {
    return {
      short: '待刷新',
      tip: `${formatDateTime(q.resetsAt * 1000)} 已到期，等待刷新`,
    };
  }
  if (!q.resetsAt) {
    return { short: '', tip: missingResetText(q) };
  }
  const remainMs = q.resetsAt * 1000 - now;
  const tip = `${formatDateTime(q.resetsAt * 1000)} 重置`;
  if (remainMs < 60_000) return { short: '<1m', tip };
  const totalMinutes = Math.ceil(remainMs / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const mins = totalMinutes % 60;
  if (days >= 1) return { short: hours > 0 ? `${days}d ${hours}h` : `${days}d`, tip };
  if (hours >= 1) return { short: mins > 0 ? `${hours}h ${mins}m` : `${hours}h`, tip };
  return { short: `${mins}m`, tip };
}

function sortedWindows(a: Account): Quota[] {
  if (a.service === 'Antigravity') {
    const groupRank = (label?: string) => {
      const lower = (label ?? '').toLowerCase();
      if (lower.includes('gemini')) return 0;
      if (lower.includes('claude')) return 1;
      return 2;
    };
    return [...a.windows].sort((left, right) =>
      groupRank(left.label) - groupRank(right.label)
      || (left.label ?? '').localeCompare(right.label ?? '')
      || (left.minutes ?? Infinity) - (right.minutes ?? Infinity),
    );
  }
  return [...a.windows].sort((left, right) => {
    const leftScoped = left.label ? 1 : 0;
    const rightScoped = right.label ? 1 : 0;
    return leftScoped - rightScoped
      || (left.minutes ?? Infinity) - (right.minutes ?? Infinity)
      || (left.label ?? '').localeCompare(right.label ?? '');
  });
}

function formatPercent(a: Account, remaining: number): string {
  const clamped = Math.max(0, Math.min(100, remaining));
  if ((a.service === 'Antigravity' || a.service === 'Plugin') && Math.abs(clamped - Math.round(clamped)) >= 0.05) {
    return `${poolPercent(clamped)}%`;
  }
  return `${Math.round(clamped)}%`;
}

function subtitleOf(a: Account): string {
  const email = a.identity?.trim();
  if (email) return email;
  const brandTitle = brandMeta(a).title;
  const generic = new Set(['Claude', 'Codex', 'ChatGPT', 'Antigravity', 'Agy', brandTitle]);
  const name = a.name.trim();
  if (!name || generic.has(name)) return '';
  for (const prefix of ['Claude · ', 'Codex · ', 'ChatGPT · ', 'Antigravity · ', 'Agy · ', `${brandTitle} · `]) {
    if (name.startsWith(prefix)) return name.slice(prefix.length).trim();
  }
  return name;
}

function quotaRow(a: Account, q: Quota, now: number): string {
  const label = rowLabel(a, q);
  const valid = !a.failed && currentQuota(q, now);
  const remaining = valid ? Math.max(0, Math.min(100, q.remaining)) : 0;
  const pctText = valid ? formatPercent(a, remaining) : '—';
  const reset = resetInfo(q, now);
  const tone = !valid ? 'stale' : remaining <= 0 ? 'exhausted' : remaining <= 20 ? 'low' : 'healthy';
  return `<div class="quota-row ${tone}">`
    + `<span class="quota-label">${escape(label)}</span>`
    + `<span class="quota-reset" title="${escape(reset.tip)}">${escape(reset.short)}</span>`
    + `<progress class="quota-bar" max="100" value="${valid ? Number(remaining.toFixed(1)) : 0}" aria-label="${escape(label)} 剩余 ${escape(pctText)}"></progress>`
    + `<span class="quota-pct">${escape(pctText)}</span>`
    + `</div>`;
}

function accountCard(a: Account, now: number): string {
  const brand = brandMeta(a);
  const subtitle = subtitleOf(a);
  const refreshing = (snapshot.refreshingAccountIds ?? []).includes(a.id) || demoRefreshingIds.has(a.id);
  const windows = sortedWindows(a);
  const rowsHtml = windows.length
    ? `<div class="quota-list">${windows.map(q => quotaRow(a, q, now)).join('')}</div>`
    : `<p class="card-message">${escape(a.error || '暂未读到额度，可点击右上角刷新。')}</p>`;
  const staleNotice = windows.length && a.error ? `<p class="card-note">${escape(a.error)}</p>` : '';
  const ariaRefresh = `刷新 ${brand.title}${subtitle ? ` (${subtitle})` : ''} 额度`;
  return `<article class="account-card${a.cached ? ' cached' : ''}" data-account-id="${escape(a.id)}">`
    + `<div class="card-header">`
    + `<div class="card-title-group">`
    + `${brand.icon}`
    + `<h2 class="card-brand">${escape(brand.title)}</h2>`
    + (a.plan ? `<span class="card-plan">${escape(a.plan)}</span>` : '')
    + `</div>`
    + `<button type="button" class="card-refresh${refreshing ? ' spinning' : ''}" data-action="refresh-account" data-id="${escape(a.id)}" aria-label="${escape(ariaRefresh)}" title="刷新此账号"${refreshing ? ' disabled' : ''}>${REFRESH_SVG}</button>`
    + `</div>`
    + (subtitle ? `<p class="card-email" title="${escape(subtitle)}">${escape(subtitle)}</p>` : '')
    + rowsHtml
    + staleNotice
    + `</article>`;
}

function alertBanner(): string {
  const error = uiError || snapshot.error;
  return error ? `<div class="alert" role="alert">${escape(error)}</div>` : '';
}

function emptyCard(): string {
  const onlineReady = snapshot.devices.some(d => d.online && d.remoteControlEnabled);
  if (snapshot.busy) {
    return `<section class="empty-card"><p class="empty-title">正在读取订阅额度…</p><p class="empty-sub">正在汇总在线电脑上的 Claude、Antigravity 与 Codex 账号。</p></section>`;
  }
  if (!onlineReady) {
    return `<section class="empty-card"><p class="empty-title">当前没有在线电脑</p><p class="empty-sub">在电脑上打开 Cindy 并开启远程连接后，这里的订阅额度会自动显示。</p></section>`;
  }
  return `<section class="empty-card"><p class="empty-title">还没有可显示的订阅账号</p><p class="empty-sub">在在线电脑的 Cindy 中登录 Claude、Antigravity 或 Codex 后会自动出现。</p></section>`;
}

function visibleAccounts(): Account[] {
  const accounts = snapshot.accounts ?? deduplicateAccounts(snapshot.devices, Date.now());
  return snapshot.demo ? applyAccountOrder(accounts, localOrder) : accounts;
}

function lastReadingNote(): string {
  if (!snapshot.cachedAt) return '';
  const at = formatReading(snapshot.cachedAt);
  const online = snapshot.devices.some(d => d.online && d.remoteControlEnabled);
  const text = snapshot.busy ? `上次的额度 · ${at}，正在更新…` : online ? `上次的额度 · ${at}` : `电脑不在线，显示上次的额度 · ${at}`;
  return `<p class="last-note" role="status">${HISTORY_SVG}<span>${escape(text)}</span></p>`;
}

function sortView(): string {
  const rows = visibleAccounts().map(a => {
    const brand = brandMeta(a), subtitle = subtitleOf(a);
    return `<button type="button" class="sort-row" id="order-${escape(a.id)}" data-sort-id="${escape(a.id)}" aria-label="${escape(`调整 ${brand.title}${subtitle ? ` (${subtitle})` : ''} 的顺序，按上下方向键移动`)}">`
      + brand.icon
      + `<span class="sort-copy"><span class="sort-title"><span class="card-brand">${escape(brand.title)}</span>${a.plan ? `<span class="card-plan">${escape(a.plan)}</span>` : ''}</span>`
      + (subtitle ? `<span class="sort-email">${escape(subtitle)}</span>` : '')
      + `</span>${GRIP_SVG}</button>`;
  });
  return `<header class="topbar"><span></span><h1 class="topbar-title">调整顺序</h1>`
    + `<button type="button" class="done-btn" data-action="sort-done">完成</button></header>`
    + alertBanner()
    + `<section class="sort-list" aria-label="账号顺序">${rows.join('')}</section>`
    + `<footer class="footer"><span>拖动调整，松手自动保存</span></footer>`;
}

function reorder(ids: string[]) {
  const accounts = visibleAccounts();
  const order = mergeAccountOrder(accounts, ids, snapshot.demo ? localOrder : []);
  if (snapshot.demo) { localOrder = order; render(snapshot); return; }
  render({ ...snapshot, accounts: applyAccountOrder(accounts, order) });
  void command({ kind: 'reorder-accounts', accountIds: ids });
}

function dashboard(): string {
  if (sorting) return sortView();
  const now = Date.now();
  const accounts = visibleAccounts();
  const statusText = snapshot.busy
    ? '正在刷新…'
    : snapshot.updatedAt
      ? `更新于 ${formatReading(snapshot.updatedAt)}`
      : '等待刷新';
  return `<header class="topbar"><div class="topbar-left">`
    + `<button type="button" class="icon-btn${snapshot.busy ? ' spinning' : ''}" data-action="refresh" aria-label="刷新全部额度" title="刷新全部"${snapshot.busy ? ' disabled' : ''}>${REFRESH_SVG}</button>`
    + (accounts.length > 1 ? `<button type="button" class="icon-btn" data-action="sort" aria-label="调整账号顺序" title="调整顺序">${SORT_SVG}</button>` : '')
    + `</div>`
    + `<h1 class="topbar-title">额度</h1>`
    + `<button type="button" class="done-btn" data-action="hide">完成</button>`
    + `</header>`
    + (snapshot.demo
      ? `<div class="demo-bar"><span>演示模式 · 以下数据均为虚构</span>${preview ? button('退出演示', 'leave-demo', 'class="text-btn"') : ''}</div>`
      : '')
    + alertBanner()
    + (accounts.length ? lastReadingNote() : '')
    + (accounts.length
      ? `<section class="account-list" aria-label="订阅账号列表">${accounts.map(a => accountCard(a, now)).join('')}</section>`
      : emptyCard())
    + `<footer class="footer"><span>${escape(statusText)}</span>${!snapshot.demo ? button('退出登录', 'logout', 'class="text-btn"') : ''}</footer>`;
}

function input(name: string, label: string, placeholder = '', type = 'text') {
  return `<label for="${name}">${label}</label><input id="${name}" name="${name}" type="${type}" required maxlength="254" placeholder="${placeholder}" value="${escape(fields[name])}" autocomplete="${name === 'code' ? 'one-time-code' : 'off'}" ${snapshot.busy ? 'disabled' : ''}>`;
}

function login(): string {
  const disabled = snapshot.busy ? 'disabled' : '';
  let body = '';
  if (snapshot.login.kind === 'browser') {
    body = `<div class="browser-wait"><p>已打开浏览器，请在那里完成企业登录。</p><p class="muted">完成后会自动回到额度总览。</p>${button('取消登录', 'cancel', 'class="pill-btn"')}</div>`;
  } else if (snapshot.login.kind === 'connections' || snapshot.login.kind === 'accounts') {
    const kind = snapshot.login.kind === 'connections' ? 'connection' : 'account';
    body = `<div class="choices"><p>${kind === 'connection' ? '选择企业登录入口' : '选择账号'}</p>${snapshot.login.choices.map(c => button(c.name, kind, `class="pill-btn" data-id="${escape(c.id)}" ${disabled}`)).join('')}${button('返回', 'cancel', 'class="text-btn"')}</div>`;
  } else if (snapshot.login.kind === 'verification') {
    body = `<form data-form="sso-verify"><p>验证码将发送到 ${escape(snapshot.login.target)}</p>${input('code', '验证码', '输入验证码')}`
      + `<div class="row">${button('获取验证码', 'sso-send-code', `class="pill-btn" ${disabled}`)}<button class="pill-btn primary" ${disabled}>完成验证</button></div>${button('返回', 'cancel', 'class="text-btn"')}</form>`;
  } else {
    body = `<form data-form="sso">${input('org', '企业 SSO', '企业标识或域名')}<button class="pill-btn primary" ${disabled}>${snapshot.busy ? '正在连接…' : '使用企业 SSO 登录'}</button></form>`
      + `<details data-key="code-login"><summary>使用手机号或邮箱登录</summary><form data-form="code">${input('identifier', '手机号或邮箱', '输入手机号或邮箱')}${input('code', '验证码', '输入验证码')}`
      + `<div class="row">${button(codeSent ? '重新获取' : '获取验证码', 'send-code', `class="pill-btn" ${disabled}`)}<button class="pill-btn primary" ${disabled}>登录</button></div>${codeSent ? '<p class="sent">验证码已发送，请查收。</p>' : ''}</form></details>`
      + `<p class="note">登录与远端电脑相同的 Cindy 账号。登录状态加密保存在本机，订阅凭证留在远端电脑。</p>`
      + `<div class="row note">${button('先看看界面', 'demo', `class="pill-btn" ${disabled}`)}${snapshot.error ? button('清除本机登录', 'logout', 'class="pill-btn"') : ''}</div>`;
  }
  return `<section class="login"><div class="login-hero"><img class="cat" src="icon.svg" alt="猫猫"><h1>额度，抬眼就看到。</h1><p class="subhead">按账号自动汇总，轻松看清剩余额度。</p></div>${alertBanner()}<div class="login-card">${body}</div><p class="login-foot">猫猫 Mac · 中国大陆版</p></section>`;
}

function render(next: Snapshot) {
  if (drag) { held = next; return; }
  const focus = document.activeElement as HTMLInputElement | null;
  const focusedId = focus?.id;
  const start = focus?.selectionStart, end = focus?.selectionEnd;
  root.querySelectorAll<HTMLInputElement>('input').forEach(el => { fields[el.name] = el.value; });
  const opened = new Set(Array.from(root.querySelectorAll<HTMLDetailsElement>('details[open]')).map(el => el.dataset.key));
  snapshot = next;
  if (sorting && (!snapshot.signedIn || visibleAccounts().length < 2)) sorting = false;
  root.innerHTML = snapshot.signedIn ? dashboard() : login();
  root.setAttribute('aria-busy', String(snapshot.busy));
  root.querySelectorAll<HTMLDetailsElement>('details').forEach(el => { el.open = opened.has(el.dataset.key); });
  if (focusedId) {
    const el = document.getElementById(focusedId) as HTMLInputElement | null;
    if (el && !el.hasAttribute('disabled')) {
      el.focus();
      if (el.tagName === 'INPUT' && start !== null && start !== undefined) el.setSelectionRange(start, end ?? start);
    }
  }
}

async function command(c: Command) {
  uiError = '';
  if (snapshot?.demo && !['hide', 'quit', 'state'].includes(c.kind)) return;
  try {
    const next = await window.cat.command(c);
    if (c.kind === 'send-code' && !next.error) codeSent = true;
    if (next.signedIn || c.kind === 'cancel' || c.kind === 'logout') { fields.code = ''; fields.identifier = ''; codeSent = false; }
    latest = next;
    if (!preview) render(next);
  } catch {
    uiError = '操作未完成，请重新打开猫猫后重试';
    if (snapshot) render(snapshot);
  }
}

root.addEventListener('click', event => {
  const b = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
  if (!b || b.disabled) return;
  const action = b.dataset.action;
  if (action === 'sort' || action === 'sort-done') { sorting = action === 'sort'; render(snapshot); return; }
  if (action === 'demo') { preview = true; render(demoSnapshot()); return; }
  if (action === 'leave-demo') { preview = false; render(latest); return; }
  if (action === 'refresh-account') {
    const id = b.dataset.id;
    if (!id) return;
    if (snapshot.demo) {
      demoRefreshingIds.add(id);
      render(snapshot);
      setTimeout(() => { demoRefreshingIds.delete(id); if (snapshot?.demo) render(snapshot); }, 350);
      return;
    }
    void command({ kind: 'refresh-account', id });
    return;
  }
  if (action === 'connection' || action === 'account') void command({ kind: action, id: b.dataset.id! });
  else if (action === 'send-code') void command({ kind: 'send-code', identifier: (document.getElementById('identifier') as HTMLInputElement).value });
  else void command({ kind: action } as Command);
});

root.addEventListener('submit', event => {
  event.preventDefault();
  const form = event.target as HTMLFormElement, data = new FormData(form);
  const value = (name: string) => String(data.get(name) ?? '').trim();
  if (form.dataset.form === 'sso') void command({ kind: 'sso', org: value('org') });
  if (form.dataset.form === 'code') void command({ kind: 'verify-code', identifier: value('identifier'), code: value('code') });
  if (form.dataset.form === 'sso-verify') void command({ kind: 'sso-verify', code: value('code') });
});

root.addEventListener('input', event => {
  if ((event.target as HTMLInputElement).name === 'identifier') codeSent = false;
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (drag) { finishDrag(false); return; }
    if (sorting) { sorting = false; render(snapshot); return; }
    void command({ kind: 'hide' });
    return;
  }
  const id = (event.target as HTMLElement).dataset?.sortId;
  if (!id || drag || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
  event.preventDefault();
  const ids = visibleAccounts().map(a => a.id), from = ids.indexOf(id), to = from + (event.key === 'ArrowUp' ? -1 : 1);
  if (from >= 0 && to >= 0 && to < ids.length) reorder(moveAccountId(ids, from, to));
});

root.addEventListener('pointerdown', event => {
  const row = (event.target as HTMLElement).closest<HTMLElement>('[data-sort-id]');
  if (!row || drag || event.button !== 0) return;
  const rows = Array.from(root.querySelectorAll<HTMLElement>('[data-sort-id]'));
  if (rows.length < 2) return;
  const from = rows.indexOf(row);
  drag = { row, rows, ids: rows.map(el => el.dataset.sortId!), from, to: from,
    step: rows[1].offsetTop - rows[0].offsetTop, startY: event.clientY, scrollY: window.scrollY };
  row.setPointerCapture(event.pointerId);
  row.classList.add('lifted');
});

root.addEventListener('pointermove', event => {
  if (!drag) return;
  if (event.clientY < 90) window.scrollBy(0, -8);
  else if (event.clientY > window.innerHeight - 40) window.scrollBy(0, 8);
  const { from, step, rows } = drag;
  const offset = Math.max(-from * step, Math.min((rows.length - 1 - from) * step, event.clientY - drag.startY + window.scrollY - drag.scrollY));
  const to = drag.to = from + Math.round(offset / step);
  rows.forEach((el, index) => {
    const shift = index === from ? offset : from < index && index <= to ? -step : to <= index && index < from ? step : 0;
    el.style.transform = shift ? `translateY(${shift}px)` : '';
  });
});

function finishDrag(commit: boolean) {
  if (!drag) return;
  const { ids, from, to } = drag;
  drag = null;
  const next = held; held = null;
  if (next) snapshot = next;
  if (commit && from !== to) reorder(moveAccountId(ids, from, to));
  else render(snapshot);
}
root.addEventListener('pointerup', () => finishDrag(true));
root.addEventListener('pointercancel', () => finishDrag(false));
document.addEventListener('visibilitychange', () => {
  if (!document.hidden || !sorting) return;
  finishDrag(false);
  sorting = false; render(snapshot);
});

window.cat.subscribe(next => { latest = next; if (!preview) render(next); });
void command({ kind: 'state' });
