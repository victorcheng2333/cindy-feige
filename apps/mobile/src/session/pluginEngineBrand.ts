import type { UnifiedMobilePluginEngineRow } from './pluginEngines';

export type PluginEngineBrand = 'grok' | 'claude' | 'openai' | 'gemini';

export function isGrokEngine(engine: { providerId?: string; name?: string | null }): boolean {
  return /grok/i.test(`${engine.providerId ?? ''} ${engine.name ?? ''}`);
}

export function pluginEngineRowBrand(row: Pick<UnifiedMobilePluginEngineRow, 'providerId' | 'modelId' | 'engineName'>): PluginEngineBrand | undefined {
  if (!isGrokEngine({ providerId: row.providerId, name: row.engineName })) return undefined;
  if (/^claude/i.test(row.modelId)) return 'claude';
  if (/^(?:gpt|o\d)/i.test(row.modelId)) return 'openai';
  if (/^gemini/i.test(row.modelId)) return 'gemini';
  return 'grok';
}
