import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const { chromium } = createRequire(new URL('../../../apps/desktop/package.json', import.meta.url))('playwright-core');
const source = join(import.meta.dirname, '../plugin/extension');

export async function launchTabFixture(t, styled = false, { withContent = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'feige-tabs-'));
  const server = createServer((request, response) => {
    if (request.url.startsWith('/offline')) return request.socket.destroy();
    response.writeHead(request.url.startsWith('/missing') ? 404 : 200, { 'Content-Type': 'text/html' });
    response.end('<title>Channel</title><p>Channel ' + (request.url.match(/^\/channel-(\d+)$/)?.[1] || 'index') + '</p><p>' + 'Fixture '.repeat(42) + '</p>');
  });
  let context;
  t.after(async () => {
    try { await context?.close(); }
    finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  const extension = join(dir, 'extension');
  cpSync(source, extension, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(extension, 'manifest.json'), 'utf8'));
  manifest.permissions = manifest.permissions.filter(name => !['nativeMessaging', 'dns'].includes(name));
  manifest.host_permissions = ['http://127.0.0.1/*'];
  manifest.content_scripts = withContent ? [{ ...manifest.content_scripts[0], matches: manifest.host_permissions }] : [];
  if (styled) {
    manifest.permissions.push('tabGroups');
    manifest.optional_permissions = [];
  }
  manifest.background.service_worker = 'fixture.js';
  writeFileSync(join(extension, 'manifest.json'), JSON.stringify(manifest));
  writeFileSync(join(extension, 'fixture.js'), [
    'const localFetch = self.fetch.bind(self);',
    'self.fetch = (input, options) => {',
    '  if (String(input).startsWith("chrome-extension://")) return localFetch(input, options);',
    '  if (String(input) === "https://fixture.test/authorize") return Promise.resolve(Response.json({ok:true,policy:MyBrowserPolicy.defaults()}));',
    '  return Promise.reject(Error("offline"));',
    '};',
    'importScripts("background.js");',
    'self.runFixtureJob = (action, payload, taskId="fixture") => handle({action, payload, taskId, id:crypto.randomUUID()}, MyBrowserPolicy.defaults(), {base:"https://fixture.test"});',
    'self.openEvents = [];',
    'self.panelSource = (tabId, key="fixture") => { learningCalls.set(key, {panelTabId:tabId,onTabOpened:n=>self.openEvents.push([key,n])}); };',
    'self.endFixtureTurn = async (key="fixture") => {',
    '  const call = learningCalls.get(key);',
    '  learningCalls.delete(key);',
    '  await finishPanelReads(call);',
    '};',
    'self.upgradeFeige = async previous => panelWork.upgradeGroups(previous, await loadAgentTabs());',
    'self.runIdleCleanup = async id => {',
    '  const record = [...owned.values()].find(entry => entry.id === id);',
    '  record.used = Date.now() - 600001;',
    '  await cleanup();',
    '};',
  ].join('\n'));
  context = await chromium.launchPersistentContext(join(dir, 'profile'), {
    channel: 'chromium', headless: true, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--load-extension=' + extension, '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  await context.pages()[0].goto(baseUrl + '/ask');
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 10000 });
  return { dir, worker, baseUrl, context };
}
