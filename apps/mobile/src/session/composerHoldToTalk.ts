import { contrastRatio, userBubbleSeed, type UserBubblePreference } from '@cindy/maker-shared';
import { resolveFallbackSpeechLocale } from '@cindy/voice-input-core';
import type { LateVoiceRefinement } from './lateVoiceRefinement';

export type HoldToTalkFailureReason = 'micDenied' | 'micUnavailable' | 'unsupported' | 'recognition' | 'rateLimited';

export type HoldToTalkExternalActionKind = 'send' | 'edit' | 'cancel' | 'interrupted';

export type HoldToTalkOverlayAction = HoldToTalkExternalActionKind | 'minimize';

export type HoldToTalkOutcome =
  | { kind: 'send'; text: string; lateRefinement?: LateVoiceRefinement }
  | { kind: 'edit'; text: string }
  | { kind: 'interrupted'; text: string }
  | { kind: 'cancelled' }
  | { kind: 'empty' }
  | { kind: 'blocked'; reason: string }
  | { kind: 'failed'; reason: HoldToTalkFailureReason };

export type HoldToTalkNotice = 'notHeard' | 'micDenied' | 'unsupported' | 'failed' | 'busy' | 'rateLimited';

export type HoldToTalkBlockReason = 'notEditable' | 'sending' | 'draftNotEmpty' | 'voiceBusy' | 'voiceStarting';

export interface HoldToTalkGate {
  enabled: boolean;
  blockedReason: HoldToTalkBlockReason | null;
}

export type HoldToTalkDiagnosticLevel = 'debug' | 'info' | 'warn';

export interface HoldToTalkDiagnostic {
  level: HoldToTalkDiagnosticLevel;
  event: string;
  detail: Record<string, string | number | boolean>;
}

export type HoldToTalkAction =
  | { type: 'send'; text: string; lateRefinement?: LateVoiceRefinement }
  | { type: 'edit'; text: string }
  | { type: 'restore'; text: string }
  | { type: 'notice'; notice: HoldToTalkNotice }
  | { type: 'none' };

const FAILURE_REASONS: readonly HoldToTalkFailureReason[] = [
  'micDenied',
  'micUnavailable',
  'unsupported',
  'recognition',
  'rateLimited',
];

export function parseHoldToTalkOutcome(payload: unknown): HoldToTalkOutcome | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  const text = typeof record.text === 'string' ? record.text : '';
  switch (record.kind) {
    case 'send':
    case 'edit':
    case 'interrupted':
      return { kind: record.kind, text };
    case 'cancelled':
    case 'empty':
      return { kind: record.kind };
    case 'blocked':
      return { kind: 'blocked', reason: typeof record.reason === 'string' ? record.reason : '' };
    case 'failed':
      return {
        kind: 'failed',
        reason: FAILURE_REASONS.includes(record.reason as HoldToTalkFailureReason)
          ? record.reason as HoldToTalkFailureReason
          : 'recognition',
      };
    default:
      return null;
  }
}

export function resolveHoldToTalkAction(outcome: HoldToTalkOutcome): HoldToTalkAction {
  switch (outcome.kind) {
    case 'send':
    case 'edit':
    case 'interrupted': {
      const text = outcome.text.trim();
      if (!text) return { type: 'none' };
      if (outcome.kind === 'send') {
        return { type: 'send', text, ...(outcome.lateRefinement ? { lateRefinement: outcome.lateRefinement } : {}) };
      }
      if (outcome.kind === 'edit') return { type: 'edit', text };
      return { type: 'restore', text };
    }
    case 'empty':
      return { type: 'notice', notice: 'notHeard' };
    case 'blocked':
      return { type: 'notice', notice: 'busy' };
    case 'failed':
      if (outcome.reason === 'micDenied') return { type: 'notice', notice: 'micDenied' };
      if (outcome.reason === 'unsupported') return { type: 'notice', notice: 'unsupported' };
      if (outcome.reason === 'rateLimited') return { type: 'notice', notice: 'rateLimited' };
      return { type: 'notice', notice: 'failed' };
    case 'empty':
    case 'cancelled':
      return { type: 'none' };
  }
}

export function isHoldToTalkDraftEmpty(draft: string, quoteCount: number): boolean {
  return quoteCount === 0 && draft.trim().length === 0;
}

export function resolveHoldToTalkGate(input: {
  editable: boolean;
  draftEmpty: boolean;
  voiceBusy: boolean;
  voiceStartPending: boolean;
  sending: boolean;
}): HoldToTalkGate {
  const blockedReason: HoldToTalkBlockReason | null = !input.editable ? 'notEditable'
    : input.sending ? 'sending'
      : !input.draftEmpty ? 'draftNotEmpty'
        : input.voiceBusy ? 'voiceBusy'
          : input.voiceStartPending ? 'voiceStarting'
            : null;
  return { enabled: blockedReason === null, blockedReason };
}

const QUIET_DIAGNOSTICS = new Set(['declined:draftNotEmpty', 'declined:nativeText', 'declined:markedText', 'missed:releasedEarly']);
const WARNING_DIAGNOSTICS = new Set(['refused', 'driverRefused', 'tapModeRefused']);
const EVENT_ENVELOPE_KEYS = new Set(['event', 'target', 'timeStamp']);

function diagnosticValue(value: unknown): string | number | boolean | null {
  if (typeof value === 'string') return value.slice(0, 80);
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'boolean') return value;
  return null;
}

export function describeHoldToTalkDiagnostic(payload: unknown): HoldToTalkDiagnostic | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  if (typeof record.event !== 'string' || !record.event) return null;
  const event = record.event;
  const detail: Record<string, string | number | boolean> = {};
  for (const [key, raw] of Object.entries(record)) {
    if (EVENT_ENVELOPE_KEYS.has(key)) continue;
    const value = diagnosticValue(raw);
    if (value !== null) detail[key] = value;
  }
  const reason = typeof detail.reason === 'string' ? detail.reason : '';
  const level: HoldToTalkDiagnosticLevel = QUIET_DIAGNOSTICS.has(`${event}:${reason}`) ? 'debug'
    : WARNING_DIAGNOSTICS.has(event) ? 'warn'
      : 'info';
  return { level, event, detail };
}

export interface HoldToTalkRecordColors {
  record: string;
  onRecord: string;
}

const RECORD_INK_DARK = '#111111';
const RECORD_INK_LIGHT = '#ffffff';
const RECORD_MIN_CONTRAST = 4.5;
const RECORD_GREEN = '#07c160';
const DEFAULT_RECORD: Record<'light' | 'dark', HoldToTalkRecordColors> = {
  light: { record: RECORD_GREEN, onRecord: RECORD_INK_DARK },
  dark: { record: '#0f7f47', onRecord: RECORD_INK_LIGHT },
};

function channels(hex: string): number[] {
  return [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16));
}

function hexOf(values: number[]): string {
  return `#${values.map((value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')).join('')}`;
}

function toward(hex: string, target: number, amount: number): string {
  return hexOf(channels(hex).map((value) => value + (target - value) * amount));
}

export function resolveHoldToTalkRecordColors(preference: UserBubblePreference, mode: 'light' | 'dark'): HoldToTalkRecordColors {
  const seed = userBubbleSeed(preference) ?? RECORD_GREEN;
  if (seed.toLowerCase() === RECORD_GREEN) return DEFAULT_RECORD[mode];
  if (mode === 'dark') {
    for (let step = 0; step <= 20; step += 1) {
      const record = toward(seed, 0, 0.2 + step * 0.04);
      if (contrastRatio(record, RECORD_INK_LIGHT) >= RECORD_MIN_CONTRAST) return { record, onRecord: RECORD_INK_LIGHT };
    }
    return { record: '#1f1f1f', onRecord: RECORD_INK_LIGHT };
  }
  const onRecord = contrastRatio(seed, RECORD_INK_DARK) >= contrastRatio(seed, RECORD_INK_LIGHT) ? RECORD_INK_DARK : RECORD_INK_LIGHT;
  for (let step = 0; step <= 20; step += 1) {
    const record = toward(seed, onRecord === RECORD_INK_DARK ? 255 : 0, step * 0.05);
    if (contrastRatio(record, onRecord) >= RECORD_MIN_CONTRAST) return { record, onRecord };
  }
  return DEFAULT_RECORD.light;
}

export function parseHoldToTalkExternalAction(payload: unknown): HoldToTalkOverlayAction | null {
  if (!payload || typeof payload !== 'object') return null;
  const kind = (payload as Record<string, unknown>).kind;
  if (
    kind === 'send'
    || kind === 'edit'
    || kind === 'cancel'
    || kind === 'interrupted'
    || kind === 'minimize'
  ) {
    return kind;
  }
  return null;
}

export function resolveHoldToTalkSpeechLocale(appLanguage: string, deviceLanguageTag?: string | null): string {
  return resolveFallbackSpeechLocale(appLanguage, deviceLanguageTag);
}
