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
    '<!doctype html><title>修复订单统计 · MR 14</title><main><h1>订单统计</h1><p id="error">TypeError: 未找到订单状态</p>'+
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
  await actions.getByText('查代码').click();
  await panel.getByText('收到第 1 个问题。').waitFor();
  const [lookup]=await requests();
  assert.equal(JSON.parse(lookup.context).project,'/work/library');
  assert.equal(JSON.parse(lookup.context).page,false);
  assert.equal(lookup.route.model,'reader');
  assert.match(lookup.instruction,/项目里只读排查相关代码/);
  assert.match(lookup.text,/TypeError: 未找到订单状态/);
  assert.doesNotMatch(JSON.stringify(lookup),/保留我的草稿|only in full text|review\.example|src\/orders\.ts/);
  assert.equal(await box.inputValue(),'保留我的草稿');
  assert.equal(await panel.locator('.page-brief').isVisible(),true);
  await worker.evaluate(()=>self.pin('订单成功率'));
  await panel.setViewportSize({width:410,height:680});
  await panel.emulateMedia({colorScheme:'dark'});
  await actions.getByText('查数仓').waitFor();
  await shot('context-dark');
  await actions.getByText('查数仓').click();
  await panel.getByText('收到第 2 个问题。').waitFor();
  const data=(await requests())[1];
  assert.match(data.instruction,/数仓.*只读/);
  assert.match(data.text,/订单成功率/);
  assert.equal(JSON.parse(data.context).project,'/work/library');
  assert.equal(await box.inputValue(),'保留我的草稿');
  await box.press('Enter');
  await panel.getByText('收到第 3 个问题。').waitFor();
  const brief=(await requests())[2];
  assert.equal(brief.instruction,'保留我的草稿');
  assert.equal(brief.source.url,url);
  assert.match(brief.text,/src\/orders\.ts.*tests\/orders\.ts/s);
  assert.doesNotMatch(brief.text,/only in full text/);
  assert.equal(JSON.parse(brief.context).cut,undefined);
  assert.equal(await panel.locator('.user-tabs').last().innerText(),'改动文件');
  assert.doesNotMatch(await panel.locator('#status').innerText(),/只读取了部分/);
  assert.equal(await panel.locator('.page-brief').count(),0);
  await box.fill('查看完整代码');
  await box.press('Enter');
  await panel.getByText('收到第 4 个问题。').waitFor();
  assert.match((await requests())[3].text,/only in full text/);
  await source.locator('main').evaluate(node=>{
    node.innerHTML='<div role="tree"><div role="treeitem"><div>apps/web</div><div role="group">'+
      '<div role="treeitem" aria-label="orders.ts"><div><a href="#diff-orders">📄</a></div></div>'+
      '<div role="treeitem"><div>tests</div><div role="group">'+
      '<div role="treeitem" aria-label="orders.test.ts"><div><a href="#diff-test">📄</a></div></div>'+
      '<div role="treeitem" hidden aria-label="hidden.ts"><a href="#diff-hidden">📄</a></div>'+
      '<div role="treeitem" aria-label="unrelated.ts"><a href="/docs">Docs</a></div>'+
      '</div></div></div></div></div><pre>not part of the file list</pre>';
  });
  await panel.locator('#attach').click();
  await panel.locator('.menu-item').filter({hasText:'提取本页要点'}).click();
  await panel.locator('.page-brief').waitFor();
  await box.fill('列出改动文件');
  await box.press('Enter');
  await panel.getByText('收到第 5 个问题。').waitFor();
  assert.deepEqual((await requests())[4].text.split('\n').slice(1),['- apps/web/orders.ts','- apps/web/tests/orders.test.ts']);
  assert.deepEqual(errors,[]);
});
