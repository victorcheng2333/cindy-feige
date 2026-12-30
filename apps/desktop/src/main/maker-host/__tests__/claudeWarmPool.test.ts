import type {
  ClaudeHostedWarmSlotInstance,
} from '@cindy/maker-core';
import {
  applyClaudeContextWindow,
  claimClaudeHostedWarmSlot,
  claudeHostedWarmFingerprintParts,
  computeClaudeHostedWarmFingerprint,
  createClaudeWarmSlotDelegate,
  diffClaudeHostedWarmFingerprintParts,
  hasUnsupportedClaimHookSettings,
} from '@cindy/maker-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseSubscriptionAccountCommand } from '../../subscription-accounts/commands.js';
import { normalizePoolFile } from '../../subscription-accounts/store.js';
import {
  CLAUDE_WARM_DEFAULT_MAX_SLOTS,
  ClaudeHostedWarmPool,
} from '../claude-warm-pool.js';
import { buildWarmHostedClaudeEnv, normalizeWarmClaudeAccountId } from '../claude-warm-host.js';

interface FakeSlot {
  instance: ClaudeHostedWarmSlotInstance;
  closed: boolean;
  triggerExit: () => void;
  setMcpCalls: Array<Record<string, unknown>>;
}

function makeFakeSlot(
  accountId: string,
  slotId: string,
  options?: {
    claimBehavior?: 'ok' | 'refuse' | 'option-not-applied' | 'mcp-fail';
    sessionId?: string;
  },
): FakeSlot {
  let alive = true;
  let closed = false;
  let resolveExit!: () => void;
  const exited = new Promise<void>((resolve) => { resolveExit = resolve; });
  const setMcpCalls: Array<Record<string, unknown>> = [];
  let binding: Parameters<ClaudeHostedWarmSlotInstance['bindDelegate']>[0] | null = null;

  const claimedPromise = (() => {
    const behavior = options?.claimBehavior ?? 'ok';
    if (behavior === 'refuse') {
      const p = Promise.reject(new Error('cwd_not_found: missing'));
      p.catch(() => undefined);
      return p;
    }
    if (behavior === 'option-not-applied') {
      const err = Object.assign(new Error('option_not_applied: model rejected'), {
        claim: { cwd: '/shadow', sessionId: options?.sessionId ?? 'sid-partial', parkedMs: 120, sdkMcpSettled: true },
      });
      const p = Promise.reject(err);
      p.catch(() => undefined);
      return p;
    }
    return Promise.resolve({
      cwd: '/shadow',
      sessionId: options?.sessionId ?? `sid-${slotId}`,
      parkedMs: 250,
      sdkMcpSettled: true,
    });
  })();

  const fakeQuery = {
    close: vi.fn(),
    setMcpServers: vi.fn(async (servers: Record<string, unknown>) => {
      if (options?.claimBehavior === 'mcp-fail') throw new Error('mcp connect failed');
      setMcpCalls.push(servers);
      return { added: Object.keys(servers), removed: [], errors: {} };
    }),
  };

  const spare = {
    claimed: claimedPromise,
    exited,
    claim: vi.fn(() => fakeQuery),
    close: vi.fn(() => {
      alive = false;
      resolveExit();
    }),
  } as unknown as ClaudeHostedWarmSlotInstance['spare'];

  const fake: FakeSlot = {
    closed: false,
    setMcpCalls,
    triggerExit() {
      alive = false;
      resolveExit();
    },
    instance: {
      slotId,
      accountId,
      parkingDir: `/tmp/fake-claude-warm-${slotId}`,
      spare,
      oauthTokenVersion: 'v1',
      env: { CLAUDE_CONFIG_DIR: `/tmp/cfg-${accountId}` },
      isAlive: () => alive && !closed,
      bindDelegate: (next) => { binding = next; },
      unbindDelegate: () => { binding = null; },
      async cleanResources() {},
      async closeAndClean() {
        closed = true;
        fake.closed = true;
        alive = false;
        binding = null;
        resolveExit();
      },
    },
  };
  void binding;
  return fake;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('ClaudeHostedWarmPool', () => {
  it('enforces max 2 warm accounts, atomic claim under concurrency, and replenishes after delay', async () => {
    vi.useFakeTimers();
    const spawned: FakeSlot[] = [];
    const pool = new ClaudeHostedWarmPool({
      maxSlots: 2,
      replenishDelayMs: 1_500,
      getOwnerGeneration: () => 1,
      resolveAccountFingerprint: async (id) => `fp-${id}`,
      spawnWarmSlot: async ({ accountId, slotId }) => {
        const fake = makeFakeSlot(accountId, slotId);
        spawned.push(fake);
        return fake.instance;
      },
    });

    pool.syncDesiredAccounts(['acc-1', 'acc-2', 'acc-3']);
    await vi.advanceTimersByTimeAsync(10);
    expect(spawned.map((item) => item.instance.accountId)).toEqual(['acc-1', 'acc-2']);
    expect(pool.snapshot()).toHaveLength(2);
    expect(pool.hasReadySlot('acc-1')).toBe(true);
    expect(pool.hasReadySlot('acc-3')).toBe(false);

    const [first, second] = await Promise.all([
      pool.claim({ accountId: 'acc-1', fingerprint: 'fp-acc-1', ownerGeneration: 1 }),
      pool.claim({ accountId: 'acc-1', fingerprint: 'fp-acc-1', ownerGeneration: 1 }),
    ]);
    expect(first.hit).toBe(true);
    expect(second.hit).toBe(false);
    expect(pool.hasReadySlot('acc-1')).toBe(false);
    expect(pool.hasReadySlot('acc-2')).toBe(true);
    expect(CLAUDE_WARM_DEFAULT_MAX_SLOTS).toBe(4);

    await vi.advanceTimersByTimeAsync(1_600);
    expect(spawned.filter((item) => item.instance.accountId === 'acc-1')).toHaveLength(2);
    expect(pool.snapshot().find((row) => row.accountId === 'acc-1')?.state).toBe('ready');

    await pool.dispose();
  });

  it('invalidates on fingerprint mismatch, TTL expiry, unexpected exit, and system resume probe failure', async () => {
    vi.useFakeTimers();
    const spawned: FakeSlot[] = [];
    let currentFp = 'fp-v1';
    const pool = new ClaudeHostedWarmPool({
      ttlMs: 10_000,
      replenishDelayMs: 500,
      wakeProbeDelayMs: 2_500,
      getOwnerGeneration: () => 1,
      resolveAccountFingerprint: async () => currentFp,
      spawnWarmSlot: async ({ accountId, slotId }) => {
        const fake = makeFakeSlot(accountId, slotId);
        spawned.push(fake);
        return fake.instance;
      },
    });

    pool.syncDesiredAccounts(['acc-1']);
    await vi.advanceTimersByTimeAsync(10);
    expect(spawned).toHaveLength(1);

    const mismatch = await pool.claim({ accountId: 'acc-1', fingerprint: 'fp-v2', ownerGeneration: 1 });
    expect(mismatch).toEqual({ hit: false, reason: 'fingerprint-mismatch' });
    expect(spawned[0].closed).toBe(true);

    await vi.advanceTimersByTimeAsync(600);
    expect(spawned).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(spawned[1].closed).toBe(true);
    await vi.advanceTimersByTimeAsync(600);
    expect(spawned).toHaveLength(3);

    spawned[2].triggerExit();
    await vi.advanceTimersByTimeAsync(600);
    expect(spawned).toHaveLength(4);

    currentFp = 'fp-after-wake';
    pool.handleSystemResume();
    await vi.advanceTimersByTimeAsync(2_600);
    expect(spawned[3].closed).toBe(true);
    await vi.advanceTimersByTimeAsync(600);
    expect(spawned).toHaveLength(5);

    await pool.dispose();
  });

  it('starts spares with the 1M remote default window and ignores inherited host window variables', async () => {
    vi.stubEnv('CLAUDE_CODE_AUTO_COMPACT_WINDOW', '400000');
    vi.stubEnv('CLAUDE_CODE_MAX_CONTEXT_TOKENS', '400000');
    vi.stubEnv('CLAUDE_AUTOCOMPACT_PCT_OVERRIDE', '60');

    for (const accountId of ['default', 'claude-account:anthropic-e4166d18']) {
      const env = await buildWarmHostedClaudeEnv(accountId, '/home/.claude', {});
      expect(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe('1000000');
      expect(env.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBe('1000000');
      expect(env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE).toBeUndefined();
    }
  });

  it.each([
    { name: 'the same 1M window', window: 1_000_000, pct: undefined, changed: [] },
    {
      name: 'a smaller window',
      window: 500_000,
      pct: undefined,
      changed: ['env.CLAUDE_CODE_AUTO_COMPACT_WINDOW', 'env.CLAUDE_CODE_MAX_CONTEXT_TOKENS'],
    },
    {
      name: 'an unresolved window',
      window: undefined,
      pct: undefined,
      changed: ['env.CLAUDE_CODE_AUTO_COMPACT_WINDOW', 'env.CLAUDE_CODE_MAX_CONTEXT_TOKENS'],
    },
    {
      name: 'a custom compaction percentage',
      window: 1_000_000,
      pct: 80,
      changed: ['env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE'],
    },
  ])('only reuses a spare for matching context windows: $name', async ({ window, pct, changed }) => {
    vi.useFakeTimers();
    const spareEnv = await buildWarmHostedClaudeEnv('default', '/home/.claude', {});
    const sessionEnv = { ...spareEnv };
    applyClaudeContextWindow(sessionEnv, window, pct);
    const inputFor = (env: Record<string, string>) => ({
      ownerGeneration: 1,
      accountId: 'default',
      binaryPath: '/bin/claude',
      binaryStatKey: '1:2:3',
      configDir: '/home/.claude',
      oauthTokenVersion: 't1',
      env,
    });
    const info = vi.fn();
    const spawned: FakeSlot[] = [];
    const pool = new ClaudeHostedWarmPool({
      replenishDelayMs: 500,
      logger: { info },
      getOwnerGeneration: () => 1,
      resolveAccountFingerprint: async () => computeClaudeHostedWarmFingerprint(inputFor(spareEnv)),
      resolveAccountFingerprintParts: async () => claudeHostedWarmFingerprintParts(inputFor(spareEnv)),
      spawnWarmSlot: async ({ accountId, slotId }) => {
        const fake = makeFakeSlot(accountId, slotId);
        spawned.push(fake);
        return fake.instance;
      },
    });
    pool.syncDesiredAccounts(['default']);
    await vi.advanceTimersByTimeAsync(10);

    const result = await pool.claim({
      accountId: 'default',
      fingerprint: computeClaudeHostedWarmFingerprint(inputFor(sessionEnv)),
      fingerprintParts: claudeHostedWarmFingerprintParts(inputFor(sessionEnv)),
      ownerGeneration: 1,
    });

    if (changed.length === 0) {
      expect(result).toMatchObject({ hit: true, reason: 'ready' });
      expect(spawned[0].closed).toBe(false);
    } else {
      expect(result).toEqual({ hit: false, reason: 'fingerprint-mismatch' });
      expect(spawned[0].closed).toBe(true);
      expect(info).toHaveBeenCalledWith(
        'claude hosted warm pool: fingerprint mismatch',
        expect.objectContaining({ diffFields: changed }),
      );
      await vi.advanceTimersByTimeAsync(600);
      expect(pool.hasReadySlot('default')).toBe(true);
    }
    await pool.dispose();
  });

  it('halts on terminal auth errors until noteSessionCommitted and backs off under memory pressure', async () => {
    vi.useFakeTimers();
    let pressured = true;
    let shouldFailTerminal = true;
    let attempts = 0;
    const pool = new ClaudeHostedWarmPool({
      memoryPressureRetryMs: 60_000,
      replenishDelayMs: 500,
      getOwnerGeneration: () => 1,
      isMemoryPressured: () => pressured,
      resolveAccountFingerprint: async () => 'fp-1',
      spawnWarmSlot: async ({ accountId, slotId }) => {
        attempts += 1;
        if (shouldFailTerminal) throw new Error('Claude account is not logged in');
        return makeFakeSlot(accountId, slotId).instance;
      },
    });

    pool.syncDesiredAccounts(['acc-1']);
    await vi.advanceTimersByTimeAsync(10);
    expect(attempts).toBe(0);

    pressured = false;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(attempts).toBe(1);

    await vi.advanceTimersByTimeAsync(300_000);
    expect(attempts).toBe(1);

    shouldFailTerminal = false;
    pool.noteSessionCommitted('acc-1');
    await vi.advanceTimersByTimeAsync(600);
    expect(attempts).toBe(2);
    expect(pool.snapshot()[0]?.state).toBe('ready');

    await pool.dispose();
  });

  it('keeps delegate fail-closed while parked and forwards hooks/canUseTool once bound', async () => {
    const delegate = createClaudeWarmSlotDelegate();
    const parkedCanUse = await delegate.sdkCanUseTool('mcp__cindy_exec__Read', { file_path: 'a' }, {
      signal: new AbortController().signal,
      toolUseID: 'tu-1',
      requestId: 'req-1',
    });
    expect(parkedCanUse?.behavior).toBe('deny');

    const preHook = delegate.sdkHooks.PreToolUse![0].hooks[0];
    const parkedPre = await preHook(
      { hook_event_name: 'PreToolUse', tool_name: 'mcp__cindy_exec__Read', tool_input: {} } as never,
      'tu-1',
      { signal: new AbortController().signal },
    );
    expect((parkedPre as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision).toBe('deny');

    const observedTools: string[] = [];
    delegate.bind({
      canUseTool: async (name, input) => {
        observedTools.push(name);
        return { behavior: 'allow', updatedInput: input };
      },
      hooks: {
        PreToolUse: [
          {
            matcher: 'mcp__cindy_exec__Read',
            hooks: [async () => ({ continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } })],
          },
        ],
      },
    });

    const boundCanUse = await delegate.sdkCanUseTool('mcp__cindy_exec__Read', { file_path: 'b' }, {
      signal: new AbortController().signal,
      toolUseID: 'tu-2',
      requestId: 'req-2',
    });
    expect(boundCanUse?.behavior).toBe('allow');
    expect(observedTools).toEqual(['mcp__cindy_exec__Read']);

    delegate.unbind();
    const afterUnbind = await delegate.sdkCanUseTool('mcp__cindy_exec__Read', { file_path: 'c' }, {
      signal: new AbortController().signal,
      toolUseID: 'tu-3',
      requestId: 'req-3',
    });
    expect(afterUnbind?.behavior).toBe('deny');
  });

  it('handles claim success, refused fallback, option_not_applied, and hook-settings guard cleanly', async () => {
    const emptyPrompt = (async function* () {})();
    const binding = {
      canUseTool: async (_name: string, input: Record<string, unknown>) => ({ behavior: 'allow' as const, updatedInput: input }),
      hooks: {},
    };

    const okSlot = makeFakeSlot('acc-1', 'slot-ok', { claimBehavior: 'ok', sessionId: 'sid-ok' });
    const okRes = await claimClaudeHostedWarmSlot(okSlot.instance, {
      cwd: '/shadow',
      model: 'claude-sonnet-4-5',
      permissionMode: 'default',
      mcpServers: { cindy_exec: { type: 'http', url: 'http://127.0.0.1:9999/mcp/cindy_exec' } },
      prompt: emptyPrompt,
      binding,
    });
    expect(okRes.claimed).toBe(true);
    if (okRes.claimed) {
      expect(okRes.sessionId).toBe('sid-ok');
      expect(okSlot.setMcpCalls).toHaveLength(1);
    }

    const refusedSlot = makeFakeSlot('acc-1', 'slot-refuse', { claimBehavior: 'refuse' });
    const refusedRes = await claimClaudeHostedWarmSlot(refusedSlot.instance, {
      cwd: '/missing',
      model: 'claude-sonnet-4-5',
      permissionMode: 'default',
      prompt: emptyPrompt,
      binding,
    });
    expect(refusedRes).toMatchObject({ claimed: false, fallbackAllowed: true });
    expect(refusedSlot.closed).toBe(true);

    const partialSlot = makeFakeSlot('acc-1', 'slot-partial', { claimBehavior: 'option-not-applied', sessionId: 'sid-partial' });
    const partialRes = await claimClaudeHostedWarmSlot(partialSlot.instance, {
      cwd: '/shadow',
      model: 'claude-sonnet-4-5',
      permissionMode: 'default',
      mcpServers: { cindy_exec: { type: 'http', url: 'http://127.0.0.1:9999/mcp/cindy_exec' } },
      prompt: emptyPrompt,
      binding,
    });
    expect(partialRes.claimed).toBe(true);
    if (partialRes.claimed) {
      expect(partialRes.sessionId).toBe('sid-partial');
      expect(partialRes.optionWarning).toContain('option_not_applied');
    }

    expect(hasUnsupportedClaimHookSettings({ disableAllHooks: true })).toBe(true);
    expect(hasUnsupportedClaimHookSettings({ fastMode: true, effortLevel: 'high' })).toBe(false);

    const fp1 = computeClaudeHostedWarmFingerprint({
      ownerGeneration: 1,
      accountId: 'default',
      binaryPath: '/bin/claude',
      binaryStatKey: '1:2:3',
      configDir: '/home/.claude',
      oauthTokenVersion: 't1',
      env: { HTTPS_PROXY: 'http://127.0.0.1:7897' },
    });
    const fp2 = computeClaudeHostedWarmFingerprint({
      ownerGeneration: 1,
      accountId: 'default',
      binaryPath: '/bin/claude',
      binaryStatKey: '1:2:3',
      configDir: '/home/.claude',
      oauthTokenVersion: 't2',
      env: { HTTPS_PROXY: 'http://127.0.0.1:7897' },
    });
    const fp3 = computeClaudeHostedWarmFingerprint({
      ownerGeneration: 1,
      accountId: 'default',
      binaryPath: '/bin/claude',
      binaryStatKey: '1:2:3',
      configDir: '/home/.claude',
      oauthTokenVersion: 't1',
      managedSkillsSignature: 'sig-v1',
      env: { HTTPS_PROXY: 'http://127.0.0.1:7897' },
    });
    expect(fp1).not.toBe(fp2);
    expect(fp1).not.toBe(fp3);

    const partsA = claudeHostedWarmFingerprintParts({
      ownerGeneration: 1,
      accountId: 'default',
      binaryPath: '/bin/claude',
      binaryStatKey: '1:2:3',
      configDir: '/home/.claude',
      oauthTokenVersion: 't1',
      managedSkillsSignature: 'sig-a',
      env: { HTTPS_PROXY: 'http://127.0.0.1:7897' },
    });
    const partsB = claudeHostedWarmFingerprintParts({
      ownerGeneration: 1,
      accountId: 'default',
      binaryPath: '/bin/claude',
      binaryStatKey: '1:2:3',
      configDir: '/home/.claude',
      oauthTokenVersion: 't1',
      managedSkillsSignature: 'sig-b',
      env: { HTTPS_PROXY: '' },
    });
    expect(diffClaudeHostedWarmFingerprintParts(partsA, partsB)).toEqual([
      'env.HTTPS_PROXY',
      'managedSkillsSignature',
    ]);
  });

  it('persists keepWarm only for anthropic accounts in subscription-accounts store normalization', () => {
    const normalized = normalizePoolFile({
      pools: {
        anthropic: {
          strategy: 'priority',
          accounts: [
            { id: 'default', paused: false, keepWarm: true, limit: 4, weight: 1 },
          ],
        },
        openai: {
          strategy: 'priority',
          accounts: [
            { id: 'default', paused: false, keepWarm: true, limit: 4, weight: 1 },
          ],
        },
      },
      bindings: {},
    });
    expect(normalized.pools.anthropic?.accounts[0]?.keepWarm).toBe(true);
    expect(normalized.pools.openai?.accounts[0]?.keepWarm).toBeUndefined();
    expect(normalizeWarmClaudeAccountId('7c34a2f2b486:anthropic:default')).toBe('default');
    expect(normalizeWarmClaudeAccountId('7c34a2f2b486:anthropic:cindy-7c34a2f2b486-87ab4575-f821-461e-b508-23d1baade378'))
      .toBe('cindy-7c34a2f2b486-87ab4575-f821-461e-b508-23d1baade378');
    expect(normalizeWarmClaudeAccountId('default')).toBe('default');
    expect(parseSubscriptionAccountCommand({
      action: 'configure',
      providerId: 'anthropic-e4166d18',
      accountId: 'default',
      keepWarm: true,
    })).toEqual({
      action: 'configure',
      providerId: 'anthropic-e4166d18',
      accountId: 'default',
      keepWarm: true,
    });
  });
});
