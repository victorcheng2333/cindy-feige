/**
 * claude-native-cli-status —— 内置 Claude Code CLI 登录态的内存缓存(纯内存、无 IO)。
 *
 * 由 claude-native-cli 的 `claude auth status` 读取结果写入;只需要判断「连没连上」的
 * 模块读这里即可,不必连带加载 CLI 拉起 / 代理解析等依赖。
 */

import type { ClaudeCliLoginStatus } from '@cindy/maker-core/claude-cli-login-status';
export type { ClaudeCliLoginStatus } from '@cindy/maker-core/claude-cli-login-status';

let revision = 0;
const revisions = new Map<string, number>();
export function claudeCliLoginRevision(configDir?: string): number { return revisions.get(configDir ?? '') ?? 0; }
let loginStatusRevision = 0;

const statuses = new Map<string, { status: ClaudeCliLoginStatus; at: number }>();
const statusListeners = new Map<(status: ClaudeCliLoginStatus, configDir?: string) => void, boolean>();
let onListenerError: (error: unknown) => void = () => {};

/** 最近一次读到的 CLI 登录态;尚未读过时为 null(调用方按未登录处理)。 */
export function peekClaudeCliLoginStatus(configDir?: string): ClaudeCliLoginStatus | null {
  return statuses.get(configDir ?? '')?.status ?? null;
}

/** 默认 CLI 登录态的单调世代号：每次实质登录态变化（换号、登出、令牌变化等）递增。 */
export function peekClaudeCliLoginStatusRevision(): number {
  return loginStatusRevision;
}

/** 缓存是否不超过 maxAgeMs(从未读到过 = 不新鲜)。 */
export function isClaudeCliLoginStatusFresh(maxAgeMs: number, configDir?: string): boolean {
  const cached = statuses.get(configDir ?? '');
  return !!cached && Date.now() - cached.at <= maxAgeMs;
}

/** 登录态变化(含首次读到)时回调;模型发现等非展示消费者可排除仅显示名变化。 */
export function onClaudeCliLoginStatusChange(
  listener: (status: ClaudeCliLoginStatus, configDir?: string) => void,
  options: { includeDisplayNameChanges?: boolean } = {},
): () => void {
  statusListeners.set(listener, options.includeDisplayNameChanges !== false);
  return () => statusListeners.delete(listener);
}

/** @internal claude-native-cli 注入监听器异常的日志出口。 */
export function setClaudeCliLoginStatusListenerErrorHandler(handler: (error: unknown) => void): void {
  onListenerError = handler;
}

/** 判断两次登录态是否在账号/凭证维度等价（忽略仅展示文案 planDisplayName）。 */
export function isSameClaudeCliLoginStatus(a: ClaudeCliLoginStatus | null, b: ClaudeCliLoginStatus): boolean {
  return (
    a !== null &&
    a.loggedIn === b.loggedIn &&
    a.notSubscription === b.notSubscription &&
    a.email === b.email &&
    a.orgId === b.orgId &&
    a.orgName === b.orgName &&
    a.loginExpiresAt === b.loginExpiresAt &&
    a.subscriptionType === b.subscriptionType &&
    a.planTier === b.planTier &&
    a.authMethod === b.authMethod &&
    a.longLivedToken === b.longLivedToken &&
    a.longLivedTokenVersion === b.longLivedTokenVersion &&
    a.storedLogin === b.storedLogin
  );
}

/** @internal 由 claude-native-cli 写入最新读取结果;变化时通知监听器。 */
export function publishClaudeCliLoginStatus(status: ClaudeCliLoginStatus, configDir?: string): void {
  const previous = peekClaudeCliLoginStatus(configDir);
  const loginChanged = !isSameClaudeCliLoginStatus(previous, status);
  const changed = loginChanged || previous?.planDisplayName !== status.planDisplayName;
  statuses.set(configDir ?? '', { status, at: Date.now() });
  if (loginChanged && configDir === undefined) loginStatusRevision += 1;
  if (!changed) return;
  if (!previous || previous.loggedIn !== status.loggedIn || previous.email !== status.email ||
      previous.orgId !== status.orgId || previous.authMethod !== status.authMethod)
    revisions.set(configDir ?? '', ++revision);
  for (const [listener, includeDisplayNameChanges] of statusListeners) {
    if (!loginChanged && !includeDisplayNameChanges) continue;
    try {
      if (configDir === undefined) listener(status);
      else listener(status, configDir);
    } catch (err) {
      onListenerError(err);
    }
  }
}

/** @internal 单测用。 */
export function resetClaudeCliLoginStatusForTest(): void {
  statuses.clear();
  revisions.clear();
  revision++;
  loginStatusRevision = 0;
  statusListeners.clear();
}
