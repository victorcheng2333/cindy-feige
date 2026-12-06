import type { StartSessionOptions } from '@cindy/maker-core';
import { describe, expect, it, vi } from 'vitest';

import { applyHostedContextWindowBudget, type HostedContextWindowBudgetDeps } from '../host/hostedContextWindowBudget';

// 被控端把对方带来的档位按本机线路收敛后才交给引擎。unit：收敛函数是注入的端口，这里只验证
// 「用本机绑定的线路去收敛、收敛结果原样落到启动参数、不带或收敛不出值时不留字段」。
describe('applyHostedContextWindowBudget', () => {
  const catalog = { providers: [] };
  const deps = (settled: number | null, sessionProvider: string | null = 'anthropic') => {
    const settle = vi.fn<HostedContextWindowBudgetDeps['settle']>(async (_sessionId, opts) => {
      if (settled === null) delete opts.contextWindowBudget;
      else opts.contextWindowBudget = settled;
    });
    return { settle, value: { catalog: () => catalog, sessionProvider: () => sessionProvider, settle } };
  };
  const startOpts = (): StartSessionOptions => ({ workingDir: '/shadow', model: 'claude-opus-5-5', providerId: 'anthropic-controller-id' });

  it('settles the forwarded budget against this computer’s bound route', async () => {
    const { settle, value } = deps(1_000_000);
    const opts = startOpts();
    await applyHostedContextWindowBudget(
      { kind: 'claude-code', hostSessionId: 'host-1', options: { contextWindowBudget: 1_000_000 } }, opts, value);
    expect(settle).toHaveBeenCalledWith('host-1', {
      agentKind: 'claude-code', model: 'claude-opus-5-5', providerId: 'anthropic', contextWindowBudget: 1_000_000,
    }, catalog);
    expect(opts.contextWindowBudget).toBe(1_000_000);
  });

  it('falls back to the requested route when nothing is bound and keeps the clamped value', async () => {
    const { settle, value } = deps(400_000, null);
    const opts = startOpts();
    await applyHostedContextWindowBudget(
      { kind: 'claude-code', hostSessionId: 'host-2', options: { contextWindowBudget: 4_000_000 } }, opts, value);
    expect(settle.mock.calls[0]![1].providerId).toBe('anthropic-controller-id');
    expect(opts.contextWindowBudget).toBe(400_000);
  });

  it('leaves no budget when the controller sent none or this computer cannot settle it', async () => {
    const none = deps(1_000_000);
    const withoutBudget = { ...startOpts(), contextWindowBudget: 123_456 };
    await applyHostedContextWindowBudget({ kind: 'claude-code', hostSessionId: 'host-3', options: {} }, withoutBudget, none.value);
    expect(none.settle).not.toHaveBeenCalled();
    expect('contextWindowBudget' in withoutBudget).toBe(false);

    const unsettled = startOpts();
    await applyHostedContextWindowBudget(
      { kind: 'claude-code', hostSessionId: 'host-4', options: { contextWindowBudget: 1_000_000 } }, unsettled, deps(null).value);
    expect('contextWindowBudget' in unsettled).toBe(false);
  });
});
