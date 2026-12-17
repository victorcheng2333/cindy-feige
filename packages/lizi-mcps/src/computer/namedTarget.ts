import type { ComputerMcpToolName } from '../types.js';

export const NAMED_TARGET_TOOLS = new Set<ComputerMcpToolName>([
  'click',
  'double_click',
  'right_click',
  'type_text',
  'set_value',
  'press_key',
  'scroll',
]);
export const NAMED_TARGET_DEFAULT_TIMEOUT_MS = 3_000;
export const NAMED_TARGET_MAX_TIMEOUT_MS = 10_000;
export const NAMED_TARGET_POLL_MS = 250;
export const NAMED_TARGET_PLACEHOLDER_TOKEN = 'named-target:pending';
const STEP_TOOL_KEYS = new Set([
  'click', 'double_click', 'right_click', 'drag', 'type_text', 'set_value', 'press_key', 'hotkey', 'scroll',
  'invoke_menu', 'bring_to_front', 'set_window_frame',
]);
const MAX_CANDIDATES = 8;
const CONTAINER_ROLES = new Set(['window', 'webarea', 'application', 'scrollarea']);

export interface NamedTargetLocator {
  role?: string;
  name?: string;
  nth?: number;
  timeoutMs: number;
}

export interface NamedTargetCandidate {
  element_index: number;
  role?: string;
  label?: string;
}

export type NamedTargetMatch =
  | { kind: 'found'; elementToken: string; candidate: NamedTargetCandidate }
  | { kind: 'ambiguous'; candidates: NamedTargetCandidate[]; total: number }
  | { kind: 'missing' };

type ElementRecord = Record<string, unknown> & { element_index: number; element_token: string };

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function takeNamedTargetLocator(args: Record<string, unknown>):
  | { locator?: undefined; args: Record<string, unknown> }
  | { locator: NamedTargetLocator; args: Record<string, unknown> }
  | { error: string } {
  const { role, name, nth, timeout_ms: timeoutMs, ...rest } = args;
  const named = role !== undefined || name !== undefined;
  if (!named) {
    if (nth !== undefined || timeoutMs !== undefined) {
      return { error: 'nth and timeout_ms only apply to a target named by role and/or name.' };
    }
    return { args };
  }
  if (role !== undefined && !nonEmptyString(role)) return { error: 'role must be a non-empty string.' };
  if (name !== undefined && !nonEmptyString(name)) return { error: 'name must be a non-empty string.' };
  if (nth !== undefined && !(Number.isInteger(nth) && (nth as number) >= 0)) {
    return { error: 'nth must be a non-negative integer.' };
  }
  if (timeoutMs !== undefined
    && !(Number.isInteger(timeoutMs) && (timeoutMs as number) >= 0 && (timeoutMs as number) <= NAMED_TARGET_MAX_TIMEOUT_MS)) {
    return { error: `timeout_ms must be an integer from 0 to ${NAMED_TARGET_MAX_TIMEOUT_MS}.` };
  }
  if (rest.element_token !== undefined || rest.element_index !== undefined || rest.x !== undefined || rest.y !== undefined) {
    return { error: 'Name the target with role/name, or give element_token, element_index or x/y, not both.' };
  }
  return {
    locator: {
      ...(role !== undefined ? { role: (role as string).trim() } : {}),
      ...(name !== undefined ? { name: (name as string).trim() } : {}),
      ...(nth !== undefined ? { nth: nth as number } : {}),
      timeoutMs: (timeoutMs as number | undefined) ?? NAMED_TARGET_DEFAULT_TIMEOUT_MS,
    },
    args: rest,
  };
}

function normalizeRole(role: unknown): string {
  return typeof role === 'string' ? role.toLowerCase().replace(/[\s_-]/g, '').replace(/^ax/, '') : '';
}

function elementTexts(element: ElementRecord): string[] {
  return [element.label, element.title, element.value, element.description]
    .filter((text): text is string => typeof text === 'string' && text.length > 0);
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function toCandidate(element: ElementRecord): NamedTargetCandidate {
  const label = elementTexts(element)[0];
  return {
    element_index: element.element_index,
    ...(typeof element.role === 'string' ? { role: element.role } : {}),
    ...(label ? { label: truncate(label, 80) } : {}),
  };
}

export function matchNamedTarget(elements: unknown, locator: NamedTargetLocator): NamedTargetMatch {
  const typed = (Array.isArray(elements) ? elements : []).filter((element): element is ElementRecord =>
    !!element && typeof element === 'object'
    && Number.isInteger((element as Record<string, unknown>).element_index)
    && nonEmptyString((element as Record<string, unknown>).element_token));
  const wantedRole = locator.role ? normalizeRole(locator.role) : undefined;
  const byRole = wantedRole
    ? typed.filter((element) => normalizeRole(element.role) === wantedRole || normalizeRole(element.subrole) === wantedRole)
    : typed.filter((element) => !CONTAINER_ROLES.has(normalizeRole(element.role)));
  let pool = byRole;
  if (locator.name) {
    const needle = locator.name.toLowerCase();
    const exact = byRole.filter((element) => elementTexts(element).some((text) => text.trim().toLowerCase() === needle));
    pool = exact.length > 0
      ? exact
      : byRole.filter((element) => elementTexts(element).some((text) => text.toLowerCase().includes(needle)));
  }
  if (locator.nth !== undefined) {
    const picked = pool[locator.nth];
    return picked ? { kind: 'found', elementToken: picked.element_token, candidate: toCandidate(picked) } : { kind: 'missing' };
  }
  if (pool.length === 1) {
    return { kind: 'found', elementToken: pool[0]!.element_token, candidate: toCandidate(pool[0]!) };
  }
  if (pool.length === 0) return { kind: 'missing' };
  return { kind: 'ambiguous', candidates: pool.slice(0, MAX_CANDIDATES).map(toCandidate), total: pool.length };
}

export interface AppWindowCandidate {
  pid: number;
  window_id: number;
  app_name?: string;
  title?: string;
}

export type AppWindowMatch =
  | { kind: 'found'; pid: number; windowId: number }
  | { kind: 'ambiguous'; candidates: AppWindowCandidate[] }
  | { kind: 'missing'; apps: string[] };

function windowAppNames(window: Record<string, unknown>): string[] {
  const process = window.process && typeof window.process === 'object' ? window.process as Record<string, unknown> : undefined;
  return [window.app_name, process?.name].filter(nonEmptyString).map((name) => name.toLowerCase());
}

export function selectAppWindow(windows: unknown, app: string, windowTitle?: string): AppWindowMatch {
  const visible = (Array.isArray(windows) ? windows : []).filter((window): window is Record<string, unknown> =>
    !!window && typeof window === 'object'
    && Number.isInteger((window as Record<string, unknown>).pid)
    && Number.isInteger((window as Record<string, unknown>).window_id)
    && (window as Record<string, unknown>).is_on_screen !== false);
  const wantedApp = app.trim().toLowerCase();
  const wantedTitle = windowTitle?.trim().toLowerCase();
  const matches = visible.filter((window) => windowAppNames(window).includes(wantedApp)
    && (!wantedTitle || (typeof window.title === 'string' && window.title.toLowerCase().includes(wantedTitle))));
  if (matches.length === 1) {
    return { kind: 'found', pid: matches[0]!.pid as number, windowId: matches[0]!.window_id as number };
  }
  if (matches.length === 0) {
    return { kind: 'missing', apps: [...new Set(visible.map((window) => window.app_name).filter(nonEmptyString))].slice(0, 20) };
  }
  return {
    kind: 'ambiguous',
    candidates: matches.slice(0, MAX_CANDIDATES).map((window) => ({
      pid: window.pid as number,
      window_id: window.window_id as number,
      ...(nonEmptyString(window.app_name) ? { app_name: window.app_name } : {}),
      ...(nonEmptyString(window.title) ? { title: truncate(window.title, 80) } : {}),
    })),
  };
}

function normalizeStepShape(step: unknown): unknown {
  if (!step || typeof step !== 'object' || Array.isArray(step)) return step;
  const record = step as Record<string, unknown>;
  if (typeof record.tool === 'string') {
    if ('args' in record) return step;
    const { tool, ...fields } = record;
    return { tool, args: fields };
  }
  const keys = Object.keys(record);
  if (keys.length === 1 && STEP_TOOL_KEYS.has(keys[0]!)) {
    const args = record[keys[0]!];
    if (args && typeof args === 'object' && !Array.isArray(args)) return { tool: keys[0], args };
  }
  return step;
}

export function normalizeRunStepShapes(args: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(args.steps)) return args;
  return { ...args, steps: args.steps.map(normalizeStepShape) };
}
