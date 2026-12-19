import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createServer } from 'vite';
import { launchTabFixture } from './chrome-fixture.mjs';

async function loadDesktopModules(dir) {
  const server = await createServer({
    root: join(import.meta.dirname, '../../..'), configFile: false, envFile: false,
    cacheDir: join(dir, 'vite'), logLevel: 'error', optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, watch: null, hmr: false, ws: false }, ssr: { noExternal: [/^@cindy\//] },
  });
  try {
    const main = '/apps/desktop/src/main/';
    const [{ createLiziMcpProviders }, { UserBrowserBackend }, { BrowserTabLeases }, { validateBrowserExtensionJob }] = await Promise.all([
      server.ssrLoadModule('/packages/lizi-mcps/src/providers.ts'),
      server.ssrLoadModule(main + 'mcp-integrations/browser-backend/user-browser-backend.ts'),
      server.ssrLoadModule(main + 'browser-extension/tab-leases.ts'),
      server.ssrLoadModule(main + 'browser-extension/policy.ts'),
    ]);
    return { createLiziMcpProviders, UserBrowserBackend, BrowserTabLeases, validateBrowserExtensionJob };
  } finally {
    await server.close();
  }
}

async function sidebar(t) {
  const { dir, worker, baseUrl, context } = await launchTabFixture(t);
  const { createLiziMcpProviders, UserBrowserBackend, BrowserTabLeases, validateBrowserExtensionJob } = await loadDesktopModules(dir);
  const source = await worker.evaluate(async url => {
    const [origin] = await chrome.tabs.query({ url });
    const live = new Set();
    const metrics = self.metrics = { windows: 0, switches: 0, peak: 0, groups: [], events: [] };
    chrome.tabs.onCreated.addListener(tab => {
      live.add(tab.id);
      metrics.events.push(['open', tab.id, live.size]);
      metrics.peak = Math.max(metrics.peak, live.size);
    });
    chrome.tabs.onRemoved.addListener(id => {
      live.delete(id);
      metrics.events.push(['close', id, live.size]);
    });
    chrome.windows.onCreated.addListener(() => metrics.windows++);
    chrome.tabs.onActivated.addListener(() => metrics.switches++);
    return { id: origin.id, url, version: chrome.runtime.getManifest().version };
  }, baseUrl + '/ask');
  const client = {
    id: 'client-aaaaaaaa', browser: 'chrome', version: source.version, protocolVersion: '0.4.13',
    capabilities: ['page-guard-v1'], connected: true,
  };
  const taskId = 'side-test';
  const leases = new BrowserTabLeases();
  leases.grant({ taskId, tabId: source.id, url: source.url, instanceId: 'my-browser', browser: client.id });
  let queue = Promise.resolve();
  const actions = [];
  const bridge = {
    connectedClients: () => [client],
    status: async () => ({ ok: true, clients: [client], pending: 0 }),
    act(action, data, options) {
      const payload = validateBrowserExtensionJob(action, data);
      const result = queue.then(() => worker.evaluate(async job => {
        const response = await self.runFixtureJob(job.action, job.payload, job.taskId);
        if (job.action === 'open' && response.ok) self.metrics.groups.push((await chrome.tabs.get(response.tabId)).groupId);
        return response;
      }, { action, payload, taskId: options?.taskId }));
      queue = result.then(response => actions.push({ action, payload, response, task: options?.taskId }));
      return result;
    },
  };
  const control = { bridge, ghostId: 'my-browser', instanceId: 'my-browser', pluginName: 'Cindy for Chrome · Feige' };
  const backend = new UserBrowserBackend({
    getPageControl: () => control, getTabLease: id => leases.get(id), logger: { info() {}, warn() {} },
  });
  const provider = createLiziMcpProviders({ browser: {
    getRuntime: () => backend, getBackendKind: () => 'user-browser', getSidebarReadScope: id => leases.get(id),
  } }).find(p => p.name === 'cindy_browser');
  const host = provider.toHostTools({ agentKind: 'codex', sessionId: taskId, workingDir: dir });
  t.after(async () => { await host.close(); await backend.dispose(); });
  return {host, actions, source, worker, baseUrl, context, settled: () => queue};
}

test('a script-restricted document can be read past the single field limit in the original tab', async t => {
  const {host, actions, source, context, settled} = await sidebar(t);
  await context.pages()[0].evaluate(() => {
    const csp=document.createElement('meta');
    csp.httpEquiv='Content-Security-Policy';
    csp.content="script-src 'self'";
    document.head.append(csp);
    const main=document.createElement('article');
    main.innerHTML='<p>Introduction</p><p>'+'Section '.repeat(1400)+'</p><p>Closing instructions</p><span hidden>private note</span>';
    document.body.append(main);
  });
  const read=async (offset, maxChars) => {
    const output=await host.call('browser',{action:'read',targetId:String(source.id),selector:'article',offset,maxChars});
    await settled();
    const body=JSON.parse(output.content[0].text);
    assert.equal(body.ok,true,body.message);
    return body.pages[0];
  };
  const full=await read(0,20000);
  assert.equal(full.ok,true,full.message);
  assert.ok(actions.some(item=>item.response.error==='EVAL_BLOCKED_BY_PAGE'));
  assert.ok(full.text.includes('Closing instructions'),String(full.chars));
  assert.ok(!full.text.includes('private note')&&!full.text.includes('Channel index'));
  const tail=await read(10800,1500);
  assert.ok(tail.text.includes('Closing instructions'));
  assert.ok(actions.some(item=>item.action==='text'&&item.payload.selector==='article'&&item.payload.tabId===source.id));
  assert.ok(!actions.some(item=>item.action==='open'||item.action==='close'));
});

test('two concurrent sidebar reads share three real Chrome tabs through the desktop provider', async t => {
  const {host, actions, source, worker, baseUrl, settled} = await sidebar(t);
  const taskId='side-test';
  const read = async pages => {
    const output = await host.call('browser', { action: 'read', pages, maxChars: 200 });
    return JSON.parse(output.content[0].text).pages;
  };
  for (const withFailures of [false, true]) {
    actions.length = 0;
    await worker.evaluate(() => { self.metrics.groups = []; self.metrics.events = []; self.metrics.peak = 0; });
    const urls = Array.from({ length: 16 }, (_, i) => baseUrl + (withFailures && i % 2 ? '/offline-' : '/channel-') + i);
    const results = (await Promise.all([read(urls.slice(0, 8)), read(urls.slice(8))])).flat();
    await settled();
    assert.deepEqual(results.map(item => item.ok ? item.url : item.requested), urls);
    for (const [i, result] of results.entries()) {
      if (withFailures && i % 2) {
        assert.equal(result.ok, false);
        assert.match(result.message, /PAGE_LOAD_FAILED/);
      } else {
        assert.equal(result.ok, true, result.message);
        assert.equal(result.url, urls[i]);
        assert.equal(result.requested, undefined);
        assert.equal(result.text.split('\n')[0].trim(), 'Channel ' + i);
      }
    }
    const opens = actions.filter(call => call.action === 'open');
    assert.equal(opens.length, 16);
    assert.ok(opens.every(r => r.task === taskId && r.payload.sourceTabId === source.id && r.payload.temporaryRead));
    const checks = actions.filter(call => call.action === 'tabs');
    assert.ok(checks.length > 0 && checks.every(r => r.response.tabs.length === 1 && r.response.tabs[0].id === r.payload.tabId));
    assert.equal(actions.filter(r => r.action === 'close' && r.response.ok).length, withFailures ? 8 : 16);
    const observed = await worker.evaluate(async () => ({
      ...self.metrics, groupCount: new Set(self.metrics.groups).size, remaining: (await chrome.tabs.query({})).map(tab => tab.id),
    }));
    assert.equal(observed.windows, 0);
    assert.equal(observed.switches, 0);
    assert.equal(observed.peak, 3);
    assert.equal(observed.groupCount, 1, JSON.stringify({ withFailures, events: observed.events, groups: observed.groups }));
    assert.notEqual(observed.groups[0], -1);
    assert.deepEqual(observed.remaining, [source.id]);
  }
});
