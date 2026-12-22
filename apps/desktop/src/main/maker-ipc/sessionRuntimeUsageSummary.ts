import { eq } from 'drizzle-orm';
import type { ModelPricingCatalog, RegionalMoney } from '../../shared/regionalMoney.js';
import type { CurrentDbClientSnapshot } from '../localDb/client/current.js';
import { sessions } from '../localDb/schema.js';
import { createSessionTurnEstimator } from '../usage/sessionEstimatedValue.js';
import {
  readPluginSessionDailyTokens,
  readPluginSessionMessageRows,
  recordedSessionCosts,
  resolvePluginSessionCostUsage,
  resolvePluginSessionTokenUsage,
  summarizePluginSessionMessages,
  type PluginSessionCostBasis,
} from './pluginTaskCore.js';

export interface SessionRuntimeUsageMoney {
  amount: number;
  currency: 'CNY' | 'USD';
  approximate: boolean;
}

export interface SessionRuntimeUsageSummary {
  scope: 'session-total';
  tokens: number | null;
  costUSD: number | null;
  recordedCosts: {
    actual: SessionRuntimeUsageMoney[];
    estimated: SessionRuntimeUsageMoney[];
    total: SessionRuntimeUsageMoney | null;
  };
  approximate: boolean;
  costBasis: PluginSessionCostBasis;
  contextTokens?: number;
  contextWindow?: number;
  userTurns?: number;
}

export interface SessionRuntimeUsageDeps {
  getCurrentDbClientSnapshot(): CurrentDbClientSnapshot | null;
  getSession(sessionId: string): {
    getUsageSnapshot?(): { contextTokens?: number; contextWindow?: number } | null | undefined;
  } | null | undefined;
  readGatewayPricing?: () => Promise<ModelPricingCatalog | null> | ModelPricingCatalog | null;
  hasCustomContextWindowBudget?: (sessionId: string) => boolean;
}

function readCustomBudgetFlag(check: ((sessionId: string) => boolean) | undefined, sessionId: string): boolean {
  if (!check) return false;
  try {
    return check(sessionId) === true;
  } catch {
    return true;
  }
}

export async function readSessionRuntimeUsageSummary(
  sessionId: string,
  deps: SessionRuntimeUsageDeps,
): Promise<SessionRuntimeUsageSummary | null> {
  const snapshot = deps.getCurrentDbClientSnapshot();
  if (!snapshot) return null;
  const db = snapshot.client.drizzle;
  const [[row], dailyTokensBySession, messageRowsBySession, gatewayPricing] = await Promise.all([
    db.select({
      totalTokenUsage: sessions.totalTokenUsage,
      totalCostUsd: sessions.totalCostUsd,
      totalCostUsdIsApproximate: sessions.totalCostUsdIsApproximate,
      totalCostCurrency: sessions.totalCostCurrency,
      totalCostAmount: sessions.totalCostAmount,
      totalCostIsApproximate: sessions.totalCostIsApproximate,
      contextWindow: sessions.contextWindow,
      contextWindowRuntime: sessions.contextWindowRuntime,
      contextTokens: sessions.contextTokens,
      clearedAt: sessions.clearedAt,
      model: sessions.model,
      providerId: sessions.providerId,
      agentKind: sessions.agentKind,
      parentSessionId: sessions.parentSessionId,
      forkedAtMessageId: sessions.forkedAtMessageId,
      pendingModelChoice: sessions.pendingModelChoice,
    }).from(sessions).where(eq(sessions.id, sessionId)).limit(1),
    readPluginSessionDailyTokens(db, [sessionId]),
    readPluginSessionMessageRows(db, [sessionId]),
    Promise.resolve(deps.readGatewayPricing?.()).catch(() => null),
  ]);
  if (!row || deps.getCurrentDbClientSnapshot() !== snapshot) return null;
  const rows = messageRowsBySession.get(sessionId) ?? [];
  const estimateTurn = createSessionTurnEstimator();
  const estimates: RegionalMoney[] = [];
  const summary = summarizePluginSessionMessages(rows, {
    gatewayPricing,
    onVisibleAssistant: (meta, createdAt) => estimates.push(...estimateTurn(meta, createdAt)),
    sessionContext: {
      ...row,
      hasCustomContextWindowBudget: readCustomBudgetFlag(deps.hasCustomContextWindowBudget, sessionId),
    },
  });
  const cost = resolvePluginSessionCostUsage(row, summary);
  const sample = deps.getSession(sessionId)?.getUsageSnapshot?.();
  const reported =
    sample &&
    Number.isSafeInteger(sample.contextTokens) &&
    (sample.contextTokens as number) > 0 &&
    Number.isSafeInteger(sample.contextWindow) &&
    (sample.contextWindow as number) > 0
      ? { contextTokens: sample.contextTokens as number, contextWindow: sample.contextWindow as number }
      : null;
  const contextTokens = reported?.contextTokens ?? row.contextTokens;
  const contextWindow = reported?.contextWindow ?? (row.contextWindowRuntime || row.contextWindow);
  const context =
    !row.pendingModelChoice &&
    typeof contextTokens === 'number' &&
    Number.isSafeInteger(contextTokens) &&
    contextTokens > 0 &&
    typeof contextWindow === 'number' &&
    Number.isSafeInteger(contextWindow) &&
    contextWindow > 0
      ? { contextTokens, contextWindow }
      : {};
  const userTurns = rows.filter((entry) => entry.role === 'user' && entry.rewindAt == null).length;
  return {
    scope: 'session-total',
    ...context,
    tokens: resolvePluginSessionTokenUsage(row.totalTokenUsage, dailyTokensBySession.get(sessionId), summary.tokens),
    costUSD: cost.costUSD,
    recordedCosts: recordedSessionCosts(row, estimates),
    approximate: cost.approximate,
    costBasis: cost.costBasis,
    userTurns,
  };
}
