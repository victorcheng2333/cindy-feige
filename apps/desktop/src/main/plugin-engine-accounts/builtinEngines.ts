/**
 * Built-in engines whose accounts live in the plugin engine account pool (2026-12-06: the built-in
 * Agy). The pool asks them what a plugin worker would answer — sign-in status, usage, sign-in and
 * its cancellation — for the agent's original login (no directory) or one Cindy-owned account
 * directory, so assignment, limits, weights, pauses, taken-out providers and switching follow the
 * same rules as plugin engines and the Claude Code / Codex pools.
 */
import type { GhostHarnessAccountStatus, GhostHarnessUsage } from '@cindy/plugin-protocol';

import type { PluginHarness, PluginHarnessUsageReadOptions } from '../cindy-brain/pluginHarnesses.js';

/** Plugin sign-in failures plus `duplicate`: the Google account is already in the pool. */
export type BuiltinEngineLoginResult =
  | { ok: true }
  | { ok: false; error: 'cancelled' | 'timeout' | 'busy' | 'unsupported' | 'failed' | 'duplicate' };

export interface BuiltinAccountEngine {
  /** Registry key, the engine key of its pool. */
  readonly key: string;
  /** The engine in the plugin harness shape; undefined while it cannot run (e.g. not installed). */
  describe(): PluginHarness | undefined;
  /** One-time moves of earlier account records into the pool; resolves once done for this owner. */
  prepare?(): Promise<void>;
  readStatus(accountDir: string | undefined): Promise<GhostHarnessAccountStatus | null>;
  readUsage(accountDir: string | undefined, options?: PluginHarnessUsageReadOptions): Promise<GhostHarnessUsage | null>;
  invalidateUsage(accountDir?: string): void;
  login(accountDir: string | undefined, methodId: string): Promise<BuiltinEngineLoginResult>;
  cancelLogin(accountDir: string | undefined): Promise<void>;
  /**
   * The account a provider of an earlier release stood for (one source per account): its tasks keep
   * that account after it joined the pool.
   */
  legacyAccount?(suffix: string): string | undefined;
  /**
   * The pool stopped using these accounts. A plugin keeps an account's folder for the history of its
   * old tasks; an engine whose history lives with the task deletes the sign-in instead.
   */
  removed?(accountDirs: readonly string[]): Promise<void>;
}

const engines = new Map<string, BuiltinAccountEngine>();

export function registerBuiltinAccountEngine(engine: BuiltinAccountEngine): () => void {
  engines.set(engine.key, engine);
  return () => {
    if (engines.get(engine.key) === engine) engines.delete(engine.key);
  };
}

export function builtinAccountEngine(key: string): BuiltinAccountEngine | undefined {
  return engines.get(key);
}

export function listBuiltinAccountEngines(): BuiltinAccountEngine[] {
  return [...engines.values()];
}
