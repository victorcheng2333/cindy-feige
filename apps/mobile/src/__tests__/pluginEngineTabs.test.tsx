// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const shown = vi.hoisted(() => ({ view: null as any }));
vi.mock('@/session/UnifiedModelPickerView', () => ({ UnifiedModelPickerView: (props: any) => { shown.view = props; return null; } }));

import { pluginEngineRowBrand } from '@/session/pluginEngineBrand';
import { pluginEngineTabs } from '@/session/pluginEngineTabs';
import { UnifiedModelPickerTabs } from '@/session/UnifiedModelPickerTabs';

const GROK = 'acp-plugin:_ns__local__grok-build-acp:grok-build';
const row = (modelId: string, extra: object = {}) => ({
  key: modelId, providerId: GROK, modelId, title: modelId, engineName: 'Grok', subtitle: 'Long English description',
  quotaLabel: '7天 · 99%', effort: 'high', efforts: ['low', 'high'], effortLabel: '高', selected: false, disabled: false, ...extra,
});
const grokGroup = (rows = [row('grok-4.7'), row('claude-sonnet-5-6')]) => ({
  key: 'grok', providerId: GROK, choiceKey: GROK, title: 'Grok', quota: { remaining: 99 }, rows,
});
const claudeGroup = { key: 'claude', title: 'Claude', rows: [{ key: 'opus' }] };

let root: ReturnType<typeof createRoot>;
const onBrowseAgent = vi.fn(async () => {});
const render = (extra: object = {}) => act(async () => root.render(createElement(UnifiedModelPickerTabs, {
  visible: true, agents: ['claude-code', 'codex'], browsingAgent: 'claude-code', onBrowseAgent,
  groups: [claudeGroup], pluginEngines: { groups: [grokGroup()], onSelect: vi.fn() }, ...extra,
} as any)));
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement('div'));
  onBrowseAgent.mockClear();
});
afterEach(() => act(() => root.unmount()));

it('keeps Grok out of the Claude tab and gives it a tab of its own', async () => {
  await render();
  expect(shown.view.pluginTabs).toMatchObject({ active: null, tabs: [{ label: 'Grok' }] });
  expect(shown.view.groups).toEqual([claudeGroup]);
  expect(shown.view.pluginEngines.groups).toEqual([]);

  await act(async () => shown.view.pluginTabs.onSelect(shown.view.pluginTabs.tabs[0].key));
  expect(shown.view.groups).toEqual([]);
  const rows = shown.view.pluginEngines.groups[0].rows;
  expect(rows.map((item: any) => item.title)).toEqual(['grok-4.7', 'claude-sonnet-5-6']);
  expect(rows[0]).not.toHaveProperty('subtitle');
  expect(rows[0]).not.toHaveProperty('quotaLabel');

  await act(async () => shown.view.onBrowseAgent('claude-code'));
  expect(onBrowseAgent).toHaveBeenCalledWith('claude-code');
  expect(shown.view.groups).toEqual([claudeGroup]);
});

it('opens on Grok when the task runs on it, and again after closing on another tab', async () => {
  const running = { pluginEngines: { groups: [grokGroup([row('grok-4.7', { selected: true })])], onSelect: vi.fn() } };
  await render(running);
  expect(shown.view.pluginTabs.active).toBe('grok-build-acp:grok-build');
  await act(async () => shown.view.onBrowseAgent('codex'));
  expect(shown.view.pluginTabs.active).toBeNull();
  await render({ ...running, visible: false });
  await render(running);
  expect(shown.view.pluginTabs.active).toBe('grok-build-acp:grok-build');
});

it('opens on the plugin engine when nothing else is available', async () => {
  await render({ groups: [] });
  expect(shown.view.pluginTabs.active).toBe('grok-build-acp:grok-build');
  await render({ groups: [], loading: true });
  expect(shown.view.pluginTabs.active).toBeNull();
});

it('shares one tab between computers and marks each model with its own family', () => {
  const remote = { ...grokGroup(), key: 'remote', providerId: 'acp-plugin:grok-build-acp:grok-build', deviceId: 'mac-b', title: 'Grok · M1Max' };
  expect(pluginEngineTabs([remote, grokGroup()] as any)).toEqual([{ key: 'grok-build-acp:grok-build', label: 'Grok' }]);
  const brand = (modelId: string) => pluginEngineRowBrand({ providerId: GROK, modelId, engineName: 'Grok' });
  expect(['grok-4.7', 'composer-2.5', 'claude-sonnet-5-6', 'gpt-6.2-sol', 'gemini-4-pro'].map(brand)).toEqual(['grok', 'grok', 'claude', 'openai', 'gemini']);
  expect(pluginEngineRowBrand({ providerId: 'acp-plugin:demo:acp', modelId: 'claude-x', engineName: 'Demo' })).toBeUndefined();
});

it('uses the short Agy name so the tab is not cut off', () => {
  const providerId = 'acp-plugin:_ns__local__agy:agy';
  const group = { key: 'agy', providerId, choiceKey: providerId, title: 'Google Gemini', rows: [row('gemini', { providerId, engineName: 'Google Gemini' })] };
  expect(pluginEngineTabs([group] as any).map((tab) => tab.label)).toEqual(['Agy']);
  expect(pluginEngineTabs([group] as any, ['antigravity']).map((tab) => tab.label)).toEqual(['Google Gemini']);
});
