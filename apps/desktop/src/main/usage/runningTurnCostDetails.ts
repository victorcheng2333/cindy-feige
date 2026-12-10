import type { AgentKind } from '@cindy/maker-core';
import type { UsageBillingSource, UsageCostRow } from '@cindy/maker-shared/usage-cost-details';
import { getModelPriceQuote } from '../../shared/modelPriceQuote.js';
import type { ModelPricingCatalog } from '../../shared/regionalMoney.js';
import { getClaudeSubscriptionValuePrice, getReferenceModelPricing } from './referenceModelPricingCore.js';
import { isAnthropicModel, normalizeModelIdForPricing } from './turnCostCalculator.js';
import { runningTurnCostRows, runningTurnTokens } from './runningTurnUsage.js';

function pricingAgent(agentKind: string | null | undefined): AgentKind | undefined {
  if (agentKind === 'cc') return 'claude-code';
  if (agentKind === 'codex' || agentKind === 'pi') return agentKind;
  return undefined;
}

function billingSourceOf(settledRows: readonly UsageCostRow[], providerId: string | null): UsageBillingSource {
  const settled = [...settledRows].reverse().find((row) => row.category === 'conversation' && !row.inProgress && row.billingSource);
  if (settled) {
    return {
      ...(settled.providerId ? { providerId: settled.providerId } : {}),
      ...(settled.providerName ? { providerName: settled.providerName } : {}),
      billingSource: settled.billingSource,
    };
  }
  return providerId ? { providerId } : {};
}

export function readRunningTurnCostRows(
  sessionId: string,
  session: { providerId?: string | null; agentKind?: string | null } | undefined,
  settledRows: readonly UsageCostRow[] = [],
): UsageCostRow[] {
  const tokens = runningTurnTokens(sessionId);
  if (!tokens?.length) return [];
  let pricing: ModelPricingCatalog;
  try {
    pricing = getReferenceModelPricing();
  } catch {
    return [];
  }
  const providerId = session?.providerId ?? null;
  const agent = pricingAgent(session?.agentKind);
  return runningTurnCostRows(
    tokens,
    (model) =>
      getModelPriceQuote(pricing, providerId, model, agent) ??
      (isAnthropicModel(normalizeModelIdForPricing(model)) ? getClaudeSubscriptionValuePrice(model, pricing) : undefined),
    billingSourceOf(settledRows, providerId),
  );
}
