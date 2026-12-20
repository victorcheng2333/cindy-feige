import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

const {chromium}=createRequire(new URL('../../../apps/desktop/package.json',import.meta.url))('playwright-core');
const url='https://review.example/team/library/-/merge_requests/14/diffs';

test('a page selection opens the existing project picker, sends only the quote, and leaves the page attachment for the draft',{timeout:45000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'feige-context-')),ext=join(dir,'extension');
  let context;
  t.after(async()=>{try{await context?.close();}finally{rmSync(dir,{recursive:true,force:true});}});
  cpSync(join(import.meta.dirname,'../plugin/extension'),ext,{recursive:true});
  const path=join(ext,'manifest.json'),manifest=JSON.parse(readFileSync(path,'utf8'));
  manifest.background.service_worker='context-worker.js';
  manifest.permissions=manifest.permissions.filter(p=>!['nativeMessaging','dns'].includes(p));
  writeFileSync(path,JSON.stringify(manifest));
  writeFileSync(join(ext,'context-worker.js'),[
    'importScripts("network-guard.js","learning-core.js","vendor/chat-quotes.js","page-reader.js","chat-service.js");',
    'const project={id:"/work/library",label:"周末书店"};',
    'const route={agentKind:"cc",model:"reader",providerId:"fixture",effort:"high"};',
    'self.ready=chrome.storage.local.set({cindyMenuLocale:"zh-CN",sidepanelModel:{agent:"cc",modelId:"reader",providerId:"fixture",effort:"high"}});',
    'self.sent=[];',
    'const service=CindyChatService.create({chrome,',
    ' config:async()=>({locale:"zh-CN",features:["webpage-chat-v1","webpage-chat-models-v1","webpage-chat-quotes-v1","webpage-chat-projects-v1"]}),',
    ' request:async m=>{self.sent.push(CindyLearning.validate(m.request));return {ok:true,text:"收到第 "+self.sent.length+" 个问题。"};},',
    ' cancel:async()=>({ok:true})});',
    'chrome.runtime.onConnect.addListener(port=>{if(port.name==="cindy-chat")service.connect(port);});',
    'chrome.runtime.onMessage.addListener((m,sender,reply)=>{',
    ' if(m.request?.op==="models")reply({ok:true,projects:[project],models:[{name:"Reader",route,visible:true,efforts:["high"]}],preferences:"ok",favorites:[],recents:[]});',
    ' else if(m.type==="cindy-selection"&&sender.tab)service.selection(sender.tab.id,m.text);',
    ' else reply({ok:false});',
    '});',
    'self.pin=async text=>service.quote((await chrome.tabs.query({url:"https://review.example/*"}))[0],text);',
  ].join('\n'));
  context=await chromium.launchPersistentContext(join(dir,'profile'),{
    channel:'chromium',headless:true,ignoreDefaultArgs:['--disable-extensions'],
    args:['--load-extension='+ext,'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:10000});
  await worker.evaluate(()=>self.ready);
  await context.route('https://review.example/**',r=>r.fulfill({contentType:'text/html; charset=utf-8',body:
    '<!doctype html><title>修复订单统计 · MR 14</title><main><header id="diff-overview"><h1>订单统计</h1>'+
    '<span aria-hidden="true">+161</span><span aria-hidden="true">-3</span>'+
    '<span class="sr-only">Lines changed: 161 additions &amp; 3 deletions</span><span>Conversation6</span></header>'+
    '<p id="error">TypeError: 未找到订单状态</p><div class="merge-request-description">补齐缺失的订单状态</div>'+
    '<div class="diff-file"><span class="file-title-name">src/orders.ts</span><pre>+ const details = "only in full text";</pre></div>'+
    '<div class="diff-file"><span class="file-title-name">tests/orders.ts</span></div></main>'}));
  const source=context.pages()[0];
  await source.goto(url);
  await source.locator('#error').selectText();
  const address=await worker.evaluate(async()=>{
    const tab=(await chrome.tabs.query({url:'https://review.example/*'}))[0];
    return chrome.runtime.getURL('sidepanel.html?tab='+tab.id);
  });
  const panel=await context.newPage(),errors=[];
  panel.on('pageerror',e=>errors.push(e.message));
  panel.setDefaultTimeout(7000);
  const shot=async name=>{
    if(process.env.CINDY_PANEL_CAPTURE)await panel.screenshot({path:join(process.env.CINDY_PANEL_CAPTURE,name+'.png')});
  };
  const box=panel.locator('#question');
  await panel.setViewportSize({width:320,height:520});
  await panel.emulateMedia({colorScheme:'light',reducedMotion:'reduce'});
  await panel.goto(address);
  await panel.locator('.quote-chip.live').waitFor();
  await panel.locator('.lookup-actions button').click();
  await panel.locator('.menu-item').filter({hasText:'周末书店'}).click();
  await panel.locator('#project.chosen').waitFor();
  await box.fill('保留我的草稿');
  await panel.locator('#attach').click();
  await shot('context-menu');
  await panel.locator('.menu-item').filter({hasText:'提取本页要点'}).click();
  await panel.locator('.page-brief').waitFor();
  const requests=()=>worker.evaluate(()=>self.sent);
  assert.deepEqual(await requests(),[]);
  const actions=panel.locator('.lookup-actions');
  assert.equal(await actions.locator('button').count(),2);
  assert.equal(await panel.evaluate(()=>document.documentElement.scrollWidth),320);
  await shot('context-320');
  assert.ok(await panel.locator('#context').evaluate(node=>node.scrollHeight<=node.clientHeight+1));
  const preview=panel.locator('.page-preview');
  await panel.locator('.preview-link').click();
  await preview.locator('pre').waitFor();
  const firstPreview=await preview.locator('pre').textContent();
  assert.match(firstPreview,/订单统计.*src\/orders\.ts.*tests\/orders\.ts/s);
  assert.match(firstPreview,/改动文件.*\+161 −3.*补齐缺失的订单状态/s);
  assert.doesNotMatch(firstPreview,/only in full text/);
  assert.deepEqual(await requests(),[]);
  await shot('preview-320');
  await panel.keyboard.press('Escape');
  await preview.waitFor({state:'detached'});
  assert.equal(await box.inputValue(),'保留我的草稿');
  assert.equal(await actions.locator('input').isChecked(),false);
  await actions.getByText('查代码').click();
  await panel.getByText('收到第 1 个问题。').waitFor();
  const [lookup]=await requests();
  assert.equal(JSON.parse(lookup.context).project,'/work/library');
  assert.equal(JSON.parse(lookup.context).page,false);
  assert.equal(lookup.route.model,'reader');
  assert.match(lookup.instruction,/项目里只读排查相关代码/);
  assert.match(lookup.text,/TypeError: 未找到订单状态/);
  assert.doesNotMatch(JSON.stringify(lookup),/保留我的草稿|only in full text|review\.example|src\/orders\.ts|修复订单统计/);
  assert.equal(await box.inputValue(),'保留我的草稿');
  assert.equal(await panel.locator('.page-brief').isVisible(),true);
  await worker.evaluate(()=>self.pin('订单成功率'));
  await panel.setViewportSize({width:410,height:680});
  await panel.emulateMedia({colorScheme:'dark'});
  await actions.getByText('查数仓').waitFor();
  await actions.getByText('附当前页标题').click();
  assert.equal(await actions.locator('input').isChecked(),true);
  await shot('context-dark');
  await actions.getByText('查数仓').click();
  await panel.getByText('收到第 2 个问题。').waitFor();
  const data=(await requests())[1];
  assert.match(data.instruction,/数仓.*只读/);
  assert.match(data.text,/订单成功率/);
  assert.match(data.text,/网页标题：修复订单统计 · MR 14/);
  assert.doesNotMatch(JSON.stringify(data),/review\.example|only in full text|保留我的草稿/);
  assert.equal(JSON.parse(data.context).project,'/work/library');
  assert.equal(await box.inputValue(),'保留我的草稿');
  await box.press('Enter');
  await panel.getByText('收到第 3 个问题。').waitFor();
  const brief=(await requests())[2];
  assert.equal(brief.instruction,'保留我的草稿');
  assert.equal(brief.source.url,url);
  assert.equal(brief.text,firstPreview);
  assert.match(brief.text,/src\/orders\.ts.*tests\/orders\.ts/s);
  assert.doesNotMatch(brief.text,/only in full text/);
  assert.equal(JSON.parse(brief.context).cut,undefined);
  assert.equal(await panel.locator('.user-tabs').last().innerText(),'改动文件');
  assert.doesNotMatch(await panel.locator('#status').innerText(),/只读取了部分/);
  assert.equal(await panel.locator('.page-brief').count(),0);
  await box.fill('查看完整代码');
  await panel.locator('#attach').click();
  await panel.locator('.menu-item').filter({hasText:'预览网页内容'}).click();
  await preview.locator('pre').waitFor();
  assert.match(await preview.locator('pre').innerText(),/only in full text/);
  await shot('preview-dark');
  await source.locator('#error').evaluate(node=>{node.textContent='Updated without navigation';});
  await preview.getByRole('button',{name:'重新读取'}).click();
  await preview.getByText(/Updated without navigation/).waitFor();
  await preview.getByRole('button',{name:'关闭预览'}).click();
  assert.equal((await requests()).length,3);
  await box.press('Enter');
  await panel.getByText('收到第 4 个问题。').waitFor();
  assert.match((await requests())[3].text,/only in full text/);
  await source.locator('main').evaluate(node=>{
    node.innerHTML='<div>Files changed 2</div><div role="tree"><div role="treeitem"><div>apps/web</div><div role="group">'+
      '<div role="treeitem" aria-label="orders.ts"><div><a href="#diff-orders">📄</a></div></div>'+
      '<div role="treeitem"><div>tests</div><div role="group">'+
      '<div role="treeitem" aria-label="orders.test.ts"><div><a href="#diff-test">📄</a></div></div>'+
      '<div role="treeitem" hidden aria-label="hidden.ts"><a href="#diff-hidden">📄</a></div>'+
      '<div role="treeitem" aria-label="unrelated.ts"><a href="/docs">Docs</a></div>'+
      '</div></div></div></div></div><h3><a href="#diff-orders">orders.ts</a></h3>'+
      '<span data-testid="diffstat">+35 Lines changed: 35 additions &amp; 0 deletions</span><pre>not part of the file list</pre>';
  });
  await panel.locator('#attach').click();
  await panel.locator('.menu-item').filter({hasText:'提取本页要点'}).click();
  await panel.locator('.page-brief').waitFor();
  await box.fill('列出改动文件');
  await box.press('Enter');
  await panel.getByText('收到第 5 个问题。').waitFor();
  assert.deepEqual((await requests())[4].text.split('\n').slice(1),['- apps/web/orders.ts','- apps/web/tests/orders.test.ts']);
  await context.route('https://dashboard.example/**',r=>r.fulfill({contentType:'text/html; charset=utf-8',body:
    '<title>订单数据</title><main><div role="alert">导出失败</div><table><tr><th>渠道</th><th>金额</th><th>订单数</th></tr>'+
    Array.from({length:10},(_,n)=>'<tr><td>渠道'+n+'</td><td hidden>私有</td><td>'+n+'</td></tr>').join('')+'</table></main>'}));
  const other=await context.newPage();
  await other.goto('https://dashboard.example/sales');
  await panel.bringToFront();
  await panel.locator('#attach').click();
  await panel.locator('.menu-item').filter({hasText:'添加标签页'}).click();
  await panel.locator('.menu-item').filter({hasText:'订单数据'}).click();
  await panel.locator('.chip.tab').waitFor();
  await panel.locator('#attach').click();
  await panel.locator('.menu-item').filter({hasText:'预览网页内容'}).click();
  await preview.locator('pre').nth(1).waitFor({state:'attached'});
  assert.match(await preview.locator('pre').nth(1).textContent(),/渠道9/);
  await panel.keyboard.press('Escape');
  await panel.locator('#attach').click();
  await panel.locator('.menu-item').filter({hasText:'提取各页要点'}).click();
  await panel.locator('.preview-link').click();
  await preview.locator('summary').nth(1).click();
  const sample=await preview.locator('pre').nth(1).innerText();
  assert.match(sample,/渠道0 \|  \| 0 \|/);
  assert.match(sample,/导出失败/);
  assert.doesNotMatch(sample,/渠道9|私有/);
  await shot('preview-multiple');
  await panel.keyboard.press('Escape');
  assert.equal((await requests()).length,5);
  await box.fill('比较这两页');
  await box.press('Enter');
  await panel.getByText('收到第 6 个问题。').waitFor();
  assert.ok((await requests())[5].text.endsWith(sample));
  await panel.locator('#new-chat').click();
  await box.fill('总结一下');
  await box.press('Enter');
  await panel.getByText('收到第 7 个问题。').waitFor();
  assert.equal(await panel.title(),'总结一下 · 修复订单统计 · MR 14');
  assert.equal((await requests())[6].instruction,'总结一下');
  await source.evaluate(()=>{
    document.title='Untitled';
    const meta=document.createElement('meta');
    meta.name='description';meta.content='订单渠道对账指南';document.head.append(meta);
  });
  await panel.locator('#new-chat').click();
  await box.fill('总结一下');
  await box.press('Enter');
  await panel.getByText('收到第 8 个问题。').waitFor();
  assert.equal((await requests())[7].source.title,'订单渠道对账指南');
  assert.equal(await panel.title(),'总结一下 · 订单渠道对账指南');
  await panel.locator('#history').click();
  const titles=panel.locator('.history-title');
  await titles.first().waitFor();
  const expected=['总结一下 · 订单渠道对账指南','总结一下 · 修复订单统计 · MR 14'];
  assert.deepEqual((await titles.allTextContents()).slice(0,2),expected);
  await panel.locator('.history-search').fill('总结一下');
  await panel.waitForFunction(()=>document.querySelectorAll('.history-title').length===2);
  assert.deepEqual(await titles.allTextContents(),expected);
  await shot('chat-title-search');
  assert.deepEqual(errors,[]);
});
