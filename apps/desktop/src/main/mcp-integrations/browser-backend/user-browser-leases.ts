import type { BrowserExtensionJobResult } from '../../browser-extension/bridge.js';
import {
  BROWSER_EXTENSION_GUARDED_ACTIONS,
  browserExtensionSite,
  normalizeBrowserExtensionHost,
} from '../../browser-extension/policy.js';
import type { BrowserTabLease } from '../../browser-extension/tab-leases.js';
import type { BackendRequest, BackendResult } from './types.js';
import type { UserBrowserPageControl } from './user-browser-backend.js';

export interface UserBrowserLeaseOptions {
  getTabLease?(taskId: string): BrowserTabLease | undefined;
  getTaskPermission?(taskId: string): string | undefined;
}

export interface LeaseTarget {
  targetId: string;
  clientId: string;
  tabId: number;
  url: string;
  title?: string;
}

export interface UserBrowserLeaseHost<T extends LeaseTarget> {
  readonly kind: string;
  readonly disconnectedMessage: string;
  options(): UserBrowserLeaseOptions & { getPageControl(): UserBrowserPageControl | null };
  taskId(req: BackendRequest): string | undefined;
  connectedClients(control: UserBrowserPageControl): ReadonlyArray<{ id: string }>;
  register(clientId: string, tab: { id: number; url: string; title?: string }): T;
  resolveTarget(id: string | undefined): T | null;
  target(targetId: string): T | undefined;
  describe(record: T): Record<string, unknown>;
  failureResult(action: BackendRequest['action'], job: BrowserExtensionJobResult): BackendResult;
}

function actionFailed(
  action: BackendRequest['action'],
  message: string,
  errorCode: BackendResult['errorCode'] = 'BROWSER_RUNTIME_ACTION_FAILED',
): BackendResult {
  return { ok: false, action, errorCode, message };
}

function actionOk(action: BackendRequest['action'], data: unknown): BackendResult {
  return { ok: true, action, status: 200, data };
}

export interface LeaseScope {
  lease: BrowserTabLease;
  ownTargets: Set<string>;
  leasedTargetId?: string;
  site?: string;
  sites: ReadonlySet<string>;
  clientId?: string;
  full(): boolean;
}

function tabless(scope: LeaseScope): boolean {
  return scope.lease.tabId === undefined;
}

function inScope(scope: LeaseScope, site: string | null | undefined): boolean {
  return !!site && (site === scope.site || scope.sites.has(site) || scope.full());
}

function scopeSites(scope: LeaseScope): string[] {
  return [...new Set([...(scope.site ? [scope.site] : []), ...scope.sites])];
}

const FULL_ACCESS_SITES_NOTE =
  '这个对话是完全访问:要去别的网站,用 open 在新标签页打开,任何网站都可以,都在用户自己的 Chrome 里。';
const FULL_ACCESS_STEPS_NOTE = '页面上的步骤直接执行,不再问用户,付款、下单这类步骤也一样,所以只做用户明确要求的;密码、验证码和上传要用户自己完成。';

function tablessNote(scope: LeaseScope): string {
  const extra = [...scope.sites];
  const reach = scope.full()
    ? FULL_ACCESS_SITES_NOTE
    : extra.length
      ? `用户允许这个对话在 ${extra.join('、')} 上操作,用 open 在新标签页打开;其他网站会返回 PAGE_OUT_OF_SCOPE,侧边栏会请用户允许。`
      : '要用网页时用 open 在新标签页打开;用户还没有允许这个对话用任何网站,open 会返回 PAGE_OUT_OF_SCOPE,侧边栏会请用户允许。';
  return `这个对话没有绑定用户正在看的页面,浏览器操作都在用户自己的 Chrome 里进行;列出的是你在这次对话里自己 open 的页面。${reach}不能操作用户的其他标签页。${scope.full() ? FULL_ACCESS_STEPS_NOTE : '提交、发送、购买、删除、修改设置这类有实际后果的操作会被拦下,需要用户自己完成。'}`;
}

function leasedTabsNote(scope: LeaseScope): string {
  if (tabless(scope)) return tablessNote(scope);
  if (scope.full())
    return `第一个是用户正在看的页面:可以在上面阅读、点击、输入、滚动和跳转,但它要留在 ${scope.site ?? '这个网站'} 上;其余是你在这次对话里自己 open 的页面。${FULL_ACCESS_SITES_NOTE}不能操作用户的其他标签页。${FULL_ACCESS_STEPS_NOTE}`;
  const extra = [...scope.sites].filter((s) => s !== scope.site);
  return extra.length
    ? `第一个是用户正在看的页面:可以在上面阅读、点击、输入、滚动和跳转,但它要留在 ${scope.site ?? '这个网站'} 上;其余是你在这次对话里自己 open 的页面。用户还允许这个对话在 ${extra.join('、')} 上操作:要去这些网站,用 open 在新标签页打开。不能操作用户的其他标签页;要去别的网站就把链接发给用户。提交、发送、购买、删除、修改设置这类有实际后果的操作会被拦下,需要用户自己完成。`
    : LEASED_TABS_NOTE;
}

function leasedStatusNote(scope: LeaseScope | undefined): string {
  if (scope && tabless(scope)) return tablessNote(scope);
  if (scope?.full())
    return `这个对话已绑定用户正在看的页面:用 tabs 查看(排在第一个),不传 targetId 时操作默认作用于它,它要留在 ${scope.site ?? '这个网站'} 上。${FULL_ACCESS_SITES_NOTE}${FULL_ACCESS_STEPS_NOTE}`;
  const extra = scope ? [...scope.sites].filter((s) => s !== scope.site) : [];
  return extra.length
    ? `这个对话已绑定用户正在看的页面:用 tabs 查看(排在第一个),不传 targetId 时操作默认作用于它,它要留在 ${scope?.site ?? '这个网站'} 上;用户还允许在 ${extra.join('、')} 上操作,用 open 在新标签页打开。其他网站要把链接发给用户。有实际后果的操作会被拦下,需要用户自己完成。`
    : LEASED_STATUS_NOTE;
}

type Located<T> = { ok: true; record: T } | { ok: false; result: BackendResult };

const PAGE_GUARD_UNSUPPORTED_MESSAGE =
  'PAGE_GUARD_UNSUPPORTED:用户浏览器里的 Cindy Chrome 扩展版本太旧,不能先检查页面操作有没有实际后果,所以这一步没有执行。请告诉用户先更新 Cindy Chrome(在扩展管理页更新或重新加载扩展)再试;在此之前只能读取页面,不要换别的方式操作。';
const LEASE_ENDED_MESSAGE =
  'PAGE_LEASE_ENDED:这个对话和用户当前页面的绑定已经结束,这一步没有执行;不要再操作页面。';
const LEASE_ELSEWHERE_MESSAGE =
  'PAGE_LEASE_UNAVAILABLE:绑定这个页面的浏览器插件已不是 Cindy 当前使用的浏览器扩展,这一步没有执行;请告诉用户在插件详情里选择「使用此浏览器扩展」后再试。';
const LEASED_TAB_GONE_MESSAGE =
  'PAGE_LEASE_TAB_GONE:找不到用户正在看的页面(可能已关闭),这一步没有执行;请让用户回到要操作的页面后重新提问。';
const LEASED_TAB_UNREADABLE_MESSAGE =
  'PAGE_LEASE_TAB_UNREADABLE:用户正在看的页面不是普通网页或当前无法访问,不能在上面操作。';
const LEASE_NO_TAB_MESSAGE =
  'PAGE_LEASE_NO_TAB:这个对话没有绑定用户正在看的页面,这一步没有执行;先用 open 打开要用的网页,再用它返回的 targetId 操作。';
const LEASE_BROWSER_AMBIGUOUS_MESSAGE =
  'PAGE_LEASE_AMBIGUOUS:连着多个浏览器,无法确定用户在用哪一个,这一步没有执行;请让用户只保留一个已连接的浏览器后再试。';
const LEASED_TAB_AMBIGUOUS_MESSAGE =
  'PAGE_LEASE_AMBIGUOUS:多个浏览器连接里都有这个页面编号,无法确定用户正在看的是哪一个,这一步没有执行;请让用户只保留一个已连接的浏览器后再试。';
const LEASED_TAB_NOTE = '用户正在看的页面(the page the user is looking at)';
const LEASED_TABS_NOTE =
  '第一个是用户正在看的页面:可以在上面阅读、点击、输入、滚动和跳转;其余是你在这次对话里自己 open 的页面。只能停留在这个网站上,不能操作用户的其他标签页;要去别的网站就把链接发给用户。提交、发送、购买、删除、修改设置这类有实际后果的操作会被拦下,需要用户自己完成。';
const LEASED_STATUS_NOTE =
  '这个对话已绑定用户正在看的页面:用 tabs 查看(排在第一个),不传 targetId 时操作默认作用于它;只能在这个网站上操作它和你自己 open 的页面,要去别的网站就把链接发给用户。有实际后果的操作会被拦下,需要用户自己完成。';

const LEASE_FORBIDDEN_TAB_ACTIONS: readonly string[] = ['responseBody', 'requests', 'console', 'dialog'];
const LEASE_SITE_ENDED_MESSAGE =
  'PAGE_LEASE_ENDED:这个页面已经不在这个对话可以操作的网站上(用户可能换了页面),这一步没有执行。停止操作页面,告诉用户。';

function leasedTabLeftSite(site: string): string {
  return `PAGE_LEASE_ENDED:用户正在看的页面已关闭,或被用户换到了 ${site} 以外的网站,这一步没有执行。停止操作页面,告诉用户。`;
}

function probesValues(request: unknown): boolean {
  return /\[\s*value/i.test(JSON.stringify(request ?? null));
}

function readsFieldValues(domRead: unknown): boolean {
  if (probesValues(domRead)) return true;
  const fields = (domRead as { extract?: { fields?: unknown } } | null | undefined)?.extract?.fields;
  if (!fields || typeof fields !== 'object') return false;
  return Object.values(fields as Record<string, unknown>).some((field) => {
    if (typeof field !== 'object' || field === null) return false;
    const { type, attr } = field as { type?: unknown; attr?: unknown };
    return type === 'html' || (typeof attr === 'string' && /value/i.test(attr));
  });
}

function carriesAddress(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return true;
  }
  const decoded = (raw: string): string | null => {
    let value = raw;
    for (let round = 0; round < 3; round++) {
      let next: string;
      try {
        next = decodeURIComponent(value);
      } catch {
        return null;
      }
      if (next === value) break;
      value = next;
    }
    return value.replace(/[\s\u0000-\u001f\u007f]/g, '');
  };
  const pointsElsewhere = (raw: string): boolean => {
    const value = decoded(raw);
    if (value === null) return true;
    return (
      /^[\\/]{2}/.test(value) ||
      /^[a-z][a-z0-9+.-]*:[\\/]*[^\\/?#]*\.[a-z]/i.test(value) ||
      /[a-z][a-z0-9+.-]*:[\\/]{2}/i.test(value)
    );
  };
  for (const value of parsed.searchParams.values()) if (pointsElsewhere(value)) return true;
  const fragment = parsed.hash.slice(1);
  if (fragment && (pointsElsewhere(fragment) || [...new URLSearchParams(fragment).values()].some(pointsElsewhere))) return true;
  const path = decoded(parsed.pathname);
  if (path === null) return true;
  return /\\/.test(path) || /[a-z][a-z0-9+.-]*:[\\/]{2}/i.test(path) || /[\\/]{2,}[^\\/]*\./.test(path);
}

function offSite(action: BackendRequest['action'], scope: LeaseScope, url: string, landed = false): BackendResult {
  let host: string;
  try {
    host = new URL(url).host;
  } catch {
    host = url.slice(0, 200);
  }
  const where = scopeSites(scope).join('、') || (tabless(scope) ? '用户允许的网站' : '用户正在看的网站');
  const target = browserExtensionSite(url);
  const failed = actionFailed(
    action,
    landed
      ? `PAGE_OUT_OF_SCOPE:页面跳到了 ${host},已离开 ${where},不能再在上面操作。停止操作这个页面;需要时把链接发给用户,让用户自己打开。`
      : `PAGE_OUT_OF_SCOPE:这个对话只能在 ${where} 上操作,${host} 不在范围内,这一步没有执行。不要换别的方式打开它;把链接发给用户,让用户自己打开。`,
    'BROWSER_RUNTIME_INVALID_REQUEST',
  );
  return target ? { ...failed, data: { error: 'PAGE_OUT_OF_SCOPE', site: target } } : failed;
}

function userTabStays(action: BackendRequest['action'], scope: LeaseScope, url: string): BackendResult {
  return actionFailed(
    action,
    `PAGE_OUT_OF_SCOPE:用户正在看的页面要留在 ${scope.site ?? '这个网站'} 上,这一步没有执行。${browserExtensionSite(url) ?? '这个网站'} 在用户允许的范围内:用 open 在新标签页打开它。`,
    'BROWSER_RUNTIME_INVALID_REQUEST',
  );
}

function leaseForbidden(action: BackendRequest['action'], what: string): BackendResult {
  return actionFailed(
    action,
    `PAGE_LEASE_FORBIDDEN:${what}在这个对话里不允许,这一步没有执行。只用普通页面操作(点击、输入、按键、选择、滚动、跳转),读取页面用 snapshot 或 read;不要换别的方式绕过。`,
    'BROWSER_RUNTIME_INVALID_REQUEST',
  );
}

function pageViewport(value: unknown): { width: number; height: number } | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { width, height } = value as Record<string, unknown>;
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 100_000;
  return valid(width) && valid(height) ? { width: Math.round(width), height: Math.round(height) } : undefined;
}

function pageLabel(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const printable = Array.from(value, (ch) => {
    const code = ch.charCodeAt(0);
    return code < 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029 ? ' ' : ch;
  }).join('');
  return printable.replace(/\s+/g, ' ').trim().slice(0, max);
}

export function confirmationRequired(
  action: BackendRequest['action'],
  job: BrowserExtensionJobResult,
): BackendResult {
  const kind = pageLabel(job.kind, 40);
  const label = pageLabel(job.label, 80);
  const site = pageLabel(job.site, 253);
  const what = [kind, label && `「${label}」`, site && `网站 ${site}`].filter(Boolean).join(',');
  const asked = (job as { askedUser?: unknown }).askedUser === true;
  const confirm = (job as { review?: unknown }).review === true ? pageLabel((job as { confirm?: unknown }).confirm, 300) : '';
  const halted = (job as { halted?: unknown }).halted === true;
  return {
    ok: false,
    action,
    errorCode: 'BROWSER_RUNTIME_ACTION_FAILED',
    message: halted
      ? `CONFIRMATION_REQUIRED:这一步开始了但没有完成${what ? `(${what})` : ''}:按下和松开已经发给页面,点击生效前元素变成了有实际后果的操作,所以没有发出点击。页面可能已经对按下做出反应,结果不确定:先重新读取页面核对,再告诉用户这一步需要用户自己在页面上完成;不要重试,也不要换别的方式(回车、坐标点击、改地址或打开新页面等)绕过。`
      : confirm
      ? `CONFIRMATION_REQUIRED:这一步有实际后果${what ? `(${what})` : ''},要先经过审批,现在没有执行。如果它正是用户要求的,把同一步原样再做一次,并在 request 里加上 "confirm": ${JSON.stringify(confirm)};Cindy 会对照用户的要求审批,必要时问用户。如果不是用户要求的,就不要做,也不要换别的方式(回车、坐标点击、改地址或打开新页面等)绕过。`
      : asked
      ? `CONFIRMATION_REQUIRED:这一步有实际后果${what ? `(${what})` : ''},没有执行。用户正在看的侧边栏已经弹出确认,问他是否允许这一步。现在不要重试,也不要换别的方式(回车、坐标点击、改地址或打开新页面等)绕过;用一句话告诉用户这一步会做什么,然后结束这次回答。用户允许后你会收到消息,届时只把这同一步原样执行一次。`
      : `CONFIRMATION_REQUIRED:这一步有实际后果${what ? `(${what})` : ''},没有执行。请告诉用户这一步需要他自己在页面上完成;不要重试,也不要换别的方式(回车、坐标点击、改地址或打开新页面等)绕过。`,
    data: {
      error: 'CONFIRMATION_REQUIRED',
      execution: halted ? 'unknown' : 'not_executed',
      ...(halted ? { halted: true } : {}),
      ...(asked ? { askedUser: true } : {}),
      ...(confirm ? { review: true, confirm } : {}),
      ...(kind ? { kind } : {}),
      ...(label ? { label } : {}),
      ...(site ? { site } : {}),
    },
  };
}

const LEASE_TAB_ACTION_LABEL: Partial<Record<BackendRequest['action'], string>> = {
  console: '读取控制台',
  requests: '读取网络请求',
  responseBody: '读取网络响应',
  dialog: '处理原生弹窗',
};

function refusal(req: BackendRequest): BackendResult | undefined {
  if (LEASE_FORBIDDEN_TAB_ACTIONS.includes(req.action))
    return leaseForbidden(req.action, `${LEASE_TAB_ACTION_LABEL[req.action] ?? req.action}(${req.action})`);
  if (req.action === 'recipeCommand') return leaseForbidden(req.action, '浏览器调试协议命令(cdp)');
  const request = req.action === 'act' ? req.request : undefined;
  if (!request) return undefined;
  const domRead = (request as { domRead?: unknown }).domRead;
  if (request.kind === 'evaluate' && !domRead) return leaseForbidden(req.action, '运行页面脚本(evaluate)');
  if (request.kind === 'wait' && request.fn) return leaseForbidden(req.action, '用页面脚本等待(wait.fn)');
  if (request.kind === 'evaluate' && readsFieldValues(domRead))
    return leaseForbidden(req.action, '读取网页的 HTML 源码或输入框里的值');
  if (request.kind === 'wait' && probesValues(request)) return leaseForbidden(req.action, '按输入框里的值等待');
  return undefined;
}

export function leaseFailureMessage(error: string): string | undefined {
  if (error === 'PAGE_GUARD_UNSUPPORTED') return PAGE_GUARD_UNSUPPORTED_MESSAGE;
  if (error === 'PAGE_LEASE_ENDED') return LEASE_SITE_ENDED_MESSAGE;
  return undefined;
}

export function guardUnsupported(action: BackendRequest['action']): BackendResult {
  return actionFailed(action, PAGE_GUARD_UNSUPPORTED_MESSAGE, 'BROWSER_RUNTIME_INVALID_REQUEST');
}

export function screenshotViewport(
  action: BackendRequest['action'],
  value: unknown,
): { viewport?: { width: number; height: number } } {
  const viewport = action === 'screenshot' ? pageViewport(value) : undefined;
  return viewport ? { viewport } : {};
}

const OWN_TABS_TASKS_MAX = 64;

export class UserBrowserLeases<T extends LeaseTarget> {
  private readonly scopes = new Map<string, LeaseScope>();
  private readonly ownTabs = new Map<string, { instanceId: string; targets: Set<string> }>();
  private readonly requests = new WeakMap<BackendRequest, LeaseScope>();

  constructor(private readonly host: UserBrowserLeaseHost<T>) {}

  enter(request: BackendRequest): { ok: true; request: BackendRequest } | { ok: false; result: BackendResult } {
    const options = this.host.options();
    if (!options.getTabLease) return { ok: true, request };
    const scope = this.scopeFor(request);
    if (!scope) return { ok: false, result: actionFailed(request.action, LEASE_ENDED_MESSAGE, 'BROWSER_RUNTIME_UNAVAILABLE') };
    const control = options.getPageControl();
    if (control && control.instanceId !== scope.lease.instanceId)
      return { ok: false, result: actionFailed(request.action, LEASE_ELSEWHERE_MESSAGE, 'BROWSER_RUNTIME_UNAVAILABLE') };
    const leased: BackendRequest = { ...request, profile: undefined };
    const refused = refusal(leased);
    if (refused) return { ok: false, result: refused };
    this.requests.set(leased, scope);
    return { ok: true, request: leased };
  }

  of(req: BackendRequest): LeaseScope | undefined {
    return this.requests.get(req);
  }

  clear(): void {
    this.scopes.clear();
    this.ownTabs.clear();
  }

  private ownTargetsOf(taskId: string, instanceId: string): Set<string> {
    const kept = this.ownTabs.get(taskId);
    this.ownTabs.delete(taskId);
    const entry = kept?.instanceId === instanceId ? kept : { instanceId, targets: new Set<string>() };
    this.ownTabs.set(taskId, entry);
    while (this.ownTabs.size > OWN_TABS_TASKS_MAX) this.ownTabs.delete(this.ownTabs.keys().next().value as string);
    return entry.targets;
  }

  payload(kind: string, payload: Record<string, unknown>, taskId: string | undefined): Record<string, unknown> {
    const options = this.host.options();
    if (!options.getTabLease || !BROWSER_EXTENSION_GUARDED_ACTIONS.includes(kind)) return payload;
    const scope = taskId ? this.scopes.get(taskId) : undefined;
    const own = !!scope && typeof payload.tabId === 'number' && payload.tabId !== scope.lease.tabId;
    return {
      ...payload,
      guard: true,
      ...(kind === 'open' && scope?.lease.tabId != null ? { sourceTabId: scope.lease.tabId } : {}),
      access: taskId && options.getTaskPermission?.(taskId) === 'bypassPermissions' ? 'full' : 'review',
      ...(own ? { own: true } : {}),
    };
  }

  actOptions(taskId: string, payload?: Record<string, unknown>): { sites?: () => string[] } {
    const getLease = this.host.options().getTabLease;
    const scope = getLease ? this.scopes.get(taskId) : undefined;
    if (!scope || !getLease) return {};
    const onUserTab = !tabless(scope) && payload?.tabId === scope.lease.tabId;
    if (!onUserTab && scope.full()) return {};
    return {
      sites: (): string[] => {
        const lease = getLease(taskId);
        if (!lease || lease.tabId !== scope.lease.tabId || lease.instanceId !== scope.lease.instanceId) return [];
        const site = browserExtensionSite(lease.url) ?? scope.site;
        return [...new Set([...(site ? [site] : []), ...(lease.sites ?? [])])];
      },
    };
  }

  statusNote(req: BackendRequest): string | undefined {
    return this.requests.has(req) ? leasedStatusNote(this.requests.get(req)) : undefined;
  }

  tabs(req: BackendRequest, control: UserBrowserPageControl): Promise<BackendResult> | undefined {
    const scope = this.requests.get(req);
    return scope ? this.handleLeasedTabs(req, control, scope) : undefined;
  }

  locate(
    action: BackendRequest['action'],
    control: UserBrowserPageControl,
    scope: LeaseScope,
    id: string | undefined,
  ): Promise<Located<T>> {
    return this.scopedRecord(action, control, scope, id);
  }

  async openTarget(
    req: BackendRequest,
    control: UserBrowserPageControl,
    url: string,
  ): Promise<{ ok: true; existing: T | null; clientId: string } | { ok: false; result: BackendResult } | undefined> {
    const scope = this.requests.get(req);
    if (!scope) return undefined;
    if ((scope.site || tabless(scope)) && !inScope(scope, browserExtensionSite(url))) return { ok: false, result: offSite(req.action, scope, url) };
    if (!scope.full() && carriesAddress(url))
      return {
        ok: false,
        result: actionFailed(
          req.action,
          'PAGE_OUT_OF_SCOPE:这个地址里还夹带着另一个网址(常见于跳转页),打开后可能去到别的网站,这一步没有执行。不要换别的方式打开它;把链接发给用户,让用户自己打开。',
          'BROWSER_RUNTIME_INVALID_REQUEST',
        ),
      };
    const target = req.action === 'navigate'
      ? await this.scopedRecord(req.action, control, scope, req.targetId)
      : tabless(scope)
        ? this.leaseClient(req.action, control, scope)
        : await this.currentLeasedTab(req.action, control, scope);
    if (!target.ok) return target;
    if (!inScope(scope, browserExtensionSite(url))) return { ok: false, result: offSite(req.action, scope, url) };
    const record = 'record' in target ? target.record : null;
    if (req.action === 'navigate' && record && record.targetId === scope.leasedTargetId && browserExtensionSite(url) !== scope.site)
      return { ok: false, result: userTabStays(req.action, scope, url) };
    return { ok: true, existing: req.action === 'navigate' ? record : null, clientId: record ? record.clientId : (target as { clientId: string }).clientId };
  }

  opened(req: BackendRequest, existing: T | null, record: T): BackendResult | undefined {
    const scope = this.requests.get(req);
    if (!scope) return undefined;
    if (existing && existing.targetId === scope.leasedTargetId ? browserExtensionSite(record.url) !== scope.site : !inScope(scope, browserExtensionSite(record.url))) {
      scope.ownTargets.delete(record.targetId);
      return offSite(req.action, scope, record.url, true);
    }
    if (!existing) scope.ownTargets.add(record.targetId);
    return undefined;
  }

  userTabGuard(req: BackendRequest, record: T, kind?: string): BackendResult | undefined {
    const scope = this.requests.get(req);
    if (!scope || record.targetId !== scope.leasedTargetId) return undefined;
    if (req.action === 'act' && (kind === 'close' || kind === 'resize'))
      return leaseForbidden(req.action, '关闭用户正在看的页面或改变它的窗口大小');
    if (req.action === 'close') return leaseForbidden(req.action, '关闭用户正在看的页面');
    return undefined;
  }

  confirm(req: BackendRequest, request: { confirm?: unknown }): { confirm?: string } {
    return this.requests.has(req) && typeof request.confirm === 'string' ? { confirm: request.confirm.slice(0, 300) } : {};
  }

  private scopeFor(req: BackendRequest): LeaseScope | undefined {
    const getLease = this.host.options().getTabLease;
    if (!getLease) return undefined;
    for (const taskId of [...this.scopes.keys()]) if (!getLease(taskId)) this.scopes.delete(taskId);
    const taskId = this.host.taskId(req);
    const lease = taskId ? getLease(taskId) : undefined;
    if (!taskId || !lease) return undefined;
    const getPermission = this.host.options().getTaskPermission;
    let scope = this.scopes.get(taskId);
    let before: LeaseScope | undefined;
    if (scope && scope.lease !== lease) {
      if (lease.continues && lease.tabId === scope.lease.tabId && lease.instanceId === scope.lease.instanceId) before = scope;
      this.scopes.delete(taskId);
      scope = undefined;
    }
    if (!scope) {
      const site = browserExtensionSite(lease.url) ?? before?.site;
      scope = {
        lease,
        ownTargets: this.ownTargetsOf(taskId, lease.instanceId),
        sites: new Set((lease.sites ?? []).filter((s) => s !== site)),
        ...(before?.leasedTargetId ? { leasedTargetId: before.leasedTargetId } : {}),
        ...(site ? { site } : {}),
        ...(lease.browser ?? before?.clientId ? { clientId: lease.browser ?? before?.clientId } : {}),
        full: () => getPermission?.(taskId) === 'bypassPermissions',
      };
      this.scopes.set(taskId, scope);
    }
    return scope;
  }

  private async siteTabs(
    action: BackendRequest['action'],
    control: UserBrowserPageControl,
    clientId: string,
    site: string | undefined,
    tabId?: number,
  ): Promise<{ ok: true; tabs: Array<Record<string, unknown>> } | { ok: false; result: BackendResult }> {
    let host: string | undefined;
    try {
      host = site ? normalizeBrowserExtensionHost(site) : undefined;
    } catch {
      host = undefined;
    }
    const listed = await control.bridge.act('tabs', {
      browser: clientId, limit: 100, ...(host ? { host } : {}), ...(tabId != null ? { tabId } : {}),
    });
    if (!listed.ok) return { ok: false, result: this.host.failureResult(action, listed) };
    return { ok: true, tabs: (Array.isArray(listed.tabs) ? listed.tabs : []) as Array<Record<string, unknown>> };
  }

  private leaseClient(
    action: BackendRequest['action'],
    control: UserBrowserPageControl,
    scope: LeaseScope,
  ): { ok: true; clientId: string } | { ok: false; result: BackendResult } {
    const clients = this.host.connectedClients(control).filter((c) => !scope.clientId || c.id === scope.clientId);
    if (!clients.length)
      return { ok: false, result: actionFailed(action, this.host.disconnectedMessage, 'BROWSER_RUNTIME_UNAVAILABLE') };
    if (clients.length > 1)
      return { ok: false, result: actionFailed(action, LEASE_BROWSER_AMBIGUOUS_MESSAGE, 'BROWSER_RUNTIME_UNAVAILABLE') };
    scope.clientId = clients[0].id;
    return { ok: true, clientId: clients[0].id };
  }

  private async currentLeasedTab(
    action: BackendRequest['action'],
    control: UserBrowserPageControl,
    scope: LeaseScope,
  ): Promise<{ ok: true; record: T; tabs: Array<Record<string, unknown>> } | { ok: false; result: BackendResult }> {
    const leasedTab = scope.lease.tabId;
    if (leasedTab === undefined)
      return { ok: false, result: actionFailed(action, LEASE_NO_TAB_MESSAGE, 'BROWSER_RUNTIME_INVALID_REQUEST') };
    const clients = this.host.connectedClients(control).filter((c) => !scope.clientId || c.id === scope.clientId);
    if (!clients.length)
      return { ok: false, result: actionFailed(action, this.host.disconnectedMessage, 'BROWSER_RUNTIME_UNAVAILABLE') };
    const hits: Array<{ clientId: string; tab: Record<string, unknown>; tabs: Array<Record<string, unknown>> }> = [];
    for (const client of clients) {
      const listed = await this.siteTabs(action, control, client.id, scope.site, action === 'tabs' ? undefined : leasedTab);
      if (!listed.ok) return listed;
      const tab = listed.tabs.find((t) => t.id === scope.lease.tabId);
      if (tab) hits.push({ clientId: client.id, tab, tabs: listed.tabs });
    }
    const onSite = hits.filter(({ tab }) => {
      const site = browserExtensionSite(tab.url);
      return site !== null && (!scope.site || site === scope.site);
    });
    if (onSite.length > 1)
      return { ok: false, result: actionFailed(action, LEASED_TAB_AMBIGUOUS_MESSAGE, 'BROWSER_RUNTIME_UNAVAILABLE') };
    const hit = onSite[0];
    if (!hit) {
      const message = hits.some(({ tab }) => tab.redacted || typeof tab.url !== 'string')
        ? LEASED_TAB_UNREADABLE_MESSAGE
        : scope.site ? leasedTabLeftSite(scope.site) : LEASED_TAB_GONE_MESSAGE;
      return { ok: false, result: actionFailed(action, message, 'BROWSER_RUNTIME_UNAVAILABLE') };
    }
    const url = hit.tab.url as string;
    scope.clientId = hit.clientId;
    scope.site ??= browserExtensionSite(url) ?? undefined;
    const record = this.host.register(hit.clientId, {
      id: leasedTab,
      url,
      title: typeof hit.tab.title === 'string' ? hit.tab.title : undefined,
    });
    scope.leasedTargetId = record.targetId;
    return { ok: true, record, tabs: hit.tabs };
  }

  private async currentOwnTab(
    action: BackendRequest['action'],
    control: UserBrowserPageControl,
    scope: LeaseScope,
    record: T,
  ): Promise<Located<T>> {
    const recorded = browserExtensionSite(record.url);
    const listed = await this.siteTabs(action, control, record.clientId, inScope(scope, recorded) && recorded ? recorded : scope.site, record.tabId);
    if (!listed.ok) return listed;
    const tab = listed.tabs.find((t) => t.id === record.tabId);
    if (!tab || (!scope.site && !tabless(scope)) || !inScope(scope, browserExtensionSite(tab.url))) {
      scope.ownTargets.delete(record.targetId);
      return {
        ok: false,
        result: actionFailed(
          action,
          `PAGE_OUT_OF_SCOPE:标签页 ${record.targetId} 已关闭或已离开 ${scopeSites(scope).join('、') || '这个网站'},不能再在上面操作;用 tabs 查看可以操作的页面。`,
          'BROWSER_RUNTIME_INVALID_REQUEST',
        ),
      };
    }
    record.url = tab.url as string;
    if (typeof tab.title === 'string') record.title = tab.title;
    return { ok: true, record };
  }

  private async scopedRecord(
    action: BackendRequest['action'],
    control: UserBrowserPageControl,
    scope: LeaseScope,
    id: string | undefined,
  ): Promise<Located<T>> {
    const named = id ? this.host.resolveTarget(id) : null;
    const outOfScope = (): Located<T> => ({
      ok: false,
      result: actionFailed(
        action,
        named
          ? `PAGE_OUT_OF_SCOPE:标签页 ${id} 不是用户正在看的页面,也不是你在这次对话里 open 的页面,不能在上面操作;用 tabs 查看可以操作的页面。`
          : `未知 targetId ${id};先用 tabs 取得可以操作的页面`,
        'BROWSER_RUNTIME_INVALID_REQUEST',
      ),
    });
    if (tabless(scope)) {
      if (named && scope.ownTargets.has(named.targetId)) return this.currentOwnTab(action, control, scope, named);
      return id ? outOfScope() : { ok: false, result: actionFailed(action, LEASE_NO_TAB_MESSAGE, 'BROWSER_RUNTIME_INVALID_REQUEST') };
    }
    const leasedTabId = !named && id !== undefined && /^\d{1,12}$/.test(id) && Number(id) === scope.lease.tabId;
    if (id && !named && !leasedTabId) return outOfScope();
    if (named && scope.ownTargets.has(named.targetId)) return this.currentOwnTab(action, control, scope, named);
    if (named && named.tabId !== scope.lease.tabId) return outOfScope();
    const leased = await this.currentLeasedTab(action, control, scope);
    if (!leased.ok) return leased;
    return named && named !== leased.record ? outOfScope() : { ok: true, record: leased.record };
  }

  private async handleLeasedTabs(
    req: BackendRequest,
    control: UserBrowserPageControl,
    scope: LeaseScope,
  ): Promise<BackendResult> {
    if (tabless(scope)) return this.handleTablessTabs(req, control, scope);
    const found = await this.currentLeasedTab(req.action, control, scope);
    if (!found.ok) return found.result;
    const own: Array<Record<string, unknown>> = [];
    const tabs = [...found.tabs];
    if (scope.full() && scope.ownTargets.size) {
      const listed = await this.siteTabs(req.action, control, found.record.clientId, undefined);
      if (!listed.ok) return listed.result;
      tabs.push(...listed.tabs.filter((t) => !tabs.some((known) => known.id === t.id)));
    } else for (const site of scope.sites) {
      if (site === scope.site || ![...scope.ownTargets].some((id) => this.host.target(id)?.clientId === found.record.clientId)) continue;
      const listed = await this.siteTabs(req.action, control, found.record.clientId, site);
      if (!listed.ok) return listed.result;
      tabs.push(...listed.tabs);
    }
    for (const targetId of [...scope.ownTargets]) {
      const record = this.host.target(targetId);
      const tab = record?.clientId === found.record.clientId
        ? tabs.find((t) => t.id === record.tabId)
        : undefined;
      if (!record || !tab || !inScope(scope, browserExtensionSite(tab.url))) {
        scope.ownTargets.delete(targetId);
        continue;
      }
      record.url = tab.url as string;
      if (typeof tab.title === 'string') record.title = tab.title;
      own.push({ ...this.host.describe(record), owner: 'cindy' });
    }
    return actionOk(req.action, {
      backend: this.host.kind,
      tabs: [
        { ...this.host.describe(found.record), owner: 'user', current: true, note: LEASED_TAB_NOTE },
        ...own,
      ],
      note: leasedTabsNote(scope),
    });
  }

  private async handleTablessTabs(
    req: BackendRequest,
    control: UserBrowserPageControl,
    scope: LeaseScope,
  ): Promise<BackendResult> {
    const client = this.leaseClient(req.action, control, scope);
    if (!client.ok) return client.result;
    const own: Array<Record<string, unknown>> = [];
    if (scope.ownTargets.size) {
      const listed = await this.siteTabs(req.action, control, client.clientId, undefined);
      if (!listed.ok) return listed.result;
      for (const targetId of [...scope.ownTargets]) {
        const record = this.host.target(targetId);
        const tab = record?.clientId === client.clientId ? listed.tabs.find((t) => t.id === record.tabId) : undefined;
        if (!record || !tab || !inScope(scope, browserExtensionSite(tab.url))) {
          scope.ownTargets.delete(targetId);
          continue;
        }
        record.url = tab.url as string;
        if (typeof tab.title === 'string') record.title = tab.title;
        own.push({ ...this.host.describe(record), owner: 'cindy' });
      }
    }
    return actionOk(req.action, { backend: this.host.kind, tabs: own, note: leasedTabsNote(scope) });
  }
}
