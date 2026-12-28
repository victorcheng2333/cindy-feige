import assert from 'node:assert/strict';
import test from 'node:test';
import { launchTabFixture } from './chrome-fixture.mjs';

test('the right-click menu is one entry that opens the panel and quotes the selection', { timeout: 60000 }, async t => {
  const { worker } = await launchTabFixture(t);
  const result = await worker.evaluate(async () => {
    const created = [];
    const create = chrome.contextMenus.create;
    chrome.contextMenus.create = (item, done) => { created.push(item); return create.call(chrome.contextMenus, item, done); };
    chrome.runtime.onInstalled.dispatch({ reason: 'update' });
    for (let i = 0; i < 50 && !created.length; i++) await new Promise(resolve => setTimeout(resolve, 20));
    const [tab] = await chrome.tabs.query({ active: true });
    const calls = [];
    self.openPanel = async id => { calls.push(['open', id === tab.id]); };
    chatService.quote = async (from, text) => { calls.push(['quote', from.id === tab.id, text]); };
    chrome.contextMenus.onClicked.dispatch({ menuItemId: 'cindy-ask', selectionText: 'Stop-and-go traffic' }, tab);
    chrome.contextMenus.onClicked.dispatch({ menuItemId: 'cindy-ask' }, tab);
    return { created, calls };
  });
  const entries = [...new Set(result.created.map(item => JSON.stringify(item)))].map(item => JSON.parse(item));
  assert.deepEqual(entries, [{ id: 'cindy-ask', title: 'Ask Cindy', contexts: ['selection', 'page'] }]);
  assert.deepEqual(result.calls, [['open', true], ['quote', true, 'Stop-and-go traffic'], ['open', true]]);
});
