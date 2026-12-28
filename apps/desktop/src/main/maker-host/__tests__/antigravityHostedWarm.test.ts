import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentDeps, AntigravityAgentDeps, StartSessionOptions } from '@cindy/maker-core';
import { buildAntigravityAgent } from '../antigravity-host.js';

const fixture = vi.hoisted(() => ({
  deps: undefined as unknown,
  claim: vi.fn(),
  bridge: vi.fn(async () => ({ disposeSessionCtx: () => {} })),
}));
vi.mock('@cindy/maker-core', async (importOriginal) => ({
  ...await importOriginal<typeof import('@cindy/maker-core')>(),
  AntigravityAgent: class { constructor(deps: unknown) { fixture.deps = deps; } },
}));
vi.mock('node:fs', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:fs')>(),
  statSync: () => ({ isFile: () => true }),
  accessSync: () => {},
}));
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  mkdir: async () => {},
}));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => 'owner:a',
  isAppSessionBoundaryPending: () => false,
  ownerScopedUserDataPath: (...parts: string[]) => path.resolve('fixture', 'a', ...parts),
  getActiveAppSession: () => ({ generation: 1 }),
  onAppSessionInvalidated: () => () => {},
  onAppSessionCommitted: () => () => {},
}));
vi.mock('../antigravity-state.js', () => ({
  antigravityStateDir: () => '/state/cold',
  antigravityWarmSlotDir: (id: string) => `/state/${id}`,
  bindAntigravityWarmStateDir: async (_session: string, _dir: string, slotId: string) => `/state/${slotId}`,
  unbindAntigravityWarmStateDir: async () => {},
  retainAntigravityTaskState: () => () => {},
  sweepOrphanedWarmStateDirs: async () => 0,
}));
vi.mock('../antigravity-warm-pool.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../antigravity-warm-pool.js')>(),
  AntigravityWarmPool: class {
    claim = fixture.claim;
    noteTaskSuccess() {}
    activeSlotIds() { return new Set<string>(); }
  },
}));
vi.mock('../antigravity-proxy-settings-store.js', () => ({ readAntigravityProxy: () => undefined }));
vi.mock('../active-catalog.js', () => ({ notifyLocalHarnessProviderChanged: vi.fn() }));
vi.mock('../runtime-configs.js', () => ({ getRipgrepBinaryPath: () => path.resolve('fixture', 'rg') }));
vi.mock('../../mcp-integrations/piEnvironment.desktop.js', () => ({ getPiExtraSpawnConfig: fixture.bridge }));

const hosted = { deviceHosted: { mcpServers: [] } } as unknown as Partial<StartSessionOptions>;
const prepare = (overrides: Partial<StartSessionOptions>) => (fixture.deps as AntigravityAgentDeps).prepareAcp(
  { sessionId: 'task', workingDir: '/work', model: 'm', ...overrides } as StartSessionOptions, { enabled: false },
);

beforeEach(() => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'linux' } }));
  vi.stubEnv('CINDY_AGY_BIN', path.resolve('fixture', 'agy'));
  fixture.claim.mockReset().mockResolvedValue({
    hit: true, reason: 'ready',
    slot: { slotId: 'slot', stateDir: '/state/slot', endpoint: {}, preinitialized: {}, logCursor: {} },
  });
  fixture.bridge.mockClear();
  buildAntigravityAgent({} as AgentDeps['logger']);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('gives a new task from another computer the warm process, without the local MCP bridge', async () => {
  const bridge = await prepare({ ...hosted, extraDirs: ['/reference'] });
  expect(bridge).toMatchObject({ stateDir: '/state/slot', servers: [], warmOutcome: { hit: true, reason: 'ready' } });
  expect(bridge.prewarmed).toBeDefined();
  expect(fixture.bridge).not.toHaveBeenCalled();
});

it.each([
  ['resume', { ...hosted, resumeSessionId: 'native' }],
  ['extra-dirs', { extraDirs: ['/reference'] }],
])('starts cold for %s', async (reason, overrides) => {
  const bridge = await prepare(overrides);
  expect(bridge).toMatchObject({ stateDir: '/state/cold', warmOutcome: { hit: false, reason } });
  expect(fixture.claim).not.toHaveBeenCalled();
});
