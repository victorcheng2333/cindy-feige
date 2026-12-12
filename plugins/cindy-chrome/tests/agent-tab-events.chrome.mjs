import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchTabFixture } from './chrome-fixture.mjs';

for (const styled of [false, true]) {
  test('Chrome selects a temporary tab after closing the foreground page with tabGroups ' + (styled ? 'granted' : 'optional'), { timeout: 25000 }, async t => {
    const { worker, baseUrl } = await launchTabFixture(t, styled);
    const observed = await worker.evaluate(async base => {
      const { tabs } = chrome;
      const [source] = await tabs.query({ url: base + '/ask' });
      const url = base + '/channel-22';
      const temporary = await self.runFixtureJob('open', { url, guard: true, temporaryRead: true, sourceTabId: source.id });
      const close = () => self.runFixtureJob('close', { url, tabId: temporary.tabId, guard: true, own: true });
      const selected = new Promise(resolve => {
        const listener = ({ tabId }) => {
          if (tabId !== temporary.tabId) return;
          tabs.onActivated.removeListener(listener);
          resolve();
        };
        tabs.onActivated.addListener(listener);
      });
      await tabs.remove(source.id);
      await selected;
      const active = (await tabs.get(temporary.tabId)).active;
      const protectedWhileVisible = (await close()).error;
      const other = await tabs.create({ windowId: source.windowId, active: true, url: base + '/next' });
      const released = (await close()).ok;
      const remaining = await tabs.query({ windowId: source.windowId });
      return { active, protectedWhileVisible, released, keptOther: remaining.length === 1 && remaining[0].id === other.id };
    }, baseUrl);
    assert.deepEqual(observed, { active: true, protectedWhileVisible: 'USER_WINDOW', released: true, keptOther: true });
  });
}

test('idle cleanup protects visible and interacted pages but releases an untouched automatic selection', { timeout: 30000 }, async t => {
  const { worker, baseUrl, context } = await launchTabFixture(t, false, { withContent: true });
  for (const action of ['none', 'click', 'scroll']) {
    const url = baseUrl + '/temporary-' + action;
    const id = await worker.evaluate(async url => {
      const [source] = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab = await self.runFixtureJob('open', { url, guard: true, temporaryRead: true, sourceTabId: source.id });
      if (!tab.ok) throw Error(tab.error);
      await chrome.tabs.remove(source.id);
      return tab.tabId;
    }, url);
    const page = context.pages().find(item => item.url() === url);
    await page.waitForFunction(() => !document.hidden && document.title.startsWith('[Cindy]'), null, { timeout: 4000 });
    await worker.evaluate(tabId => self.runIdleCleanup(tabId), id);
    assert.equal(page.isClosed(), false);
    if (action === 'click') await page.locator('p').first().click();
    if (action === 'scroll') await page.mouse.wheel(0, 100);
    if (action !== 'none') await page.waitForFunction(() => document.title === 'Channel', null, { timeout: 4000 });
    const kept = await worker.evaluate(async ({ id, base }) => {
      const { windowId } = await chrome.tabs.get(id);
      await chrome.tabs.create({ windowId, active: true, url: base + '/next' });
      await self.runIdleCleanup(id);
      const kept = await chrome.tabs.get(id).then(() => true, () => false);
      if (kept) await chrome.tabs.remove(id);
      return kept;
    }, { id, base: baseUrl });
    assert.equal(kept, action !== 'none', action);
  }
});

test('a source window disappearing during Chrome tab creation opens exactly one fallback page', { timeout: 25000 }, async t => {
  const { worker, baseUrl } = await launchTabFixture(t, true);
  const result = await worker.evaluate(async base => {
    const { tabs, windows } = chrome;
    const [original] = await tabs.query({ url: base + '/ask' });
    const source = await windows.create({ url: base + '/ask-in-window', focused: false });
    const url = base + '/channel-1';
    const create = tabs.create.bind(tabs);
    let removed = false;
    tabs.create = async options => {
      if (options.windowId === source.id) {
        await windows.remove(source.id);
        removed = true;
      }
      return create(options);
    };
    try {
      const opened = await self.runFixtureJob('open', { url, guard: true, temporaryRead: true, sourceTabId: source.tabs[0].id });
      const pages = await tabs.query({ url });
      return {
        removed, opened: opened.ok, count: pages.length,
        inAgentWindow: pages[0]?.windowId !== original.windowId && pages[0]?.windowId === (await chrome.storage.local.get('agentWindow')).agentWindow,
        unchanged: (await tabs.get(original.id)).active,
      };
    } finally {
      tabs.create = create;
    }
  }, baseUrl);
  assert.deepEqual(result, { removed: true, opened: true, count: 1, inAgentWindow: true, unchanged: true });
});
