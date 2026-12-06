/**
 * Provider ids of plugin engines: `acp-plugin:<plugin instance>:<engine id>` is the engine's own
 * provider; `…~<8 lowercase letters or digits>` is a separate provider the user took one of its
 * accounts out into (subscription-account-pools.md 插件引擎的账号). Engine ids never contain `~`, so
 * an older Cindy reads a taken-out provider as an engine it does not know and refuses it.
 */
import { randomBytes } from 'node:crypto';

import { ACP_PLUGIN_PROVIDER_PREFIX } from '@cindy/maker-core';

import { BUILTIN_AGY_ENGINE_KEY } from '../../shared/subscriptionAccounts.js';

import { ENGINE_KEY_RE, PROVIDER_SUFFIX_RE } from './store.js';

export interface PluginEngineProviderRef {
  providerId: string;
  /** `<plugin instance>:<engine id>`, the registry key. */
  engineKey: string;
  ghostId: string;
  harnessId: string;
  /** Null for the engine's own provider. */
  suffix: string | null;
  /** Non-null when this task pairs the harness with a Cindy host model provider (`…@<hostProviderId>`). */
  hostProviderId?: string;
  /** A built-in engine (the built-in Agy), not a plugin's. */
  builtin?: true;
}

/**
 * The built-in Agy's account pool (2026-12-06). Its providers keep their own ids — `antigravity`
 * and, for an account taken out of the pool, `antigravity-<8 lowercase letters or digits>` — so
 * tasks, routes and older clients keep naming them as before. No plugin instance starts with `_`.
 */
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

/** A provider whose accounts an engine account pool keeps: a plugin engine's or the built-in Agy's. */
export function parseAccountEngineProviderId(providerId: unknown): PluginEngineProviderRef | null {
  if (typeof providerId !== 'string') return null;
  return parseBuiltinEngineProviderId(providerId) ?? parsePluginEngineProviderId(providerId);
}

// eslint-disable-next-line no-control-regex
const HOST_PROVIDER_ID_RE = /^[^\s\u0000-\u001f\u007f@]{1,128}$/;

export function parsePluginEngineProviderId(providerId: unknown): PluginEngineProviderRef | null {
  if (typeof providerId !== 'string' || providerId.length > 300 || !providerId.startsWith(ACP_PLUGIN_PROVIDER_PREFIX)) return null;
  const raw = providerId.slice(ACP_PLUGIN_PROVIDER_PREFIX.length);
  const at = raw.indexOf('@');
  if (at >= 0) {
    const engineKey = raw.slice(0, at);
    const hostProviderId = raw.slice(at + 1);
    if (!ENGINE_KEY_RE.test(engineKey) || !HOST_PROVIDER_ID_RE.test(hostProviderId)) return null;
    const separator = engineKey.lastIndexOf(':');
    return {
      providerId,
      engineKey,
      ghostId: engineKey.slice(0, separator),
      harnessId: engineKey.slice(separator + 1),
      suffix: null,
      hostProviderId,
    };
  }
  const tilde = raw.lastIndexOf('~');
  const engineKey = tilde < 0 ? raw : raw.slice(0, tilde);
  const suffix = tilde < 0 ? null : raw.slice(tilde + 1);
  if (!ENGINE_KEY_RE.test(engineKey) || (suffix !== null && !PROVIDER_SUFFIX_RE.test(suffix))) return null;
  const engineSep = engineKey.lastIndexOf(':');
  return { providerId, engineKey, ghostId: engineKey.slice(0, engineSep), harnessId: engineKey.slice(engineSep + 1), suffix };
}

export function pluginEngineProviderId(engineKey: string, suffix: string | null = null): string {
  if (engineKey === BUILTIN_AGY_ENGINE_KEY) return suffix ? `antigravity-${suffix}` : 'antigravity';
  return `${ACP_PLUGIN_PROVIDER_PREFIX}${engineKey}${suffix ? `~${suffix}` : ''}`;
}

export function newPluginEngineProviderSuffix(taken: ReadonlySet<string>): string {
  for (;;) {
    const suffix = Array.from(randomBytes(8), (byte) => 'abcdefghijklmnopqrstuvwxyz0123456789'[byte % 36]).join('');
    if (!taken.has(suffix)) return suffix;
  }
}
