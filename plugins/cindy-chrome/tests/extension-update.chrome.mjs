import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const { chromium } = createRequire(new URL('../../../apps/desktop/package.json', import.meta.url))('playwright-core');

test('Chrome defers updates on screen, reloads once when idle and restores the same chat', { timeout: 25000 }, async t => {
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
    'self.hidden = new Promise(resolve => chrome.runtime.onConnect.addListener(p => p.onMessage.addListener(m => {',
    '  if(m.type === "updateIdle" && m.tabId) resolve(m.tabId);',
    '})));',
    'importScripts("background.js");',
    'self.checkUpdate = async () => { await extensionUpdate.check(); return extensionUpdate.pending; };',
    'self.bindings = async () => { await chatService.load(); return chatService.updateTabs(); };',
  ].join('\n'));
  const panelFile=join(extension,'sidepanel.html');
  writeFileSync(panelFile,readFileSync(panelFile,'utf8').replace('</body>','<script defer src="opened.js"></script></body>'));
  writeFileSync(join(extension,'opened.js'),`
    const list=document.getElementById('messages');
    const check=()=>{
      const question=list.querySelector('.user-text'),answer=list.querySelector('.assistant .md');
      if(!question||!answer)return;
      observer.disconnect();
      chrome.runtime.sendMessage({testPanelText:[question.textContent.trim(),answer.textContent.trim()]}).catch(()=>{});
    };
    const observer=new MutationObserver(check);
    observer.observe(list,{childList:true,subtree:true});check();
  `);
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
  await source.goto('chrome://extensions/');
  const developerMode = source.locator('extensions-toolbar #devMode');
  if (await developerMode.getAttribute('aria-checked') === 'false') await developerMode.click();
  assert.equal(await developerMode.getAttribute('aria-checked'), 'true');
  await context.route('https://fixture.test/**', route => route.fulfill({ contentType: 'text/html', body: '<title>Source</title>' }));
  await source.goto('https://fixture.test/ask');
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 10000 });
  const { url, tabId } = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://fixture.test/ask' });
    const id = 'existing-chat';
    const messages = [{ role: 'user', text: 'Saved question' }, { role: 'assistant', text: 'Saved answer' }];
    await chrome.storage.local.set({ cindyChats: [{ id, url: tab.url, messages }] });
    await chrome.storage.session.set({ cindyChatTabs: [[tab.id, id]] });
    self.openedChat = new Promise(resolve => chrome.runtime.onMessage.addListener(m => { if(m.testPanelText)resolve(m.testPanelText); }));
    self.historyWrites = 0;
    chrome.storage.onChanged.addListener(changes => { if (changes.cindyChats?.oldValue) self.historyWrites++; });
    return { url: chrome.runtime.getURL('control.html'), tabId: tab.id };
  });
  const control = await context.newPage();
  await control.goto(url + '#' + tabId);
  await control.getByText('Show panel').click();
  await control.waitForFunction(() => document.title === 'Open');
  await source.bringToFront();
  await source.waitForFunction(() => !document.hidden);
  assert.deepEqual(await worker.evaluate(() => self.openedChat), ['Saved question', 'Saved answer']);
  const bindings = [[tabId, 'existing-chat', 'https://fixture.test/ask']];
  assert.deepEqual(await worker.evaluate(() => self.bindings()), bindings);
  const replacements = [];
  context.on('serviceworker', next => replacements.push(next));
  const imported = join(extension, 'chat-service.js');
  writeFileSync(imported, readFileSync(imported, 'utf8') + "\nself.importedCode = 'new';\n");
  writeFileSync(path, JSON.stringify({ ...manifest, version: '0.4.2' }));
  const check = async (elapsed = 0) => [
    await worker.evaluate(ms => { self.elapsed += ms; return self.checkUpdate(); }, elapsed), replacements.length,
  ];
  assert.deepEqual(await check(), ['0.4.2', 0]);
  assert.deepEqual(await check(31000), ['0.4.2', 0]);
  await control.bringToFront();
  assert.equal(await worker.evaluate(() => self.hidden), tabId);
  assert.equal(await worker.evaluate(() => self.historyWrites),0);
  assert.deepEqual(await check(), ['0.4.2', 0]);
  const replacement = context.waitForEvent('serviceworker', { timeout: 8000 });
  await worker.evaluate(() => { self.elapsed += 31000; void self.checkUpdate(); });
  const updated = await replacement;
  assert.equal(updated.url(), worker.url());
  assert.equal(await updated.evaluate(() => chrome.runtime.getManifest().version), '0.4.2');
  assert.equal(await updated.evaluate(() => self.importedCode), 'new');
  assert.deepEqual(await updated.evaluate(() => self.bindings()), bindings);
  assert.deepEqual(await updated.evaluate(async () => {
    const { cindyChats } = await chrome.storage.local.get('cindyChats');
    return cindyChats.find(chat => chat.id === 'existing-chat').messages.map(message => message.text);
  }), ['Saved question', 'Saved answer']);
  assert.equal(await updated.evaluate(() => self.checkUpdate()), null);
  assert.equal(replacements.length, 1);
  assert.equal(await source.title(), 'Source');
});
