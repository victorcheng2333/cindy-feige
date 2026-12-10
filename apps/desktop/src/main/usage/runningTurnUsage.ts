import type { UsageBillingSource, UsageCostRow } from '@cindy/maker-shared/usage-cost-details';
import type { ModelPriceQuote } from '../../shared/regionalMoney.js';
import { computePriceQuoteTurnMoney } from './turnCostCalculator.js';

export interface MeteredModelTokens {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreateTokens: number;
}

interface Metering {
  epoch: string;
  models: Map<string, MeteredModelTokens>;
}

interface RunningTurnState {
  baseline: Metering | null;
  latest: Metering | null;
  carried: Map<string, MeteredModelTokens>;
  running: boolean;
}

export interface RunningTurnEvent {
  type: string;
  data?: unknown;
}

const TOKEN_KEYS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheCreateTokens'] as const;

const turns = new Map<string, RunningTurnState>();

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function emptyTokens(model: string): MeteredModelTokens {
  return { model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreateTokens: 0 };
}

function readMetering(value: unknown): Metering | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as { epoch?: unknown; models?: unknown };
  if (typeof raw.epoch !== 'string' || !Array.isArray(raw.models)) return null;
  const models = new Map<string, MeteredModelTokens>();
  for (const item of raw.models) {
    if (!item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const model = typeof row.model === 'string' && row.model ? row.model : 'unknown';
    const tokens = models.get(model) ?? emptyTokens(model);
    for (const key of TOKEN_KEYS) tokens[key] += count(row[key]);
    models.set(model, tokens);
  }
  return { epoch: raw.epoch, models };
}

function addInto(target: Map<string, MeteredModelTokens>, model: string, delta: Omit<MeteredModelTokens, 'model'>) {
  const tokens = target.get(model) ?? emptyTokens(model);
  for (const key of TOKEN_KEYS) tokens[key] += delta[key];
  target.set(model, tokens);
}

function meteringDelta(baseline: Metering | null, latest: Metering | null): Map<string, MeteredModelTokens> {
  const delta = new Map<string, MeteredModelTokens>();
  if (!latest) return delta;
  const start = baseline && baseline.epoch === latest.epoch ? baseline.models : new Map<string, MeteredModelTokens>();
  for (const [model, tokens] of latest.models) {
    const before = start.get(model);
    addInto(delta, model, {
      inputTokens: Math.max(0, tokens.inputTokens - (before?.inputTokens ?? 0)),
      outputTokens: Math.max(0, tokens.outputTokens - (before?.outputTokens ?? 0)),
      cacheReadTokens: Math.max(0, tokens.cacheReadTokens - (before?.cacheReadTokens ?? 0)),
      cacheCreateTokens: Math.max(0, tokens.cacheCreateTokens - (before?.cacheCreateTokens ?? 0)),
    });
  }
  return delta;
}

export function observeRunningTurnUsage(sessionId: string, event: RunningTurnEvent, terminal: boolean): void {
  const data = event.data && typeof event.data === 'object'
    ? event.data as { requestUsage?: unknown; isRunning?: unknown }
    : undefined;
  const metering = readMetering(data?.requestUsage);
  const state = turns.get(sessionId);
  if (event.type === 'done' || terminal) {
    turns.set(sessionId, { baseline: metering ?? state?.latest ?? state?.baseline ?? null, latest: null, carried: new Map(), running: false });
    return;
  }
  if (event.type !== 'status') return;
  const next: RunningTurnState = state ?? { baseline: null, latest: null, carried: new Map(), running: false };
  if (data?.isRunning === false) {
    next.running = false;
    turns.set(sessionId, next);
    return;
  }
  if (data?.isRunning !== true) return;
  if (!next.running && !next.latest) {
    next.carried = new Map();
    if (metering && (!next.baseline || next.baseline.epoch !== metering.epoch)) next.baseline = metering;
  }
  next.running = true;
  if (metering) {
    if (next.latest && next.latest.epoch !== metering.epoch) {
      for (const [model, tokens] of meteringDelta(next.baseline, next.latest)) addInto(next.carried, model, tokens);
      next.baseline = { epoch: metering.epoch, models: new Map() };
    }
    next.latest = metering;
  }
  turns.set(sessionId, next);
}

export function forgetRunningTurnUsage(sessionId: string): void {
  turns.delete(sessionId);
}

export function runningTurnTokens(sessionId: string): MeteredModelTokens[] | null {
  const state = turns.get(sessionId);
  if (!state?.running) return null;
  const total = new Map<string, MeteredModelTokens>();
  for (const [model, tokens] of state.carried) addInto(total, model, tokens);
  for (const [model, tokens] of meteringDelta(state.baseline, state.latest)) addInto(total, model, tokens);
  return [...total.values()].filter((tokens) => TOKEN_KEYS.some((key) => tokens[key] > 0));
}

export function runningTurnCostRows(
  tokens: readonly MeteredModelTokens[],
  quoteFor: (model: string) => ModelPriceQuote | undefined,
  source: UsageBillingSource,
): UsageCostRow[] {
  return tokens.flatMap((item) => {
    const quote = quoteFor(item.model);
    const money = computePriceQuoteTurnMoney(item, quote);
    if (!quote || !money || !(money.amount > 0) || (money.currency !== 'USD' && money.currency !== 'CNY')) return [];
    return [{
      billingSource: quote.source === 'subscription-reference' ? 'subscription' as const
        : quote.source === 'gateway' ? 'cindy-ai' as const : 'provider' as const,
      ...source,
      model: item.model,
      category: 'conversation' as const,
      inProgress: true as const,
      money: { amount: money.amount, currency: money.currency, approximate: true, kind: money.kind },
    }];
  });
}
