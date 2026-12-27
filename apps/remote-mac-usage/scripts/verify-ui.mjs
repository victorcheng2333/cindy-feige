import { _electron } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('..', import.meta.url)), qa = join(root, 'qa');
await mkdir(qa, { recursive: true });
const electron = await _electron.launch({ args: [join(root, 'scripts/window-test-main.cjs'), join(root, 'dist/main.cjs'), '--demo'], timeout: 20000 });
const errors = [], reports = [];
try {
  const page = await electron.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.getByRole('heading', { name: '额度', exact: true }).waitFor();

  const blurToggle = await electron.evaluate(async ({ BrowserWindow, screen }) => {
    const w = BrowserWindow.getAllWindows()[0], tray = globalThis.quotaCatTestTray;
    const cursor = screen.getCursorScreenPoint;
    try {
      screen.getCursorScreenPoint = () => ({ x: -10000, y: -10000 });
      w.blur(); w.emit('blur'); await new Promise(resolve => setImmediate(resolve)); const outsideHidden = !w.isVisible();
      tray.emit('click'); const reopened = w.isVisible();
      const b = tray.getBounds();
      screen.getCursorScreenPoint = () => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
      w.emit('blur'); const trayBlurStillVisible = w.isVisible();
      tray.emit('click'); const trayClickHidden = !w.isVisible();
      return { outsideHidden, reopened, trayBlurStillVisible, trayClickHidden };
    } finally { screen.getCursorScreenPoint = cursor; }
  });
  assert.deepEqual(blurToggle, { outsideHidden: true, reopened: true, trayBlurStillVisible: true, trayClickHidden: true });
  reports.push({ name: 'outside-blur-and-tray-toggle', ...blurToggle });

  const trayToggle = await electron.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0], tray = globalThis.quotaCatTestTray;
    tray.emit('click'); const reopened = w.isVisible();
    tray.emit('click'); const hidden = !w.isVisible();
    tray.emit('double-click'); const doubleClickOpen = w.isVisible();
    w.hide(); tray.emit('click');
    return { reopened, hidden, doubleClickOpen, hiddenReopened: w.isVisible() };
  });
  assert.deepEqual(trayToggle, { reopened: true, hidden: true, doubleClickOpen: true, hiddenReopened: true });

  await electron.evaluate(({ BrowserWindow }) => new Promise((resolve, reject) => {
    const w = BrowserWindow.getAllWindows()[0];
    const deadline = setTimeout(() => reject(Error('native minimize timed out')), 3000);
    w.once('minimize', () => { clearTimeout(deadline); resolve(); });
    w.minimize();
  }));
  const minimized = await electron.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0], before = w.isMinimized();
    globalThis.quotaCatTestTray.emit('click');
    return { before, restored: !w.isMinimized(), visible: w.isVisible() };
  });
  assert.deepEqual(minimized, { before: true, restored: true, visible: true });
  reports.push({ name: 'tray-toggle-double-click-minimized', ...trayToggle, ...minimized });

  const check = async name => {
    const result = await page.evaluate(() => {
      const rgba = s => { const n = s.match(/[\d.]+/g)?.map(Number) ?? []; return [n[0] ?? 0, n[1] ?? 0, n[2] ?? 0, n[3] ?? 1]; };
      const blend = (a, b) => [0, 1, 2].map(i => a[i] * a[3] + b[i] * (1 - a[3])).concat(1);
      const lum = c => c.slice(0, 3).map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
      const failures = []; let count = 0;
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const node = walk.currentNode, el = node.parentElement;
        if (!node.textContent.trim() || !el || ['SCRIPT', 'STYLE', 'OPTION'].includes(el.tagName)) continue;
        const range = document.createRange(); range.selectNodeContents(node);
        if (![...range.getClientRects()].some(r => r.width > 0 && r.height > 0)) continue;
        const chain = []; for (let p = el; p; p = p.parentElement) chain.unshift(p);
        if (chain.some(p => getComputedStyle(p).visibility === 'hidden' || getComputedStyle(p).display === 'none')) continue;
        let bg = [255, 255, 255, 1], opacity = 1;
        for (const p of chain) { const s = getComputedStyle(p); bg = blend(rgba(s.backgroundColor), bg); opacity *= Number(s.opacity); }
        const style = getComputedStyle(el), fg = rgba(style.color); fg[3] *= opacity;
        const a = lum(blend(fg, bg)), b = lum(bg), ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        const size = parseFloat(style.fontSize), weight = parseInt(style.fontWeight) || 400;
        const required = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
        count++; if (ratio + .01 < required) failures.push({ text: node.textContent.trim().slice(0, 70), ratio, required });
      }
      return { width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth, textNodes: count, failures };
    });
    reports.push({ name, ...result });
    await page.screenshot({ path: join(qa, name + '.png'), fullPage: true });
    assert.equal(result.overflow, false, name + ' horizontal overflow');
    assert.deepEqual(result.failures, [], name + ' text contrast');
  };

  assert.equal(await page.locator('.account-card').count(), 3, 'demo accounts deduplicate across two computers into 3 cards');
  assert.deepEqual(await page.locator('.card-brand').allTextContents(), ['Claude', 'Antigravity', 'Codex']);
  assert.deepEqual(await page.locator('.card-email').allTextContents(), ['work@example.com', 'victor@gmail.com', 'personal@example.com']);
  assert.deepEqual(await page.locator('.card-plan').allTextContents(), ['Max 20×', 'AI Ultra', 'Pro']);
  assert.equal(await page.locator('.device-picker, .provider-picker').count(), 0, 'computer and provider pickers are removed');

  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of [468, 390]) {
      await electron.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 728), width);
      await check(`${theme}-${width}`);
    }
  }

  await page.locator('.card-refresh').first().click();
  await page.waitForTimeout(420);

  const emails = selector => page.locator(selector).allTextContents();
  await page.getByRole('button', { name: '调整账号顺序' }).click();
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    await check(`${theme}-sort`);
  }
  const rowAt = async index => { const b = await page.locator('.sort-row').nth(index).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  await page.mouse.move(...await rowAt(2));
  await page.mouse.down();
  const [dropX, dropY] = await rowAt(0);
  await page.mouse.move(dropX, dropY + 20, { steps: 6 });
  await page.waitForTimeout(220);
  await page.screenshot({ path: join(qa, 'dark-sort-dragging.png') });
  await page.mouse.move(dropX, dropY, { steps: 3 });
  await page.mouse.up();
  assert.deepEqual(await emails('.sort-email'), ['personal@example.com', 'work@example.com', 'victor@gmail.com']);
  await page.locator('.sort-row').nth(1).focus();
  await page.keyboard.press('ArrowDown');
  assert.deepEqual(await emails('.sort-email'), ['personal@example.com', 'victor@gmail.com', 'work@example.com']);
  assert.equal(await page.evaluate(() => document.activeElement.querySelector('.sort-email')?.textContent), 'work@example.com', 'moved row keeps focus');
  await page.getByRole('button', { name: '完成', exact: true }).click();
  assert.deepEqual(await emails('.card-email'), ['personal@example.com', 'victor@gmail.com', 'work@example.com']);
  reports.push({ name: 'reorder-drag-and-keyboard' });

  const edgeState = {
    signedIn: true, busy: false, error: null, login: { kind: 'idle' }, updatedAt: Date.now(), demo: true,
    selectedDeviceIds: [], deviceOrder: [], disabledProviders: [], refreshingAccountIds: [],
    devices: [{
      deviceId: 'edge', name: '演示电脑', online: true, remoteControlEnabled: true, platform: 'darwin', error: null, checkedAt: Date.now(), providers: [],
      accounts: [
        {
          id: 'c1', providerId: 'anthropic', name: 'Claude', service: 'Claude', plan: 'Max 5×', identity: 'exhausted@example.com', failed: false, updatedAt: Date.now(),
          windows: [
            { minutes: 300, remaining: 0, resetsAt: Date.now() / 1000 + 3600 },
            { minutes: 10080, remaining: 100, resetsAt: null },
          ],
        },
        {
          id: 'a1', providerId: 'antigravity', name: 'Antigravity', service: 'Antigravity', plan: 'AI Pro', identity: 'relogin@gmail.com', failed: true,
          error: '这个账号需要在远端 Cindy 重新登录。', updatedAt: null, windows: [],
        },
      ],
    }],
  };
  await electron.evaluate(({ BrowserWindow }, state) => BrowserWindow.getAllWindows()[0].webContents.send('cat:state', state), edgeState);
  await page.getByText('exhausted@example.com', { exact: true }).waitFor();
  assert.equal(await page.locator('.quota-row.exhausted .quota-pct').textContent(), '0%');
  await page.getByText('这个账号需要在远端 Cindy 重新登录。', { exact: true }).waitFor();
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    await check(`${theme}-edge-states`);
  }

  const lastState = { ...edgeState, demo: false, busy: true, updatedAt: Date.now() - 7200_000, cachedAt: Date.now() - 7200_000 };
  lastState.devices = edgeState.devices.map(d => ({ ...d, accounts: d.accounts.map(a => ({ ...a, cached: true })) }));
  const send = state => electron.evaluate(({ BrowserWindow }, state) => BrowserWindow.getAllWindows()[0].webContents.send('cat:state', state), state);
  await send(lastState);
  await page.getByText(/^上次的额度 · .+，正在更新…$/).waitFor();
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    await page.waitForTimeout(200);
    await check(`${theme}-last-reading`);
  }
  await send({ ...lastState, busy: false, accounts: lastState.devices[0].accounts, devices: lastState.devices.map(d => ({ ...d, online: false })) });
  await page.getByText(/^电脑不在线，显示上次的额度 · /).waitFor();

  const emptyState = {
    signedIn: true, busy: false, error: null, login: { kind: 'idle' }, updatedAt: Date.now(), demo: false,
    selectedDeviceIds: [], deviceOrder: [], disabledProviders: [], refreshingAccountIds: [],
    accounts: [], devices: [],
  };
  await electron.evaluate(({ BrowserWindow }, state) => BrowserWindow.getAllWindows()[0].webContents.send('cat:state', state), emptyState);
  await page.getByText('当前没有在线电脑', { exact: true }).waitFor();
  await check('dark-empty');

  const id = await electron.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const id = w.id; w.close(); return id; });
  assert.equal(await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false);
  await electron.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find(i => i.label === '窗口').submenu.items.find(i => i.label === '显示猫猫').click());
  assert.equal(await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), true);
  assert.equal(await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].id), id);

  await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('cat:state', {
    signedIn: false, busy: false, error: null, login: { kind: 'idle' }, accounts: [], refreshingAccountIds: [], devices: [], updatedAt: null, demo: false, selectedDeviceIds: [], deviceOrder: [], disabledProviders: [],
  }));
  await page.getByRole('heading', { name: '额度，抬眼就看到。' }).waitFor();
  for (const theme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: theme });
    await check(`${theme}-login`);
  }
  await page.getByLabel('企业 SSO', { exact: true }).focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'solid');
  await page.getByRole('button', { name: '先看看界面' }).click();
  await page.getByRole('button', { name: '退出演示' }).click();
  await page.getByRole('heading', { name: '额度，抬眼就看到。' }).waitFor();
  assert.deepEqual(errors, []);
  await writeFile(join(qa, 'verification.json'), JSON.stringify({ reports, errors, interactions: 'deduplicated cards, email display, single-card refresh, edge states, hide/reopen, focus, demo enter/exit passed' }, null, 2));
  console.log(JSON.stringify({ screenshots: qa, checks: reports.length, errors }));
} finally {
  await electron.close();
}
