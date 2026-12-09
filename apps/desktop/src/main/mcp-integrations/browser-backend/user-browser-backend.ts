import { randomUUID } from 'node:crypto';
import fsSync from 'node:fs';
import path from 'node:path';
import { RecipeBrowserSessions } from '@cindy/browser-control-runtime';
import { buildDomReadSource } from '@cindy/browser-control-runtime/dom-read';
import type {
  BrowserExtensionBridge,
  BrowserExtensionClientInfo,
  BrowserExtensionJobResult,
} from '../../browser-extension/bridge.js';
import {
  BROWSER_EXTENSION_GUARDED_ACTIONS,
  browserExtensionSite,
  normalizeBrowserExtensionHost,
} from '../../browser-extension/policy.js';
import type { BrowserTabLease } from '../../browser-extension/tab-leases.js';
import { openRecipeInputFileSync, readRecipeInputFileSync, resolveUploadBatchSync, UploadSizeError } from './rsb-webview-upload-policy.js';
import type { BackendRequest, BackendResult, BrowserBackend } from './types.js';

export interface UserBrowserPageControl {
  bridge: BrowserExtensionBridge;
  ghostId: string;
  instanceId: string;
  pluginName: string;
}

export interface UserBrowserBackendOptions {
  getPageControl(): UserBrowserPageControl | null;
  getTabLease?(taskId: string): BrowserTabLease | undefined;
  getTaskPermission?(taskId: string): string | undefined;
  getUnavailableReason?(): 'plugin-missing' | 'plugin-updating' | 'plugin-selection-required';
  resolveUploadRoots?(sessionId: string): Promise<string[]>;
  logger: {
    info(message: string, meta?: unknown): void;
    warn(message: string, meta?: unknown): void;
  };
  now?(): number;
  reconnectWaitMs?: number;
  startBrowser?(): Promise<void>;
  isBrowserRunning?(): Promise<boolean>;
  inspectBrowserState?(): Promise<{ running: boolean; hasWindow?: boolean }>;
  startupWaitMs?: number;
  launchCooldownMs?: number;
}

interface TargetRecord {
  targetId: string;
  alias: string;
  label?: string;
  clientId: string;
  tabId: number;
  url: string;
  title?: string;
}

interface LeaseScope {
  lease: BrowserTabLease;
  ownTargets: Set<string>;
  leasedTargetId?: string;
  site?: string;
  sites: ReadonlySet<string>;
  clientId?: string;
}

function inScope(scope: LeaseScope, site: string | null | undefined): boolean {
  return !!site && (site === scope.site || scope.sites.has(site));
}

function scopeSites(scope: LeaseScope): string[] {
  return [...new Set([...(scope.site ? [scope.site] : []), ...scope.sites])];
}

function leasedTabsNote(scope: LeaseScope): string {
  const extra = [...scope.sites].filter((s) => s !== scope.site);
  return extra.length
    ? `第一个是用户正在看的页面:可以在上面阅读、点击、输入、滚动和跳转,但它要留在 ${scope.site ?? '这个网站'} 上;其余是你在这次对话里自己 open 的页面。用户还允许这个对话在 ${extra.join('、')} 上操作:要去这些网站,用 open 在新标签页打开。不能操作用户的其他标签页;要去别的网站就把链接发给用户。提交、发送、购买、删除、修改设置这类有实际后果的操作会被拦下,需要用户自己完成。`
    : LEASED_TABS_NOTE;
}

function leasedStatusNote(scope: LeaseScope | undefined): string {
  const extra = scope ? [...scope.sites].filter((s) => s !== scope.site) : [];
  return extra.length
    ? `这个对话已绑定用户正在看的页面:用 tabs 查看(排在第一个),不传 targetId 时操作默认作用于它,它要留在 ${scope?.site ?? '这个网站'} 上;用户还允许在 ${extra.join('、')} 上操作,用 open 在新标签页打开。其他网站要把链接发给用户。有实际后果的操作会被拦下,需要用户自己完成。`
    : LEASED_STATUS_NOTE;
}

type Located = { ok: true; record: TargetRecord } | { ok: false; result: BackendResult };

export const USER_BROWSER_UNSUPPORTED_HINT =
  '用户浏览器执行端不支持此操作;需要时请明确告知用户并改用 Cindy 专用浏览器(external),不要自行切换。';

export const USER_BROWSER_CAPABILITIES = Object.freeze({
  evaluate: false,
  screenshot: false,
  network: false,
  upload: false,
  dialog: false,
  console: false,
  pdf: false,
  focus: false,
  close: false,
  trustedInput: false,
  pointer: false,
  rawProtocol: false,
});

export const USER_BROWSER_PARITY_VERSION = '0.4.43';
export const USER_BROWSER_PARITY_CAPABILITIES = Object.freeze({
  evaluate: true,
  screenshot: true,
  network: true,
  upload: true,
  dialog: true,
  console: true,
  pdf: false,
  focus: true,
  close: true,
  trustedInput: false,
  pointer: true,
  rawProtocol: false,
});

export function extensionSupportsParity(version: string | null | undefined): boolean {
  return extensionAtLeast(version, USER_BROWSER_PARITY_VERSION);
}

export const USER_BROWSER_CHUNKED_UPLOAD_VERSION = '0.4.61';
const USER_BROWSER_FRAMES_VERSION = '0.4.61';
export const USER_BROWSER_SENSITIVE_FIELDS_VERSION = '0.4.57';

function extensionAtLeast(version: string | null | undefined, wanted: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? '');
  if (!match) return false;
  const want = wanted.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = Number(match[i + 1]) - want[i];
    if (diff) return diff > 0;
  }
  return true;
}

export function userBrowserCapabilities(
  control: UserBrowserPageControl | null,
): Readonly<Record<keyof typeof USER_BROWSER_CAPABILITIES, boolean>> {
  const clients = control?.bridge.connectedClients() ?? [];
  return clients.length === 0 || clients.some((c) => extensionSupportsParity(c.version))
    ? USER_BROWSER_PARITY_CAPABILITIES
    : USER_BROWSER_CAPABILITIES;
}

function matchProfile<T extends { id: string }>(clients: T[], profile: string): T[] {
  const exact = clients.filter((c) => c.id === profile);
  return exact.length ? exact : clients.filter((c) => c.id.startsWith(profile));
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

function unsupported(action: BackendRequest['action'], what: string): BackendResult {
  return actionFailed(
    action,
    `${what}:${USER_BROWSER_UNSUPPORTED_HINT}`,
    'BROWSER_RUNTIME_INVALID_REQUEST',
  );
}

function outdated(action: BackendRequest['action'], what: string): BackendResult {
  return actionFailed(
    action,
    `${what}需要 Cindy 浏览器扩展 ${USER_BROWSER_PARITY_VERSION} 或更新版本:请告知用户在扩展管理页更新或重新加载 Cindy 扩展;也可以改用 Cindy 专用浏览器(external),不要自行切换。`,
    'BROWSER_RUNTIME_INVALID_REQUEST',
  );
}

const UPLOAD_BATCH_BYTES_MAX = 30_000_000;
const UPLOAD_CHUNK_BYTES = 4_000_000;
const UPLOAD_CHUNKED_BYTES_MAX = 1024 * 1024 * 1024;
function uploadTooLarge(action: BackendRequest['action'], scope: 'file' | 'batch'): BackendResult {
  const manual = '请告知用户在原浏览器的当前页面手动选择文件，选好后 Cindy 可以继续操作。';
  const message = scope === 'file'
    ? `单个文件超过 1 GiB，扩展无法把它安全地放入页面内存。${manual}`
    : `这些文件合计超过 1 GiB。如果每个文件都能单独上传，可以按当前扩展支持的大小分批上传。${manual}`;
  return actionFailed(action, message, 'BROWSER_RUNTIME_INVALID_REQUEST');
}

const UPLOAD_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.json': 'application/json',
  '.html': 'text/html',
  '.zip': 'application/zip',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const TAB_ACTION_LABEL: Partial<Record<BackendRequest['action'], string>> = {
  focus: '切换活动标签页',
  close: '关闭标签页',
  screenshot: '截图',
  console: '读取控制台',
  requests: '读取网络请求',
  responseBody: '读取网络响应',
  dialog: '处理原生弹窗',
  upload: '上传文件',
  pdf: '导出 PDF',
};

const NOT_CONFIGURED_MESSAGE =
  '没有已启用的浏览器扩展插件提供页面控制(安装并启用 Cindy Chrome 插件后再选择「我的浏览器」)。';
const DISCONNECTED_MESSAGE =
  '浏览器扩展尚未连接；start 会尝试启动浏览器并等待连接。自动启动后仍未连接时检查扩展是否启用或需要配对；未连接不代表未安装。';
const BROWSER_RUNNING_DISCONNECTED_MESSAGE =
  '检测到用户浏览器已在运行，但 Cindy 扩展尚未连接（可能是扩展休眠、未启用或需要配对）；已跳过重复启动浏览器。请切换到浏览器唤醒或检查 Cindy 扩展状态后再试，不要反复重试，也不要自行切换浏览器模式或通过 shell 启动 Playwright / Chrome。';
const LAUNCH_COOLDOWN_DISCONNECTED_MESSAGE =
  '刚刚已尝试启动用户浏览器但 Cindy 扩展仍未连接；请检查浏览器中的 Cindy 扩展是否已启用或需要配对，避免反复重试启动。';

const UNPAIRED_MESSAGE =
  '浏览器扩展已连到 Cindy,但还没完成配对或授权:请让用户在 Cindy Chrome 插件页确认这个浏览器,或重新启用插件后再查询 status。';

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
  const where = scopeSites(scope).join('、') || '用户正在看的网站';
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

function confirmationRequired(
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

const DEFAULT_RECONNECT_WAIT_MS = 8_000;
const DEFAULT_LAUNCH_COOLDOWN_MS = 60_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class UserBrowserBackend implements BrowserBackend {
  readonly kind = 'user-browser' as const;
  private readonly targets = new Map<string, TargetRecord>();
  private readonly recipeSessions = new RecipeBrowserSessions();
  private readonly sessionTabs = new Map<string, Map<string, { clientId: string; tabId: number }>>();
  private readonly clientBoots = new Map<string, string>();
  private readonly everReady = new Set<string>();
  private readonly recipePumps = new Map<string, () => Promise<void>>();
  private readonly leaseScopes = new Map<string, LeaseScope>();
  private readonly requestScopes = new WeakMap<BackendRequest, LeaseScope>();
  private nextAlias = 1;
  private disposed = false;
  private lastFailedLaunchAt: number | null = null;
  private preparing: { wantsLaunch: boolean; promise: Promise<string | undefined> } | null = null;

  constructor(private readonly opts: UserBrowserBackendOptions) {}

  async call(request: BackendRequest): Promise<BackendResult> {
    if (this.disposed)
      return actionFailed(
        request.action,
        'user browser backend disposed',
        'BROWSER_RUNTIME_UNAVAILABLE',
      );
    if (this.opts.getTabLease) {
      const scope = this.leaseScope(request);
      if (!scope) return actionFailed(request.action, LEASE_ENDED_MESSAGE, 'BROWSER_RUNTIME_UNAVAILABLE');
      const control = this.opts.getPageControl();
      if (control && control.instanceId !== scope.lease.instanceId)
        return actionFailed(request.action, LEASE_ELSEWHERE_MESSAGE, 'BROWSER_RUNTIME_UNAVAILABLE');
      request = { ...request, profile: undefined };
      this.requestScopes.set(request, scope);
    }
    try {
      let disconnectedMessage: string | undefined;
      if (!['status', 'doctor', 'profiles', 'stop'].includes(request.action) &&
          request.proxyServer === undefined && request.proxyAllowedHostnames === undefined) {
        disconnectedMessage = await this.ensureConnected(request);
      }
      if (this.disposed) return actionFailed(request.action, 'user browser backend disposed', 'BROWSER_RUNTIME_UNAVAILABLE');
      const result = await this.dispatch(request, disconnectedMessage);
      if (!this.disposed) this.noteSessionTab(request, result);
      return result;
    } catch (err) {
      if (request.action === 'upload' && err instanceof UploadSizeError && err.limit === UPLOAD_CHUNKED_BYTES_MAX) {
        return uploadTooLarge(request.action, err.scope);
      }
      this.opts.logger.warn('user-browser backend call threw', {
        action: request.action,
        err: err instanceof Error ? err.message : String(err),
      });
      return actionFailed(request.action, err instanceof Error ? err.message : String(err));
    }
  }

  private async checkBrowserState(): Promise<{ running: boolean; hasWindow?: boolean }> {
    if (this.opts.inspectBrowserState) {
      try {
        const state = await this.opts.inspectBrowserState();
        return { running: Boolean(state?.running), hasWindow: state?.hasWindow };
      } catch {
        return { running: false };
      }
    }
    if (!this.opts.isBrowserRunning) return { running: false };
    try {
      return { running: Boolean(await this.opts.isBrowserRunning()) };
    } catch {
      return { running: false };
    }
  }

  private async ensureConnected(req: BackendRequest): Promise<string | undefined> {
    const control = this.opts.getPageControl();
    if (!control || this.connectedClients(control).length > 0) return undefined;
    if (!req.profile && this.preparing) this.preparing.wantsLaunch = true;
    if (!this.preparing) {
      const state: { wantsLaunch: boolean; promise: Promise<string | undefined> } = {
        wantsLaunch: !req.profile,
        promise: Promise.resolve(undefined),
      };
      const now = this.opts.now ?? Date.now;
      const stillCurrent = () => !this.disposed && this.opts.getPageControl()?.bridge === control.bridge;
      const isRunningWithWindow = (s: { running: boolean; hasWindow?: boolean }) =>
        s.running && s.hasWindow !== false;
      const isRunningWithoutWindow = (s: { running: boolean; hasWindow?: boolean }) =>
        s.running && s.hasWindow === false;
      const prepare = async (): Promise<string | undefined> => {
        let status = await control.bridge.status();
        if (status.ok) {
          for (const c of status.clients) {
            if (c.connected) {
              this.everReady.add(c.id);
              this.lastFailedLaunchAt = null;
            }
          }
        }
        if (!stillCurrent() || !status.ok || status.clients.some(c => c.connected || c.trusted === false)) {
          return undefined;
        }

        const hadConnected = status.hadConnectedClient === true || this.everReady.size > 0;
        let browserState = await this.checkBrowserState();
        if (!isRunningWithoutWindow(browserState) && (hadConnected || browserState.running)) {
          const reconnectWaitMs = this.opts.reconnectWaitMs ?? DEFAULT_RECONNECT_WAIT_MS;
          const reconnectDeadline = now() + reconnectWaitMs;
          while (
            stillCurrent() &&
            this.connectedClients(control).length === 0 &&
            now() < reconnectDeadline
          ) {
            await sleep(500);
            status = await control.bridge.status();
            if (!status.ok || status.clients.some(c => c.connected || c.trusted === false)) {
              if (status.ok) {
                for (const c of status.clients) {
                  if (c.connected) {
                    this.everReady.add(c.id);
                    this.lastFailedLaunchAt = null;
                  }
                }
              }
              return undefined;
            }
          }
          if (!stillCurrent() || this.connectedClients(control).length > 0) return undefined;
          browserState = await this.checkBrowserState();
        }

        if (isRunningWithWindow(browserState)) {
          this.opts.logger.info('user-browser already running while extension disconnected; skipping launch');
          return BROWSER_RUNNING_DISCONNECTED_MESSAGE;
        }
        if (!this.opts.startBrowser) return undefined;

        const cooldownMs = this.opts.launchCooldownMs ?? DEFAULT_LAUNCH_COOLDOWN_MS;
        if (
          state.wantsLaunch &&
          this.lastFailedLaunchAt !== null &&
          cooldownMs > 0 &&
          now() - this.lastFailedLaunchAt < cooldownMs
        ) {
          this.opts.logger.info('user-browser launch skipped during post-timeout cooldown');
          return LAUNCH_COOLDOWN_DISCONNECTED_MESSAGE;
        }

        let launched = false;
        let skippedBecauseRunning = false;
        const launchIfWanted = async () => {
          if (!state.wantsLaunch || launched || skippedBecauseRunning) return;
          const currentState = await this.checkBrowserState();
          if (isRunningWithWindow(currentState)) {
            skippedBecauseRunning = true;
            this.opts.logger.info('user-browser detected running before delayed launch; skipping launch');
            return;
          }
          if (isRunningWithoutWindow(currentState)) {
            this.opts.logger.info('user-browser running with 0 windows; waking browser profile');
          }
          launched = true;
          await this.opts.startBrowser!();
        };
        await launchIfWanted();
        if (skippedBecauseRunning) return BROWSER_RUNNING_DISCONNECTED_MESSAGE;

        const deadline = now() + (this.opts.startupWaitMs ?? 35_000);
        while (stillCurrent() && this.connectedClients(control).length === 0 && now() < deadline) {
          await sleep(500);
          await launchIfWanted();
          if (skippedBecauseRunning) return BROWSER_RUNNING_DISCONNECTED_MESSAGE;
          status = await control.bridge.status();
          if (status.ok && status.clients.some(c => c.trusted === false)) return undefined;
        }
        if (launched && stillCurrent() && this.connectedClients(control).length === 0) {
          const finalStatus = await control.bridge.status();
          if (finalStatus.ok && !finalStatus.clients.some(c => c.connected || c.trusted === false)) {
            this.lastFailedLaunchAt = now();
          }
        }
        return undefined;
      };
      state.promise = prepare().finally(() => { this.preparing = null; });
      this.preparing = state;
    }
    return this.preparing.promise;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.recipeSessions.dispose();
    this.targets.clear();
    this.sessionTabs.clear();
    this.clientBoots.clear();
    this.everReady.clear();
    this.recipePumps.clear();
    this.leaseScopes.clear();
    this.lastFailedLaunchAt = null;
    this.preparing = null;
  }

  private requestTaskId(req: BackendRequest): string | undefined {
    const sessionId = (req as { __mcpSessionId?: unknown }).__mcpSessionId;
    return typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : undefined;
  }

  private leaseScope(req: BackendRequest): LeaseScope | undefined {
    const getLease = this.opts.getTabLease;
    if (!getLease) return undefined;
    for (const taskId of [...this.leaseScopes.keys()]) if (!getLease(taskId)) this.leaseScopes.delete(taskId);
    const taskId = this.requestTaskId(req);
    const lease = taskId ? getLease(taskId) : undefined;
    if (!taskId || !lease) return undefined;
    let scope = this.leaseScopes.get(taskId);
    let before: LeaseScope | undefined;
    if (scope && scope.lease !== lease) {
      if (lease.continues && lease.tabId === scope.lease.tabId && lease.instanceId === scope.lease.instanceId) before = scope;
      this.leaseScopes.delete(taskId);
      scope = undefined;
    }
    if (!scope) {
      const site = browserExtensionSite(lease.url) ?? before?.site;
      scope = {
        lease,
        ownTargets: new Set(before?.ownTargets ?? []),
        sites: new Set((lease.sites ?? []).filter((s) => s !== site)),
        ...(before?.leasedTargetId ? { leasedTargetId: before.leasedTargetId } : {}),
        ...(site ? { site } : {}),
        ...(lease.browser ?? before?.clientId ? { clientId: lease.browser ?? before?.clientId } : {}),
      };
      this.leaseScopes.set(taskId, scope);
    }
    return scope;
  }

  private actWithTask(
    control: UserBrowserPageControl,
    kind: string,
    payload: Record<string, unknown>,
    taskId?: string,
  ): Promise<BrowserExtensionJobResult> {
    const body = this.opts.getTabLease && BROWSER_EXTENSION_GUARDED_ACTIONS.includes(kind)
      ? {
          ...payload,
          guard: true,
          access: taskId && this.opts.getTaskPermission?.(taskId) === 'bypassPermissions' ? 'full' : 'review',
        }
      : payload;
    const getLease = this.opts.getTabLease;
    const scope = taskId && getLease ? this.leaseScopes.get(taskId) : undefined;
    const liveSites = (): string[] => {
      const lease = taskId && getLease ? getLease(taskId) : undefined;
      if (!scope || !lease || lease.tabId !== scope.lease.tabId || lease.instanceId !== scope.lease.instanceId) return [];
      const site = browserExtensionSite(lease.url) ?? scope.site;
      return [...new Set([...(site ? [site] : []), ...(lease.sites ?? [])])];
    };
    return taskId
      ? control.bridge.act(kind, body, { taskId, ...(scope ? { sites: liveSites } : {}) })
      : control.bridge.act(kind, body);
  }

  private async siteTabs(
    action: BackendRequest['action'],
    control: UserBrowserPageControl,
    clientId: string,
    site: string | undefined,
  ): Promise<{ ok: true; tabs: Array<Record<string, unknown>> } | { ok: false; result: BackendResult }> {
    let host: string | undefined;
    try {
      host = site ? normalizeBrowserExtensionHost(site) : undefined;
    } catch {
      host = undefined;
    }
    const listed = await control.bridge.act('tabs', { browser: clientId, limit: 100, ...(host ? { host } : {}) });
    if (!listed.ok) return { ok: false, result: this.failureResult(action, listed) };
    return { ok: true, tabs: (Array.isArray(listed.tabs) ? listed.tabs : []) as Array<Record<string, unknown>> };
  }

  private async currentLeasedTab(
    action: BackendRequest['action'],
    control: UserBrowserPageControl,
    scope: LeaseScope,
  ): Promise<{ ok: true; record: TargetRecord; tabs: Array<Record<string, unknown>> } | { ok: false; result: BackendResult }> {
    const clients = this.connectedClients(control).filter((c) => !scope.clientId || c.id === scope.clientId);
    if (!clients.length)
      return { ok: false, result: actionFailed(action, DISCONNECTED_MESSAGE, 'BROWSER_RUNTIME_UNAVAILABLE') };
    const hits: Array<{ clientId: string; tab: Record<string, unknown>; tabs: Array<Record<string, unknown>> }> = [];
    for (const client of clients) {
      const listed = await this.siteTabs(action, control, client.id, scope.site);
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
    const record = this.register(hit.clientId, {
      id: scope.lease.tabId,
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
    record: TargetRecord,
  ): Promise<Located> {
    const recorded = browserExtensionSite(record.url);
    const listed = await this.siteTabs(action, control, record.clientId, inScope(scope, recorded) && recorded ? recorded : scope.site);
    if (!listed.ok) return listed;
    const tab = listed.tabs.find((t) => t.id === record.tabId);
    if (!tab || !scope.site || !inScope(scope, browserExtensionSite(tab.url))) {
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
  ): Promise<Located> {
    const named = id ? this.resolveTarget(id) : null;
    const outOfScope = (): Located => ({
      ok: false,
      result: actionFailed(
        action,
        named
          ? `PAGE_OUT_OF_SCOPE:标签页 ${id} 不是用户正在看的页面,也不是你在这次对话里 open 的页面,不能在上面操作;用 tabs 查看可以操作的页面。`
          : `未知 targetId ${id};先用 tabs 取得可以操作的页面`,
        'BROWSER_RUNTIME_INVALID_REQUEST',
      ),
    });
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
    const found = await this.currentLeasedTab(req.action, control, scope);
    if (!found.ok) return found.result;
    const own: Array<Record<string, unknown>> = [];
    const tabs = [...found.tabs];
    for (const site of scope.sites) {
      if (site === scope.site || ![...scope.ownTargets].some((id) => this.targets.get(id)?.clientId === found.record.clientId)) continue;
      const listed = await this.siteTabs(req.action, control, found.record.clientId, site);
      if (!listed.ok) return listed.result;
      tabs.push(...listed.tabs);
    }
    for (const targetId of [...scope.ownTargets]) {
      const record = this.targets.get(targetId);
      const tab = record?.clientId === found.record.clientId
        ? tabs.find((t) => t.id === record.tabId)
        : undefined;
      if (!record || !tab || !inScope(scope, browserExtensionSite(tab.url))) {
        scope.ownTargets.delete(targetId);
        continue;
      }
      record.url = tab.url as string;
      if (typeof tab.title === 'string') record.title = tab.title;
      own.push({ ...this.describe(record), owner: 'cindy' });
    }
    return actionOk(req.action, {
      backend: this.kind,
      tabs: [
        { ...this.describe(found.record), owner: 'user', current: true, note: LEASED_TAB_NOTE },
        ...own,
      ],
      note: leasedTabsNote(scope),
    });
  }

  private noteSessionTab(request: BackendRequest, result: BackendResult): void {
    const sessionId = this.requestTaskId(request);
    const targetId = (result.data as { targetId?: unknown } | undefined)?.targetId;
    if (!result.ok || !sessionId || typeof targetId !== 'string') return;
    const record = this.targets.get(targetId);
    if (!record) return;
    let tabs = this.sessionTabs.get(sessionId);
    if (!tabs) this.sessionTabs.set(sessionId, (tabs = new Map()));
    tabs.set(record.targetId, { clientId: record.clientId, tabId: record.tabId });
  }

  async clearSessionMarks(sessionId: string): Promise<void> {
    const tabs = this.sessionTabs.get(sessionId);
    this.sessionTabs.delete(sessionId);
    const control = this.opts.getPageControl();
    if (!tabs || !control) return;
    for (const { clientId, tabId } of tabs.values()) {
      if (!this.parity(control, clientId)) continue;
      await this.actWithTask(control, 'unmark', { browser: clientId, tabId }, sessionId).catch(() => undefined);
    }
  }

  private async dispatch(
    req: BackendRequest,
    disconnectedMessage?: string,
  ): Promise<BackendResult> {
    switch (req.action) {
      case 'status':
        return this.handleStatus(req);
      case 'doctor':
        return this.handleStatus(req, true);
      case 'start':
        return this.handleStart(req, disconnectedMessage);
      case 'stop':
        return actionOk(req.action, {
          ready: true,
          backend: this.kind,
          note: 'Cindy 会按需启动用户浏览器，不会关闭它。',
        });
      case 'profiles':
        return this.handleProfiles(req);
      case 'tabs':
        return this.handleTabs(req, disconnectedMessage);
      case 'open':
      case 'navigate':
        return this.handleOpen(req, disconnectedMessage);
      case 'snapshot':
        return this.handleSnapshot(req);
      case 'act':
        return this.handleAct(req);
      case 'focus':
      case 'close':
      case 'screenshot':
      case 'console':
      case 'requests':
      case 'responseBody':
      case 'dialog':
      case 'pdf':
        return this.handleTabAction(req);
      case 'upload':
        return this.handleUpload(req);
      case 'recipeCommand':
        return this.handleRecipeCommand(req);
      default:
        return actionFailed(
          req.action,
          `action '${String(req.action)}' is not supported by the user browser backend`,
          'BROWSER_RUNTIME_INVALID_REQUEST',
        );
    }
  }

  private unavailable() {
    const reason = this.opts.getUnavailableReason?.() ?? 'plugin-missing';
    return {
      reason,
      message: reason === 'plugin-updating'
        ? '浏览器连接正在更新，完成后会自动恢复。'
        : reason === 'plugin-selection-required'
          ? '请在插件详情中选择「使用此浏览器扩展」。'
          : NOT_CONFIGURED_MESSAGE,
    };
  }

  private control(
    action: BackendRequest['action'],
  ): { ok: true; control: UserBrowserPageControl } | { ok: false; result: BackendResult } {
    const control = this.opts.getPageControl();
    if (!control)
      return {
        ok: false,
        result: actionFailed(action, this.unavailable().message, 'BROWSER_RUNTIME_NOT_CONFIGURED'),
      };
    return { ok: true, control };
  }

  private connectedClients(control: UserBrowserPageControl): BrowserExtensionClientInfo[] {
    const clients = control.bridge.connectedClients();
    this.forgetRestartedBrowsers(clients);
    for (const client of clients) {
      if (client.connected) {
        this.everReady.add(client.id);
        this.lastFailedLaunchAt = null;
      }
    }
    return clients;
  }

  private forgetRestartedBrowsers(clients: readonly BrowserExtensionClientInfo[]): void {
    for (const client of clients) {
      if (!client.boot) continue;
      const known = this.clientBoots.get(client.id);
      this.clientBoots.set(client.id, client.boot);
      if (known === undefined || known === client.boot) continue;
      for (const [targetId, record] of this.targets)
        if (record.clientId === client.id) this.targets.delete(targetId);
      for (const tabs of this.sessionTabs.values())
        for (const [targetId, tab] of tabs) if (tab.clientId === client.id) tabs.delete(targetId);
    }
  }

  private parity(control: UserBrowserPageControl, clientId: string): boolean {
    return extensionSupportsParity(
      this.connectedClients(control).find((c) => c.id === clientId)?.version,
    );
  }

  private async pageJob(
    control: UserBrowserPageControl,
    record: TargetRecord,
    kind: string,
    extra: Record<string, unknown> = {},
    taskId?: string,
  ): Promise<BrowserExtensionJobResult> {
    const job = await this.actWithTask(
      control,
      kind,
      {
        url: record.url,
        browser: record.clientId,
        ...(this.parity(control, record.clientId) ? { tabId: record.tabId } : {}),
        ...extra,
      },
      taskId,
    );
    if (job.ok) {
      if (typeof job.url === 'string') record.url = job.url;
      if (typeof job.title === 'string') record.title = job.title;
    } else if (job.error === 'TAB_CLOSED') {
      this.targets.delete(record.targetId);
    }
    return job;
  }

  private async pageJobWithin(
    budgetMs: number | undefined,
    control: UserBrowserPageControl,
    record: TargetRecord,
    kind: string,
    extra: Record<string, unknown> = {},
    taskId?: string,
  ): Promise<BrowserExtensionJobResult> {
    const job = this.pageJob(control, record, kind, extra, taskId);
    if (budgetMs === undefined) return job;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<BrowserExtensionJobResult>((resolve) => {
      timer = setTimeout(
        () =>
          resolve({
            ok: false,
            error: 'BROWSER_TIMEOUT',
            message: `页面在 ${budgetMs}ms 内没有响应`,
            execution: 'unknown',
          }),
        budgetMs,
      );
    });
    try {
      return await Promise.race([job, expired]);
    } finally {
      clearTimeout(timer);
      job.catch(() => undefined);
    }
  }

  private pickClient(
    action: BackendRequest['action'],
    control: UserBrowserPageControl,
    profile: string | undefined,
    disconnectedMessage: string = DISCONNECTED_MESSAGE,
  ): { ok: true; clientId: string } | { ok: false; result: BackendResult } {
    const clients = this.connectedClients(control);
    if (clients.length === 0)
      return {
        ok: false,
        result: actionFailed(action, disconnectedMessage, 'BROWSER_RUNTIME_UNAVAILABLE'),
      };
    if (profile) {
      const matches = matchProfile(clients, profile);
      if (matches.length > 1)
        return {
          ok: false,
          result: actionFailed(
            action,
            `浏览器连接 ${profile} 匹配多个连接,请写得更完整;用 profiles 查看当前连接`,
            'BROWSER_RUNTIME_INVALID_REQUEST',
          ),
        };
      const found = matches[0];
      if (!found)
        return {
          ok: false,
          result: actionFailed(
            action,
            `未找到浏览器连接 ${profile};用 profiles 查看当前连接`,
            'BROWSER_RUNTIME_INVALID_REQUEST',
          ),
        };
      return { ok: true, clientId: found.id };
    }
    if (clients.length === 1) return { ok: true, clientId: clients[0].id };
    return {
      ok: false,
      result: actionFailed(
        action,
        `有 ${clients.length} 个浏览器连接;请用 profile 指定连接 id(见 profiles),不要猜测账号`,
        'BROWSER_RUNTIME_INVALID_REQUEST',
      ),
    };
  }

  private failureResult(
    action: BackendRequest['action'],
    job: BrowserExtensionJobResult,
  ): BackendResult {
    const error = typeof job.error === 'string' ? job.error : 'BROWSER_EXTENSION_FAILED';
    if (error === 'CONFIRMATION_REQUIRED') return confirmationRequired(action, job);
    const message = typeof job.message === 'string' ? job.message : '浏览器扩展操作失败';
    const execution = job.execution;
    return {
      ok: false,
      action,
      errorCode:
        error === 'EXTENSION_DISCONNECTED' || error === 'BRIDGE_PORTS_BUSY'
          ? 'BROWSER_RUNTIME_UNAVAILABLE'
          : 'BROWSER_RUNTIME_ACTION_FAILED',
      message:
        error === 'DEBUGGER_NOT_ALLOWED' || error === 'DEBUGGER_UNAVAILABLE'
          ? `${error}:这一步需要 Chrome 的调试接口,Cindy 扩展没有这项能力(Chrome 不允许扩展按需申请)。不要重试,也不要让用户去找开启入口;请告知用户这一步可以改用 Cindy 专用浏览器(external),由用户决定,不要自行切换。`
          : error === 'PAGE_GUARD_UNSUPPORTED'
            ? PAGE_GUARD_UNSUPPORTED_MESSAGE
            : error === 'PAGE_LEASE_ENDED'
              ? LEASE_SITE_ENDED_MESSAGE
              : `${error}:${message}`,
      data: {
        error,
        ...(typeof execution === 'string' ? { execution } : {}),
        ...(job.clients ? { clients: job.clients } : {}),
        ...(job.reason ? { reason: job.reason } : {}),
      },
    };
  }

  private targetKey(clientId: string, tabId: number): string {
    const boot = this.clientBoots.get(clientId);
    const suffix = `${boot ? '.' + boot.slice(0, 8) : ''}:${tabId}`;
    for (let n = 8; n < clientId.length; n++) {
      const key = clientId.slice(0, n) + suffix;
      const holder = this.targets.get(key);
      if (!holder || holder.clientId === clientId) return key;
    }
    return clientId + suffix;
  }

  private register(
    clientId: string,
    tab: { id: number; url: string; title?: string },
    label?: string,
  ): TargetRecord {
    const targetId = this.targetKey(clientId, tab.id);
    let record = this.targets.get(targetId);
    if (!record) {
      record = {
        targetId,
        alias: `t${this.nextAlias++}`,
        clientId,
        tabId: tab.id,
        url: tab.url,
        title: tab.title,
      };
      this.targets.set(targetId, record);
    } else {
      record.url = tab.url;
      record.title = tab.title ?? record.title;
    }
    if (label) {
      for (const other of this.targets.values())
        if (other !== record && other.label === label) delete other.label;
      record.label = label;
    }
    return record;
  }

  private resolveTarget(id: string | undefined): TargetRecord | null {
    if (!id) return null;
    const control = this.opts.getPageControl();
    if (control) this.forgetRestartedBrowsers(control.bridge.connectedClients());
    const direct = this.targets.get(id);
    if (direct) return direct;
    for (const record of this.targets.values()) {
      if (record.alias === id || record.label === id) return record;
    }
    const prefixed = [...this.targets.values()].filter((record) => record.targetId.startsWith(id));
    return prefixed.length === 1 ? prefixed[0] : null;
  }

  private describe(record: TargetRecord): Record<string, unknown> {
    return {
      targetId: record.targetId,
      suggestedTargetId: record.label ?? record.alias,
      tabId: record.alias,
      ...(record.label ? { label: record.label } : {}),
      url: record.url,
      ...(record.title !== undefined ? { title: record.title } : {}),
      browser: record.clientId,
    };
  }

  private async locate(
    action: BackendRequest['action'],
    control: UserBrowserPageControl,
    id: string | undefined,
    profile?: string,
    scope?: LeaseScope,
  ): Promise<Located> {
    const scoped = scope ? await this.scopedRecord(action, control, scope, id) : null;
    if (scoped && !scoped.ok) return scoped;
    const record = scoped ? scoped.record : this.resolveTarget(id);
    if (!record) {
      return {
        ok: false,
        result: actionFailed(
          action,
          id
            ? `未知 targetId ${id};先用 tabs 或 open 取得标签页`
            : 'targetId required(用 tabs 列出或 open 打开后再操作)',
          'BROWSER_RUNTIME_INVALID_REQUEST',
        ),
      };
    }
    if (profile) {
      const named = matchProfile(this.connectedClients(control), profile);
      if (named.length !== 1 || named[0].id !== record.clientId)
        return {
          ok: false,
          result: actionFailed(
            action,
            `标签页 ${record.targetId} 属于另一个浏览器连接,和 profile ${profile} 不一致;去掉 profile 或用 tabs 重新选择`,
            'BROWSER_RUNTIME_INVALID_REQUEST',
          ),
        };
    }
    if (this.parity(control, record.clientId)) return { ok: true, record };
    const listed = await control.bridge.act('tabs', { browser: record.clientId, limit: 100 });
    if (listed.ok && Array.isArray(listed.tabs)) {
      const current = (
        listed.tabs as Array<{ id?: unknown; url?: unknown; title?: unknown; redacted?: boolean }>
      ).find((t) => t.id === record.tabId);
      if (!current) {
        this.targets.delete(record.targetId);
        return {
          ok: false,
          result: actionFailed(
            action,
            `标签页 ${record.targetId} 已关闭;用 tabs 重新选择`,
            'BROWSER_RUNTIME_INVALID_REQUEST',
          ),
        };
      }
      if (current.redacted) {
        return {
          ok: false,
          result: actionFailed(
            action,
            `标签页 ${record.targetId} 当前页面无法读取(不是网页或文档不可访问)`,
            'BROWSER_RUNTIME_INVALID_REQUEST',
          ),
        };
      }
      if (typeof current.url === 'string' && current.url !== record.url) {
        const previous = record.url;
        record.url = current.url;
        record.title = typeof current.title === 'string' ? current.title : record.title;
        return {
          ok: false,
          result: {
            ...actionFailed(
              action,
              `PAGE_CHANGED:标签页已从 ${previous} 跳转到 ${current.url};先 snapshot 再继续,不要沿用旧 ref`,
              'BROWSER_RUNTIME_ACTION_FAILED',
            ),
            data: { error: 'PAGE_CHANGED', ...this.describe(record) },
          },
        };
      }
    }
    return { ok: true, record };
  }

  private async handleStatus(req: BackendRequest, doctor = false): Promise<BackendResult> {
    const control = this.opts.getPageControl();
    if (!control) {
      return actionOk(req.action, {
        ready: false,
        backend: this.kind,
        running: false,
        configured: false,
        ...this.unavailable(),
        capabilities: userBrowserCapabilities(null),
      });
    }
    let status = await control.bridge.status();
    const deadline = (this.opts.now ?? Date.now)() + (this.opts.reconnectWaitMs ?? 8000);
    if (status.ok) for (const c of status.clients) if (c.connected) this.everReady.add(c.id);
    while (
      status.ok &&
      (status.hadConnectedClient === true || this.everReady.size > 0) &&
      !status.clients.some((c) => c.connected || c.trusted === false) &&
      (this.opts.now ?? Date.now)() < deadline
    ) {
      await sleep(500);
      status = await control.bridge.status();
    }
    if (!status.ok) {
      return actionOk(req.action, {
        ready: false,
        backend: this.kind,
        running: false,
        configured: true,
        plugin: control.ghostId,
        error: status.error,
        message: status.message,
        capabilities: userBrowserCapabilities(null),
      });
    }
    const clients = status.clients
      .filter((c) => c.connected)
      .map((c) => ({
        id: c.id,
        browser: c.browser,
        version: c.version,
        protocolVersion: c.protocolVersion,
        fullFeatures: extensionSupportsParity(c.version),
      }));
    const outdatedClients = clients.filter((c) => !c.fullFeatures);
    const unpaired = clients.length === 0 && status.clients.some((c) => !c.trusted);
    return actionOk(req.action, {
      ready: clients.length > 0,
      running: clients.length > 0,
      backend: this.kind,
      configured: true,
      plugin: control.ghostId,
      pluginName: control.pluginName,
      connected: clients.length > 0,
      clients,
      ...(clients.length === 0 ? { message: unpaired ? UNPAIRED_MESSAGE : DISCONNECTED_MESSAGE } : {}),
      ...(unpaired ? { reason: 'pairing-required' } : {}),
      ...(outdatedClients.length
        ? {
            updateNote: `有 ${outdatedClients.length} 个连接的 Cindy 扩展低于 ${USER_BROWSER_PARITY_VERSION},只支持基础读取与交互;更新扩展后可用截图、上传、页面脚本等完整能力。`,
          }
        : {}),
      capabilities: userBrowserCapabilities(control),
      note: this.requestScopes.has(req)
        ? leasedStatusNote(this.requestScopes.get(req))
        : '用户自己的浏览器:用 open 在 Cindy 的后台窗口里开自己的页面,和用户共用登录态,不抢焦点;不要在用户自己的标签页上操作,也不要关闭、重排或切换它们。',
      ...(doctor
        ? {
            port: status.port,
            extensionIds: status.extension_ids,
            pending: status.pending,
            targets: this.targets.size,
          }
        : {}),
    });
  }

  private async handleStart(
    req: BackendRequest,
    disconnectedMessage: string = DISCONNECTED_MESSAGE,
  ): Promise<BackendResult> {
    if (req.proxyServer !== undefined || req.proxyAllowedHostnames !== undefined) {
      return actionFailed(
        req.action,
        '用户浏览器执行端不支持指定代理;需要代理时改用 Cindy 专用浏览器',
        'BROWSER_RUNTIME_INVALID_REQUEST',
      );
    }
    const gate = this.control(req.action);
    if (!gate.ok) return gate.result;
    const clients = this.connectedClients(gate.control);
    if (clients.length === 0)
      return actionFailed(req.action, disconnectedMessage, 'BROWSER_RUNTIME_UNAVAILABLE');
    return actionOk(req.action, { ready: true, backend: this.kind, connected: true });
  }

  private handleProfiles(req: BackendRequest): BackendResult {
    const gate = this.control(req.action);
    if (!gate.ok) return gate.result;
    const profiles = this.connectedClients(gate.control).map((c) => ({
      id: c.id,
      name: c.id,
      browser: c.browser,
      version: c.version,
      connected: c.connected,
    }));
    return actionOk(req.action, {
      backend: this.kind,
      profiles,
      note: 'profile 是浏览器连接 id;同一浏览器的多个用户配置各是一条连接。它不携带按站点的登录信号。',
    });
  }

  private async handleTabs(
    req: BackendRequest,
    disconnectedMessage: string = DISCONNECTED_MESSAGE,
  ): Promise<BackendResult> {
    const gate = this.control(req.action);
    if (!gate.ok) return gate.result;
    const scope = this.requestScopes.get(req);
    if (scope) return this.handleLeasedTabs(req, gate.control, scope);
    const connected = this.connectedClients(gate.control);
    const clients = req.profile ? matchProfile(connected, req.profile) : connected;
    if (req.profile && clients.length > 1)
      return actionFailed(
        req.action,
        `浏览器连接 ${req.profile} 匹配多个连接,请写得更完整;用 profiles 查看当前连接`,
        'BROWSER_RUNTIME_INVALID_REQUEST',
      );
    if (clients.length === 0 && req.profile && connected.length > 0)
      return actionFailed(
        req.action,
        `未找到浏览器连接 ${req.profile};用 profiles 查看当前连接`,
        'BROWSER_RUNTIME_INVALID_REQUEST',
      );
    if (clients.length === 0)
      return actionFailed(req.action, disconnectedMessage, 'BROWSER_RUNTIME_UNAVAILABLE');
    const tabs: Array<Record<string, unknown>> = [];
    const seen = new Set<string>();
    const complete = new Set<string>();
    for (const client of clients) {
      const supportsParity = this.parity(gate.control, client.id);
      const listed = await gate.control.bridge.act('tabs', {
        browser: client.id,
        limit: Math.min(100, Math.max(1, req.limit ?? 50)),
      });
      if (!listed.ok) {
        const failure = this.failureResult(req.action, listed);
        if (listed.error !== 'EXTENSION_TIMEOUT' && listed.error !== 'BROWSER_TIMEOUT') return failure;
        const recovery = supportsParity
          ? '已知网页地址时，无需先调用 tabs。直接用 read（传 url）读取，或用 open（传 url）打开，再用返回的 targetId 操作。若有多个浏览器连接，先用 profiles 查看连接 id，再传 profile。'
          : '请在浏览器的扩展管理页更新 Cindy 扩展，再重试 tabs。';
        return { ...failure, message: `${failure.message} ${recovery}` };
      }
      if (listed.truncated !== true) complete.add(client.id);
      for (const tab of (Array.isArray(listed.tabs) ? listed.tabs : []) as Array<
        Record<string, unknown>
      >) {
        if (typeof tab.id !== 'number') continue;
        if (tab.redacted || typeof tab.url !== 'string') {
          seen.add(this.targetKey(client.id, tab.id));
          tabs.push({
            targetId: this.targetKey(client.id, tab.id),
            redacted: true,
            browser: client.id,
            ...(tab.status ? { status: tab.status } : {}),
            ...(tab.error ? { error: tab.error } : {}),
          });
          continue;
        }
        const record = this.register(client.id, {
          id: tab.id,
          url: tab.url,
          title: typeof tab.title === 'string' ? tab.title : undefined,
        });
        seen.add(record.targetId);
        tabs.push({
          ...this.describe(record),
          ...(supportsParity ? { owner: tab.cindyWindow === true ? 'cindy' : 'user' } : {}),
          active: tab.active === true,
          ...(tab.status ? { status: tab.status } : {}),
        });
      }
    }
    for (const [targetId, record] of this.targets) {
      if (complete.has(record.clientId) && !seen.has(targetId)) this.targets.delete(targetId);
    }
    return actionOk(req.action, {
      backend: this.kind,
      tabs,
      note: '这些是用户浏览器里当前打开的标签页。owner:"user" 是用户自己的页签:不要在上面点击、输入或跳转,也不要关闭或重排;要用同一网站就 open 一个新页面(和用户共用登录态),需要它的账号或位置时把它的 url 传给 open。只有用户明确让你看这一页时才读取它。owner:"cindy" 是 Cindy 窗口里的页面,可以直接复用。',
    });
  }

  private async handleOpen(
    req: BackendRequest,
    disconnectedMessage?: string,
  ): Promise<BackendResult> {
    const gate = this.control(req.action);
    if (!gate.ok) return gate.result;
    const url =
      typeof req.url === 'string'
        ? req.url
        : typeof req.targetUrl === 'string'
          ? req.targetUrl
          : undefined;
    if (!url) return actionFailed(req.action, 'url required', 'BROWSER_RUNTIME_INVALID_REQUEST');
    const scope = this.requestScopes.get(req);
    let existing = req.action === 'navigate' && !scope ? this.resolveTarget(req.targetId) : null;
    let leasedClient: string | undefined;
    if (scope) {
      if (scope.site && !inScope(scope, browserExtensionSite(url))) return offSite(req.action, scope, url);
      if (carriesAddress(url))
        return actionFailed(
          req.action,
          'PAGE_OUT_OF_SCOPE:这个地址里还夹带着另一个网址(常见于跳转页),打开后可能去到别的网站,这一步没有执行。不要换别的方式打开它;把链接发给用户,让用户自己打开。',
          'BROWSER_RUNTIME_INVALID_REQUEST',
        );
      const target = req.action === 'navigate'
        ? await this.scopedRecord(req.action, gate.control, scope, req.targetId)
        : await this.currentLeasedTab(req.action, gate.control, scope);
      if (!target.ok) return target.result;
      if (!inScope(scope, browserExtensionSite(url))) return offSite(req.action, scope, url);
      if (req.action === 'navigate' && target.record.targetId === scope.leasedTargetId && browserExtensionSite(url) !== scope.site)
        return userTabStays(req.action, scope, url);
      if (req.action === 'navigate') existing = target.record;
      leasedClient = target.record.clientId;
    }
    if (req.action === 'navigate' && req.targetId && !existing)
      return actionFailed(
        req.action,
        `标签页 ${req.targetId} 已不存在或已失效;用 tabs 重新选择 targetId`,
        'BROWSER_RUNTIME_INVALID_REQUEST',
      );
    const picked = this.pickClient(
      req.action,
      gate.control,
      req.profile ?? existing?.clientId ?? leasedClient,
      disconnectedMessage,
    );
    if (!picked.ok) return picked.result;
    if (scope && !this.parity(gate.control, picked.clientId))
      return actionFailed(req.action, PAGE_GUARD_UNSUPPORTED_MESSAGE, 'BROWSER_RUNTIME_INVALID_REQUEST');
    if (existing && existing.clientId !== picked.clientId)
      return actionFailed(
        req.action,
        `标签页 ${req.targetId} 属于另一个浏览器连接,和 profile ${req.profile} 不一致;去掉 profile 或用 tabs 重新选择`,
        'BROWSER_RUNTIME_INVALID_REQUEST',
      );
    const label = typeof req.label === 'string' ? req.label : undefined;
    const taskId = this.requestTaskId(req);
    if (this.parity(gate.control, picked.clientId)) {
      const job =
        existing && existing.clientId === picked.clientId
          ? await this.pageJob(gate.control, existing, 'navigate', { url }, taskId)
          : await this.actWithTask(gate.control, 'open', { url, browser: picked.clientId }, taskId);
      if (!job.ok) return this.failureResult(req.action, job);
      if (typeof job.tabId !== 'number')
        return actionFailed(req.action, '扩展没有返回标签页;用 tabs 重新选择 targetId');
      const record = this.register(
        picked.clientId,
        {
          id: job.tabId,
          url: typeof job.url === 'string' ? job.url : url,
          title: typeof job.title === 'string' ? job.title : undefined,
        },
        label,
      );
      if (scope && (existing?.targetId === scope.leasedTargetId ? browserExtensionSite(record.url) !== scope.site : !inScope(scope, browserExtensionSite(record.url)))) {
        scope.ownTargets.delete(record.targetId);
        return offSite(req.action, scope, record.url, true);
      }
      if (scope && !existing) scope.ownTargets.add(record.targetId);
      return actionOk(req.action, { backend: this.kind, ...this.describe(record) });
    }
    const navigated = await this.actWithTask(
      gate.control,
      'navigate',
      { url, browser: picked.clientId },
      taskId,
    );
    if (!navigated.ok) return this.failureResult(req.action, navigated);
    const actualUrl = typeof navigated.url === 'string' ? navigated.url : url;
    const listed = await gate.control.bridge.act('tabs', { browser: picked.clientId, limit: 100 });
    const tab =
      listed.ok && Array.isArray(listed.tabs)
        ? (
            listed.tabs as Array<{
              id?: unknown;
              url?: unknown;
              title?: unknown;
              redacted?: boolean;
            }>
          ).find(
            (t) =>
              !t.redacted && typeof t.id === 'number' && (t.url === actualUrl || t.url === url),
          )
        : undefined;
    if (!tab || typeof tab.id !== 'number' || typeof tab.url !== 'string') {
      return {
        ...actionOk(req.action, {
          backend: this.kind,
          url: actualUrl,
          note: '页面已打开,但未能在标签页列表里定位到它;用 tabs 重新选择 targetId。',
        }),
      };
    }
    const record = this.register(
      picked.clientId,
      { id: tab.id, url: tab.url, title: typeof tab.title === 'string' ? tab.title : undefined },
      label,
    );
    return actionOk(req.action, {
      backend: this.kind,
      ...this.describe(record),
      ...(existing && existing.targetId !== record.targetId
        ? {
            replacedTargetId: existing.targetId,
            note: '扩展按 URL 寻址:导航落在一个(新的或复用的)标签页上,后续请用返回的 targetId。',
          }
        : {}),
    });
  }

  private async handleSnapshot(req: BackendRequest): Promise<BackendResult> {
    const gate = this.control(req.action);
    if (!gate.ok) return gate.result;
    const located = await this.locate(req.action, gate.control, req.targetId, req.profile, this.requestScopes.get(req));
    if (!located.ok) return located.result;
    const framesIncluded = extensionAtLeast(
      this.connectedClients(gate.control).find((c) => c.id === located.record.clientId)?.version,
      USER_BROWSER_FRAMES_VERSION,
    );
    if (req.frame && !framesIncluded) return unsupported(req.action, '按 frame 快照');
    const maxChars = Math.min(30000, Math.max(256, req.maxChars ?? 6000));
    const job = await this.pageJob(
      gate.control,
      located.record,
      'snapshot',
      {
        maxChars,
        ...(framesIncluded && typeof req.limit === 'number' ? { limit: Math.min(req.limit, 500) } : {}),
        ...(typeof req.selector === 'string' ? { selector: req.selector } : {}),
      },
      this.requestTaskId(req),
    );
    if (!job.ok) return this.failureResult(req.action, job);
    const record = located.record;
    const elementLines: string[] = [];
    for (const line of String(job.elements ?? '').split('\n')) {
      const match = /^\[([a-f0-9]{32})\] (\S+) ?(.*)$/.exec(line);
      if (!match) continue;
      const [, ref, role, name] = match;
      elementLines.push(`- ${role}${name ? ` "${name}"` : ''} [ref=${ref}]`);
    }
    const head = record.title ? `# ${record.title}` : '';
    let elementsBlock = elementLines.length ? ['', '## interactive', ...elementLines].join('\n') : '';
    let cut = job.truncated === true;
    if (elementsBlock.length > maxChars) {
      elementsBlock = elementsBlock.slice(0, elementsBlock.lastIndexOf('\n', maxChars));
      cut = true;
    }
    let text = req.interactive === true ? '' : typeof job.text === 'string' ? job.text : '';
    const textBudget = Math.max(0, maxChars - head.length - elementsBlock.length - 2);
    if (text.length > textBudget) {
      text = text.slice(0, textBudget);
      cut = true;
    }
    const snapshot = [head, text, elementsBlock].filter(Boolean).join('\n');
    const lines = snapshot.split('\n');
    const refCount = (elementsBlock.match(/\[ref=/g) ?? []).length;
    return actionOk(req.action, {
      format: 'ai',
      backend: this.kind,
      targetId: record.targetId,
      url: record.url,
      ...(record.title ? { title: record.title } : {}),
      snapshot,
      stats: { lines: lines.length, chars: snapshot.length, refs: refCount, interactive: refCount },
      truncated: cut,
      ...(cut
        ? { note: '快照被截断,后面还有内容:加大 maxChars / limit,或用 selector 限定区域(例如 [role=main])后再读。没读到不代表页面上没有。' }
        : {}),
      ...(req.frame ? { frameNote: '这里的快照已包含所有 iframe 的内容,不需要 frame 参数;ref 可直接用于操作。' } : {}),
      untrusted_content: true,
    });
  }

  private async handleAct(req: BackendRequest): Promise<BackendResult> {
    const request = req.request;
    if (!request)
      return actionFailed(req.action, 'act requires request', 'BROWSER_RUNTIME_INVALID_REQUEST');
    const gate = this.control(req.action);
    if (!gate.ok) return gate.result;
    const targetId = request.targetId ?? req.targetId;
    const scope = this.requestScopes.get(req);
    if (scope && request.kind === 'evaluate' && !(request as { domRead?: unknown }).domRead)
      return leaseForbidden(req.action, '运行页面脚本(evaluate)');
    if (scope && request.kind === 'wait' && request.fn)
      return leaseForbidden(req.action, '用页面脚本等待(wait.fn)');
    if (scope && request.kind === 'evaluate' && readsFieldValues((request as { domRead?: unknown }).domRead))
      return leaseForbidden(req.action, '读取网页的 HTML 源码或输入框里的值');
    if (scope && request.kind === 'wait' && probesValues(request))
      return leaseForbidden(req.action, '按输入框里的值等待');
    if (
      request.kind === 'wait' &&
      typeof request.timeMs === 'number' &&
      !request.selector &&
      !request.loadState &&
      !request.url &&
      !request.text &&
      !request.textGone &&
      !request.fn
    ) {
      await sleep(Math.min(30000, Math.max(0, request.timeMs)));
      return actionOk(req.action, {
        backend: this.kind,
        kind: 'wait',
        waitedMs: Math.min(30000, Math.max(0, request.timeMs)),
      });
    }
    const located = await this.locate(req.action, gate.control, targetId, req.profile, scope);
    if (!located.ok) return located.result;
    const record = located.record;
    if (record.targetId === scope?.leasedTargetId && (request.kind === 'close' || request.kind === 'resize'))
      return leaseForbidden(req.action, '关闭用户正在看的页面或改变它的窗口大小');
    const control = gate.control;
    const parity = this.parity(control, record.clientId);
    const taskId = this.requestTaskId(req);
    const done = (job: BrowserExtensionJobResult, extra: Record<string, unknown> = {}) =>
      job.ok
        ? actionOk(req.action, {
            backend: this.kind,
            targetId: record.targetId,
            kind: request.kind,
            execution: job.execution ?? 'executed',
            url: record.url,
            ...(job.note ? { note: job.note } : {}),
            ...extra,
          })
        : this.failureResult(req.action, job);
    const confirmExtra = scope && typeof request.confirm === 'string' ? { confirm: request.confirm.slice(0, 300) } : {};
    const pointerExtra = {
      ...confirmExtra,
      ...(request.button ? { button: request.button } : {}),
      ...(request.doubleClick ? { doubleClick: true } : {}),
      ...(request.modifiers?.length ? { modifiers: request.modifiers } : {}),
    };
    switch (request.kind) {
      case 'click':
      case 'hover':
      case 'press':
      case 'select':
      case 'type':
      case 'fill': {
        if (request.query) return unsupported(req.action, '语义元素查询(query)');
        if (
          request.kind === 'click' &&
          (request.doubleClick ||
            (request.button && request.button !== 'left') ||
            request.modifiers?.length ||
            request.x !== undefined)
        ) {
          if (!parity) return outdated(req.action, '双击、右键、修饰键或坐标点击');
          const job = await this.pageJob(
            control,
            record,
            'clickCoords',
            {
              ...(request.ref ? { ref: request.ref } : {}),
              ...(request.selector ? { selector: request.selector } : {}),
              ...(request.x !== undefined ? { x: request.x, y: request.y } : {}),
              ...pointerExtra,
            },
            taskId,
          );
          return done(job);
        }
        if (
          (request.kind === 'type' || request.kind === 'fill') &&
          typeof request.text !== 'string'
        ) {
          return actionFailed(
            req.action,
            'type/fill requires text',
            'BROWSER_RUNTIME_INVALID_REQUEST',
          );
        }
        const kind = request.kind === 'fill' ? 'type' : request.kind;
        const job = await this.pageJob(
          control,
          record,
          kind,
          {
            ...(request.ref ? { ref: request.ref } : {}),
            ...(request.selector ? { selector: request.selector } : {}),
            ...(typeof request.text === 'string' ? { text: request.text } : {}),
            ...(request.submit ? { submit: true } : {}),
            ...(request.key ? { key: request.key } : {}),
            ...(request.values ? { values: request.values } : {}),
            ...confirmExtra,
          },
          taskId,
        );
        return done(job);
      }
      case 'wait':
        return parity
          ? this.handleWaitInPage(req, record, control)
          : this.handleWait(req, record, control);
      case 'evaluate': {
        const domRead = (req.request as { domRead?: unknown }).domRead;
        if (domRead || !parity) return this.handleDomRead(req, record, control);
        if (typeof request.fn !== 'string' || !request.fn.trim())
          return actionFailed(req.action, 'evaluate.fn required', 'BROWSER_RUNTIME_INVALID_REQUEST');
        const job = await this.pageJob(control, record, 'evaluate', { fn: request.fn }, taskId);
        const as = (request as { as?: unknown }).as;
        return done(job, {
          ...(typeof as === 'string' ? { as } : {}),
          result: job.result,
          untrusted_content: true,
        });
      }
      case 'clickCoords': {
        if (!parity) return outdated(req.action, '坐标点击');
        const job = await this.pageJob(
          control,
          record,
          'clickCoords',
          {
            ...(request.ref ? { ref: request.ref } : {}),
            ...(request.selector ? { selector: request.selector } : {}),
            ...(request.x !== undefined ? { x: request.x, y: request.y } : {}),
            ...pointerExtra,
          },
          taskId,
        );
        return done(job);
      }
      case 'drag': {
        if (!parity) return outdated(req.action, '拖拽');
        if (!request.startRef || !request.endRef)
          return actionFailed(req.action, 'drag requires startRef and endRef', 'BROWSER_RUNTIME_INVALID_REQUEST');
        const job = await this.pageJob(
          control,
          record,
          'drag',
          {
            startRef: request.startRef,
            endRef: request.endRef,
          },
          taskId,
        );
        return done(job);
      }
      case 'resize': {
        if (!parity) return outdated(req.action, '调整窗口大小');
        const job = await this.pageJob(
          control,
          record,
          'resize',
          {
            width: request.width,
            height: request.height,
          },
          taskId,
        );
        return done(job, { width: job.width, height: job.height });
      }
      case 'close': {
        if (!parity) return outdated(req.action, '关闭标签页');
        const job = await this.pageJob(control, record, 'close', {}, taskId);
        if (job.ok) this.targets.delete(record.targetId);
        return done(job);
      }
      case 'saveResource':
        return unsupported(req.action, `act:${request.kind}`);
      default:
        return actionFailed(
          req.action,
          `unsupported act kind ${String(request.kind)}`,
          'BROWSER_RUNTIME_INVALID_REQUEST',
        );
    }
  }

  private async handleWaitInPage(
    req: BackendRequest,
    record: TargetRecord,
    control: UserBrowserPageControl,
  ): Promise<BackendResult> {
    const request = req.request!;
    const timeoutMs = Math.min(120000, Math.max(100, request.timeoutMs ?? 30000));
    const now = this.opts.now ?? Date.now;
    const started = now();
    const result = (extra: Record<string, unknown> = {}) =>
      actionOk(req.action, {
        backend: this.kind,
        targetId: record.targetId,
        kind: 'wait',
        url: record.url,
        waitedMs: now() - started,
        ...extra,
      });
    const conditions = {
      ...(request.selector ? { selector: request.selector } : {}),
      ...(typeof request.text === 'string' ? { text: request.text } : {}),
      ...(request.textGone ? { textGone: request.textGone } : {}),
      ...(request.url ? { urlIncludes: request.url } : {}),
      ...(request.loadState ? { loadState: request.loadState } : {}),
    };
    const hasConditions = Object.keys(conditions).length > 0;
    if (!hasConditions && typeof request.timeMs !== 'number' && !request.fn)
      return actionFailed(
        req.action,
        'wait requires selector、text、textGone、url、loadState、fn 或 timeMs',
        'BROWSER_RUNTIME_INVALID_REQUEST',
      );
    const taskId = this.requestTaskId(req);
    if (hasConditions || typeof request.timeMs === 'number') {
      const job = await this.pageJob(
        control,
        record,
        'wait',
        {
          ...conditions,
          ...(typeof request.timeMs === 'number'
            ? { timeMs: Math.min(120000, Math.max(0, request.timeMs)) }
            : {}),
          timeoutMs,
        },
        taskId,
      );
      if (!job.ok) return this.failureResult(req.action, job);
    }
    if (!request.fn) return result();
    const deadline = now() + timeoutMs;
    for (;;) {
      const job = await this.pageJob(control, record, 'evaluate', { fn: request.fn }, taskId);
      if (!job.ok) return this.failureResult(req.action, job);
      if (job.result) return result({ result: job.result });
      if (now() >= deadline)
        return actionFailed(req.action, `等待 ${timeoutMs}ms 后 wait.fn 仍未返回真值`);
      await sleep(250);
    }
  }

  private async handleTabAction(req: BackendRequest): Promise<BackendResult> {
    const gate = this.control(req.action);
    if (!gate.ok) return gate.result;
    const scope = this.requestScopes.get(req);
    if (scope && LEASE_FORBIDDEN_TAB_ACTIONS.includes(req.action))
      return leaseForbidden(req.action, `${TAB_ACTION_LABEL[req.action] ?? req.action}(${req.action})`);
    const located = await this.locate(req.action, gate.control, req.targetId, req.profile, scope);
    if (!located.ok) return located.result;
    const record = located.record;
    if (record.targetId === scope?.leasedTargetId && req.action === 'close')
      return leaseForbidden(req.action, '关闭用户正在看的页面');
    if (!this.parity(gate.control, record.clientId))
      return outdated(req.action, TAB_ACTION_LABEL[req.action] ?? req.action);
    let extra: Record<string, unknown> = {};
    switch (req.action) {
      case 'screenshot':
        extra = {
          type: req.type === 'jpeg' ? 'jpeg' : 'png',
          ...(req.fullPage ? { fullPage: true } : {}),
          ...(req.ref ? { ref: req.ref } : {}),
        };
        break;
      case 'requests':
        extra = {
          ...(typeof req.filter === 'string' ? { filter: req.filter } : {}),
          ...(req.clear ? { clear: true } : {}),
        };
        break;
      case 'responseBody':
        if (typeof req.url !== 'string' || !req.url.trim())
          return actionFailed(req.action, 'responseBody.url required', 'BROWSER_RUNTIME_INVALID_REQUEST');
        extra = {
          requestUrl: req.url,
          ...(req.maxChars ? { maxChars: Math.min(30000, Math.max(256, req.maxChars)) } : {}),
        };
        break;
      case 'dialog':
        extra = {
          ...(typeof req.accept === 'boolean' ? { accept: req.accept } : {}),
          ...(typeof req.promptText === 'string' ? { promptText: req.promptText } : {}),
        };
        break;
    }
    const job = await this.pageJob(gate.control, record, req.action, extra, this.requestTaskId(req));
    if (!job.ok) return this.failureResult(req.action, job);
    const base = { backend: this.kind, targetId: record.targetId };
    switch (req.action) {
      case 'close':
        this.targets.delete(record.targetId);
        return actionOk(req.action, base);
      case 'focus':
        return actionOk(req.action, {
          ...base,
          note:
            '已在 Chrome 的 Cindy 窗口里切到这一页(不抢焦点,浏览器图标会闪动提醒):需要用户亲手操作(例如登录)时,请告诉用户切到那个窗口完成,完成后再继续。',
        });
      case 'screenshot':
      case 'pdf':
        return actionOk(req.action, {
          ...base,
          mimeType: job.mimeType,
          data: job.data,
          bytes: job.bytes,
          ...(job.note ? { note: job.note } : {}),
          ...(req.action === 'screenshot' && pageViewport(job.viewport)
            ? { viewport: pageViewport(job.viewport) }
            : {}),
        });
      case 'console':
        return actionOk(req.action, {
          ...base,
          messages: Array.isArray(job.messages) ? job.messages : [],
          ...(job.note ? { note: job.note } : {}),
          untrusted_content: true,
        });
      case 'requests':
        return actionOk(req.action, {
          ...base,
          requests: Array.isArray(job.requests) ? job.requests : [],
          ...(job.truncated ? { truncated: true } : {}),
          ...(job.note ? { note: job.note } : {}),
          untrusted_content: true,
        });
      case 'responseBody':
        return actionOk(req.action, { ...base, response: job.response, untrusted_content: true });
      default:
        return actionOk(req.action, {
          ...base,
          ...(job.armed !== undefined ? { armed: job.armed } : {}),
          ...(Array.isArray(job.recent) ? { recent: job.recent } : {}),
          ...(job.note ? { note: job.note } : {}),
        });
    }
  }

  private async handleRecipeCommand(req: BackendRequest): Promise<BackendResult> {
    const command = req.recipeCommand;
    if (!command || !req.targetId)
      return actionFailed(
        req.action,
        'recipeCommand requires an explicit targetId and command',
        'BROWSER_RUNTIME_INVALID_REQUEST',
      );
    if (this.requestScopes.has(req)) return leaseForbidden(req.action, '浏览器调试协议命令(cdp)');
    const gate = this.control(req.action);
    if (!gate.ok) return gate.result;
    const located = await this.locate(req.action, gate.control, req.targetId, req.profile);
    if (!located.ok) return located.result;
    const record = located.record;
    const control = gate.control;
    if (!this.parity(control, record.clientId)) return outdated(req.action, '配方适配器的浏览器协议命令');
    const sessionKey = (req as { __mcpSessionId?: unknown }).__mcpSessionId;
    const scope = JSON.stringify([
      typeof sessionKey === 'string' ? sessionKey : '',
      req.profile ?? '',
      record.targetId,
    ]);
    if (command.method !== 'Cindy.begin') {
      if (command.method === 'Cindy.captureRead')
        await this.recipePumps.get(command.sessionId ?? '')?.();
      return actionOk(
        req.action,
        await this.recipeSessions.call(scope, command.sessionId ?? '', command.method, command.params),
      );
    }
    const taskId = this.requestTaskId(req);
    const begun = await this.pageJob(control, record, 'cdp', { op: 'begin' }, taskId);
    if (!begun.ok) return this.failureResult(req.action, begun);
    if (this.disposed) {
      void this.pageJob(control, record, 'cdp', { op: 'end' }, taskId).catch(() => {});
      return actionFailed(req.action, 'user browser backend disposed', 'BROWSER_RUNTIME_UNAVAILABLE');
    }
    const listeners = new Set<(method: string, params: Record<string, unknown>) => void>();
    const closers = new Set<() => void>();
    const deliver = (job: BrowserExtensionJobResult) => {
      const events = Array.isArray(job.events) ? (job.events as Array<[string, Record<string, unknown>]>) : [];
      for (const [method, params] of events) for (const listener of listeners) listener(method, params);
      if (!job.ok && (job.error === 'DEBUGGER_DETACHED' || job.error === 'TAB_CLOSED'))
        for (const close of [...closers]) close();
    };
    let sessionId = '';
    sessionId = this.recipeSessions.begin(scope, {
      send: async (method, params) => {
        const job = await this.pageJob(
          control,
          record,
          'cdp',
          {
            op: 'command',
            method,
            params: params ?? {},
          },
          taskId,
        );
        deliver(job);
        if (!job.ok) throw new Error(`${String(job.error)}:${String(job.message ?? '')}`);
        return job.result;
      },
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      onClose: (listener) => {
        closers.add(listener);
        return () => closers.delete(listener);
      },
      dispose: () => {
        this.recipePumps.delete(sessionId);
        void this.pageJob(control, record, 'cdp', { op: 'end' }, taskId).catch(() => {});
      },
    });
    this.recipePumps.set(sessionId, async () =>
      deliver(await this.pageJob(control, record, 'cdp', { op: 'events' }, taskId)),
    );
    return actionOk(req.action, { sessionId });
  }

  private async handleUpload(req: BackendRequest): Promise<BackendResult> {
    const gate = this.control(req.action);
    if (!gate.ok) return gate.result;
    const located = await this.locate(req.action, gate.control, req.targetId, req.profile, this.requestScopes.get(req));
    if (!located.ok) return located.result;
    const record = located.record;
    if (!this.parity(gate.control, record.clientId)) return outdated(req.action, '上传文件');
    const sessionId = (req as { __mcpSessionId?: unknown }).__mcpSessionId;
    const roots =
      typeof sessionId === 'string' && sessionId && this.opts.resolveUploadRoots
        ? await this.opts.resolveUploadRoots(sessionId)
        : [];
    const { files: paths, totalBytes: total } = resolveUploadBatchSync(
      req.paths, roots, UPLOAD_CHUNKED_BYTES_MAX, UPLOAD_CHUNKED_BYTES_MAX,
    );
    const chunked = extensionAtLeast(
      this.connectedClients(gate.control).find((c) => c.id === record.clientId)?.version,
      USER_BROWSER_CHUNKED_UPLOAD_VERSION,
    );
    const ref = req.inputRef ?? req.ref;
    const inputTarget = ref ? { ref } : req.selector ? { selector: req.selector } : { selector: 'input[type=file]' };
    if (total > UPLOAD_BATCH_BYTES_MAX) {
      if (!chunked) {
        return actionFailed(
          req.action,
          `上传文件总大小超过约 30 MB。请告知用户把 Cindy 浏览器扩展更新到 ${USER_BROWSER_CHUNKED_UPLOAD_VERSION} 或更新版本，或在原浏览器的当前页面手动选择文件。`,
          'BROWSER_RUNTIME_INVALID_REQUEST',
        );
      }
      return this.uploadInChunks(req, gate.control, record, inputTarget, paths, roots);
    }
    const files: Array<{ name: string; data: string; mimeType: string }> = [];
    let read = 0;
    for (const file of paths) {
      const bytes = readRecipeInputFileSync(file, roots);
      read += bytes.length;
      if (read > UPLOAD_BATCH_BYTES_MAX) {
        return actionFailed(
          req.action,
          '读取时文件大小发生变化，请重新上传，或在原浏览器的当前页面手动选择文件。',
          'BROWSER_RUNTIME_INVALID_REQUEST',
        );
      }
      files.push({
        name: path.basename(file),
        data: bytes.toString('base64'),
        mimeType: UPLOAD_MIME[path.extname(file).toLowerCase()] ?? '',
      });
    }
    const job = await this.pageJob(
      gate.control,
      record,
      'upload',
      { ...inputTarget, files },
      this.requestTaskId(req),
    );
    if (!job.ok) return this.failureResult(req.action, job);
    return actionOk(req.action, {
      backend: this.kind,
      targetId: record.targetId,
      files: job.files,
    });
  }

  private async uploadInChunks(
    req: BackendRequest,
    control: UserBrowserPageControl,
    record: TargetRecord,
    inputTarget: { ref?: string; selector?: string },
    paths: string[],
    roots: string[],
  ): Promise<BackendResult> {
    const transfer = randomUUID();
    const taskId = this.requestTaskId(req);
    const step = (extra: Record<string, unknown>) =>
      this.pageJob(control, record, 'upload', { ...inputTarget, transfer, ...extra }, taskId);
    const begun = await step({
      op: 'begin',
      chunkFiles: paths.map((file) => ({
        name: path.basename(file),
        mimeType: UPLOAD_MIME[path.extname(file).toLowerCase()] ?? '',
      })),
    });
    if (!begun.ok) return this.failureResult(req.action, begun);
    const buffer = Buffer.alloc(UPLOAD_CHUNK_BYTES);
    let total = 0;
    try {
      for (const [index, file] of paths.entries()) {
        const descriptor = openRecipeInputFileSync(file, roots, UPLOAD_CHUNKED_BYTES_MAX);
        try {
          for (let offset = 0; ; ) {
            const count = fsSync.readSync(descriptor, buffer, 0, buffer.length, offset);
            if (!count) break;
            offset += count;
            total += count;
            if (total > UPLOAD_CHUNKED_BYTES_MAX) {
              void step({ op: 'abort' }).catch(() => {});
              return uploadTooLarge(req.action, offset > UPLOAD_CHUNKED_BYTES_MAX ? 'file' : 'batch');
            }
            const sent = await step({
              op: 'chunk',
              file: index,
              data: buffer.subarray(0, count).toString('base64'),
            });
            if (!sent.ok) {
              void step({ op: 'abort' }).catch(() => {});
              return this.failureResult(req.action, sent);
            }
          }
        } finally {
          fsSync.closeSync(descriptor);
        }
      }
    } catch (error) {
      void step({ op: 'abort' }).catch(() => {});
      throw error;
    }
    const job = await step({ op: 'finish' });
    if (!job.ok) return this.failureResult(req.action, job);
    return actionOk(req.action, {
      backend: this.kind,
      targetId: record.targetId,
      files: job.files,
    });
  }

  private async handleWait(
    req: BackendRequest,
    record: TargetRecord,
    control: UserBrowserPageControl,
  ): Promise<BackendResult> {
    const bridge = control.bridge;
    const taskId = this.requestTaskId(req);
    const request = req.request!;
    if (request.fn || request.textGone || request.text) return unsupported(req.action, 'wait.fn / wait.text / wait.textGone');
    const conditions = [request.selector, typeof request.timeMs === 'number', request.url, request.loadState].filter(Boolean);
    if (conditions.length > 1) return unsupported(req.action, '同时组合多个 wait 条件(selector / timeMs / url / loadState)');
    const timeoutMs = Math.min(30000, Math.max(100, request.timeoutMs ?? 15000));
    const started = (this.opts.now ?? Date.now)();
    if (request.selector) {
      const job = await this.actWithTask(
        control,
        'text',
        {
          url: record.url,
          browser: record.clientId,
          selector: request.selector,
          waitFor: request.selector,
          waitMs: Math.min(15000, timeoutMs),
          maxChars: 256,
        },
        taskId,
      );
      if (!job.ok) return this.failureResult(req.action, job);
      return actionOk(req.action, {
        backend: this.kind,
        targetId: record.targetId,
        kind: 'wait',
        selector: request.selector,
        waitedMs: (this.opts.now ?? Date.now)() - started,
      });
    }
    if (request.loadState === 'networkidle')
      return unsupported(req.action, 'wait.loadState=networkidle(旧版扩展只能确认页面 load 完成)');
    if (request.loadState) {
      const deadline = started + timeoutMs;
      for (;;) {
        const listed = await bridge.act('tabs', { browser: record.clientId, limit: 100 });
        const current =
          listed.ok && Array.isArray(listed.tabs)
            ? (listed.tabs as Array<{ id?: unknown; url?: unknown; status?: unknown }>).find(
                (t) => t.id === record.tabId,
              )
            : undefined;
        if (current?.status === 'complete') {
          if (typeof current.url === 'string') record.url = current.url;
          return actionOk(req.action, {
            backend: this.kind,
            targetId: record.targetId,
            kind: 'wait',
            loadState: request.loadState,
            url: record.url,
          });
        }
        if ((this.opts.now ?? Date.now)() >= deadline)
          return actionFailed(req.action, `等待 ${timeoutMs}ms 后页面仍未加载完成`);
        await sleep(250);
      }
    }
    if (request.url) {
      const deadline = started + timeoutMs;
      for (;;) {
        const listed = await bridge.act('tabs', { browser: record.clientId, limit: 100 });
        const current =
          listed.ok && Array.isArray(listed.tabs)
            ? (listed.tabs as Array<{ id?: unknown; url?: unknown }>).find(
                (t) => t.id === record.tabId,
              )
            : undefined;
        if (typeof current?.url === 'string' && current.url.includes(request.url)) {
          record.url = current.url;
          return actionOk(req.action, {
            backend: this.kind,
            targetId: record.targetId,
            kind: 'wait',
            url: current.url,
          });
        }
        if ((this.opts.now ?? Date.now)() >= deadline)
          return actionFailed(
            req.action,
            `等待 ${timeoutMs}ms 后标签页仍未到达包含 ${request.url} 的地址`,
          );
        await sleep(250);
      }
    }
    if (typeof request.timeMs === 'number') {
      await sleep(Math.min(30000, Math.max(0, request.timeMs)));
      return actionOk(req.action, {
        backend: this.kind,
        targetId: record.targetId,
        kind: 'wait',
        waitedMs: request.timeMs,
      });
    }
    return actionFailed(
      req.action,
      'wait requires selector、loadState、url 或 timeMs',
      'BROWSER_RUNTIME_INVALID_REQUEST',
    );
  }

  private async handleDomRead(
    req: BackendRequest,
    record: TargetRecord,
    control: UserBrowserPageControl,
  ): Promise<BackendResult> {
    const domRead = (
      req.request as { domRead?: { kind?: string; extract?: Record<string, unknown> } }
    ).domRead;
    if (!domRead) return outdated(req.action, '任意页面脚本(evaluate.fn)');
    const taskId = this.requestTaskId(req);
    if (domRead.kind === 'text') {
      const spec = (domRead as { text?: { selector?: string; offset?: number; maxChars?: number } }).text ?? {};
      const now = this.opts.now ?? Date.now;
      const timeoutMs = (req.request as { timeoutMs?: unknown }).timeoutMs;
      const deadline = typeof timeoutMs === 'number' && timeoutMs > 0 ? now() + timeoutMs : undefined;
      const remaining = (): number | undefined => (deadline === undefined ? undefined : Math.max(100, deadline - now()));
      if (this.parity(control, record.clientId)) {
        const job = await this.pageJobWithin(
          remaining(),
          control,
          record,
          'evaluate',
          { fn: buildDomReadSource(domRead) },
          taskId,
        );
        if (job.ok)
          return actionOk(req.action, {
            backend: this.kind,
            targetId: record.targetId,
            url: record.url,
            result: job.result,
            untrusted_content: true,
          });
        if (job.error !== 'EVAL_BLOCKED_BY_PAGE') return this.failureResult(req.action, job);
      }
      const job = await this.pageJobWithin(
        remaining(),
        control,
        record,
        'extract',
        {
          fields: { text: { selector: ':self' } },
          ...(spec.selector ? { selector: spec.selector } : {}),
          maxChars: 30000,
        },
        taskId,
      );
      if (!job.ok && String(job.error ?? '') !== 'INVALID_ARGS') return this.failureResult(req.action, job);
      const raw = job.ok ? (job.record as { text?: unknown } | undefined)?.text : undefined;
      const text =
        typeof raw === 'string'
          ? raw.replace(/[ \t\u00a0]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
          : '';
      const offset = spec.offset ?? 0;
      return actionOk(req.action, {
        backend: this.kind,
        targetId: record.targetId,
        url: record.url,
        result: {
          ok: job.ok,
          ...(job.ok ? {} : { error: String(job.message ?? `invalid CSS selector: ${spec.selector ?? ''}`) }),
          url: record.url,
          title: record.title ?? '',
          readyState: 'complete',
          found: typeof raw === 'string',
          length: text.length,
          ...(job.truncated === true ? { capped: true } : {}),
          text: text.slice(offset, offset + (spec.maxChars ?? 8000)),
        },
        untrusted_content: true,
      });
    }
    const html =
      domRead.kind === 'extract' &&
      Object.values(
        ((domRead.extract as { fields?: Record<string, unknown> } | undefined)?.fields ?? {}) as Record<
          string,
          unknown
        >,
      ).some((f) => typeof f === 'object' && f !== null && (f as { type?: unknown }).type === 'html');
    if ((domRead.kind === 'login-wall' || html) && this.parity(control, record.clientId)) {
      const job = await this.pageJob(
        control,
        record,
        'evaluate',
        { fn: buildDomReadSource(domRead) },
        taskId,
      );
      if (job.ok)
        return actionOk(req.action, {
          backend: this.kind,
          targetId: record.targetId,
          url: record.url,
          result: job.result,
          untrusted_content: true,
        });
      if (job.error !== 'EVAL_BLOCKED_BY_PAGE') return this.failureResult(req.action, job);
    }
    if (
      domRead.kind === 'login-wall' &&
      extensionAtLeast(
        this.connectedClients(control).find((c) => c.id === record.clientId)?.version,
        USER_BROWSER_SENSITIVE_FIELDS_VERSION,
      )
    ) {
      const probe = await this.pageJob(
        control,
        record,
        'extract',
        {
          fields: {
            password: { selector: 'input[type=password]', attr: 'type' },
            code: { selector: 'input[autocomplete="one-time-code"]', attr: 'autocomplete' },
          },
        },
        taskId,
      );
      if (!probe.ok) return this.failureResult(req.action, probe);
      const found = (probe.record ?? {}) as { password?: unknown; code?: unknown };
      return actionOk(req.action, {
        backend: this.kind,
        targetId: record.targetId,
        result: { password: found.password != null, code: found.code != null },
      });
    }
    if (domRead.kind === 'login-wall') {
      return actionOk(req.action, {
        backend: this.kind,
        targetId: record.targetId,
        result: { password: false, code: false, unavailable: true },
        note: '这个版本的扩展不读取密码/验证码字段,无法做登录墙检测;以快照内容判断是否需要登录。',
      });
    }
    if (domRead.kind !== 'extract' || !domRead.extract)
      return unsupported(req.action, '未知的声明式读取');
    const spec = domRead.extract as {
      from?: string;
      multiple?: boolean;
      limit?: number;
      fields: Record<string, string | { selector?: string; attr?: string; type?: string }>;
    };
    const mapSelector = (selector: string | undefined): string => {
      const trimmed = selector?.trim();
      if (!trimmed || trimmed === ':scope' || trimmed === ':self') return ':self';
      if (!spec.from && /^(html|body)$/i.test(trimmed)) return ':self';
      return trimmed;
    };
    const fields: Record<string, string | { selector: string; attr?: string }> = {};
    for (const [name, field] of Object.entries(spec.fields)) {
      if (typeof field === 'string') {
        fields[name] = mapSelector(field);
        continue;
      }
      if (field.type === 'html') return unsupported(req.action, 'extract type:"html"');
      const selector = mapSelector(field.selector);
      if (field.type === 'href') fields[name] = { selector, attr: 'href' };
      else if (field.attr) fields[name] = { selector, attr: field.attr };
      else fields[name] = { selector };
    }
    const scope = spec.multiple
      ? { multiple: true as const, ...(spec.from ? { from: spec.from } : {}) }
      : spec.from
        ? { selector: spec.from }
        : {};
    const job = await this.pageJob(
      control,
      record,
      'extract',
      {
        fields,
        ...scope,
        ...(spec.limit ? { limit: Math.min(100, Math.max(1, spec.limit)) } : {}),
        maxChars: Math.min(30000, Math.max(256, req.maxChars ?? 6000)),
      },
      taskId,
    );
    if (!job.ok) {
      const error = String(job.error ?? '');
      if (error === 'INVALID_ARGS') {
        return actionOk(req.action, {
          backend: this.kind,
          targetId: record.targetId,
          result: {
            ok: false,
            error: String(job.message ?? 'invalid extract spec'),
            count: 0,
            records: [],
          },
        });
      }
      return this.failureResult(req.action, job);
    }
    const records = spec.multiple
      ? Array.isArray(job.records)
        ? job.records
        : []
      : [job.record ?? {}];
    return actionOk(req.action, {
      backend: this.kind,
      targetId: record.targetId,
      url: record.url,
      result: { ok: true, count: records.length, records },
      ...(job.truncated === true ? { truncated: true } : {}),
      ...(job.cursorFound !== undefined ? { cursorFound: job.cursorFound } : {}),
      untrusted_content: true,
    });
  }
}
