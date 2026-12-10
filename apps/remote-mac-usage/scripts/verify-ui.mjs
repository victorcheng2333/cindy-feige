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
  await page.getByRole('heading', { name: '订阅额度', exact: true }).waitFor();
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
      const rgba = s => { const n = s.match(/[\d.]+/g)?.map(Number) ?? []; return [n[0] ?? 0,n[1] ?? 0,n[2] ?? 0,n[3] ?? 1]; };
      const blend = (a,b) => [0,1,2].map(i => a[i]*a[3]+b[i]*(1-a[3])).concat(1);
      const lum = c => c.slice(0,3).map(v => v/255).map(v => v<=0.04045 ? v/12.92 : ((v+0.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
      const failures = []; let count = 0;
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const node = walk.currentNode, el = node.parentElement;
        if (!node.textContent.trim() || !el || ['SCRIPT','STYLE','OPTION'].includes(el.tagName)) continue;
        const range = document.createRange(); range.selectNodeContents(node);
        if (![...range.getClientRects()].some(r=>r.width>0&&r.height>0)) continue;
        const chain = []; for(let p=el;p;p=p.parentElement) chain.unshift(p);
        if (chain.some(p=>getComputedStyle(p).visibility==='hidden'||getComputedStyle(p).display==='none')) continue;
        let bg = [255,255,255,1], opacity = 1;
        for (const p of chain) { const s=getComputedStyle(p); bg=blend(rgba(s.backgroundColor),bg); opacity*=Number(s.opacity); }
        const style=getComputedStyle(el), fg=rgba(style.color); fg[3]*=opacity;
        const a=lum(blend(fg,bg)), b=lum(bg), ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
        const size=parseFloat(style.fontSize), weight=parseInt(style.fontWeight)||400;
        const required=size>=24 || (size>=18.66&&weight>=700) ? 3 : 4.5;
        count++; if(ratio+.01<required) failures.push({text:node.textContent.trim().slice(0,70),ratio,required});
      }
      return {width:innerWidth, overflow:document.documentElement.scrollWidth>innerWidth, textNodes:count, failures};
    });
    reports.push({name,...result});
    await page.screenshot({path:join(qa,name+'.png'),fullPage:true});
    assert.equal(result.overflow,false,name+' horizontal overflow');
    assert.deepEqual(result.failures,[],name+' text contrast');
  };
  for (const theme of ['light','dark']) {
    await page.emulateMedia({colorScheme:theme});
    for(const width of [468,390]) {
      await electron.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setSize(width,728),width);
      await check(`${theme}-${width}`);
    }
  }
  await page.locator('.account details').first().locator('summary').click();
  await page.getByText('Sonnet · 每周',{exact:true}).waitFor();
  await check('dark-details');
  await page.getByLabel('筛选电脑', { exact:true }).click();
  await page.locator('[data-device-id="demo-studio"]').check();
  assert.equal(await page.locator('section.device').count(),1);
  await page.getByText('离线',{exact:true}).waitFor(); await check('dark-offline');
  await page.locator('[data-device-id="demo-mbp"]').check();
  assert.equal(await page.locator('section.device').count(),2);
  await page.getByLabel('筛选电脑', { exact:true }).getByText('已选 2 台电脑').waitFor();
  for (const theme of ['light','dark']) {
    await page.emulateMedia({colorScheme:theme}); await check(`${theme}-multi-select`);
  }
  await page.locator('[data-device-id="demo-studio"]').uncheck();
  assert.equal(await page.locator('section.device').count(),1);
  await page.locator('[data-device-id="demo-mbp"]').uncheck();
  assert.equal(await page.locator('section.device').count(),2);
  await page.locator('[data-device="all"]').check();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.device-picker').getAttribute('open'),null);
  await electron.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(468,1400));
  await page.locator('[data-drag-device="demo-mbp"]').dragTo(page.locator('[data-drag-device="demo-studio"]'));
  assert.deepEqual(await page.locator('[data-device-section]').evaluateAll(els => els.map(el => el.dataset.deviceSection)), ['demo-studio', 'demo-mbp']);
  await page.locator('[data-drag-device="demo-mbp"]').focus();
  await page.keyboard.press('ArrowUp');
  assert.deepEqual(await page.locator('[data-device-section]').evaluateAll(els => els.map(el => el.dataset.deviceSection)), ['demo-mbp', 'demo-studio']);
  const refreshedState = await page.evaluate(() => window.cat.command({ kind:'state' }));
  refreshedState.busy = true;
  await page.locator('[data-drag-device="demo-mbp"]').focus();
  await electron.evaluate(({BrowserWindow}, state) => BrowserWindow.getAllWindows()[0].webContents.send('cat:state', state), refreshedState);
  await page.waitForFunction(() => document.getElementById('app').getAttribute('aria-busy') === 'true');
  assert.equal(await page.locator('[data-drag-device="demo-mbp"]').evaluate(el => el === document.activeElement), true);
  reports.push({ name:'drag-and-keyboard-device-order', passed:true });
  await electron.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(468,728));
  const providers = page.locator('#providers');
  assert.equal(await providers.textContent(), '供应商 2/2');
  await providers.click();
  await page.getByRole('switch', { name: '显示 ChatGPT 个人账号' }).uncheck();
  await page.getByRole('heading', { name: 'Claude 工作账号', exact: true }).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'ChatGPT 个人账号', exact: true }).count(), 0);
  assert.equal(await providers.textContent(), '供应商 1/2');
  assert.equal(await page.locator('.provider-picker').getAttribute('open'), '');
  for (const theme of ['light','dark']) { await page.emulateMedia({colorScheme:theme}); await check(`${theme}-provider-switches`); }
  assert.equal(await page.getByRole('switch', { name: '显示 Claude 工作账号' }).isDisabled(), true, 'the last provider that is on stays on');
  await electron.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(390,728));
  await check('dark-provider-switches-390');
  const panel = await page.locator('.provider-options').boundingBox();
  assert.ok(panel && panel.x >= 0 && panel.x + panel.width <= 390, 'provider panel stays inside a narrow window');
  await electron.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(468,728));
  await page.getByRole('switch', { name: '显示 ChatGPT 个人账号' }).check();
  await page.getByRole('heading', { name: 'ChatGPT 个人账号', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.provider-picker').getAttribute('open'), null);
  reports.push({ name:'provider-switches', passed:true });
  const pooled = await page.evaluate(() => window.cat.command({ kind:'state' }));
  pooled.devices[0].providers[0].accounts = ['a@example.com · max', '工作号 · max', 'c@example.com'];
  await electron.evaluate(({BrowserWindow},state)=>BrowserWindow.getAllWindows()[0].webContents.send('cat:state',state),pooled);
  await providers.click();
  assert.deepEqual(await page.locator('.provider-option').first().locator('.provider-account').allTextContents(), ['a@example.com · max', '工作号 · max', 'c@example.com']);
  for (const theme of ['light','dark']) { await page.emulateMedia({colorScheme:theme}); await check(`${theme}-provider-accounts`); }
  await page.keyboard.press('Escape');
  await electron.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows()[0].setSize(390,728));
  const id=await electron.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];const id=w.id;w.close();return id;});
  assert.equal(await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()),false);
  await electron.evaluate(({Menu})=>Menu.getApplicationMenu().items.find(i=>i.label==='窗口').submenu.items.find(i=>i.label==='显示猫猫').click());
  assert.equal(await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()),true);
  assert.equal(await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].id),id);
  await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.send('cat:state',{
    signedIn:true,busy:false,error:null,login:{kind:'idle'},updatedAt:Date.now(),demo:true,selectedDeviceIds:[],deviceOrder:[],
    devices:[{deviceId:'missing-reset-demo',name:'演示电脑',online:true,remoteControlEnabled:true,platform:'darwin',error:null,checkedAt:Date.now(),
      accounts:[{id:'claude-demo',name:'演示 Claude',service:'Claude',plan:'Pro',failed:false,updatedAt:Date.now(),windows:[
        {minutes:300,remaining:100,resetsAt:null},{minutes:10080,remaining:69,resetsAt:Date.now()/1000+43200}
      ]}]}]
  }));
  await page.getByText('当前未使用 · 来源未返回重置时间',{exact:true}).waitFor();
  for (const theme of ['light','dark']) { await page.emulateMedia({colorScheme:theme}); await check(`${theme}-missing-reset`); }
  const weeklyOnly = await page.evaluate(() => window.cat.command({ kind:'state' }));
  weeklyOnly.demo = true;
  weeklyOnly.devices = [{ deviceId:'weekly-demo', name:'演示电脑', online:true, remoteControlEnabled:true,
    platform:'darwin', error:null, checkedAt:Date.now(), accounts:[{
      id:'weekly-account', name:'演示 ChatGPT', service:'ChatGPT', plan:'Pro', failed:false, updatedAt:null,
      windows:[{minutes:10080,remaining:65,resetsAt:Date.now()/1000+86400}]
    }] }];
  weeklyOnly.selectedDeviceIds = []; weeklyOnly.deviceOrder = [];
  await electron.evaluate(({BrowserWindow},state)=>BrowserWindow.getAllWindows()[0].webContents.send('cat:state',state),weeklyOnly);
  await page.getByRole('heading',{name:'演示 ChatGPT',exact:true}).waitFor();
  assert.equal(await page.locator('.quota').count(),1,'weekly-only account must not invent a five-hour column');
  assert.equal(await page.locator('.quota .label').textContent(),'每周 · 剩余');
  for (const theme of ['light','dark']) { await page.emulateMedia({colorScheme:theme}); await check(`${theme}-weekly-only`); }
  weeklyOnly.devices[0].accounts[0].windows[0].minutes = 180;
  await electron.evaluate(({BrowserWindow},state)=>BrowserWindow.getAllWindows()[0].webContents.send('cat:state',state),weeklyOnly);
  await page.getByText('3 小时 · 剩余',{exact:true}).waitFor();
  assert.equal(await page.locator('.quota .number').textContent(),'65%');
  weeklyOnly.devices[0].accounts = [{
    id:'antigravity', name:'Agy', service:'Antigravity', plan:'', failed:false, updatedAt:Date.now(),
    windows:[
      { label:'Gemini Models', minutes:300, remaining:92.5, resetsAt:Date.now()/1000+7200 },
      { label:'Gemini Models', minutes:10080, remaining:72, resetsAt:Date.now()/1000+518400 },
      { label:'Claude and GPT models', minutes:10080, remaining:0, resetsAt:null },
    ],
  }];
  await electron.evaluate(({BrowserWindow},state)=>BrowserWindow.getAllWindows()[0].webContents.send('cat:state',state),weeklyOnly);
  await page.getByRole('heading',{name:'Agy',exact:true}).waitFor();
  assert.deepEqual(await page.locator('.agy-quota-group h4').allTextContents(), ['Gemini 模型','Claude／GPT 模型']);
  assert.deepEqual(await page.locator('.agy-quota-group .quota .number').allTextContents(), ['92.5%','72%','0%']);
  assert.equal(await page.locator('.agy-quota-group').last().locator('.quota').count(),1);
  for (const theme of ['light','dark']) { await page.emulateMedia({colorScheme:theme}); await check(`${theme}-agy-quota`); }
  await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.send('cat:state',{
    signedIn:false,busy:false,error:null,login:{kind:'idle'},devices:[],updatedAt:null,demo:false,selectedDeviceIds:[],deviceOrder:[],
  }));
  await page.getByRole('heading',{name:'额度，抬眼就看到。'}).waitFor();
  for (const theme of ['light','dark']) { await page.emulateMedia({colorScheme:theme}); await check(`${theme}-login`); }
  await page.getByLabel('企业 SSO',{exact:true}).focus(); await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(()=>getComputedStyle(document.activeElement).outlineStyle),'solid');
  await page.getByRole('button',{name:'先看看界面'}).click();
  await page.getByRole('button',{name:'退出演示'}).click();
  await page.getByRole('heading',{name:'额度，抬眼就看到。'}).waitFor();
  assert.deepEqual(errors,[]);
  await writeFile(join(qa,'verification.json'),JSON.stringify({reports,errors,interactions:'details, device filter, hide/reopen, focus, demo enter/exit passed'},null,2));
  console.log(JSON.stringify({screenshots:qa,checks:reports.length,errors}));
} finally { await electron.close(); }
