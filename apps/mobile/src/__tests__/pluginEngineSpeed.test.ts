import { expect, it, vi } from 'vitest';

vi.mock('@/i18n', () => ({ i18n: { t: (key: string) => key } }));

import { buildRemoteCreateSessionOptions, sessionFromCreateResult, type NewSessionDraft } from '@/session/newSession';
import {
  normalizePluginEngines,
  normalizePluginEngineSwitchIntent,
  pluginEngineSpeedChoices,
  resolveNewSessionPluginEngineSelection,
} from '@/session/pluginEngines';

const GROK = 'acp-plugin:_ns__local__grok-build-acp:grok-build';
const catalog = (speeds?: unknown) => normalizePluginEngines([{
  key: 'grok', providerId: GROK, name: 'Grok', availability: { state: 'available' },
  models: [{ id: 'grok-4.7', displayName: 'Grok 4.7', efforts: ['high'], ...(speeds ? { speeds } : {}) }],
  permissionModes: [{ id: 'ask', displayName: 'Ask' }], defaultPermissionMode: 'ask',
}]);
const pick = (engines: ReturnType<typeof catalog>, fastMode?: boolean) =>
  resolveNewSessionPluginEngineSelection(engines, { providerId: GROK, modelId: 'grok-4.7', ...(fastMode === undefined ? {} : { fastMode }) }, 'ask');

it('reads the speeds a computer offers and ignores unknown ones', () => {
  expect(catalog(['standard', 'fast', 'warp'])[0]!.models[0]!.speeds).toEqual(['standard', 'fast']);
  expect(pluginEngineSpeedChoices(catalog(['standard'])[0]!.models[0])).toEqual([]);
});

it('starts in standard mode and only uses fast mode when the model offers it', () => {
  expect(pick(catalog(['standard', 'fast']))?.fastMode).toBe(false);
  expect(pick(catalog(['standard', 'fast']), true)?.fastMode).toBe(true);
  expect(pick(catalog(), true)?.fastMode).toBe(false);
});

it('creates the task with the chosen speed', () => {
  const draft = {
    agentKind: 'claude-code', workspaceKind: 'dialogue', workingDir: '', model: 'x', providerId: null, effort: '', permissionMode: 'ask',
    fastMode: false, firstMessage: 'hi', pluginEngine: { providerId: GROK, model: 'grok-4.7', effort: 'high', fastMode: true, permissionMode: 'ask' },
  } as NewSessionDraft;
  expect(buildRemoteCreateSessionOptions(draft)).toMatchObject({ agentKind: 'acp', fastMode: true });
  expect(sessionFromCreateResult({ sessionId: 's', agentKind: 'acp' } as any, draft).fastMode).toBe(true);
  expect(buildRemoteCreateSessionOptions({ ...draft, pluginEngine: { ...draft.pluginEngine!, fastMode: undefined } })).toMatchObject({ fastMode: false });
});

it('keeps the speed of a switch that is still waiting', () => {
  const intent = { targetAgentKind: 'acp', providerId: GROK, model: 'grok-4.7' };
  expect(normalizePluginEngineSwitchIntent({ ...intent, fastMode: true })).toMatchObject({ fastMode: true });
  expect(normalizePluginEngineSwitchIntent({ ...intent, fastMode: false })).not.toHaveProperty('fastMode');
});
