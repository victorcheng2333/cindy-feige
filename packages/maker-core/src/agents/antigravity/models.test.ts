import { expect, it } from 'vitest';
import { describeAntigravityCatalog, isAntigravityOrchestratorModel } from './models.js';

// The ACP model selector uses a base ID for multi-effort models, and the
// unchanged CLI ID for singletons such as GPT-OSS.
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
    // Unit regression: Agy advertises Opus Low first. That list order is not the default.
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

// 测试价值
// - 生产入口与可观察结果：isAntigravityOrchestratorModel；验证识别 Agy 编排器模型与非编排器模型。
// - Bug／规则依据：统一模型选择器需要区分 Orchestrator 家族与普通单模型以便展示 Orch 徽标及执行模型状态。
// - 现有覆盖缺口：models.test.ts 原用例未校验 Orchestrator 身份判断与主力排序边界。
// - 最小失败输入：displayName 为 'Orchestrator (Neon)' 或 modelId 为 'gemini-4-neon'。
// - tier：unit（纯函数断言）。
it('identifies Antigravity orchestrator models by id or displayName', () => {
  expect(isAntigravityOrchestratorModel('gemini-pro-orchestrator')).toBe(true);
  expect(isAntigravityOrchestratorModel('custom-planner', 'Orchestrator (Neon)')).toBe(true);
  expect(isAntigravityOrchestratorModel('gemini-4-neon', 'Gemini 4 Neon')).toBe(false);
});
