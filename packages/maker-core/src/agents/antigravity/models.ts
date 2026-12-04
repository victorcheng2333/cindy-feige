import type { ModelDescriptor } from '../../types/capabilities.js';
import type { Effort } from '../../types/common.js';

export const AGY_EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const satisfies readonly Effort[];

/** Returns true when an Antigravity model ID or display name represents an Orchestrator planner. */
export function isAntigravityOrchestratorModel(modelId: string, displayName?: string): boolean {
  return /\borchestrator\b/i.test(modelId) || /\borchestrator\b/i.test(displayName ?? '');
}

function antigravityModelSortTier(model: Pick<ModelDescriptor, 'id' | 'displayName'>): number {
  const id = model.id.toLowerCase();
  const orch = isAntigravityOrchestratorModel(model.id, model.displayName);
  if (!orch && /^gemini-4-neon\b/.test(id)) return 0;
  if (!orch && /^gemini-4-hydrogen\b/.test(id)) return 1;
  if (orch && /\bneon\b/.test(id)) return 2;
  if (!orch && /^claude-opus-5-5\b/.test(id)) return 3;
  if (!orch && /^claude-sonnet-5-5\b/.test(id)) return 4;
  if (orch) return 5;
  return 6;
}

/** Places primary flagship models and Orchestrator planners at the top while keeping native tie order. */
export function sortAntigravityCatalogModels(models: readonly ModelDescriptor[]): ModelDescriptor[] {
  return models
    .map((model, index) => ({ model, index, tier: antigravityModelSortTier(model) }))
    .sort((a, b) => a.tier - b.tier || a.index - b.index)
    .map(entry => entry.model);
}

/** Prefer exact native IDs, including fixed models whose name ends with an effort. */
export function resolveAntigravityModel(
  model: string,
  offered: readonly ModelDescriptor[],
): { model: string; effort?: Effort } {
  if (offered.some(entry => entry.id === model)) return { model };
  const effort = AGY_EFFORTS.find(level => model.endsWith(`-${level}`));
  if (effort) {
    const base = model.slice(0, -effort.length - 1);
    if (offered.some(entry => entry.id === base)) return { model: base, effort };
  }
  return { model };
}

export function describeAntigravityCatalog(
  offered: readonly ModelDescriptor[],
  variantIds: readonly string[],
): ModelDescriptor[] {
  const byModel = new Map<string, Effort[]>();
  const fixedIds = new Set<string>();
  for (const variantId of variantIds) {
    const { model, effort } = resolveAntigravityModel(variantId, offered);
    if (model === variantId) fixedIds.add(model);
    if (!effort) continue;
    const levels = byModel.get(model) ?? [];
    if (!levels.includes(effort)) levels.push(effort);
    byModel.set(model, levels);
  }
  const enriched = offered.map(entry => {
    const variants = byModel.get(entry.id);
    if (!entry.effortsUnknown || (!variants && !fixedIds.has(entry.id))) return entry;
    const { effortsUnknown: _unknown, ...model } = entry;
    return {
      ...model,
      efforts: variants ? AGY_EFFORTS.filter(level => variants.includes(level)) : [],
      // Variant order is presentation order. The selected model still uses the
      // active ACP value above; other models use Cindy's balanced default if offered.
      defaultEffort: variants?.includes('medium') ? 'medium' : variants?.[0] ?? null,
    };
  });
  return sortAntigravityCatalogModels(enriched);
}
