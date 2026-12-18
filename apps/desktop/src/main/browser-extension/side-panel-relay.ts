import {
  RELAY_TIMING,
  parseRelayInteraction,
  parseRelayProgressSteps,
  parseRelayProgressTimeline,
  type RelayInteraction,
  type RelayProgressStep,
  type RelayTimelineItem,
} from './relay-protocol.js';

export interface SidePanelProgress {
  steps?: RelayProgressStep[];
  timeline?: RelayTimelineItem[];
  waiting?: true;
  interaction?: RelayInteraction;
  workStartedAt?: number;
}

export interface RelayWaitClock {
  expiresAt: number;
  waitingSince?: number;
  waitedMs?: number;
}

type ProgressView = SidePanelProgress & { stage: string; attempt: number; text?: string };

export function parseExtensionCapabilities(header: string | undefined): string[] {
  if (!header || header.length > 2048) return [];
  const names = header.split(',').map((name) => name.trim()).filter((name) => /^[a-z0-9][a-z0-9.-]{0,63}$/.test(name));
  return [...new Set(names)].slice(0, 32);
}

export function sidePanelProgress(p: {
  steps?: unknown;
  timeline?: unknown;
  waiting?: unknown;
  interaction?: unknown;
  workStartedAt?: unknown;
}): SidePanelProgress {
  const steps = parseRelayProgressSteps(p.steps);
  const timeline = parseRelayProgressTimeline(p.timeline);
  const waiting = p.waiting === true;
  const interaction = waiting ? parseRelayInteraction(p.interaction) : undefined;
  const workStartedAt =
    typeof p.workStartedAt === 'number' && Number.isSafeInteger(p.workStartedAt) && p.workStartedAt > 0
      ? p.workStartedAt
      : undefined;
  return {
    ...(steps ? { steps } : {}),
    ...(timeline ? { timeline } : {}),
    ...(waiting ? { waiting: true as const } : {}),
    ...(interaction ? { interaction } : {}),
    ...(workStartedAt !== undefined ? { workStartedAt } : {}),
  };
}

export function relayProgressChanged(previous: ProgressView, next: ProgressView): boolean {
  return previous.stage !== next.stage || previous.attempt !== next.attempt || previous.text !== next.text
    || JSON.stringify(previous.steps ?? null) !== JSON.stringify(next.steps ?? null)
    || JSON.stringify(previous.timeline ?? null) !== JSON.stringify(next.timeline ?? null)
    || !!previous.waiting !== !!next.waiting
    || JSON.stringify(previous.interaction ?? null) !== JSON.stringify(next.interaction ?? null)
    || previous.workStartedAt !== next.workStartedAt;
}

export function relayWaitedMs(item: RelayWaitClock, now: number): number {
  const current = item.waitingSince === undefined ? 0 : Math.max(0, now - item.waitingSince);
  return Math.min(RELAY_TIMING.waitForUser, (item.waitedMs ?? 0) + current);
}

export function relayExpiresAt(item: RelayWaitClock, now: number): number {
  return item.expiresAt + relayWaitedMs(item, now);
}

export function trackRelayWaiting(item: RelayWaitClock, waiting: boolean, now: number): void {
  if (waiting && item.waitingSince === undefined) item.waitingSince = now;
  if (!waiting && item.waitingSince !== undefined) {
    item.waitedMs = relayWaitedMs(item, now);
    delete item.waitingSince;
  }
}

export function jobSites(options?: {
  site?: string;
  sites?: readonly string[] | (() => readonly string[]);
}): (() => readonly string[]) | undefined {
  const siteName = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && s.length <= 253;
  const given = options?.sites;
  const fixed = [options?.site, ...(Array.isArray(given) ? given : [])].filter(siteName).slice(0, 16);
  return typeof given === 'function'
    ? () => [...(siteName(options?.site) ? [options.site] : []), ...given().filter(siteName)].slice(0, 16)
    : fixed.length ? () => fixed : undefined;
}
