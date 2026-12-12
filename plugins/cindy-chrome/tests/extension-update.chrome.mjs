import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const { chromium } = createRequire(new URL('../../../apps/desktop/package.json', import.meta.url))('playwright-core');

test('a tab-specific Chrome panel defers updates on screen and can update after switching away', { timeout: 25000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'feige-update-'));
  let context;
  t.after(async () => {
    try { await context?.close(); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });
  const extension = join(dir, 'extension');
  cpSync(join(import.meta.dirname, '../plugin/extension'), extension, { recursive: true });
  const path = join(extension, 'manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  manifest.version = '0.4.1';
  manifest.background.service_worker = 'fixture.js';
  manifest.content_scripts = [];
  manifest.permissions = manifest.permissions.filter(name => !['nativeMessaging', 'dns'].includes(name));
  manifest.host_permissions = ['https://fixture.test/*'];
  writeFileSync(path, JSON.stringify(manifest));
  writeFileSync(join(extension, 'fixture.js'), [
    'const localFetch = self.fetch.bind(self), clock = Date.now;',
    'self.fetch = (u,o) => String(u).startsWith("chrome-extension://") ? localFetch(u,o) : Promise.reject(Error("offline"));',
    'self.elapsed = 0; Date.now = () => clock() + self.elapsed;',
    'self.reloads = 0; chrome.runtime.reload = () => { self.reloads++; };',
    'self.saved = new Promise(resolve => chrome.storage.onChanged.addListener(changes => { if(changes.cindyChats) resolve(); }));',
    'self.hidden = new Promise(resolve => chrome.runtime.onConnect.addListener(p => p.onMessage.addListener(m => {',
    '  if(m.type === "updateIdle" && m.tabId) resolve(m.tabId);',
    '})));',
    'importScripts("background.js");',
    'self.checkUpdate = async () => { await extensionUpdate.check(); return [extensionUpdate.pending, self.reloads]; };',
  ].join('\n'));
  writeFileSync(join(extension, 'control.html'), '<button>Show panel</button><script src="control.js"></script>');
  writeFileSync(join(extension, 'control.js'), [
    'const tabId = Number(location.hash.slice(1));',
    'document.querySelector("button").onclick = async () => {',
    '  chrome.sidePanel.setOptions({tabId,enabled:true,path:"sidepanel.html?tab="+tabId});',
    '  await chrome.sidePanel.open({tabId});document.title="Open";',
    '};',
  ].join('\n'));
  context = await chromium.launchPersistentContext(join(dir, 'profile'), {
    channel: 'chromium', headless: true, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--load-extension=' + extension, '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const source = context.pages()[0];
  await context.route('https://fixture.test/**', route => route.fulfill({ contentType: 'text/html', body: '<title>Source</title>' }));
  await source.goto('https://fixture.test/ask');
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 10000 });
  const { url, tabId } = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://fixture.test/ask' });
    return { url: chrome.runtime.getURL('control.html'), tabId: tab.id };
  });
  const control = await context.newPage();
  await control.goto(url + '#' + tabId);
  await control.getByText('Show panel').click();
  await control.waitForFunction(() => document.title === 'Open');
  await source.bringToFront();
  await source.waitForFunction(() => !document.hidden);
  await worker.evaluate(() => self.saved);
  writeFileSync(path, JSON.stringify({ ...manifest, version: '0.4.2' }));
  const check = (elapsed = 0) => worker.evaluate(ms => { self.elapsed += ms; return self.checkUpdate(); }, elapsed);
  assert.deepEqual(await check(), ['0.4.2', 0]);
  assert.deepEqual(await check(31000), ['0.4.2', 0]);
  await control.bringToFront();
  assert.equal(await worker.evaluate(() => self.hidden), tabId);
  assert.deepEqual(await check(), ['0.4.2', 0]);
  assert.deepEqual(await check(31000), ['0.4.2', 1]);
});
