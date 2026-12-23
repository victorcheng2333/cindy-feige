import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

const {chromium}=createRequire(new URL('../../../apps/desktop/package.json',import.meta.url))('playwright-core');
const url='https://review.example/team/library/-/merge_requests/14/diffs';

test('a page selection is only quoted, and page highlights, previews and added tabs go with the question asked',{timeout:45000},async t=>{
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
  const [chipBox,inputBox]=[await panel.locator('.quote-chip.live').boundingBox(),await panel.locator('#question').boundingBox()];
  assert.ok(Math.abs(chipBox.y-inputBox.y)<4,'a quote sits on the first line of the box, like the app');
  await panel.locator('#project').click();
  await panel.locator('.menu-item').filter({hasText:'周末书店'}).click();
  await panel.locator('#project.chosen').waitFor();
  await box.pressSequentially('保留我的草稿');
  await panel.locator('#attach').click();
  await shot('context-menu');
  await panel.locator('.menu-item').filter({hasText:'提取本页要点'}).click();
  await panel.locator('.page-brief').waitFor();
  const requests=()=>worker.evaluate(()=>self.sent);
  assert.deepEqual(await requests(),[]);
  const chips=panel.locator('#context');
  assert.equal(await box.locator('.quote-chip').count(),1);
  assert.equal(await chips.locator('input').count(),0);
  assert.doesNotMatch(await chips.innerText(),/查代码|查数仓|附当前页标题/);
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
  assert.equal(await box.evaluate(node=>node.value),'保留我的草稿');
  assert.equal(await panel.locator('.page-brief').isVisible(),true);
  await box.locator('.quote-close').click();
  await box.locator('.quote-chip').waitFor({state:'detached'});
  await panel.setViewportSize({width:410,height:680});
  await panel.emulateMedia({colorScheme:'dark'});
  await shot('context-dark');
  await box.press('Enter');
  await panel.getByText('收到第 1 个问题。').waitFor();
  const brief=(await requests())[0];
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
  assert.equal((await requests()).length,1);
  await box.press('Enter');
  await panel.getByText('收到第 2 个问题。').waitFor();
  assert.match((await requests())[1].text,/only in full text/);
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
  await panel.getByText('收到第 3 个问题。').waitFor();
  assert.deepEqual((await requests())[2].text.split('\n').slice(1),['- apps/web/orders.ts','- apps/web/tests/orders.test.ts']);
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
  assert.equal((await requests()).length,3);
  await box.fill('比较这两页');
  await box.press('Enter');
  await panel.getByText('收到第 4 个问题。').waitFor();
  assert.ok((await requests())[3].text.endsWith(sample));
  await panel.locator('#new-chat').click();
  await box.fill('总结一下');
  await box.press('Enter');
  await panel.getByText('收到第 5 个问题。').waitFor();
  assert.equal(await panel.title(),'总结一下 · 修复订单统计 · MR 14');
  assert.equal((await requests())[4].instruction,'总结一下');
  await source.evaluate(()=>{
    document.title='Untitled';
    const meta=document.createElement('meta');
    meta.name='description';meta.content='订单渠道对账指南';document.head.append(meta);
  });
  await panel.locator('#new-chat').click();
  await box.fill('总结一下');
  await box.press('Enter');
  await panel.getByText('收到第 6 个问题。').waitFor();
  assert.equal((await requests())[5].source.title,'订单渠道对账指南');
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

test('quotes sit among the words in the box, in the sent question and while editing it',{timeout:45000},async t=>{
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
  const layout=root=>panel.evaluate(selector=>{
    const node=[...document.querySelectorAll(selector)].at(-1),out=[];
    const visit=parent=>{for(const child of parent.childNodes){
      if(child.nodeType===1&&child.classList.contains('quote-chip'))out.push('['+child.querySelector('.quote-chip-text').textContent+']');
      else if(child.nodeType===3){const text=child.data.replaceAll('\u200b','');if(text)out.push(text);}
      else visit(child);
    }};
    visit(node);return out.reduce((all,part)=>all+(all&&(part[0]==='['||all.endsWith(']'))?'|':'')+part,'');
  },root);
  // Every quote stands on the line of the words around it.
  const aligned=root=>panel.evaluate(selector=>{
    const node=[...document.querySelectorAll(selector)].at(-1);
    return [...node.querySelectorAll('.quote-chip')].every(chip=>{
      const range=document.createRange(),next=chip.nextSibling?.data?.replaceAll('\u200b','').trim()?chip.nextSibling:chip.parentElement.nextSibling;
      if(!next||!node.contains(next))return true;
      range.selectNodeContents(next);
      const own=chip.getBoundingClientRect(),words=[...range.getClientRects()].filter(r=>r.width>4);
      return !words.length||words.some(r=>Math.abs((r.top+r.bottom)/2-(own.top+own.bottom)/2)<4||r.top>own.bottom-4);
    })&&document.documentElement.scrollWidth<=innerWidth;
  },root);
  const count=n=>panel.waitForFunction(n=>document.querySelectorAll('#question .quote-chip').length===n,n);
  const both=async name=>{for(const width of [320,410]){
    await panel.setViewportSize({width,height:700});await panel.waitForTimeout(100);
    assert.equal(await aligned('#question'),true,name+' '+width);await shot(name+'-'+width);
  }};
  const clearPage=()=>source.evaluate(()=>getSelection().removeAllRanges());
  const error='[TypeError: 未找到订单状态]',title='[订单统计]';
  await count(1);
  await clearPage();await count(0);

  await box.pressSequentially('比较 ');
  await source.locator('#error').selectText();await count(1);
  await panel.locator('#question').focus();
  await panel.keyboard.type(' 和 ');
  await source.locator('h1').selectText();await count(2);
  await panel.locator('#question').focus();
  await panel.keyboard.type(' 的差别');
  assert.equal(await layout('#question'),'比较 |'+error+'| 和 |'+title+'| 的差别');
  assert.equal(await box.evaluate(node=>node.value),'比较  和  的差别');
  assert.deepEqual(await box.evaluate(node=>node.quotes.map(q=>q.at)),[3,6]);
  assert.equal(await panel.locator('.quote-chip.live').count(),0,'words written around a selection keep it');
  await both('mixed');

  await clearPage();await panel.waitForTimeout(400);
  await panel.reload();await count(2);
  assert.equal(await layout('#question'),'比较 |'+error+'| 和 |'+title+'| 的差别','a draft comes back with its quotes in place');

  await panel.locator('#question').focus();
  await box.evaluate(node=>node.setSelectionRange(6,6));
  await panel.keyboard.press('Backspace');await count(1);
  assert.equal(await layout('#question'),'比较 |'+error+'| 和  的差别','Backspace takes off the quote beside the caret');
  await panel.keyboard.type('它');
  assert.equal(await box.evaluate(node=>node.value),'比较  和 它 的差别');
  await panel.keyboard.press('Backspace');
  await source.locator('h1').selectText();await count(2);
  assert.equal(await layout('#question'),'比较 |'+error+'| 和 |'+title+'| 的差别');
  await panel.locator('#question').focus();
  for(const key of ['ArrowLeft','x','ArrowRight','y'])key.length>1?await panel.keyboard.press(key):await panel.keyboard.type(key);
  assert.equal(await layout('#question'),'比较 |'+error+'| 和 x|'+title+'|y 的差别','the arrows step over a quote');
  await panel.keyboard.press('Backspace');await panel.keyboard.press('ArrowLeft');await panel.keyboard.press('Backspace');

  await panel.keyboard.press('Enter');
  await panel.getByText('收到第 1 个问题。').waitFor();
  assert.equal(await layout('.turn.user .user-content'),'比较 |'+error+'| 和 |'+title+'| 的差别');
  const request=(await worker.evaluate(()=>self.sent))[0];
  assert.equal(request.instruction,'比较  和  的差别');
  assert.deepEqual(JSON.parse(request.context).quotes.at,[3,6]);
  await clearPage();await count(0);
  for(const width of [320,410]){
    await panel.setViewportSize({width,height:700});await panel.waitForTimeout(100);
    assert.equal(await aligned('.turn.user .user-content'),true);await shot('sent-'+width);
  }

  await panel.locator('.turn.user').hover();
  await panel.locator('.turn.user .turn-action').click();
  const edit=panel.locator('.turn-edit .composer-input');
  assert.equal(await layout('.turn-edit .composer-input'),'比较 |'+error+'| 和 |'+title+'| 的差别');
  await edit.press('End');await panel.keyboard.type('？');await shot('edit');
  await edit.press('Enter');
  await panel.getByText('收到第 2 个问题。').waitFor();
  assert.equal(await layout('.turn.user .user-content'),'比较 |'+error+'| 和 |'+title+'| 的差别？');

  await box.focus();
  await panel.keyboard.type('第一行');await panel.keyboard.press('Shift+Enter');await panel.keyboard.type('第二行');
  assert.equal(await box.evaluate(node=>node.value),'第一行\n第二行');
  await panel.keyboard.press('ControlOrMeta+A');await panel.keyboard.type('替换');
  assert.equal(await box.evaluate(node=>node.value),'替换');
  await source.locator('#error').selectText();await count(1);
  await panel.locator('#question').focus();await panel.keyboard.type('后面');
  await panel.keyboard.press('ControlOrMeta+A');await panel.keyboard.type('重写');await count(0);
  assert.equal(await layout('#question'),'重写','typing over everything takes the quotes too');
  await box.evaluate(node=>{node.value='';});
  await clearPage();await source.locator('h1').selectText();await count(1);
  await box.focus();
  const ime=await context.newCDPSession(panel);
  const compose=async(steps,done)=>{
    for(const text of steps)await ime.send('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length});
    await panel.waitForTimeout(350);
    await ime.send('Input.insertText',{text:done});
  };
  await compose(['n','ni','ni hao'],'你好');
  await box.evaluate(node=>node.setSelectionRange(0,0));
  await panel.keyboard.press('ArrowLeft');
  await compose(['k','kan'],'看');
  assert.equal(await layout('#question'),'看|'+title+'|你好','composing text on either side of a quote keeps both');
  await box.press('ControlOrMeta+A');await box.press('Backspace');await count(0);
  await box.focus();await panel.keyboard.insertText('长'.repeat(4200));
  assert.equal(await box.evaluate(node=>node.value.length),4000);
  assert.deepEqual(errors,[]);
});
