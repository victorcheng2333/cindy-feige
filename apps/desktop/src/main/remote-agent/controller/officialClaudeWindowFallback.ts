import { providerCatalogId, type AgentKind, type ProviderView } from '@cindy/model-providers';
import { getCindyModelContextWindow } from '../../maker-host/active-catalog.js';
import { findContextWindowModels } from '../../../shared/sessionContextWindow.js';

export function resolveOfficialClaudeWindowFallback(
  provider: ProviderView,
  agentKind: AgentKind,
  modelId: string,
  workingBudget?: number | null,
): number | null {
  if (agentKind !== 'claude-code' || provider.auth?.method !== 'oauth' || providerCatalogId(provider) !== 'anthropic') return null;
  if (provider.routing[agentKind]?.disabled === true) return null;
  const rows = findContextWindowModels(provider, agentKind, modelId);
  if (rows.length !== 1 || rows[0]!.contextWindowVerified === true) return null;
  const official = getCindyModelContextWindow(rows[0]!.id);
  if (official === null) return null;
  const limits = [official, rows[0]!.contextWindow, rows[0]!.contextWindowMax, workingBudget]
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0);
  return Math.min(...limits);
}
