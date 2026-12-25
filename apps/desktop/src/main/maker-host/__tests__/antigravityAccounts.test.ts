import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANTIGRAVITY_CAPABILITIES, NATIVE_SUBSCRIPTION_ACCOUNT, agyAppDataDir, type Capabilities } from '@cindy/maker-core';

const fixture = vi.hoisted(() => ({
  root: '',
  generation: 1,
  files: new Map<string, unknown>(),
  signedIn: vi.fn(),
  accountCommand: vi.fn(),
  logEmail: vi.fn(),
  probeCatalog: vi.fn(),
  ownEmail: undefined as string | undefined,
  ownTier: undefined as string | undefined,
  ownConnected: false,
}));
vi.mock('@cindy/maker-core', async (importOriginal) => ({
  ...await importOriginal<typeof import('@cindy/maker-core')>(),
  probeAgySignedIn: fixture.signedIn,
  runAntigravityAccountCommand: fixture.accountCommand,
  readAgyRunEmail: fixture.logEmail,
  probeAntigravityCatalog: fixture.probeCatalog,
}));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => 'owner-a:1',
  isAppSessionBoundaryPending: () => false,
  ownerScopedUserDataPath: (...parts: string[]) => path.join(fixture.root, ...parts),
  getActiveAppSession: () => ({ dataOwnerId: 'owner-a', generation: fixture.generation }),
}));
vi.mock('../../ownerContext.js', () => ({
  activeDataOwnerId: () => 'owner-a',
  ownerScopedPath: (...parts: string[]) => path.join(fixture.root, ...parts),
}));
vi.mock('../logger-adapter.js', () => {
  const logger = { info() {}, warn() {}, error() {}, debug() {}, child: () => logger };
  return { desktopMakerLogger: logger };
});
vi.mock('../override-settings-file.js', async importOriginal => ({
  ...await importOriginal<typeof import('../override-settings-file.js')>(),
  createOverrideSettingsFile: <T,>(options: { filePath: () => string; defaults: T; normalize: (raw: unknown) => T }) => {
    const read = (): T => options.normalize(fixture.files.get(options.filePath()) ?? structuredClone(options.defaults));
    return {
      read,
      invalidateIfChanged() {},
      async updateAtomic(updater: (state: { value: T }) => Partial<T> | null) {
        const value = read();
        const patch = updater({ value });
        if (patch) fixture.files.set(options.filePath(), options.normalize({ ...value, ...patch }));
        return read();
      },
    };
  },
}));
vi.mock('../../provider-group/coolingStore.js', () => ({
  readPluginEngineAccountCooling: () => ({}),
  writePluginEngineAccountCooling: async () => undefined,
  clearPluginEngineAccountCooling: async () => undefined,
}));
vi.mock('../../cindy-brain/pluginHarnesses.js', () => ({
  getPluginHarnessRegistry: () => ({ list: () => [] }),
  readPluginHarnessAccountStatus: async () => null,
  readPluginHarnessUsage: async () => null,
  invalidatePluginHarnessUsage: () => undefined,
  loginPluginHarnessAccount: async () => ({ ok: false, error: 'unsupported' }),
  cancelPluginHarnessAccountLogin: async () => undefined,
}));

const accounts = await import('../antigravity-accounts.js');
const { withPluginEngineAccounts } = await import('../../plugin-engine-accounts/agent.js');
const { BUILTIN_AGY_ENGINE_KEY } = await import('../../plugin-engine-accounts/ids.js');
const {
  acquirePluginEngineAccount,
  resetPluginEngineAccountsRuntimeForTests,
  runPluginEngineAccountCommand,
} = await import('../../plugin-engine-accounts/runtime.js');
const { canSwitchPluginEngineTaskAccount, preparePluginEngineAccountForSend } = await import('../../plugin-engine-accounts/failover.js');
const { readPluginEngineBinding, readPluginEnginePool, updatePluginEnginePool } = await import('../../plugin-engine-accounts/store.js');

const CATALOG: Capabilities = {
  ...ANTIGRAVITY_CAPABILITIES,
  availableModels: [
    { id: 'gemini-fixture', displayName: 'Gemini fixture', contextWindow: 0, efforts: [], defaultEffort: null },
    { id: 'claude-fixture', displayName: 'Claude fixture', contextWindow: 0, efforts: [], defaultEffort: null },
  ],
};
const onChanged = vi.fn();
const signInOwn = vi.fn();

async function signInWrites(token: string) {
  fixture.accountCommand.mockImplementationOnce(async ({ directory }: { directory: string }) => {
    await mkdir(agyAppDataDir(directory), { recursive: true });
    await writeFile(path.join(agyAppDataDir(directory), 'installation_id'), 'install');
    await writeFile(path.join(agyAppDataDir(directory), 'token'), token);
  });
}

const poolIds = () => readPluginEnginePool(BUILTIN_AGY_ENGINE_KEY)?.accounts.map(account => account.id) ?? ['default'];

async function addThroughPool(): Promise<{ ok: true; id: string } | { ok: false; reason: string }> {
  const before = new Set(poolIds());
  try {
    await runPluginEngineAccountCommand({ action: 'add', providerId: 'antigravity', loginKey: 'login-1', methodId: 'google' });
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  const id = poolIds().find(entry => !before.has(entry));
  return id ? { ok: true, id } : { ok: false, reason: 'no account' };
}

async function addAccount(email: string, token = `${email}-token`): Promise<string> {
  fixture.signedIn.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await signInWrites(token);
  fixture.logEmail.mockResolvedValueOnce(email);
  const result = await addThroughPool();
  expect(result).toMatchObject({ ok: true });
  return (result as { id: string }).id;
}

const poolView = () => runPluginEngineAccountCommand({ action: 'read', providerId: 'antigravity' });

beforeEach(async () => {
  fixture.root = await mkdtemp(path.join(tmpdir(), 'cindy-agy-accounts-'));
  fixture.generation = 1;
  fixture.files.clear();
  fixture.ownEmail = undefined;
  fixture.ownTier = undefined;
  fixture.ownConnected = false;
  for (const mock of [fixture.signedIn, fixture.accountCommand, fixture.logEmail, fixture.probeCatalog, onChanged, signInOwn]) mock.mockReset();
  fixture.probeCatalog.mockResolvedValue(CATALOG);
  resetPluginEngineAccountsRuntimeForTests();
  accounts.resetAgyAccountsForTest();
  accounts.configureAgyAccounts({
    binary: () => '/fixture/agy',
    env: () => ({ CINDY_AGY_PROXY: 'http://127.0.0.1:1' }),
    clientVersion: () => '1.0.0',
    cliVersion: async () => '1.5.25',
    useG1Credits: () => false,
    enrich: capabilities => ({ capabilities, runtimeVerifiedContextModels: new Set() }),
    classifyFailure: () => 'upstream',
    ownEmail: () => fixture.ownEmail,
    ownTier: () => fixture.ownTier,
    ownModels: () => (fixture.ownConnected ? CATALOG : undefined),
    readOwnConnection: async () => fixture.ownConnected,
    ownFailure: () => null,
    readOwnQuota: async () => null,
    invalidateOwnQuota: () => undefined,
    signInOwn,
    onChanged,
  });
});
afterEach(async () => {
  await rm(fixture.root, { recursive: true, force: true });
});

describe('adding an Agy account to the pool', () => {
  it('signs in with file token storage into a pool account folder', async () => {
    const id = await addAccount('person@example.com', 'account-token');
    expect(id).toMatch(/^cindy-[a-f0-9]{12}-[a-f0-9-]{36}$/);
    expect(poolIds()).toEqual(['default', id]);
    expect(fixture.accountCommand.mock.calls[0]![0]).toMatchObject({
      action: 'authenticate', authMethod: 'oauth-personal',
      env: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', CINDY_AGY_PROXY: 'http://127.0.0.1:1' },
    });
    expect((await poolView()).accounts).toEqual(expect.arrayContaining([
      expect.objectContaining({ id, identity: 'person@example.com', status: 'ready' }),
    ]));
    expect(accounts.agyAccountProviders()).toEqual([]);
    expect(await readFile(path.join(agyAppDataDir(accounts.agyAccountDir(id)), 'token'), 'utf8')).toBe('account-token');
    const root = path.dirname(accounts.agyAccountDir(id));
    expect((await readdir(root)).filter(name => name.startsWith('.'))).toEqual([]);
  });

  it('refuses a folder that is already signed in, so the keychain sign-in is left alone', async () => {
    fixture.signedIn.mockResolvedValueOnce(true);
    await expect(addThroughPool()).resolves.toEqual({ ok: false, reason: 'login_failed' });
    expect(fixture.accountCommand).not.toHaveBeenCalled();
    expect(poolIds()).toEqual(['default']);
  });

  it('links the installation id only when the sign-in needs it in task folders', async () => {
    fixture.signedIn.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await signInWrites('account-token');
    const result = await addThroughPool();
    expect(result.ok).toBe(true);
    const task = path.join(fixture.root, 'task');
    await accounts.prepareAgyTaskAccount(task, { configDir: accounts.agyAccountDir((result as { id: string }).id), defaultProfile: false });
    expect((await lstat(path.join(agyAppDataDir(task), 'installation_id'))).isSymbolicLink()).toBe(true);
  });

  it('refuses the Google account agy itself is signed in as, and one already added', async () => {
    fixture.ownEmail = 'Own@Example.com';
    fixture.signedIn.mockResolvedValueOnce(false);
    await signInWrites('same-as-own');
    fixture.logEmail.mockResolvedValueOnce('own@example.com');
    await expect(addThroughPool()).resolves.toEqual({ ok: false, reason: 'login_duplicate' });
    expect(poolIds()).toEqual(['default']);

    await addAccount('person@example.com');
    fixture.signedIn.mockResolvedValueOnce(false);
    await signInWrites('second');
    fixture.logEmail.mockResolvedValueOnce('Person@Example.com');
    await expect(addThroughPool()).resolves.toEqual({ ok: false, reason: 'login_duplicate' });
    expect(poolIds()).toHaveLength(2);
  });
});

describe('task folders', () => {
  it('links the chosen account, clears it for agy\'s own sign-in, and refuses a removed account', async () => {
    const id = await addAccount('person@example.com', 'account-token');
    const account = { configDir: accounts.agyAccountDir(id), defaultProfile: false };
    const task = path.join(fixture.root, 'task');

    await expect(accounts.prepareAgyTaskAccount(task, account)).resolves.toEqual({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' });
    expect(await readlink(path.join(agyAppDataDir(task), 'token'))).toBe(path.join(agyAppDataDir(account.configDir), 'token'));

    await expect(accounts.prepareAgyTaskAccount(task, { configDir: '', defaultProfile: true })).resolves.toBeUndefined();
    await expect(lstat(path.join(agyAppDataDir(task), 'token'))).rejects.toThrow();

    await runPluginEngineAccountCommand({ action: 'remove', providerId: 'antigravity', accountId: id });
    expect(poolIds()).toEqual(['default']);
    await expect(lstat(account.configDir)).rejects.toThrow();
    await expect(accounts.prepareAgyTaskAccount(task, account)).rejects.toThrow(/removed/);
    await writeFile(path.join(agyAppDataDir(task), 'token'), 'stale copy');
    await accounts.prepareAgyTaskAccount(task, undefined);
    await expect(lstat(path.join(agyAppDataDir(task), 'token'))).rejects.toThrow();
  });
});

type FakeHandle = { close(): Promise<void> };
type FakeAgent = { startSession(options: Record<string, unknown>): Promise<FakeHandle> };

function fakeAgy(config?: { historyFollowsTask?: boolean }) {
  const started: Array<{ configDir: string; defaultProfile?: boolean } | undefined> = [];
  const agent = withPluginEngineAccounts({
    kind: 'antigravity',
    async startSession(options: Record<string | symbol, unknown>) {
      started.push(options[NATIVE_SUBSCRIPTION_ACCOUNT] as { configDir: string; defaultProfile?: boolean } | undefined);
      return {
        id: `native-${started.length}`,
        send: async () => undefined,
        close: async () => undefined,
        events: async function* () {},
      };
    },
  } as never, config) as unknown as FakeAgent;
  return { agent, started };
}

describe('tasks on the pool', () => {
  it('starts a task on the account the pool picks, and moves a resumed task off a paused account', async () => {
    fixture.ownConnected = true;
    fixture.ownEmail = 'own@example.com';
    const id = await addAccount('person@example.com');
    await updatePluginEnginePool(BUILTIN_AGY_ENGINE_KEY, pool => ({
      ...pool,
      accounts: pool.accounts.map(account => ({ ...account, paused: account.id === 'default' })),
    }));
    const { agent, started } = fakeAgy({ historyFollowsTask: true });
    const first = await agent.startSession({ sessionId: 'task-1', providerId: 'antigravity', model: 'gemini-fixture' });
    expect(started[0]).toMatchObject({ configDir: accounts.agyAccountDir(id), defaultProfile: false });
    expect(readPluginEngineBinding(BUILTIN_AGY_ENGINE_KEY, 'task:task-1')?.accountId).toBe(id);
    expect(readPluginEngineBinding(BUILTIN_AGY_ENGINE_KEY, 'native:native-1')).toBeUndefined();
    await first.close();

    await updatePluginEnginePool(BUILTIN_AGY_ENGINE_KEY, pool => ({
      ...pool,
      accounts: pool.accounts.map(account => ({ ...account, paused: account.id === id })),
    }));
    const resumed = await agent.startSession({
      sessionId: 'task-1', providerId: 'antigravity', model: 'gemini-fixture', resumeSessionId: 'native-1',
    });
    expect(started[1]).toMatchObject({ defaultProfile: true });
    expect(readPluginEngineBinding(BUILTIN_AGY_ENGINE_KEY, 'task:task-1')?.accountId).toBe('default');
    await resumed.close();
  });

  it('moves a task whose account ran out of quota to another account before the next send', async () => {
    fixture.ownConnected = true;
    fixture.ownEmail = 'own@example.com';
    const id = await addAccount('person@example.com');
    const setPaused = (pausedId: string | null) => updatePluginEnginePool(BUILTIN_AGY_ENGINE_KEY, pool => ({
      ...pool,
      accounts: pool.accounts.map(account => ({ ...account, paused: account.id === pausedId })),
    }));
    await setPaused('default');
    const lease = await acquirePluginEngineAccount('antigravity', 'gemini-fixture', ['task:t1'], { resuming: false });
    expect(lease!.accountId).toBe(id);
    await lease!.bind(['task:t1']);
    expect(lease!.observeFailure({
      error: 'You have reached your Antigravity quota for this period.',
      reason: 'agy-rate-limited',
      sdkError: 'rate_limit',
      usageResetAt: Date.now() + 3_600_000,
    }, 'gemini-fixture', 'run')).toBe(true);
    lease!.release();
    await setPaused(null);

    const row = { status: 'active', providerId: 'antigravity', agentKind: 'antigravity', model: 'gemini-fixture', sdkSessionId: 'native-1' };
    const readSession = async () => row;
    expect(await canSwitchPluginEngineTaskAccount('t1', readSession)).toBe(true);
    const rebuild = vi.fn(async (_id: string, assertCurrent: () => void) => { assertCurrent(); });
    expect(await preparePluginEngineAccountForSend('t1', { readSession, isRunning: () => false, rebuild })).toBe(true);
    expect(readPluginEngineBinding(BUILTIN_AGY_ENGINE_KEY, 'task:t1')?.accountId).toBe('default');
    expect(rebuild).toHaveBeenCalledOnce();

    const other = async () => ({ ...row, agentKind: 'acp' });
    expect(await preparePluginEngineAccountForSend('t1', { readSession: other, isRunning: () => false, rebuild })).toBe(false);
  });

  it('leaves the built-in Agy alone in the plugin engine wrapper', async () => {
    const { agent, started } = fakeAgy();
    await agent.startSession({ sessionId: 'task-x', providerId: 'antigravity', model: 'gemini-fixture' });
    expect(started).toEqual([undefined]);
  });
});

describe('accounts of the release before the pool', () => {
  it('move into the pool once, and a task on an old source keeps its account', async () => {
    const legacyDir = path.join(fixture.root, 'antigravity', 'accounts', 'antigravity-abcd1234');
    await mkdir(agyAppDataDir(legacyDir), { recursive: true });
    await writeFile(path.join(agyAppDataDir(legacyDir), 'antigravity-oauth-token'), 'legacy-token');
    await writeFile(path.join(fixture.root, 'antigravity', 'accounts.json'), JSON.stringify({
      version: 1,
      accounts: [{ id: 'antigravity-abcd1234', email: 'old@example.com', storeFiles: ['antigravity-oauth-token'], addedAt: 1 }],
      knownStoreFiles: ['antigravity-oauth-token'],
    }));
    accounts.resetAgyAccountsForTest();

    await runPluginEngineAccountCommand({ action: 'read', providerId: 'antigravity' });
    const pool = readPluginEnginePool(BUILTIN_AGY_ENGINE_KEY)!;
    const migrated = pool.accounts.find(account => account.id !== 'default')!;
    expect(migrated).toMatchObject({ lastConfirmedIdentity: 'old@example.com', paused: false });
    expect(pool.providers).toHaveProperty('abcd1234');
    expect(pool.placement?.[migrated.id]).toBeUndefined();
    expect(await readFile(path.join(agyAppDataDir(accounts.agyAccountDir(migrated.id)), 'antigravity-oauth-token'), 'utf8'))
      .toBe('legacy-token');
    await expect(lstat(path.join(fixture.root, 'antigravity', 'accounts'))).rejects.toThrow();
    expect((await poolView()).accounts).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: migrated.id, identity: 'old@example.com' }),
    ]));
    expect(accounts.isAgyPoolAlias('antigravity-abcd1234')).toBe(true);
    expect(accounts.isAgyPoolAlias('antigravity')).toBe(false);
    const main = { id: 'antigravity', name: 'Agy', source: 'builtin', agents: ['antigravity'], auth: { method: 'oauth' },
      routing: {}, models: { antigravity: [{ id: 'gemini-fixture', name: 'Gemini fixture', contextWindow: 0, efforts: [], defaultEffort: null }] } };
    expect(accounts.agyAccountProviders(main as never)).toEqual([
      expect.objectContaining({ id: 'antigravity-abcd1234', name: 'Agy', models: main.models }),
    ]);

    accounts.resetAgyAccountsForTest();
    await runPluginEngineAccountCommand({ action: 'read', providerId: 'antigravity' });
    expect(readPluginEnginePool(BUILTIN_AGY_ENGINE_KEY)!.accounts).toHaveLength(2);

    const { agent, started } = fakeAgy({ historyFollowsTask: true });
    await agent.startSession({
      sessionId: 'old-task', providerId: 'antigravity-abcd1234', model: 'gemini-fixture', resumeSessionId: 'native-old',
    });
    expect(started[0]).toMatchObject({ configDir: accounts.agyAccountDir(migrated.id) });
    expect(readPluginEngineBinding(BUILTIN_AGY_ENGINE_KEY, 'task:old-task'))
      .toMatchObject({ accountId: migrated.id, via: 'antigravity-abcd1234' });
  });
});

describe('models, identity and usage', () => {
  it('reads an account\'s models through a task-like folder and rejects another account\'s answer', async () => {
    const id = await addAccount('person@example.com', 'account-token');
    fixture.probeCatalog.mockImplementationOnce(async (_binary: string, _root: string, env: NodeJS.ProcessEnv, options: {
      prepareStateDir: (dir: string) => Promise<void>;
      onMeta: (meta: { tier?: { name?: string }; email?: string }) => void;
    }) => {
      expect(env).toMatchObject({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' });
      const dir = await mkdtemp(path.join(fixture.root, 'probe-'));
      await options.prepareStateDir(dir);
      expect(await readFile(path.join(agyAppDataDir(dir), 'token'), 'utf8')).toBe('account-token');
      options.onMeta({ tier: { name: 'Google AI Pro' }, email: 'person@example.com' });
      return CATALOG;
    });
    await expect(accounts.readAgyAccountConnection(id, { allowSideEffects: true, waitForDiscovery: true, force: true })).resolves.toBe(true);
    resetPluginEngineAccountsRuntimeForTests();
    expect((await poolView()).accounts.find(account => account.id === id)).toMatchObject({ plan: 'Google AI Pro', status: 'ready' });
    expect(accounts.agyPoolModelsFallback()?.capabilities.availableModels.map(model => model.id))
      .toEqual(['gemini-fixture', 'claude-fixture']);

    fixture.probeCatalog.mockImplementationOnce(async (_b: string, _r: string, _e: unknown, options: {
      onMeta: (meta: { email?: string }) => void;
    }) => {
      options.onMeta({ email: 'someone-else@example.com' });
      return CATALOG;
    });
    await expect(accounts.readAgyAccountConnection(id, { allowSideEffects: true, waitForDiscovery: true, force: true })).resolves.toBe(false);
    expect(accounts.agyAccountSourceModelDiscoveryFailure('antigravity')).toMatchObject({ kind: 'unauthorized' });
    expect(accounts.agyAccountCapabilities(id)).toBeUndefined();
  });

  it('limits only the models of the quota group that is used up', () => {
    const usage = accounts.agyQuotaPoolUsage({
      fetchedAtMs: 1_000,
      windows: [
        { group: 'Gemini Models', minutes: 300, remaining: 40, resetsAtMs: 2_000 },
        { group: 'Claude and GPT models', minutes: 10080, remaining: 0, resetsAtMs: null },
        { group: 'Something new', minutes: 300, remaining: 0, resetsAtMs: null },
      ],
    }, ['gemini-fixture', 'claude-fixture']);
    expect(usage?.windows).toEqual([
      { label: 'Gemini Models · 5h', remainingPercent: 40, resetsAt: 2_000, windowMinutes: 300, models: ['gemini-fixture'] },
      { label: 'Claude and GPT models · 7d', remainingPercent: 0, windowMinutes: 10080, models: ['claude-fixture'] },
      { label: 'Something new · 5h', remainingPercent: 0, windowMinutes: 300, models: [] },
    ]);
  });

  it('keeps signed-in Agy accounts warm by default, including one removed and added again', async () => {
    const warmIds = async () => (await poolView()).accounts.filter(a => a.keepWarm).map(a => a.id);
    expect(await warmIds()).toEqual([]);

    const firstId = await addAccount('first@example.com');
    expect(await warmIds()).toEqual([firstId]);

    await runPluginEngineAccountCommand({ action: 'remove', providerId: 'antigravity', accountId: firstId });
    const readdedId = await addAccount('first@example.com', 'renewed-token');
    expect(await warmIds()).toEqual([readdedId]);

    const secondId = await addAccount('second@example.com');
    const thirdId = await addAccount('third@example.com');
    expect(await warmIds()).toEqual([readdedId, secondId]);

    await runPluginEngineAccountCommand({
      action: 'configure', providerId: 'antigravity', accountId: thirdId, keepWarm: true,
    });
    expect(await warmIds()).toEqual([readdedId, thirdId]);
  });

  it('remembers an Agy account whose keep-warm was turned off', async () => {
    const accountId = await addAccount('first@example.com');
    const view = await runPluginEngineAccountCommand({
      action: 'configure', providerId: 'antigravity', accountId, keepWarm: false,
    });
    expect(view.accounts.find(a => a.id === accountId)?.keepWarm).toBeUndefined();
    expect((await poolView()).accounts.find(a => a.id === accountId)?.keepWarm).toBeUndefined();
  });

  it('starts keeping the default Agy account warm once its sign-in is confirmed', async () => {
    expect((await poolView()).accounts.some(a => a.keepWarm)).toBe(false);
    fixture.ownConnected = true;
    fixture.ownEmail = 'own@example.com';
    await runPluginEngineAccountCommand({ action: 'read', providerId: 'antigravity', retryStatus: true });
    await vi.waitFor(async () => {
      expect((await poolView()).accounts.filter(a => a.keepWarm).map(a => a.id)).toEqual(['default']);
    });
  });

  it('persists keepWarm per Agy account and enforces the 2-account warm cap', async () => {
    fixture.ownConnected = true;
    fixture.ownEmail = 'own@example.com';
    const secondId = await addAccount('second@example.com');
    const thirdId = await addAccount('third@example.com');

    const firstEnabled = await runPluginEngineAccountCommand({
      action: 'configure', providerId: 'antigravity', accountId: 'default', keepWarm: true,
    });
    expect(firstEnabled.accounts.find(a => a.id === 'default')?.keepWarm).toBe(true);

    const secondEnabled = await runPluginEngineAccountCommand({
      action: 'configure', providerId: 'antigravity', accountId: secondId, keepWarm: true,
    });
    expect(secondEnabled.accounts.filter(a => a.keepWarm)).toHaveLength(2);

    await expect(runPluginEngineAccountCommand({
      action: 'configure', providerId: 'antigravity', accountId: thirdId, keepWarm: true,
    })).rejects.toThrow('Too many warm accounts');

    await runPluginEngineAccountCommand({
      action: 'configure', providerId: 'antigravity', accountId: 'default', keepWarm: false,
    });
    const thirdEnabled = await runPluginEngineAccountCommand({
      action: 'configure', providerId: 'antigravity', accountId: thirdId, keepWarm: true,
    });
    expect(thirdEnabled.accounts.find(a => a.id === 'default')?.keepWarm).toBeUndefined();
    expect(thirdEnabled.accounts.find(a => a.id === thirdId)?.keepWarm).toBe(true);
  });

  it('returns the bound account identity in readAgyTaskUsage for multi-account pools', async () => {
    fixture.ownConnected = true;
    fixture.ownEmail = 'own@example.com';
    const secondId = await addAccount('second@example.com');
    expect(accounts.agySourceIdentity('antigravity')).toBeUndefined();

    const { writePluginEngineBindings } = await import('../../plugin-engine-accounts/store.js');
    await writePluginEngineBindings(BUILTIN_AGY_ENGINE_KEY, ['task:sess-second'], secondId);
    await writePluginEngineBindings(BUILTIN_AGY_ENGINE_KEY, ['task:sess-default'], 'default');

    const secondUsage = await accounts.readAgyTaskUsage('antigravity', 'sess-second');
    expect(secondUsage.identity).toBe('second@example.com');

    const defaultUsage = await accounts.readAgyTaskUsage('antigravity', 'sess-default');
    expect(defaultUsage.identity).toBe('own@example.com');
  });

  it('returns the tier name from agySourcePlan only for a single-account Agy source', async () => {
    fixture.ownConnected = true;
    fixture.ownEmail = 'own@example.com';
    fixture.ownTier = 'AI Ultra';
    expect(accounts.agySourcePlan('antigravity')).toBe('AI Ultra');
    await addAccount('second@example.com');
    expect(accounts.agySourcePlan('antigravity')).toBeUndefined();
  });
});
