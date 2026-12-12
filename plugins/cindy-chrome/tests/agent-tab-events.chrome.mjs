import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchTabFixture } from './chrome-fixture.mjs';

test('a finished panel request reports real opens and reclaims a missed close only after completion', { timeout: 20000 }, async t => {
  const { worker, baseUrl, context } = await launchTabFixture(t, true);
  await context.route('https://fixture.test/**', route => route.fulfill({ contentType: 'text/html', body: '<title>Question</title>' }));
  await context.pages()[0].goto('https://fixture.test/ask');
  const result = await worker.evaluate(async base => {
    const [source] = await chrome.tabs.query({ url: 'https://fixture.test/ask' });
    const frame = await chrome.webNavigation.getFrame({ tabId: source.id, frameId: 0 });
    const counts = [], events = [];
    const relay = { discover: self.discover, learningFetch: self.learningFetch };
    let opened;
    const closed = new Promise(resolve => chrome.tabs.onRemoved.addListener(tabId => {
      if (tabId === opened?.tabId) { events.push('closed'); resolve(); }
    }));
    self.discover = async () => ({ base: 'https://fixture.test', learning: true });
    self.learningFetch = async (_target, path, _body, check) => {
      await check();
      if (path === '/learning/start') return { ok: true };
      if (path !== '/learning/result') throw Error('unexpected call');
      if (!opened) {
        opened = await self.runFixtureJob('open', { url: base + '/missing', sourceTabId: source.id, guard: true, temporaryRead: true });
        if (!opened.ok) throw Error(opened.error);
        return { done: false, progress: { stage: 'model' } };
      }
      await chrome.tabs.get(opened.tabId);
      events.push('finished');
      return { done: true, result: { ok: true, text: 'done' } };
    };
    try {
      const id = crypto.randomUUID();
      const reply = await self.learningRequest({
        id, tabId: source.id, documentId: frame.documentId, chatId: crypto.randomUUID(),
        request: { op: 'conversation', scenario: 'webpage-chat', text: 'Fixture', instruction: 'Check pages', source: { url: source.url, title: 'Fixture' } },
        onProgress: p => events.push(p.stage), onTabOpened: n => counts.push(n),
      }, { url: chrome.runtime.getURL('sidepanel.html'), documentId: 'chat-' + id });
      await closed;
      return { answer: reply.text, counts, events, left: (await chrome.tabs.query({})).length };
    } finally {
      Object.assign(self, relay);
    }
  }, baseUrl);
  assert.deepEqual(result, { answer: 'done', counts: [1], events: ['model', 'finished', 'closed'], left: 1 });
});

test('a quick look can be released, even when the close arrived while it was visible', { timeout: 30000 }, async t => {
  const { worker, baseUrl, context } = await launchTabFixture(t, true, { withContent: true });
  for (const action of ['preview', 'defer', 'click', 'scroll', 'type', 'reload', 'pin', 'regroup', 'ordinary']) {
    const url = baseUrl + '/inspect-' + action;
    const { source, id } = await worker.evaluate(async ({ base, url, action }) => {
      const [source] = await chrome.tabs.query({ url: base + '/ask' });
      const opened = await self.runFixtureJob('open', {
        url, sourceTabId: source.id, guard: true, ...(action === 'ordinary' ? {} : { temporaryRead: true }),
      });
      if (!opened.ok) throw Error(opened.error);
      return { source: source.id, id: opened.tabId };
    }, { base: baseUrl, url, action });
    const page = context.pages().find(item => item.url() === url);
    await page.waitForFunction(() => document.title.startsWith('[Cindy]'), null, { timeout: 5000 });
    await worker.evaluate(id => chrome.tabs.update(id, { active: true }), id);
    const close = () => worker.evaluate(({ id, url }) => self.runFixtureJob('close', { url, tabId: id, guard: true, own: true }), { id, url });
    if (action === 'defer') {
      assert.equal((await close()).error, 'USER_WINDOW');
      assert.equal(page.isClosed(), false);
    }
    if (action === 'click') await page.locator('p').first().click();
    if (action === 'scroll') await page.mouse.wheel(0, 90);
    if (action === 'type') await page.keyboard.press('a');
    if (['click', 'scroll', 'type'].includes(action)) await page.waitForFunction(() => document.title === 'Channel', null, { timeout: 4000 });
    if (action === 'pin') await worker.evaluate(id => chrome.tabs.update(id, { pinned: true }), id);
    if (action === 'reload') await page.reload();
    if (action === 'regroup') await worker.evaluate(id => chrome.tabs.ungroup(id), id);
    await worker.evaluate(id => chrome.tabs.update(id, { active: true }), source);
    if (action === 'defer') {
      if (!page.isClosed()) await page.waitForEvent('close', { timeout: 3000 });
      assert.equal(page.isClosed(), true);
    } else {
      const result = await close();
      assert.equal(result.ok, action === 'preview', action + ' ' + result.error);
      if (action !== 'preview') {
        assert.equal(result.error, 'USER_WINDOW', action);
        assert.equal(page.isClosed(), false);
        await page.close();
      }
    }
  }
});

test('three preview switches back to the source leave no temporary tabs including a 404', { timeout: 22000 }, async t => {
  const { worker, baseUrl, context } = await launchTabFixture(t, true, { withContent: true });
  const { source, opened } = await worker.evaluate(async base => {
    const [source] = await chrome.tabs.query({ url: base + '/ask' });
    self.panelSource(source.id);
    const opened = [];
    for (const suffix of ['/missing', '/channel-2', '/channel-3']) {
      const result = await self.runFixtureJob('open', { url: base + suffix, guard: true, temporaryRead: true, sourceTabId: source.id });
      if (!result.ok) throw Error(result.error);
      opened.push({ id: result.tabId, url: base + suffix });
    }
    return { source: source.id, opened };
  }, baseUrl);
  for (const tab of opened) {
    const page = context.pages().find(page => page.url() === tab.url);
    await page.waitForFunction(() => document.title.startsWith('[Cindy]'), null, { timeout: 4000 });
  }
  const result = await worker.evaluate(async ({ source, opened }) => {
    for (const id of [opened[1].id, opened[2].id, opened[0].id, source]) await chrome.tabs.update(id, { active: true });
    const closed = [];
    for (const { id, url } of opened.slice(1)) closed.push((await self.runFixtureJob('close', { url, tabId: id, own: true, guard: true })).ok);
    await self.endFixtureTurn();
    const remaining = (await chrome.tabs.query({})).map(tab => tab.id);
    return { closed, remaining, counts: self.openEvents, groups: (await chrome.tabGroups.query({ title: 'Cindy' })).length };
  }, { source, opened });
  assert.deepEqual(result, { closed: [true, true], remaining: [source], counts: [['fixture', 1], ['fixture', 2], ['fixture', 3]], groups: 0 });
});

test('the end of the exact turn reclaims an orphaned HTTP 404 without touching other tabs', { timeout: 20000 }, async t => {
  const { worker, baseUrl } = await launchTabFixture(t, false, { withContent: true });
  const result = await worker.evaluate(async base => {
    const { tabs } = chrome;
    const [source] = await tabs.query({ url: base + '/ask' });
    const other = await tabs.create({ url: base + '/user', active: false });
    self.panelSource(source.id, 'first');
    self.panelSource(other.id, 'second');
    const open = (url, sourceTabId, task, temp = true) => self.runFixtureJob('open', {
      url, sourceTabId, guard: true, ...(temp ? { temporaryRead: true } : {}),
    }, task);
    const url = base + '/missing';
    const orphan = await open(url, source.id, 'first');
    const unrelated = await open(url, other.id, 'second');
    const kept = await open(base + '/keep', source.id, 'first', false);
    const active = await open(base + '/reading', source.id, 'first');
    const pinned = await open(base + '/pinned', source.id, 'first');
    const matchingUserTab = await tabs.create({ url, active: false });
    const exists = id => tabs.get(id).then(() => true, () => false);
    await tabs.update(pinned.tabId, { pinned: true });
    await tabs.update(active.tabId, { active: true });
    const present = await exists(orphan.tabId);
    await self.endFixtureTurn('first');
    return {
      present, removed: !(await exists(orphan.tabId)), other: await exists(unrelated.tabId), active: await exists(active.tabId),
      pinned: await exists(pinned.tabId), kept: await exists(kept.tabId), source: await exists(source.id), user: await exists(matchingUserTab.id),
    };
  }, baseUrl);
  assert.deepEqual(result, { present: true, removed: true, other: true, active: true, pinned: true, kept: true, source: true, user: true });
});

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
