import type { ModelCompactionPolicy } from '@cindy/maker-core';
import { findBaseModel, type AgentKind, type Catalog } from '@cindy/model-providers';

import { normalizeContextWindowBudget } from '../../shared/sessionContextWindowBudget.js';
import { isProviderShareAgentDeviceId } from '../../shared/providerShare.js';
import {
  findContextWindowModels,
  resolveConfiguredContextWindowValue,
  resolveConfiguredMaxEffectiveWindow,
  resolveRouteContextWindowBounds,
} from '../../shared/sessionContextWindow.js';
import type { SessionContextWindowBounds } from '../../shared/sessionContextWindowBounds.js';
import { readModelCompactionPct, readModelContextLimit } from './model-context-limit-store.js';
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
  compactionPolicy?: ModelCompactionPolicy;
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

export function resolveProviderShareClientBudget(input: {
  agentDeviceId: string | null | undefined;
  agentKind: AgentKind;
  providerId: string | null | undefined;
  model: string;
  sessionBudget?: number | null;
  workingBudget?: number | null;
}): number | null {
  if (!isProviderShareAgentDeviceId(input.agentDeviceId) || !input.providerId) return null;
  const explicit = normalizeContextWindowBudget(input.workingBudget)
    ?? normalizeContextWindowBudget(input.sessionBudget);
  if (explicit !== null) return explicit;
  return normalizeContextWindowBudget(
    readModelContextLimit(input.agentKind, input.providerId, input.model, input.agentDeviceId),
  );
}

export interface SessionContextBudgetPorts {
  resolveContextProviderId: ModelContextProviderResolver;
  readSessionContextWindowBudget(sessionId: string): number | null;
  isSubscriptionAccountPoolProvider?: (providerId: string) => boolean;
  logger: { warn(message: string, fields?: Record<string, unknown>): void };
}

export function createSessionContextBudget(ports: SessionContextBudgetPorts) {
  function allowsCustomModelLimitForProvider(providerId: string | null | undefined): boolean {
    if (!providerId || !ports.isSubscriptionAccountPoolProvider) return true;
    try {
      return !ports.isSubscriptionAccountPoolProvider(providerId);
    } catch (error) {
      ports.logger.warn('subscription account pool provider check failed', {
        providerId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }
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
    if (typeof opts.model !== 'string' || opts.model.length === 0) {
      delete opts.contextWindowBudget;
      return;
    }
    const explicitBudget = normalizeContextWindowBudget(opts.contextWindowBudget);
    const requestedBudget = explicitBudget
      ?? normalizeContextWindowBudget(await readStoredSessionContextWindowBudget(sessionId))
      ?? (contextWindowBudgetSettledElsewhere(opts) && !isProviderShareAgentDeviceId(opts.agentDeviceId)
        ? resolveRemoteDefaultContextWindowBudget(catalog, opts.agentKind, opts.providerId ?? null, opts.model)
        : null);
    if (contextWindowBudgetSettledElsewhere(opts)) {
      const remoteScope = isProviderShareAgentDeviceId(opts.agentDeviceId) ? opts.agentDeviceId : null;
      const effectiveBudget = remoteScope
        ? (resolveProviderShareClientBudget({
            agentDeviceId: remoteScope,
            agentKind: opts.agentKind,
            providerId: opts.providerId,
            model: opts.model,
            sessionBudget: requestedBudget,
          }) ?? requestedBudget)
        : requestedBudget;
      if (effectiveBudget !== null) opts.contextWindowBudget = effectiveBudget;
      else delete opts.contextWindowBudget;
      if (remoteScope && opts.compactionPolicy === undefined && opts.providerId) {
        const clientPct = readModelCompactionPct(opts.providerId, opts.model, remoteScope);
        opts.compactionPolicy = clientPct !== null
          ? { mode: 'pct', pct: clientPct }
          : { mode: 'native' };
      }
      return;
    }
    if (requestedBudget === null) {
      delete opts.contextWindowBudget;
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
    options?: { ignoreHostModelLimit?: boolean },
  ): number | null {
    const source = ports.resolveContextProviderId(catalog, agent, providerId, modelId);
    const modelLimit = options?.ignoreHostModelLimit === true
      ? null
      : (source ? readModelContextLimit(agent, source, modelId) : null);
    const allowCustomModelLimitOverride = allowsCustomModelLimitForProvider(source);
    return resolveConfiguredContextWindowValue({
      catalog,
      agent,
      sourceProviderId: source,
      modelId,
      sessionBudget,
      modelLimit,
      verification,
      allowCustomModelLimitOverride,
    });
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
    const allowCustomModelLimitOverride = allowsCustomModelLimitForProvider(source);
    const bounds = resolveRouteContextWindowBounds(
      input.catalog,
      input.agent,
      source,
      input.modelId,
      'catalog',
      { allowCustomModelLimitOverride },
    );
    const rawModelLimit = source ? readModelContextLimit(input.agent, source, input.modelId) : null;
    const modelLimit = typeof rawModelLimit === 'number' && Number.isFinite(rawModelLimit) && rawModelLimit > 0
      ? Math.round(rawModelLimit) : null;
    const budget = typeof input.budget === 'number' && Number.isFinite(input.budget) && input.budget > 0
      ? Math.round(input.budget) : null;
    const defaultEffectiveWindow = resolveConfiguredContextWindow(
      input.catalog, input.agent, source, input.modelId, null,
    );
    const maxEffectiveWindow = resolveConfiguredMaxEffectiveWindow({
      catalog: input.catalog,
      agent: input.agent,
      sourceProviderId: source,
      modelId: input.modelId,
      modelLimit,
      allowCustomModelLimitOverride,
    });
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
