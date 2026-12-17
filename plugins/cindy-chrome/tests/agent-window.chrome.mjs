import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launchTabFixture } from './chrome-fixture.mjs';

async function openMinimizedAgentWindow(worker, baseUrl) {
  return worker.evaluate(async base => {
    await chrome.storage.local.set({ cindyReadingPreferences: { agentWindowMode: 'dock' } });
    const first = await self.runFixtureJob('open', { url: base + '/page-1' }, 'task-a');
    const second = await self.runFixtureJob('open', { url: base + '/page-2' }, 'task-a');
    if (!first.ok || !second.ok || first.window !== second.window) throw Error('pages not opened in one window');
    await chrome.tabs.update(first.tabId, { active: true });
    await chrome.tabGroups.update((await chrome.tabs.get(first.tabId)).groupId, { collapsed: true });
    await chrome.windows.update(first.window, { state: 'minimized' });
    const resting = await chrome.windows.get(first.window);
    return { first: first.tabId, second: second.tabId, windowId: first.window, state: resting.state, size: [resting.width, resting.height] };
  }, baseUrl);
}

test('pages leave the minimized window together and return when the task stops', { timeout: 30000 }, async t => {
  const { worker, baseUrl } = await launchTabFixture(t, true);
  const opened = await openMinimizedAgentWindow(worker, baseUrl);
  if (opened.state !== 'minimized') return t.skip('this Chrome does not minimize windows');
  const result = await worker.evaluate(async ({ first, second, windowId, size, base }) => {
    const [origin] = await chrome.tabs.query({ active: true, windowType: 'normal' }).then(tabs => tabs.filter(tab => tab.windowId !== windowId));
    const moved = await surfaceAgentWindow(windowId);
    const current = await agentWindow();
    const tabs = await chrome.tabs.query({ windowId: current });
    const group = await chrome.tabGroups.get(tabs[0].groupId);
    const win = await chrome.windows.get(current);
    const observed = {
      moved, replaced: current !== windowId, oldGone: !(await chrome.windows.get(windowId).catch(() => null)),
      order: tabs.map(tab => tab.id), shown: tabs.find(tab => tab.active)?.id, oneGroup: tabs.every(tab => tab.groupId === group.id),
      group: [group.title, group.color, group.collapsed], state: win.state, size: [win.width, win.height],
      claimed: [...owned.values()].filter(record => record.claimed).length, marked: [first, second].every(id => agentTabs.has(id)),
      originStillShown: (await chrome.tabs.get(origin.id)).active, out: await loadAgentWindowOut() === current,
    };
    const third = await self.runFixtureJob('open', { url: base + '/page-3' }, 'task-a');
    observed.opensShown = (await chrome.tabs.get(third.tabId)).active && third.window === current;
    await self.runFixtureJob('unmark', { tabId: first }, 'task-a');
    observed.waitsForOtherPages = (await chrome.windows.get(current)).state;
    await self.runFixtureJob('unmark', { tabId: second }, 'task-a');
    await self.runFixtureJob('unmark', { tabId: third.tabId }, 'task-a');
    observed.rested = (await chrome.windows.get(current)).state;
    observed.forgotten = await loadAgentWindowOut();
    observed.sameSize = size.join() === observed.size.join();
    delete observed.size;
    return observed;
  }, { ...opened, base: baseUrl });
  assert.deepEqual(result, {
    moved: true, replaced: true, oldGone: true, order: [opened.first, opened.second], shown: opened.first, oneGroup: true,
    group: ['Cindy', 'green', true], state: 'normal', claimed: 0, marked: true, originStillShown: true, out: true,
    opensShown: true, waitsForOtherPages: 'normal', rested: 'minimized', forgotten: null, sameSize: true,
  });
});

test('a window the user went to stays where it is', { timeout: 30000 }, async t => {
  const { worker, baseUrl } = await launchTabFixture(t, true);
  const opened = await openMinimizedAgentWindow(worker, baseUrl);
  if (opened.state !== 'minimized') return t.skip('this Chrome does not minimize windows');
  const result = await worker.evaluate(async ({ first, second, windowId }) => {
    await surfaceAgentWindow(windowId);
    const current = await agentWindow();
    agentWindowOutAt = 0;
    const released = new Promise(resolve => {
      const check = async () => (await loadAgentWindowOut()) === null ? resolve(true) : setTimeout(check, 50);
      check();
      setTimeout(() => resolve(false), 5000);
    });
    await chrome.windows.update(current, { focused: true });
    const focused = (await chrome.windows.get(current)).focused;
    const userOwned = await released;
    await self.runFixtureJob('unmark', { tabId: first }, 'task-a');
    await self.runFixtureJob('unmark', { tabId: second }, 'task-a');
    return { focused, userOwned, state: (await chrome.windows.get(current)).state };
  }, opened);
  if (!result.focused) return t.skip('this Chrome does not report window focus');
  assert.deepEqual(result, { focused: true, userOwned: true, state: 'normal' });
});

test('nothing moves when the window is already out of the Dock', { timeout: 30000 }, async t => {
  const { worker, baseUrl } = await launchTabFixture(t, true);
  const result = await worker.evaluate(async base => {
    await chrome.storage.local.set({ cindyReadingPreferences: { agentWindowMode: 'dock' } });
    const opened = await self.runFixtureJob('open', { url: base + '/page-1' }, 'task-a');
    await chrome.windows.update(opened.window, { state: 'normal' });
    const moved = await surfaceAgentWindow(opened.window);
    await self.runFixtureJob('unmark', { tabId: opened.tabId }, 'task-a');
    return { moved, same: await agentWindow() === opened.window, state: (await chrome.windows.get(opened.window)).state, out: await loadAgentWindowOut() };
  }, baseUrl);
  assert.deepEqual(result, { moved: false, same: true, state: 'normal', out: null });
});

test('a window kept on the desktop opens unfocused, stays out and reopens where it was put', { timeout: 30000 }, async t => {
  const { worker, baseUrl } = await launchTabFixture(t, true);
  const result = await worker.evaluate(async base => {
    await chrome.storage.local.set({ cindyReadingPreferences: { agentWindowMode: 'desk' } });
    const [origin] = await chrome.tabs.query({ url: base + '/ask' });
    const first = await self.runFixtureJob('open', { url: base + '/page-1' }, 'task-a');
    const opened = await chrome.windows.get(first.window);
    const placed = { left: opened.left + 40, top: opened.top + 30, width: 820, height: 610 };
    const remembered = new Promise(resolve => {
      const check = async () => (await chrome.storage.local.get('agentWindowBounds')).agentWindowBounds?.width === placed.width ? resolve(true) : setTimeout(check, 50);
      check();
      setTimeout(() => resolve(false), 5000);
    });
    await chrome.windows.update(first.window, placed);
    const saved = await remembered;
    await self.runFixtureJob('unmark', { tabId: first.tabId, url: base + '/page-1' }, 'task-a');
    const afterStop = (await chrome.windows.get(first.window)).state;
    await chrome.windows.update(first.window, { state: 'minimized' });
    const moved = (await chrome.windows.get(first.window)).state === 'minimized' && await surfaceAgentWindow(first.window);
    const current = await agentWindow();
    await restAgentWindow();
    const afterRest = (await chrome.windows.get(current)).state;
    await chrome.tabs.remove(first.tabId);
    const second = await self.runFixtureJob('open', { url: base + '/page-2' }, 'task-a');
    const reopened = await chrome.windows.get(second.window);
    return {
      state: opened.state, originShown: (await chrome.tabs.get(origin.id)).active, saved, afterStop, moved, afterRest,
      newWindow: second.window !== current, sameSize: reopened.width === placed.width && reopened.height === placed.height, reopenedState: reopened.state,
    };
  }, baseUrl);
  if (result.moved === false) return t.skip('this Chrome does not minimize windows');
  assert.deepEqual(result, {
    state: 'normal', originShown: true, saved: true, afterStop: 'normal', moved: true, afterRest: 'normal',
    newWindow: true, sameSize: true, reopenedState: 'normal',
  });
});

test('a window left in the Dock comes out behind the others once the desktop is the choice', { timeout: 30000 }, async t => {
  const { worker, baseUrl } = await launchTabFixture(t, true);
  const opened = await openMinimizedAgentWindow(worker, baseUrl);
  if (opened.state !== 'minimized') return t.skip('this Chrome does not minimize windows');
  const result = await worker.evaluate(async ({ windowId, base }) => {
    const mac = /Mac/.test(navigator.platform);
    await chrome.storage.local.set({ cindyReadingPreferences: mac ? {} : { agentWindowMode: 'desk' } });
    const [origin] = await chrome.tabs.query({ url: base + '/ask' });
    const third = await self.runFixtureJob('open', { url: base + '/page-3' }, 'task-a');
    const win = await chrome.windows.get(third.window);
    const tab = await chrome.tabs.get(third.tabId);
    await self.runFixtureJob('unmark', { tabId: third.tabId }, 'task-a');
    await restAgentWindow();
    return {
      state: win.state, shown: tab.active, current: third.window === await agentWindow(),
      originShown: (await chrome.tabs.get(origin.id)).active, afterRest: (await chrome.windows.get(third.window)).state,
      leftDock: mac ? third.window !== windowId : true,
    };
  }, { ...opened, base: baseUrl });
  assert.deepEqual(result, { state: 'normal', shown: true, current: true, originShown: true, afterRest: 'normal', leftDock: true });
});
