'use strict';
(() => {
  const DEFAULT_FAILURES_BEFORE_BADGE = 4;
  const DEFAULT_UI_TIMEOUT_MS = 2000;
  const DEFAULT_INITIAL_PROBE_MS = 1200;
  const DEFAULT_FALLBACK_PROBE_MS = 450;
  const DEFAULT_HANDSHAKE_MS = 2000;

  function withTimeout(promise, ms) {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('CONNECTION_UI_TIMEOUT')), ms);
      }),
    ]).finally(() => clearTimeout(timer));
  }

  function portBatches(lastPort, start = 18810, end = 18909, step = 10) {
    const primaryEnd = Math.min(end, start + step - 1);
    const primary = [];
    for (let port = start; port <= primaryEnd; port++) primary.push(port);
    const hasCustomLast =
      Number.isInteger(lastPort) &&
      lastPort > primaryEnd &&
      lastPort <= end;
    if (hasCustomLast) primary.unshift(lastPort);
    const batches = [{ ports: primary, probeTimeoutMs: DEFAULT_INITIAL_PROBE_MS }];
    for (let first = primaryEnd + 1; first <= end; first += step) {
      const ports = [];
      for (let port = first; port < first + step && port <= end; port++) {
        if (hasCustomLast && port === lastPort) continue;
        ports.push(port);
      }
      if (ports.length) batches.push({ ports, probeTimeoutMs: DEFAULT_FALLBACK_PROBE_MS });
    }
    return batches;
  }

  function create({
    chrome,
    sessionStore,
    meta,
    failuresBeforeBadge = DEFAULT_FAILURES_BEFORE_BADGE,
    uiTimeoutMs = DEFAULT_UI_TIMEOUT_MS,
  }) {
    let epoch = 0;
    let intendedConnected = false;
    let hasConnectedOnce = false;
    let badgeState = null;
    let lastPort = null;
    let lastError = null;
    let discoveryFailures = 0;
    let writeQueue = Promise.resolve();

    function enqueue(task) {
      const next = writeQueue.then(task, task);
      writeQueue = next.catch(() => {});
      return next;
    }

    async function writeBadge(connected, myEpoch) {
      if (intendedConnected !== connected || myEpoch !== epoch) return;
      try {
        await withTimeout(
          Promise.all([
            chrome.action.setBadgeText({ text: connected ? '' : '!' }),
            chrome.action.setBadgeBackgroundColor({ color: connected ? '#287ad7' : '#b87820' }),
          ]),
          uiTimeoutMs,
        );
        if (intendedConnected === connected && myEpoch === epoch) {
          badgeState = connected ? 'connected' : 'disconnected';
        }
      } catch {}
    }

    async function writeSession(state, myEpoch) {
      if (intendedConnected !== state.connected || myEpoch !== epoch) return;
      await withTimeout(
        sessionStore.set({ connection: { ...state, ...meta() } }),
        uiTimeoutMs,
      ).catch(() => {});
    }

    function hydrate(saved) {
      if (epoch > 0 || !saved || typeof saved !== 'object') return;
      if (Number.isInteger(saved.port)) lastPort = saved.port;
      if (saved.connected === true) hasConnectedOnce = true;
      if (typeof saved.error === 'string' && saved.error) lastError = saved.error;
    }

    function markConnected(info = {}) {
      intendedConnected = true;
      hasConnectedOnce = true;
      discoveryFailures = 0;
      lastError = null;
      if (Number.isInteger(info.port)) lastPort = info.port;
      const myEpoch = ++epoch;
      const payload = { connected: true, ...info };
      return enqueue(async () => {
        if (!intendedConnected || myEpoch !== epoch) return;
        await Promise.all([writeBadge(true, myEpoch), writeSession(payload, myEpoch)]);
      });
    }

    function ensureBadgeSynced(port) {
      if (!intendedConnected) return Promise.resolve();
      if (Number.isInteger(port)) lastPort = port;
      if (badgeState === 'connected') return Promise.resolve();
      const myEpoch = ++epoch;
      return enqueue(async () => {
        if (!intendedConnected || myEpoch !== epoch || badgeState === 'connected') return;
        await writeBadge(true, myEpoch);
      });
    }

    function markTransientLoss(info = {}) {
      intendedConnected = false;
      if (typeof info.error === 'string' && info.error) lastError = info.error;
      return Promise.resolve();
    }

    function markDiscoveryFailed(info = {}) {
      intendedConnected = false;
      discoveryFailures++;
      const error = typeof info.error === 'string' && info.error ? info.error : 'CINDY_DISCONNECTED';
      lastError = error;
      const immediate = !hasConnectedOnce || discoveryFailures >= failuresBeforeBadge;
      const myEpoch = ++epoch;
      const payload = { connected: false, ...info, error };
      return enqueue(async () => {
        if (intendedConnected || myEpoch !== epoch) return;
        const tasks = [writeSession(payload, myEpoch)];
        if (immediate) tasks.push(writeBadge(false, myEpoch));
        await Promise.all(tasks);
      });
    }

    return {
      hydrate,
      markConnected,
      ensureBadgeSynced,
      markTransientLoss,
      markDiscoveryFailed,
      inGracePeriod: () =>
        !intendedConnected &&
        hasConnectedOnce &&
        discoveryFailures < failuresBeforeBadge,
      lastPort: () => lastPort,
      lastError: () => lastError,
      badgeState: () => badgeState,
      isConnected: () => intendedConnected,
      handshakeTimeoutMs: DEFAULT_HANDSHAKE_MS,
      portBatches: () => portBatches(lastPort),
      flush: () => writeQueue,
    };
  }

  globalThis.CindyBridgeConnection = {
    create,
    portBatches,
    DEFAULT_FAILURES_BEFORE_BADGE,
    DEFAULT_INITIAL_PROBE_MS,
    DEFAULT_FALLBACK_PROBE_MS,
    DEFAULT_HANDSHAKE_MS,
  };
})();
