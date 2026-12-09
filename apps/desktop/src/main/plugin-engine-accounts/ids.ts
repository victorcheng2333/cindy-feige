import { randomBytes } from 'node:crypto';

import { BUILTIN_AGY_ENGINE_KEY } from '../../shared/subscriptionAccounts.js';
import {
  parsePluginEngineProviderId,
  pluginEngineProviderId as pluginEngineAcpProviderId,
  type PluginEngineProviderRef as SharedPluginEngineProviderRef,
} from '../../shared/pluginEngineProviderId.js';

export { parsePluginEngineProviderId };

export interface PluginEngineProviderRef extends SharedPluginEngineProviderRef {
  builtin?: true;
}

export { BUILTIN_AGY_ENGINE_KEY };
const BUILTIN_AGY_PROVIDER_RE = /^antigravity(?:-([a-z0-9]{8}))?$/;

function parseBuiltinEngineProviderId(providerId: string): PluginEngineProviderRef | null {
  const match = BUILTIN_AGY_PROVIDER_RE.exec(providerId);
  if (!match) return null;
  return {
    providerId,
    engineKey: BUILTIN_AGY_ENGINE_KEY,
    ghostId: '_builtin',
    harnessId: 'antigravity',
    suffix: match[1] ?? null,
    builtin: true,
  };
}

export function parseAccountEngineProviderId(providerId: unknown): PluginEngineProviderRef | null {
  if (typeof providerId !== 'string') return null;
  return parseBuiltinEngineProviderId(providerId) ?? parsePluginEngineProviderId(providerId);
}

export function pluginEngineProviderId(engineKey: string, suffix: string | null = null): string {
  if (engineKey === BUILTIN_AGY_ENGINE_KEY) return suffix ? `antigravity-${suffix}` : 'antigravity';
  return pluginEngineAcpProviderId(engineKey, suffix);
}

export function newPluginEngineProviderSuffix(taken: ReadonlySet<string>): string {
  for (;;) {
    const suffix = Array.from(randomBytes(8), (byte) => 'abcdefghijklmnopqrstuvwxyz0123456789'[byte % 36]).join('');
    if (!taken.has(suffix)) return suffix;
  }
}
