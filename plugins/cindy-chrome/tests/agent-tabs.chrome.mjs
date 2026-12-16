import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchTabFixture } from './chrome-fixture.mjs';

for (const styled of [false, true]) {
  test('side panel and desktop tab placement in Chrome with tabGroups ' + (styled ? 'granted' : 'optional'), async t => {
    const { worker, baseUrl } = await launchTabFixture(t, styled);
    const result = await worker.evaluate(async base => {
      const tabs = chrome.tabs, windows = chrome.windows;
      const [origin] = await tabs.query({ url: base + '/ask' });
      const openedWindows = [], switches = [], groups = new Set(), pending = [];
      windows.onCreated.addListener(win => openedWindows.push(win.id));
      tabs.onActivated.addListener(info => { if (info.windowId === origin.windowId) switches.push(info.tabId); });
      const open = async (i, extra) => {
        const result = await self.runFixtureJob('open', { url: base + '/page-' + i, ...extra });
        if (!result.ok || result.title !== 'Channel') throw Error('open failed ' + (result.error || result.title));
        return tabs.get(result.tabId);
      };
      const close = tab => self.runFixtureJob('close', { url: tab.url, tabId: tab.id, guard: true, own: true });
      const fromPanel = { guard: true, sourceTabId: origin.id };
      self.panelSource(origin.id);
      let max = 0, initialStyle = null;
      const collapsedWhileAdding = [];
      for (let i = 0; i < 16; i++) {
        if (pending.length === 3 && !(await close(pending.shift())).ok) throw Error('temporary tab not closed');
        const tab = await open(i, i < 8 ? { guard: true } : { ...fromPanel, temporaryRead: true });
        if (tab.windowId !== origin.windowId || tab.active) throw Error('changed window or selection');
        groups.add(tab.groupId);
        pending.push(tab);
        max = Math.max(max, (await tabs.query({ windowId: origin.windowId })).length - 1);
        if (chrome.tabGroups) {
          const group = await chrome.tabGroups.get(tab.groupId);
          if (i === 0) initialStyle = group;
          collapsedWhileAdding.push(group.collapsed);
          if (i === 1 || i === 9) await chrome.tabGroups.update(tab.groupId, { collapsed: i === 1 });
        }
      }
      const observed = {
        groups: groups.size, grouped: !groups.has(-1), max, openedWindows: openedWindows.length, collapsedWhileAdding,
        switches: switches.length, originalActive: (await tabs.get(origin.id)).active,
        initialStyle: initialStyle && [initialStyle.title, initialStyle.color, initialStyle.collapsed],
        leftExpanded: !chrome.tabGroups || !(await chrome.tabGroups.get(pending[0].groupId)).collapsed,
      };
      if (chrome.tabGroups) {
        const id = pending[0].groupId;
        await chrome.tabGroups.update(id, { title: 'Cindy · Feige', color: 'red' });
        await self.upgradeFeige('0.4.188');
        const group = await chrome.tabGroups.get(id);
        observed.upgraded = [group.title, group.color, group.collapsed];
      }
      const taken = pending.shift();
      const only = await self.runFixtureJob('tabs', { tabId: taken.id, host: '127.0.0.1' });
      observed.targeted = only.tabs.length === 1 && only.tabs[0].id === taken.id && only.tabs[0].title === 'Channel';
      const failed = await self.runFixtureJob('open', { ...fromPanel, url: base + '/offline', temporaryRead: true });
      observed.failedRemoved = !failed.ok && failed.error === 'PAGE_LOAD_FAILED' && (await tabs.query({url: base + '/offline'})).length === 0;
      const kept = await self.runFixtureJob('open', { ...fromPanel, url: base + '/offline' });
      observed.keptError = kept.ok && !!await tabs.get(kept.tabId);
      await tabs.remove(kept.tabId);
      await tabs.update(taken.id, { active: true });
      await tabs.update(origin.id, { active: true });
      const protectedClose = await close(taken);
      observed.kept = !protectedClose.ok && !!await tabs.get(taken.id);
      for (const tab of pending) if (!(await close(tab)).ok) throw Error('failed to release a temporary tab');
      await tabs.remove(taken.id);
      observed.remaining = (await tabs.query({ windowId: origin.windowId })).length;
      await chrome.storage.local.set({ cindyReadingPreferences: { panelTabMode: 'background' } });
      const plain = await open('plain', fromPanel);
      observed.plain = plain.windowId === origin.windowId && plain.groupId === -1 && !plain.active;
      await close(plain);
      await chrome.storage.local.set({ cindyReadingPreferences: { panelTabMode: 'group' } });
      const detached = await open('desktop', {});
      observed.detached = detached.windowId !== origin.windowId;
      await chrome.storage.local.set({ cindyReadingPreferences: { panelTabMode: 'window' } });
      const separate = await open('separate', fromPanel);
      observed.reusedDetached = separate.windowId === detached.windowId;
      return observed;
    }, baseUrl);
    assert.deepEqual(result, {
      groups: 1, grouped: true, max: 3, openedWindows: 0, switches: 0, originalActive: true,
      targeted: true, failedRemoved: true, keptError: true,
      initialStyle: styled ? ['Cindy', 'green', false] : null, leftExpanded: true,
      collapsedWhileAdding: styled ? Array.from({ length: 16 }, (_, i) => i >= 2 && i <= 9) : [],
      ...(styled ? { upgraded: ['Cindy', 'green', false] } : {}),
      kept: true, remaining: 1, plain: true, detached: true, reusedDetached: true,
    });
  });
}

test('a new group starts expanded after the previous collapsed group was released', async t => {
  const { worker, baseUrl } = await launchTabFixture(t, true);
  const result = await worker.evaluate(async base => {
    const [source] = await chrome.tabs.query({ url: base + '/ask' });
    const open = async suffix => {
      const result = await self.runFixtureJob('open', { url: base + suffix, guard: true, sourceTabId: source.id, temporaryRead: true });
      if (!result.ok) throw Error(result.error);
      return chrome.tabs.get(result.tabId);
    };
    const first = await open('/old');
    await chrome.tabGroups.update(first.groupId, { collapsed: true });
    const close = await self.runFixtureJob('close', { url: first.url, guard: true, own: true, tabId: first.id });
    const remaining = await chrome.tabGroups.query({ windowId: source.windowId });
    const next = await open('/new');
    const group = await chrome.tabGroups.get(next.groupId);
    return {
      closed: close.ok, remaining: remaining.length, sameWindow: next.windowId === source.windowId,
      focused: (await chrome.tabs.get(source.id)).active, style: [group.title, group.color, group.collapsed],
    };
  }, baseUrl);
  assert.deepEqual(result, { closed: true, remaining: 0, sameWindow: true, focused: true, style: ['Cindy', 'green', false] });
});

test('pages opened by Cindy tasks join the green Cindy group and legacy red groups turn green', { timeout: 25000 }, async t => {
  const { worker, baseUrl } = await launchTabFixture(t, true);
  const result = await worker.evaluate(async base => {
    const first = await self.runFixtureJob('open', { url: base + '/channel-1' });
    if (!first.ok) throw Error(first.error);
    const groupId = (await chrome.tabs.get(first.tabId)).groupId;
    const created = await chrome.tabGroups.get(groupId);
    await chrome.tabGroups.update(groupId, { title: 'Cindy 自动操作', color: 'red' });
    await restyleLegacyAgentGroups();
    const migrated = await chrome.tabGroups.get(groupId);
    await chrome.tabGroups.update(groupId, { title: 'Cindy automation', color: 'red' });
    const second = await self.runFixtureJob('open', { url: base + '/channel-2' });
    if (!second.ok) throw Error(second.error);
    const joined = await chrome.tabs.get(second.tabId);
    const reused = await chrome.tabGroups.get(joined.groupId);
    return {
      created: [created.title, created.color],
      migrated: [migrated.title, migrated.color],
      reused: [joined.groupId === groupId, reused.title, reused.color],
    };
  }, baseUrl);
  assert.deepEqual(result, {
    created: ['Cindy', 'green'],
    migrated: ['Cindy', 'green'],
    reused: [true, 'Cindy', 'green'],
  });
});
