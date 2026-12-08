import type { GhostHarnessAccountStatus, GhostHarnessUsage } from '@cindy/plugin-protocol';

import type { PluginHarness, PluginHarnessUsageReadOptions } from '../cindy-brain/pluginHarnesses.js';

export type BuiltinEngineLoginResult =
  | { ok: true }
  | { ok: false; error: 'cancelled' | 'timeout' | 'busy' | 'unsupported' | 'failed' | 'duplicate' };

export interface BuiltinAccountEngine {
  readonly key: string;
  describe(): PluginHarness | undefined;
  prepare?(): Promise<void>;
  readStatus(accountDir: string | undefined): Promise<GhostHarnessAccountStatus | null>;
  readUsage(accountDir: string | undefined, options?: PluginHarnessUsageReadOptions): Promise<GhostHarnessUsage | null>;
  invalidateUsage(accountDir?: string): void;
  login(accountDir: string | undefined, methodId: string): Promise<BuiltinEngineLoginResult>;
  cancelLogin(accountDir: string | undefined): Promise<void>;
  legacyAccount?(suffix: string): string | undefined;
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
