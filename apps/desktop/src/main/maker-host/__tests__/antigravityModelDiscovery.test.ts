import { promisify } from 'node:util';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ANTIGRAVITY_CAPABILITIES, type AgentDeps } from '@cindy/maker-core';
import * as agy from '../antigravity-host.js';

const fixture = vi.hoisted(() => ({
  exec: vi.fn(),
  probe: vi.fn(),
  accountCommand: vi.fn(),
  stat: vi.fn<() => Promise<{ mtimeMs: number; size: number; ino: number }>>(),
  files: new Map<string, string>(),
  owner: 'a',
}));
vi.mock('@cindy/maker-core', async (importOriginal) => ({
  ...await importOriginal<typeof import('@cindy/maker-core')>(),
  probeAntigravityCatalog: fixture.probe,
  runAntigravityAccountCommand: fixture.accountCommand,
}));
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: Object.assign(vi.fn(), { [promisify.custom]: fixture.exec }),
}));
vi.mock('node:fs', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:fs')>(),
  statSync: () => ({ isFile: () => true }),
  accessSync: () => {},
  rmSync: (filePath: string) => { fixture.files.delete(filePath); },
}));
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  mkdir: async () => {},
  stat: (...args: unknown[]) => fixture.stat(...(args as [])),
}));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => `owner:${fixture.owner}`,
  isAppSessionBoundaryPending: () => false,
  ownerScopedUserDataPath: (...parts: string[]) => path.resolve('fixture', fixture.owner, ...parts),
  getActiveAppSession: () => ({ generation: fixture.owner }),
  onAppSessionInvalidated: () => () => {},
  onAppSessionCommitted: () => () => {},
}));
vi.mock('../../utils/atomicWriteFile.js', () => ({
  atomicWriteFileSync: (filePath: string, content: string) => { fixture.files.set(filePath, content); },
  readAtomicFileSync: (filePath: string) => fixture.files.get(filePath) ?? null,
}));
vi.mock('../antigravity-proxy-settings-store.js', () => ({ readAntigravityProxy: () => undefined }));
vi.mock('../active-catalog.js', () => ({ notifyLocalHarnessProviderChanged: vi.fn() }));
vi.mock('../runtime-configs.js', () => ({ getRipgrepBinaryPath: () => path.resolve('fixture', 'bundle', 'ripgrep', 'rg') }));

beforeEach(() => {
  fixture.exec.mockReset();
  fixture.probe.mockReset();
  fixture.accountCommand.mockReset();
  fixture.stat.mockReset();
  fixture.stat.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
  fixture.files.clear();
  fixture.owner = 'a';
  agy.resetAntigravityDiscoveryCacheForTest();
  agy.resetAntigravityCliUpdateCacheForTest();
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }));
  vi.stubEnv('CINDY_AGY_BIN', path.resolve('fixture', 'agy'));
  vi.stubEnv('CINDY_AGY_PROXY', '');
  expect(agy.buildAntigravityAgent({} as AgentDeps['logger'])).toBeTruthy();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const catalog = {
  ...ANTIGRAVITY_CAPABILITIES,
  availableModels: [{ id: 'gemini-fixture', displayName: 'Gemini fixture', contextWindow: 0, efforts: [], defaultEffort: null }],
};

it('reports a missing Agy login and publishes models on a successful retry', async () => {
  const discover = () => agy.readAntigravityConnection({ allowSideEffects: true, waitForDiscovery: true, force: true });
  fixture.probe.mockResolvedValueOnce(catalog);
  await expect(discover()).resolves.toBe(true);
  expect(fixture.exec).not.toHaveBeenCalled();

  fixture.probe.mockResolvedValueOnce(ANTIGRAVITY_CAPABILITIES);
  fixture.exec.mockRejectedValueOnce(Object.assign(new Error('fixture-only command details'), {
    code: 1,
    stderr: 'Fetching available models...\nError: Please sign in to view available models. Launch the CLI without arguments to sign in.\n',
    stdout: '',
  }));
  await expect(discover()).resolves.toBe(false);
  expect(agy.antigravityProvider()?.models.antigravity).toEqual([]);
  expect(agy.antigravityModelDiscoveryFailure()).toEqual({ kind: 'unauthorized', at: expect.any(String) });

  fixture.owner = 'b';
  expect(agy.antigravityModelDiscoveryFailure()).toBeNull();
  fixture.owner = 'a';

  fixture.probe.mockResolvedValueOnce(catalog);
  await expect(discover()).resolves.toBe(true);
  expect(agy.antigravityModelDiscoveryFailure()).toBeNull();
  expect(agy.antigravityProvider()?.models.antigravity).toMatchObject([{ id: 'gemini-fixture' }]);
});

it('puts the bundled rg first on the PATH Agy receives', async () => {
  vi.stubEnv('PATH', '/usr/bin');
  fixture.probe.mockResolvedValueOnce(catalog);
  await agy.readAntigravityConnection({ allowSideEffects: true, waitForDiscovery: true, force: true });
  const env = fixture.probe.mock.calls[0]?.[2] as NodeJS.ProcessEnv;
  expect(env.PATH).toBe([path.resolve('fixture', 'bundle', 'ripgrep'), '/usr/bin'].join(path.delimiter));
});

it('cancels a superseded sign-in and publishes the newer sign-in result', async () => {
  fixture.probe.mockResolvedValue(catalog);
  fixture.accountCommand
    .mockImplementationOnce(({ signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }))
    .mockResolvedValueOnce(undefined);
  const agent = agy.buildAntigravityAgent({} as AgentDeps['logger'])!;
  const superseded = agent.triggerLogin();
  await vi.waitFor(() => expect(fixture.accountCommand).toHaveBeenCalledOnce());
  const latest = agent.triggerLogin();
  await expect(superseded).resolves.toEqual({ authenticated: false, errorReason: 'login_cancelled' });
  await expect(latest).resolves.toEqual({ authenticated: true });
  expect(fixture.accountCommand.mock.calls[0]?.[0].signal.aborted).toBe(true);
});

it.each([['darwin', true], ['linux', true], ['win32', false]] as const)('registers Agy on %s: %s', (platform, registered) => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }));
  expect(!!agy.buildAntigravityAgent({} as AgentDeps['logger'])).toBe(registered);
});

it('checks the Agy CLI updater manifest and keeps the last known version on check failure', async () => {
  expect(agy.antigravityCliManifestUrl('darwin', 'arm64')).toBe(
    'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/darwin_arm64.json',
  );
  expect(agy.antigravityCliManifestUrl('darwin', 'x64')).toBe(
    'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/darwin_amd64.json',
  );
  expect(agy.antigravityCliManifestUrl('linux', 'x64')).toBe(
    'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json',
  );
  expect(agy.antigravityCliManifestUrl('win32', 'x64')).toBeNull();

  fixture.exec.mockResolvedValue({ stdout: '1.5.13\n', stderr: '' });
  const localOnly = await agy.readAntigravityCliState({ checkLatest: false });
  expect(localOnly).toEqual({
    version: '1.5.13',
    latestVersion: null,
    updateAvailable: false,
    checkedAt: null,
    checkFailed: false,
  });

  const fetchNewer = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
    new Response(JSON.stringify({ version: '1.5.16' }), { status: 200 }),
  );
  const available = await agy.readAntigravityCliState({ checkLatest: true, fetchImpl: fetchNewer });
  expect(fetchNewer).toHaveBeenCalledWith(
    expect.stringContaining('/manifests/darwin_'),
    expect.objectContaining({ redirect: 'error' }),
  );
  expect(available).toMatchObject({
    version: '1.5.13',
    latestVersion: '1.5.16',
    updateAvailable: true,
    checkFailed: false,
  });
  expect(available.checkedAt).toEqual(expect.any(Number));

  fixture.exec.mockResolvedValue({ stdout: '1.5.16\n', stderr: '' });
  const upToDate = await agy.readAntigravityCliState({ checkLatest: false });
  expect(upToDate).toMatchObject({
    version: '1.5.16',
    latestVersion: '1.5.16',
    updateAvailable: false,
    checkFailed: false,
  });

  fixture.exec.mockResolvedValue({ stdout: '1.5.13\n', stderr: '' });
  const fetchFailed = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error('offline'));
  const failed = await agy.readAntigravityCliState({ checkLatest: true, fetchImpl: fetchFailed });
  expect(failed).toMatchObject({
    version: '1.5.13',
    latestVersion: '1.5.16',
    updateAvailable: false,
    checkFailed: true,
    checkedAt: available.checkedAt,
  });
});

it('enriches Agy catalog context windows from runtime and baseModels, exposes tier identity, and caches CLI version by binary stat', async () => {
  fixture.probe.mockImplementationOnce(async (_bin, _root, _env, opts?: { onMeta?: (meta: { tier?: { name: string; id?: string } }) => void }) => {
    opts?.onMeta?.({ tier: { name: 'Google AI Ultra', id: 'g1-ultra-tier' } });
    return {
      ...ANTIGRAVITY_CAPABILITIES,
      manualCompact: { supported: true },
      availableModels: [
        { id: 'gemini-4-neon', displayName: 'Gemini 4 Neon', contextWindow: 1_048_576, efforts: ['high'], defaultEffort: 'high' },
        { id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5', contextWindow: 0, efforts: ['medium', 'high'], defaultEffort: 'medium' },
        { id: 'custom-unknown-agy-model', displayName: 'Unknown', contextWindow: 0, efforts: [], defaultEffort: null },
      ],
    };
  });

  await expect(agy.readAntigravityConnection({ allowSideEffects: true, waitForDiscovery: true, force: true })).resolves.toBe(true);
  const models = agy.antigravityProvider()?.models.antigravity ?? [];
  expect(models).toMatchObject([
    { id: 'gemini-4-neon', contextWindow: 1_048_576, contextWindowVerified: true },
    { id: 'claude-opus-5-5', contextWindow: 1_000_000, contextWindowVerified: false },
    { id: 'custom-unknown-agy-model', contextWindow: 0 },
  ]);
  expect(models[2]?.contextWindowVerified).toBeUndefined();

  agy.observeAntigravityContextWindow('antigravity', 'custom-unknown-agy-model', 1_048_576);
  expect(agy.antigravityProvider()?.models.antigravity).toMatchObject([
    { id: 'gemini-4-neon', contextWindow: 1_048_576, contextWindowVerified: true },
    { id: 'claude-opus-5-5', contextWindow: 1_000_000, contextWindowVerified: false },
    { id: 'custom-unknown-agy-model', contextWindow: 1_048_576, contextWindowVerified: true },
  ]);

  const agent = agy.buildAntigravityAgent({} as AgentDeps['logger'])!;
  await expect(agent.getAuthState()).resolves.toEqual({ authenticated: true, identity: 'Google AI Ultra' });

  fixture.owner = 'b';
  expect(agy.antigravityProvider()?.models.antigravity).toEqual([]);
  fixture.owner = 'a';

  fixture.stat.mockResolvedValue({ mtimeMs: 1000, size: 50_000, ino: 42 });
  fixture.exec.mockResolvedValueOnce({ stdout: '1.5.16\n', stderr: '' });
  await expect(agy.readAntigravityCliVersion()).resolves.toBe('1.5.16');
  await expect(agy.readAntigravityCliVersion()).resolves.toBe('1.5.16');
  expect(fixture.exec).toHaveBeenCalledTimes(1);

  fixture.exec.mockResolvedValueOnce({
    stdout: JSON.stringify({
      status: 'SUCCESS',
      num_turns: 0,
      command: { name: 'usage', data: { groups: [{ name: 'Gemini', buckets: [{ window: '5h', remaining_fraction: 0.9 }] }] } },
    }),
    stderr: '',
  });
  const quotaResult = await agy.readAntigravityQuota();
  expect(quotaResult?.windows).toHaveLength(1);
  expect(fixture.exec).toHaveBeenCalledTimes(2);
  expect(fixture.exec.mock.calls[1]?.[1]).toEqual(expect.arrayContaining(['--print', '/usage']));

  fixture.stat.mockResolvedValue({ mtimeMs: 2000, size: 50_000, ino: 42 });
  fixture.exec.mockResolvedValueOnce({ stdout: '1.5.17\n', stderr: '' });
  await expect(agy.readAntigravityCliVersion()).resolves.toBe('1.5.17');
  expect(fixture.exec).toHaveBeenCalledTimes(3);
});

it('reuses an Agy quota read for 10 minutes, refreshes after an Agy turn or an explicit refresh, and backs off failures', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
    agy.resetAntigravityQuotaCacheForTest();
    fixture.stat.mockResolvedValue({ mtimeMs: 1, size: 1, ino: 1 });
    fixture.exec.mockResolvedValueOnce({ stdout: '1.5.20\n', stderr: '' });
    fixture.exec.mockResolvedValue({
      stdout: JSON.stringify({
        status: 'SUCCESS',
        num_turns: 0,
        command: { name: 'usage', data: { groups: [{ name: 'Gemini', buckets: [{ window: '5h', remaining_fraction: 0.9 }] }] } },
      }),
      stderr: '',
    });
    const usageReads = () => fixture.exec.mock.calls.filter(call => (call[1] as string[]).includes('/usage')).length;
    const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

    await expect(agy.readAntigravityQuota()).resolves.toMatchObject({ windows: [expect.anything()] });
    expect(usageReads()).toBe(1);
    advance(5 * 60_000);
    await agy.readAntigravityQuota();
    expect(usageReads()).toBe(1);

    await agy.readAntigravityQuota({ force: true });
    await agy.readAntigravityQuota({ force: true });
    expect(usageReads()).toBe(2);

    agy.invalidateAntigravityQuota();
    await agy.readAntigravityQuota();
    expect(usageReads()).toBe(3);

    agy.invalidateAntigravityQuota();
    const inFlight = agy.readAntigravityQuota();
    agy.invalidateAntigravityQuota();
    await inFlight;
    expect(usageReads()).toBe(4);
    await agy.readAntigravityQuota();
    expect(usageReads()).toBe(5);

    advance(11 * 60_000);
    fixture.exec.mockRejectedValue(new Error('network'));
    await expect(agy.readAntigravityQuota()).resolves.toBeNull();
    expect(usageReads()).toBe(6);
    advance(30_000);
    await agy.readAntigravityQuota();
    expect(usageReads()).toBe(6);
    advance(31_000);
    await agy.readAntigravityQuota();
    expect(usageReads()).toBe(7);
    advance(90_000);
    await agy.readAntigravityQuota();
    expect(usageReads()).toBe(7);
  } finally {
    vi.useRealTimers();
  }
});

it('keeps the signed-in email and plan of the last successful discovery', async () => {
  const discover = () => agy.readAntigravityConnection({ allowSideEffects: true, waitForDiscovery: true, force: true });
  fixture.probe.mockImplementationOnce(async (_binary: string, _root: string, _env: unknown, options?: {
    onMeta?: (meta: { tier?: { name?: string }; email?: string }) => void;
  }) => {
    options?.onMeta?.({ tier: { name: 'Google AI Ultra' }, email: 'person@example.com' });
    return catalog;
  });
  await expect(discover()).resolves.toBe(true);
  expect(agy.antigravityAccountEmail()).toBe('person@example.com');
  expect(agy.antigravityTierName()).toBe('Google AI Ultra');

  fixture.probe.mockRejectedValueOnce(Object.assign(new Error('fixture'), { name: 'AcpAuthRequiredError' }));
  await expect(discover()).resolves.toBe(false);
  expect(agy.antigravityAccountEmail()).toBeUndefined();
});

it('retains runtime-observed Agy non-default model context windows across rediscovery', async () => {
  const probePayload = {
    ...ANTIGRAVITY_CAPABILITIES,
    availableModels: [
      { id: 'gemini-4-neon', displayName: 'Gemini 4 Neon', contextWindow: 1_048_576, efforts: ['high'], defaultEffort: 'high' },
      { id: 'gemini-helium', displayName: 'Gemini Helium', contextWindow: 0, efforts: ['high'], defaultEffort: 'high' },
    ],
  };
  fixture.probe.mockResolvedValueOnce(probePayload);
  await expect(agy.readAntigravityConnection({ allowSideEffects: true, waitForDiscovery: true, force: true })).resolves.toBe(true);
  expect(agy.antigravityProvider()?.models.antigravity).toMatchObject([
    { id: 'gemini-4-neon', contextWindow: 1_048_576, contextWindowVerified: true },
    { id: 'gemini-helium', contextWindow: 0 },
  ]);

  agy.observeAntigravityContextWindow('antigravity', 'gemini-helium', 1_048_576);
  expect(agy.antigravityProvider()?.models.antigravity).toMatchObject([
    { id: 'gemini-4-neon', contextWindow: 1_048_576, contextWindowVerified: true },
    { id: 'gemini-helium', contextWindow: 1_048_576, contextWindowVerified: true },
  ]);

  fixture.probe.mockResolvedValueOnce(probePayload);
  await expect(agy.readAntigravityConnection({ allowSideEffects: true, waitForDiscovery: true, force: true })).resolves.toBe(true);
  expect(agy.antigravityProvider()?.models.antigravity).toMatchObject([
    { id: 'gemini-4-neon', contextWindow: 1_048_576, contextWindowVerified: true },
    { id: 'gemini-helium', contextWindow: 1_048_576, contextWindowVerified: true },
  ]);
});

it('hydrates the last confirmed Agy catalog immediately after restart, survives transient network errors, and clears on unauthorized', async () => {
  fixture.probe.mockResolvedValueOnce(catalog);
  await expect(agy.readAntigravityConnection({ allowSideEffects: true, waitForDiscovery: true, force: true })).resolves.toBe(true);
  expect(agy.antigravityProvider()?.models.antigravity).toMatchObject([{ id: 'gemini-fixture' }]);

  agy.resetAntigravityDiscoveryCacheForTest();
  expect(agy.antigravityProvider()?.models.antigravity).toMatchObject([{ id: 'gemini-fixture' }]);

  fixture.probe.mockRejectedValueOnce(new Error('proxyconnect tcp: EOF'));
  await expect(agy.readAntigravityConnection({ allowSideEffects: true, waitForDiscovery: true })).resolves.toBe(true);
  expect(agy.antigravityProvider()?.models.antigravity).toMatchObject([{ id: 'gemini-fixture' }]);

  fixture.probe.mockRejectedValueOnce(Object.assign(new Error('fixture'), { name: 'AcpAuthRequiredError' }));
  await expect(agy.readAntigravityConnection({ allowSideEffects: true, waitForDiscovery: true, force: true })).resolves.toBe(false);
  expect(agy.antigravityProvider()?.models.antigravity).toEqual([]);

  agy.resetAntigravityDiscoveryCacheForTest();
  expect(agy.antigravityProvider()?.models.antigravity).toEqual([]);
});

it('does not let a non-default Agy account backfill overwrite the default account catalog snapshot', async () => {
  fixture.probe.mockResolvedValueOnce(catalog);
  await expect(agy.readAntigravityConnection({ allowSideEffects: true, waitForDiscovery: true, force: true })).resolves.toBe(true);
  expect(agy.antigravityProvider()?.models.antigravity).toMatchObject([{ id: 'gemini-fixture' }]);

  const secondAccountCatalog = {
    ...ANTIGRAVITY_CAPABILITIES,
    availableModels: [
      { id: 'gemini-other-tier', displayName: 'Gemini Other Tier', contextWindow: 200_000, efforts: ['low'] as const, defaultEffort: 'low' as const },
    ],
  };
  agy.recordDiscoveredAntigravityCapabilities('antigravity', secondAccountCatalog, 'account-second');
  expect(agy.antigravityProvider()?.models.antigravity).toMatchObject([{ id: 'gemini-fixture' }]);

  agy.resetAntigravityDiscoveryCacheForTest();
  expect(agy.antigravityProvider()?.models.antigravity).toMatchObject([{ id: 'gemini-fixture' }]);

  agy.recordDiscoveredAntigravityCapabilities('antigravity', secondAccountCatalog, 'default');
  expect(agy.antigravityProvider()?.models.antigravity).toMatchObject([{ id: 'gemini-other-tier' }]);
});
