import { expect, it } from 'vitest';
import { describeAntigravityCatalog, isAntigravityOrchestratorModel } from './models.js';

it('publishes ACP model IDs with only their discovered effort levels', () => {
  const models = [
    { id: 'gpt-oss-120b-medium', displayName: 'GPT-OSS 120B (Medium)' },
    { id: 'gemini-pro-orchestrator', displayName: 'Orchestrator (Carbon)' },
    { id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5' },
    { id: 'gemini-pro-orchestrator-neon', displayName: 'Orchestrator (Neon)' },
    { id: 'gemini-4-neon', displayName: 'Gemini 4 Neon' },
  ].map(model => ({ ...model, contextWindow: 0, efforts: [], defaultEffort: null, effortsUnknown: true }));
  const catalog = describeAntigravityCatalog(models, [
    'gemini-4-neon-high', 'gemini-4-neon-low',
    'claude-opus-5-5-low', 'claude-opus-5-5-medium', 'claude-opus-5-5-high',
    'gpt-oss-120b-medium', 'gemini-pro-orchestrator', 'gemini-pro-orchestrator-neon',
  ]);
  expect(catalog).toMatchObject([
    { id: 'gemini-4-neon', displayName: 'Gemini 4 Neon', efforts: ['low', 'high'], defaultEffort: 'high' },
    { id: 'gemini-pro-orchestrator-neon', efforts: [], defaultEffort: null },
    { id: 'claude-opus-5-5', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
    { id: 'gemini-pro-orchestrator', efforts: [], defaultEffort: null },
    { id: 'gpt-oss-120b-medium', efforts: [], defaultEffort: null },
  ]);
  expect(catalog.every(model => !model.effortsUnknown)).toBe(true);
});

it('identifies Antigravity orchestrator models by id or displayName', () => {
  expect(isAntigravityOrchestratorModel('gemini-pro-orchestrator')).toBe(true);
  expect(isAntigravityOrchestratorModel('custom-planner', 'Orchestrator (Neon)')).toBe(true);
  expect(isAntigravityOrchestratorModel('gemini-4-neon', 'Gemini 4 Neon')).toBe(false);
});
