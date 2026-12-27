import assert from 'node:assert/strict';
import http from 'node:http';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const desktopRequire = createRequire(new URL('../../../apps/desktop/package.json', import.meta.url));
const { chromium } = desktopRequire('playwright-core');
const { WebSocketServer } = desktopRequire('ws');

async function startMockBridge() {
  let sessionExpired = false;
  let currentSession = 'session-initial-1';
  let healthCount = 0;
  let wsConnections = 0;
  let activeSocket = null;
  let allowedExtensionId = null;
  let server = null;
  let wss = null;
  let port = 0;

  function createServer() {
    const nextWss = new WebSocketServer({ noServer: true });
    const nextServer = http.createServer((req, res) => {
      const extId = req.headers['x-my-browser-extension'];
      if (allowedExtensionId && extId !== allowedExtensionId) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'FORBIDDEN' }));
        return;
      }
      const send = (value, status = 200) => {
        const body = JSON.stringify(value);
        res.writeHead(status, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        });
        res.end(body);
      };
      if (req.method === 'GET' && req.url === '/health') {
        healthCount++;
        sessionExpired = false;
        return send({
          ok: true,
          plugin: 'my-browser',
          protocol: 3,
          version: '0.4.13',
          installedVersion: '99.0.0',
          extensionId: extId,
          session: currentSession,
          capabilities: ['learning-v1', 'learning-auth-v2', 'ws-v1'],
        });
      }
      if (sessionExpired || req.headers['x-my-browser-session'] !== currentSession) {
        return send({ ok: false, error: 'SESSION_CHANGED' }, 409);
      }
      if (req.method === 'POST' && req.url === '/ws/ticket') {
        return send({ ok: true, ticket: 'ticket-1' });
      }
      if (req.method === 'GET' && (req.url === '/poll?nowait=1' || req.url === '/poll')) {
        return send({ job: null });
      }
      return send({ ok: true });
    });

    nextServer.on('upgrade', (req, socket, head) => {
      if (req.url !== '/ws') {
        socket.destroy();
        return;
      }
      nextWss.handleUpgrade(req, socket, head, ws => {
        wsConnections++;
        activeSocket = ws;
        ws.on('message', raw => {
          let msg;
          try {
            msg = JSON.parse(raw.toString('utf8'));
          } catch {
            return;
          }
          if (msg.type === 'auth') {
            ws.send(JSON.stringify({ type: 'auth_ok' }));
          } else if (msg.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong', ts: msg.ts }));
          }
        });
        ws.on('close', () => {
          if (activeSocket === ws) activeSocket = null;
        });
      });
    });

    return { nextServer, nextWss };
  }

  async function listenOn(candidate) {
    const { nextServer, nextWss } = createServer();
    await new Promise((resolve, reject) => {
      nextServer.once('error', reject);
      nextServer.listen(candidate, '127.0.0.1', resolve);
    });
    server = nextServer;
    wss = nextWss;
    port = candidate;
  }

  for (let candidate = 18899; candidate >= 18820; candidate--) {
    try {
      await listenOn(candidate);
      break;
    } catch (err) {
      if (err?.code !== 'EADDRINUSE') throw err;
    }
  }
  assert.ok(port > 0, 'expected a free isolated mock bridge port');

  async function stopListening() {
    if (activeSocket) {
      try {
        activeSocket.terminate();
      } catch {}
      activeSocket = null;
    }
    if (wss) {
      const currentWss = wss;
      wss = null;
      currentWss.close();
    }
    if (server) {
      const currentServer = server;
      server = null;
      currentServer.closeAllConnections?.();
      await new Promise(resolve => currentServer.close(resolve));
    }
  }

  return {
    port,
    setAllowedExtensionId(id) {
      allowedExtensionId = id;
    },
    get wsConnections() {
      return wsConnections;
    },
    get healthCount() {
      return healthCount;
    },
    dropSocketAndExpireSession(nextSession) {
      sessionExpired = true;
      currentSession = nextSession;
      if (activeSocket) {
        activeSocket.terminate();
        activeSocket = null;
      }
    },
    async goOffline() {
      sessionExpired = true;
      await stopListening();
    },
    async comeOnline(nextSession) {
      currentSession = nextSession;
      await listenOn(port);
    },
    async close() {
      await stopListening();
    },
  };
}

async function waitFor(predicate, timeoutMs = 10000, stepMs = 50) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, stepMs));
  }
  throw Error('Timed out waiting for condition');
}

test('real background worker silently reconnects after ws drop without flashing exclamation and recovers after real outage', async t => {
  const bridge = await startMockBridge();
  const dir = mkdtempSync(join(tmpdir(), 'feige-bridge-conn-'));
  let context;
  t.after(async () => {
    try {
      await context?.close();
    } finally {
      await bridge.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const root = join(dir, 'extension');
  cpSync(join(import.meta.dirname, '../plugin/extension'), root, { recursive: true });
  const manifestPath = join(root, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  delete manifest.key;
  manifest.permissions = manifest.permissions.filter(name => !['nativeMessaging', 'dns'].includes(name));
  manifest.content_scripts = [];
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const connPath = join(root, 'bridge-connection.js');
  const connSrc = readFileSync(connPath, 'utf8');
  writeFileSync(
    connPath,
    connSrc.replace(
      'function portBatches(lastPort, start = 18810, end = 18909, step = 10)',
      `function portBatches(lastPort, start = ${bridge.port}, end = ${bridge.port}, step = 10)`,
    ),
  );

  context = await chromium.launchPersistentContext(join(dir, 'profile'), {
    headless: true,
    channel: 'chromium',
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--load-extension=' + root, '--disable-background-networking'],
  });
  const worker =
    context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker', { timeout: 10000 }));
  const extId = await worker.evaluate(() => chrome.runtime.id);
  bridge.setAllowedExtensionId(extId);

  const readBadge = () =>
    worker.evaluate(async () => ({
      text: await chrome.action.getBadgeText({}),
      color: await chrome.action.getBadgeBackgroundColor({}),
    }));

  await worker.evaluate(() => {
    globalThis.__badgeHistory = [];
    const original = chrome.action.setBadgeText.bind(chrome.action);
    chrome.action.setBadgeText = details => {
      if (details && details.tabId === undefined) globalThis.__badgeHistory.push(details.text);
      return original(details);
    };
  });

  await waitFor(() => bridge.wsConnections >= 1);
  await waitFor(async () => (await readBadge()).text === '');
  const initialBadge = await readBadge();
  assert.deepEqual(initialBadge, { text: '', color: [40, 122, 215, 255] });

  await worker.evaluate(() => {
    globalThis.__badgeHistory.length = 0;
  });

  const wsBeforeDrop = bridge.wsConnections;
  const dropAt = Date.now();
  bridge.dropSocketAndExpireSession('session-reconnected-2');

  await waitFor(() => bridge.wsConnections > wsBeforeDrop, 8000);
  const reconnectMs = Date.now() - dropAt;
  const historyAfterDrop = await worker.evaluate(() => globalThis.__badgeHistory.slice());
  assert.equal(
    historyAfterDrop.includes('!'),
    false,
    'transient ws drop must not flash ! badge: ' + JSON.stringify(historyAfterDrop),
  );
  assert.deepEqual(await readBadge(), { text: '', color: [40, 122, 215, 255] });

  const offlineAt = Date.now();
  await bridge.goOffline();
  await new Promise(resolve => setTimeout(resolve, 1500));
  const duringGraceBadge = await readBadge();
  assert.equal(duringGraceBadge.text, '', 'brief outage inside 4-probe grace window should not flash !');

  await waitFor(async () => (await readBadge()).text === '!', 12000, 50);
  const badgeOnMs = Date.now() - offlineAt;
  assert.ok(badgeOnMs >= 2500, 'expected ! only after consecutive failed probes, got ' + badgeOnMs + 'ms');
  const offlineBadge = await readBadge();
  assert.deepEqual(offlineBadge, { text: '!', color: [184, 120, 32, 255] });

  const wsBeforeRecovery = bridge.wsConnections;
  const recoverAt = Date.now();
  await bridge.comeOnline('session-recovered-3');
  await waitFor(async () => (await readBadge()).text === '', 12000, 50);
  const badgeOffMs = Date.now() - recoverAt;
  await waitFor(() => bridge.wsConnections > wsBeforeRecovery, 5000);
  const recoveredBadge = await readBadge();
  assert.deepEqual(recoveredBadge, { text: '', color: [40, 122, 215, 255] });
});
