import { findBaseModel, type AgentKind, type Catalog } from '@cindy/model-providers';

import { normalizeContextWindowBudget } from '../../shared/sessionContextWindowBudget.js';
import { findContextWindowModels, resolveRouteContextWindowBounds } from '../../shared/sessionContextWindow.js';
import type { SessionContextWindowBounds } from '../../shared/sessionContextWindowBounds.js';
import { resolveVerifiedContextWindow } from './catalog-to-descriptors.js';
import { readModelContextLimit } from './model-context-limit-store.js';
import type { ModelContextProviderResolver } from './routeModelEfforts.js';

export const REMOTE_CLAUDE_DEFAULT_CONTEXT_WINDOW = 1_000_000;
const OFFICIAL_CLAUDE_DEFAULT_CONTEXT_WINDOW = 400_000;
const CLAUDE_MODEL_ID_PATTERN = /^(?:anthropic\/)?claude-/i;
const SMALL_CLAUDE_MODEL_ID_PATTERN = /(?:^|[/-])haiku(?:$|[/-])|(?:^|\/)claude-3(?:[.-]|$)/i;

type SessionContextBudgetCatalog = Pick<Catalog, 'providers'> & Partial<Pick<Catalog, 'modelRegistry'>>;

export function resolveRemoteDefaultContextWindowBudget(
  catalog: SessionContextBudgetCatalog,
  agent: AgentKind,
  providerId: string | null | undefined,
  modelId: string,
): number | null {
  const rootId = modelId.replace(/\[1m\]$/i, '');
  const baseModel = catalog.modelRegistry ? findBaseModel(catalog.modelRegistry, rootId) : undefined;
  const isClaudeModel = baseModel
    ? baseModel.id.startsWith('anthropic/')
    : CLAUDE_MODEL_ID_PATTERN.test(rootId);
  if (!isClaudeModel) return null;
  const matchedProviders = providerId
    ? catalog.providers.filter(provider => provider.id === providerId && provider.routing[agent]?.disabled !== true)
    : [];
  const candidateProviders = matchedProviders.length > 0
    ? matchedProviders
    : catalog.providers.filter(provider => provider.routing[agent]?.disabled !== true);
  const matchingModels = candidateProviders.flatMap(provider => findContextWindowModels(provider, agent, modelId));
  if (matchingModels.some(model => (model.contextWindowMax ?? model.contextWindow) > OFFICIAL_CLAUDE_DEFAULT_CONTEXT_WINDOW)) {
    return REMOTE_CLAUDE_DEFAULT_CONTEXT_WINDOW;
  }
  if (
    matchingModels.length > 0
    && matchingModels.every(
      model => model.contextWindowVerified === true
        && (model.contextWindowMax ?? model.contextWindow) <= OFFICIAL_CLAUDE_DEFAULT_CONTEXT_WINDOW,
    )
  ) {
    return null;
  }
  const baseWindow = baseModel?.defaults.contextWindowMax ?? baseModel?.defaults.contextWindow;
  if (
    typeof baseWindow === 'number'
    && Number.isFinite(baseWindow)
    && baseWindow > 0
    && baseWindow <= OFFICIAL_CLAUDE_DEFAULT_CONTEXT_WINDOW
  ) {
    return null;
  }
  if (SMALL_CLAUDE_MODEL_ID_PATTERN.test(rootId)) return null;
  return REMOTE_CLAUDE_DEFAULT_CONTEXT_WINDOW;
}

export interface SessionContextBudgetOpts {
  contextWindowBudget?: number | null;
  agentKind: AgentKind | 'acp';
  providerId?: string | null;
  model?: string | null;
  agentDeviceId?: string | null;
  remoteHostId?: string | null;
}

export function contextWindowBudgetSettledElsewhere(opts: {
  agentDeviceId?: string | null;
  remoteHostId?: string | null;
}): boolean {
  return typeof opts.agentDeviceId === 'string' && opts.agentDeviceId.length > 0 && !opts.remoteHostId;
}

export interface SessionContextBudgetPorts {
  resolveContextProviderId: ModelContextProviderResolver;
  readSessionContextWindowBudget(sessionId: string): number | null;
  logger: { warn(message: string, fields?: Record<string, unknown>): void };
}

function tighterBudget(
  sessionBudget: number | null | undefined,
  modelLimit: number | null,
): number | null {
  const session = typeof sessionBudget === 'number' && Number.isFinite(sessionBudget) && sessionBudget > 0
    ? Math.round(sessionBudget) : null;
  if (session === null) return modelLimit;
  if (modelLimit === null) return session;
  return Math.min(session, modelLimit);
}

export function createSessionContextBudget(ports: SessionContextBudgetPorts) {
  async function readStoredSessionContextWindowBudget(sessionId: string): Promise<number | null> {
    try {
      return ports.readSessionContextWindowBudget(sessionId);
    } catch (error) {
      ports.logger.warn('stored session context window budget read failed', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  async function applySessionContextWindowBudgetToCreateOpts(
    sessionId: string,
    opts: SessionContextBudgetOpts,
    catalog: SessionContextBudgetCatalog,
  ): Promise<void> {
    if (opts.agentKind === 'acp') {
      delete opts.contextWindowBudget;
      return;
    }
    const explicitBudget = normalizeContextWindowBudget(opts.contextWindowBudget);
    const storedBudget = explicitBudget ?? normalizeContextWindowBudget(await readStoredSessionContextWindowBudget(sessionId));
    if (typeof opts.model !== 'string' || opts.model.length === 0) {
      delete opts.contextWindowBudget;
      return;
    }
    const settledElsewhere = contextWindowBudgetSettledElsewhere(opts);
    const requestedBudget = storedBudget
      ?? (settledElsewhere
        ? resolveRemoteDefaultContextWindowBudget(catalog, opts.agentKind, opts.providerId ?? null, opts.model)
        : null);
    if (requestedBudget === null) {
      delete opts.contextWindowBudget;
      return;
    }
    if (contextWindowBudgetSettledElsewhere(opts)) {
      opts.contextWindowBudget = requestedBudget;
      return;
    }
    const resolvedBudget = resolveConfiguredContextWindow(
      catalog, opts.agentKind, opts.providerId ?? null, opts.model, requestedBudget,
    );
    if (resolvedBudget !== null) opts.contextWindowBudget = resolvedBudget;
    else delete opts.contextWindowBudget;
  }

  function resolveConfiguredContextWindow(
    catalog: Pick<Catalog, 'providers'>,
    agent: AgentKind,
    providerId: string | null | undefined,
    modelId: string,
    sessionBudget?: number | null,
    verification?: 'required',
  ): number | null {
    const source = ports.resolveContextProviderId(catalog, agent, providerId, modelId);
    const modelLimit = source ? readModelContextLimit(agent, source, modelId) : null;
    const rows = catalog.providers
      .filter(provider => provider.id === source && provider.routing[agent]?.disabled !== true)
      .flatMap(provider => findContextWindowModels(provider, agent, modelId));
    if (rows.length === 1 && modelLimit !== null) {
      return tighterBudget(sessionBudget, modelLimit);
    }
    const declaredMax = rows.length === 1
      && typeof rows[0]!.contextWindowMax === 'number'
      && Number.isFinite(rows[0]!.contextWindowMax)
      && rows[0]!.contextWindowMax > 0
      ? Math.round(rows[0]!.contextWindowMax)
      : null;
    const requested = typeof sessionBudget === 'number' && Number.isFinite(sessionBudget) && sessionBudget > 0
      ? Math.round(sessionBudget) : null;
    const clampedByCatalog = requested !== null && declaredMax !== null
      ? Math.min(requested, declaredMax) : requested;
    const budget = tighterBudget(clampedByCatalog, modelLimit);
    const budgetValue = typeof budget === 'number' && Number.isFinite(budget) && budget > 0 ? budget : null;
    const verified = resolveVerifiedContextWindow(catalog, agent, source, modelId, budget);
    if (verified !== null) return verified;
    if (verification === 'required') {
      return rows.length === 1 && modelLimit !== null && budgetValue !== null ? budgetValue : null;
    }
    if (budgetValue === null) return null;
    return rows.length === 1 && rows[0]!.contextWindowVerified !== true ? budgetValue : null;
  }

  function contextWindowBudgetChangesEffectiveWindow(input: {
    catalog: SessionContextBudgetCatalog;
    agent: AgentKind;
    providerId: string | null | undefined;
    modelId: string;
    previous: number | null;
    next: number | null;
    settledElsewhere?: boolean;
  }): boolean {
    const effective = (budget: number | null) => {
      const resolved = resolveConfiguredContextWindow(
        input.catalog, input.agent, input.providerId, input.modelId, budget,
      );
      if (resolved !== null) return resolved;
      if (input.settledElsewhere !== true) return null;
      return normalizeContextWindowBudget(budget)
        ?? resolveRemoteDefaultContextWindowBudget(input.catalog, input.agent, input.providerId, input.modelId);
    };
    return effective(input.previous) !== effective(input.next);
  }

  function resolveSessionContextWindowBounds(input: {
    catalog: SessionContextBudgetCatalog;
    agent: AgentKind;
    providerId: string | null | undefined;
    modelId: string;
    budget?: number | null;
    budgetCustomized?: boolean;
    settledElsewhere?: boolean;
  }): SessionContextWindowBounds {
    const source = ports.resolveContextProviderId(
      input.catalog, input.agent, input.providerId, input.modelId,
    );
    const bounds = resolveRouteContextWindowBounds(input.catalog, input.agent, source, input.modelId);
    const rawModelLimit = source ? readModelContextLimit(input.agent, source, input.modelId) : null;
    const modelLimit = typeof rawModelLimit === 'number' && Number.isFinite(rawModelLimit) && rawModelLimit > 0
      ? rawModelLimit : null;
    const budget = typeof input.budget === 'number' && Number.isFinite(input.budget) && input.budget > 0
      ? Math.round(input.budget) : null;
    const defaultEffectiveWindow = resolveConfiguredContextWindow(
      input.catalog, input.agent, source, input.modelId, null,
    );
    const maxEffectiveWindow = bounds && modelLimit !== null
      ? modelLimit
      : resolveVerifiedContextWindow(
          input.catalog, input.agent, source, input.modelId, Number.MAX_SAFE_INTEGER,
        );
    const remoteDefault = input.settledElsewhere === true && defaultEffectiveWindow === null
      ? resolveRemoteDefaultContextWindowBudget(input.catalog, input.agent, input.providerId, input.modelId)
      : null;
    return {
      providerId: source,
      defaultWindow: bounds?.defaultWindow ?? remoteDefault,
      maxWindow: bounds?.maxWindow ?? remoteDefault,
      defaultEffectiveWindow: defaultEffectiveWindow ?? remoteDefault,
      maxEffectiveWindow: maxEffectiveWindow ?? remoteDefault,
      effectiveWindowsReported: true,
      modelLimit,
      budget,
      budgetCustomized: input.budgetCustomized === true,
    };
  }

  return { readStoredSessionContextWindowBudget, applySessionContextWindowBudgetToCreateOpts, resolveConfiguredContextWindow,
    contextWindowBudgetChangesEffectiveWindow, resolveSessionContextWindowBounds };
}
