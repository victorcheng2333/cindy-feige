import assert from 'node:assert/strict';
import { test } from 'node:test';
import '../plugin/extension/bridge-connection.js';

const {
  create,
  portBatches,
  DEFAULT_FAILURES_BEFORE_BADGE,
  DEFAULT_INITIAL_PROBE_MS,
  DEFAULT_FALLBACK_PROBE_MS,
} = globalThis.CindyBridgeConnection;

function createHarness(options = {}) {
  const badgeTextCalls = [];
  const badgeColorCalls = [];
  const storageWrites = [];
  const session = {};
  let badgeText = '';
  let badgeColor = '#287ad7';
  let badgeHook = null;
  let storageHook = null;

  const chrome = {
    action: {
      setBadgeText: async ({ text }) => {
        if (badgeHook) await badgeHook('text', text);
        badgeText = text;
        badgeTextCalls.push(text);
      },
      setBadgeBackgroundColor: async ({ color }) => {
        if (badgeHook) await badgeHook('color', color);
        badgeColor = color;
        badgeColorCalls.push(color);
      },
    },
  };

  const sessionStore = {
    async set(values) {
      if (storageHook) await storageHook(values);
      Object.assign(session, values);
      storageWrites.push(structuredClone(values));
    },
    async get(key) {
      return { [key]: session[key] };
    },
  };

  const state = create({
    chrome,
    sessionStore,
    meta: () => ({ version: '0.4.307', browser: 'chrome', clientId: 'client-1' }),
    ...options,
  });

  return {
    state,
    session,
    badgeTextCalls,
    badgeColorCalls,
    storageWrites,
    get badgeText() {
      return badgeText;
    },
    get badgeColor() {
      return badgeColor;
    },
    setBadgeHook(fn) {
      badgeHook = fn;
    },
    setStorageHook(fn) {
      storageHook = fn;
    },
  };
}

test('shows exclamation immediately on cold-start disconnect and clears it on connect', async () => {
  const h = createHarness();
  await h.state.markDiscoveryFailed({ error: 'CINDY_DISCONNECTED' });
  assert.equal(h.badgeText, '!');
  assert.equal(h.badgeColor, '#b87820');
  assert.equal(h.session.connection.connected, false);

  await h.state.markConnected({ port: 18810 });
  assert.equal(h.badgeText, '');
  assert.equal(h.badgeColor, '#287ad7');
  assert.equal(h.session.connection.connected, true);
  assert.equal(h.session.connection.port, 18810);
});

test('suppresses badge flash across transient loss and up to three consecutive misses before showing exclamation on the fourth', async () => {
  const h = createHarness();
  assert.equal(DEFAULT_FAILURES_BEFORE_BADGE, 4);
  await h.state.markConnected({ port: 18810 });
  h.badgeTextCalls.length = 0;

  await h.state.markTransientLoss({ error: 'SESSION_CHANGED' });
  assert.equal(h.badgeText, '');
  assert.equal(h.state.inGracePeriod(), true);

  for (let i = 1; i <= 3; i++) {
    await h.state.markDiscoveryFailed({ error: 'CINDY_DISCONNECTED' });
    assert.equal(h.badgeText, '', `miss ${i} should stay inside grace period`);
    assert.equal(h.state.inGracePeriod(), true);
  }
  assert.deepEqual(h.badgeTextCalls, []);

  await h.state.markDiscoveryFailed({ error: 'CINDY_DISCONNECTED' });
  assert.equal(h.badgeText, '!');
  assert.equal(h.badgeColor, '#b87820');
  assert.equal(h.state.inGracePeriod(), false);
});

test('pairing error on another port after prior connection respects grace period instead of flashing immediately', async () => {
  const h = createHarness();
  await h.state.markConnected({ port: 18811 });
  h.badgeTextCalls.length = 0;

  await h.state.markDiscoveryFailed({ error: 'PAIRING_REQUIRED' });
  assert.equal(h.badgeText, '');
  assert.equal(h.state.lastError(), 'PAIRING_REQUIRED');
  assert.equal(h.state.inGracePeriod(), true);

  await h.state.markConnected({ port: 18811 });
  assert.equal(h.badgeText, '');
  assert.equal(h.state.lastError(), null);
});

test('slow session storage never blocks clearing the exclamation badge on reconnect', async () => {
  const h = createHarness();
  await h.state.markDiscoveryFailed({ error: 'CINDY_DISCONNECTED' });
  assert.equal(h.badgeText, '!');

  let releaseStorage;
  h.setStorageHook(
    () =>
      new Promise(resolve => {
        releaseStorage = resolve;
      }),
  );

  const connectPromise = h.state.markConnected({ port: 18810 });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(h.badgeText, '');
  assert.equal(h.badgeColor, '#287ad7');
  assert.equal(h.state.badgeState(), 'connected');

  releaseStorage();
  await connectPromise;
});

test('late disconnect write never overwrites a recovered connection badge', async () => {
  const h = createHarness({ failuresBeforeBadge: 1 });
  await h.state.markConnected({ port: 18810 });

  let releaseSlowStorage;
  h.setStorageHook(values => {
    if (values.connection?.connected === false) {
      return new Promise(resolve => {
        releaseSlowStorage = resolve;
      });
    }
    return undefined;
  });

  const failingWrite = h.state.markDiscoveryFailed({ error: 'CINDY_DISCONNECTED' });
  await Promise.resolve();
  h.setStorageHook(null);
  const recoveryWrite = h.state.markConnected({ port: 18810 });
  releaseSlowStorage();

  await Promise.all([failingWrite, recoveryWrite]);
  assert.equal(h.badgeText, '');
  assert.equal(h.badgeColor, '#287ad7');
  assert.equal(h.session.connection.connected, true);
  assert.equal(h.state.badgeState(), 'connected');
});

test('heartbeat sync heals a stale badge when initial badge update failed', async () => {
  const h = createHarness();
  await h.state.markDiscoveryFailed({ error: 'CINDY_DISCONNECTED' });
  assert.equal(h.badgeText, '!');

  let shouldFail = true;
  h.setBadgeHook(() => {
    if (shouldFail) throw Error('TRANSIENT_ACTION_API_ERROR');
  });

  await h.state.markConnected({ port: 18810 });
  assert.equal(h.badgeText, '!');
  assert.equal(h.state.badgeState(), 'disconnected');

  shouldFail = false;
  h.badgeTextCalls.length = 0;
  await h.state.ensureBadgeSynced(18810);
  assert.equal(h.badgeText, '');
  assert.equal(h.badgeColor, '#287ad7');
  assert.deepEqual(h.badgeTextCalls, ['']);

  await h.state.ensureBadgeSynced(18810);
  assert.deepEqual(h.badgeTextCalls, ['']);
});

test('hydrating prior connected session preserves grace period and ignores late stale hydration after live events', async () => {
  const h1 = createHarness();
  h1.state.hydrate({ connected: true, port: 18845 });
  assert.equal(h1.state.lastPort(), 18845);

  await h1.state.markDiscoveryFailed({ error: 'CINDY_DISCONNECTED' });
  assert.equal(h1.badgeText, '');
  assert.equal(h1.state.inGracePeriod(), true);

  const h2 = createHarness();
  await h2.state.markConnected({ port: 18812 });
  h2.state.hydrate({ connected: false, port: 18899, error: 'PAIRING_REQUIRED' });
  assert.equal(h2.state.lastPort(), 18812);
  assert.equal(h2.state.lastError(), null);
});

test('portBatches prioritizes default band with relaxed timeout and prepends custom last port without duplicates', () => {
  const defaultBatches = portBatches(null);
  assert.equal(defaultBatches[0].probeTimeoutMs, DEFAULT_INITIAL_PROBE_MS);
  assert.deepEqual(defaultBatches[0].ports, [18810, 18811, 18812, 18813, 18814, 18815, 18816, 18817, 18818, 18819]);
  assert.equal(defaultBatches[1].probeTimeoutMs, DEFAULT_FALLBACK_PROBE_MS);

  const customBatches = portBatches(18845);
  assert.equal(customBatches[0].ports[0], 18845);
  assert.equal(customBatches[0].ports.length, 11);
  const allPorts = customBatches.flatMap(b => b.ports);
  assert.equal(allPorts.length, 100);
  assert.equal(new Set(allPorts).size, 100);
});
