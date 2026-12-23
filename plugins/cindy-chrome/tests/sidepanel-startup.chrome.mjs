import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const { chromium } = createRequire(new URL('../../../apps/desktop/package.json', import.meta.url))('playwright-core');
const extensionSource = join(import.meta.dirname, '../plugin/extension');

test('the first question uses the selected route even while the model catalog is loading', { timeout: 45000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'feige-startup-'));
  let context;
  t.after(async () => {
    try { await context?.close(); }
    finally { rmSync(dir, { recursive:true, force:true }); }
  });
  const ext = join(dir,'extension');
  cpSync(extensionSource,ext,{recursive:true});
  writeFileSync(join(ext,'card-state.html'),'<!doctype html><meta charset="utf-8">');
  const manifestPath = join(ext,'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath,'utf8'));
  manifest.background.service_worker = 'startup.js';
  manifest.permissions = manifest.permissions.filter(p=>!['dns','nativeMessaging'].includes(p));
  manifest.content_scripts = [];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  writeFileSync(join(ext,'startup.js'),`
    importScripts('network-guard.js','learning-core.js','vendor/chat-quotes.js','page-reader.js','chat-service.js');
    const route = {agentKind:'cc',providerId:'anthropic',model:'claude-sonnet-4-5',effort:'high',fastMode:false};
    self.sent=[];
    self.responses=[];
    self.events=[];
    self.catalog=[];
    self.extras=[];
    self.transcripts=[];
    self.loading=false;
    const settings=chrome.storage.local.set({
      sidepanelModel:{providerId:route.providerId,modelId:route.model,agent:route.agentKind,effort:route.effort,label:'Claude Sonnet 4.5'},
      cindyMenuLocale:'zh-CN'
    });
    const service=CindyChatService.create({
      chrome, config:async()=>{
        if(self.hold){self.held++;await self.hold;}
        return {ok:true,locale:'zh-CN',features:['webpage-chat-v1','webpage-chat-models-v1','webpage-chat-warm-v1','webpage-chat-projects-v1','translation-model-v1']};
      },
      request:async message=>{
        self.sent.push({op:message.request.op,question:message.request.instruction,route:message.request.route,context:message.request.context});
        return message.warm?{ok:true,warmed:true}:{ok:true,text:'received',model:'Claude Sonnet 4.5'};
      },
      cancel:async()=>({ok:true}),openTask:async()=>{},
    });
    self.service=service;
    chrome.runtime.onConnect.addListener(port=>{
      if(port.name!=='cindy-chat')return;
      self.panelPort=port;
      port.onMessage.addListener(m=>{if(m.type==='watch'||m.type==='config')self.events.push(m.type);});
      service.connect({
        name:port.name,onMessage:port.onMessage,onDisconnect:port.onDisconnect,
        postMessage:message=>{
          if(message.type==='chat'&&message.chat?.messages.length===40)self.transcripts.push(JSON.stringify(message).length);
          port.postMessage(message);
        }
      });
    });
    chrome.runtime.onMessage.addListener((m,_sender,respond)=>{
      if(m.request?.op!=='models')return;
      const query=JSON.parse(m.request.context||'{}');
      if(query.subscriptionEngine){respond({ok:true,providers:[]});return;}
      if(query.projects){self.extras.push('projects');respond({ok:true,projects:[{id:'/one',label:'One'}]});return;}
      if(query.translationModel){self.extras.push('defaults');respond({ok:true,route});return;}
      const initial=query.initialProvider||(query.localOnly?'local':'');
      self.catalog.push(initial||'full');
      const recent={agent:route.agentKind,providerId:route.providerId,modelId:route.model};
      const reply=()=>respond({ok:true,partial:!!initial,moreUnavailable:!initial&&!!self.missingComputer,
        models:self.missing?[{name:'Fallback',provider:'Other',visible:true,efforts:['high'],defaultEffort:'high',route:{...route,providerId:'different-provider'}}]:
          [{name:'Claude Sonnet 4.5',provider:'Anthropic',visible:true,efforts:['high'],defaultEffort:'high',route}],
        recents:self.auto?[recent]:[],favorites:[],preferences:'ok'});
      if(self.loading)self.responses.push(reply);else reply();
      return true;
    });
    self.boot=settings.then(async()=>({tabId:(await chrome.tabs.query({active:true}))[0].id,url:chrome.runtime.getURL('sidepanel.html')}));
  `);
  context=await chromium.launchPersistentContext(join(dir,'user'),{
    channel:'chromium',headless:true,ignoreDefaultArgs:['--disable-extensions'],
    args:['--load-extension='+ext,'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:10000});
  const {tabId,url}=await worker.evaluate(()=>self.boot);
  const panel=await context.newPage();
  await panel.setViewportSize({width:360,height:620});
  const errors=[];
  panel.on('pageerror',e=>errors.push(e.message));
  await panel.addInitScript(()=>{
    window.readyStats={};
    window.stateReads=0;
    const read=Storage.prototype.getItem;
    Storage.prototype.getItem=function(key){
      if(key==='cindy.richAnswer.viewState.v1')window.stateReads++;
      return read.call(this,key);
    };
    const observer=new MutationObserver(changes=>{
      const input=document.querySelector('#question');
      const stats=window.readyStats;
      if(changes.some(change=>[...change.addedNodes].some(node=>node.classList?.contains('empty'))))stats.welcome=true;
      if(input&&!input.disabled&&input.placeholder&&document.querySelector('#messages .empty'))stats.input??=performance.now();
      if(stats.input&&document.querySelector('#model .trigger-engine'))stats.model??=performance.now();
    });
    observer.observe(document,{childList:true,attributes:true,subtree:true,characterData:true});
  });
  const opened=[],other=await context.newPage();
  await other.goto(new URL('card-state.html',url).href);
  await panel.bringToFront();
  const stateKey='cindy.richAnswer.viewState.v1';
  const entry=JSON.stringify({version:1,entries:[['second-panel',{choice:'later'}]]});
  for(let n=0;n<9;n++){
    await panel.goto(url+'?tab='+tabId);
    await panel.waitForFunction(()=>window.readyStats.model>0,undefined,{timeout:5000});
    opened.push(await panel.evaluate(()=>window.readyStats));
    if(n===0)await other.evaluate(([key,value])=>localStorage.setItem(key,value),[stateKey,entry]);
    if(n===1)assert.equal(await other.evaluate(key=>localStorage.getItem(key),stateKey),entry);
  }
  assert.equal(await panel.evaluate(()=>window.stateReads),0);
  await other.close();
  t.diagnostic('panel navigation to visible input and model in ms '+JSON.stringify(opened));
  const starts=await worker.evaluate(()=>self.events);
  assert.equal(starts.filter(v=>v==='watch').length,opened.length);
  assert.equal(starts.filter(v=>v==='config').length,opened.length);
  assert.deepEqual(await worker.evaluate(()=>self.catalog),Array(opened.length).fill('anthropic'));
  const extras=await worker.evaluate(()=>self.extras);
  t.diagnostic('unused project and translation lookups on nine opens '+extras.length);
  assert.deepEqual(extras,[]);
  await worker.evaluate(()=>{self.loading=true;});
  await panel.locator('#model').click();
  await panel.locator('.mp-row').first().waitFor();
  await panel.waitForFunction(()=>document.querySelector('.mp-panel.settled'));
  assert.equal(await worker.evaluate(()=>self.catalog.at(-1)),'full');
  assert.equal(await panel.locator('.mp-panel input[type=search]').count(),0);
  assert.match(await panel.locator('.mp-more').innerText(),/其他电脑/);
  assert.match(await panel.locator('.mp-row.selected').innerText(),/Sonnet/);
  await worker.evaluate(()=>{self.loading=false;for(const reply of self.responses.splice(0))reply();});
  await panel.locator('.mp-more').waitFor({state:'detached',timeout:2500});
  await panel.keyboard.press('Escape');
  await worker.evaluate(()=>{self.loading=true;});
  await panel.goto(url+'?tab='+tabId);
  await panel.waitForFunction(()=>window.readyStats.input>0,undefined,{timeout:5000});
  const box=panel.locator('#question');
  assert.equal(await box.evaluate(node=>document.activeElement===node),true);
  await box.fill('cancel before loading');
  await box.press('Enter');
  await panel.waitForFunction(()=>document.querySelector('#status')?.textContent.includes('Esc'),undefined,{timeout:3000});
  await box.press('Escape');
  assert.equal(await box.evaluate(node=>node.value),'cancel before loading');
  assert.equal(await panel.locator('#status').textContent(),'');
  await box.fill('replace before loading');
  await box.press('Enter');
  await box.fill('the first prompt');
  assert.equal(await panel.locator('#status').textContent(),'');
  assert.deepEqual(await worker.evaluate(()=>self.sent),[]);
  await box.press('Enter');
  await worker.evaluate(()=>{self.loading=false;for(const reply of self.responses.splice(0))reply();});
  await panel.waitForFunction(()=>!!document.querySelector('#model .trigger-engine'),undefined,{timeout:4000});
  await panel.waitForSelector('.message.assistant .md',{timeout:4000});
  assert.equal(await panel.evaluate(()=>!!globalThis.katex||!!globalThis.CindyHighlight),false);
  assert.equal(await panel.locator('link[href$="katex.min.css"],link[href$="highlight.css"]').count(),0);
  await panel.evaluate(()=>{
    const source=['公式 $x^2$ 与 $y^2$','','~~~js','const value = 42;','~~~'].join('\n');
    document.querySelector('#messages').append(CindyMarkdown.render(source));
  });
  await panel.waitForFunction(()=>document.querySelectorAll('.katex').length===2&&!!document.querySelector('.hljs-keyword'),undefined,{timeout:4000});
  assert.equal(await panel.locator('script[src$="katex.min.js"]').count(),1);
  assert.equal(await panel.locator('script[src$="highlight.min.js"]').count(),1);
  assert.equal(await panel.locator('link[href$="katex.min.css"]').count(),1);
  assert.equal(await panel.locator('link[href$="highlight.css"]').count(),1);
  assert.equal(await panel.evaluate(()=>Array.from(document.styleSheets).filter(s=>s.href&&/highlight\.css|katex\.min\.css/.test(s.href)).every(s=>s.cssRules.length>0)),true);
  assert.notEqual(await panel.locator('.katex').first().evaluate(n=>getComputedStyle(n).fontFamily.includes('KaTeX')),false);
  assert.equal(await panel.locator('code.hljs').textContent(),'const value = 42;');
  const calls=await worker.evaluate(()=>self.sent);
  const asks=calls.filter(c=>c.op==='conversation');
  assert.equal(asks.length,1);
  assert.equal(asks[0].question,'the first prompt');
  assert.equal(asks[0].route?.model,'claude-sonnet-4-5');
  assert.equal(asks[0].route?.effort,'high');
  assert.ok(calls.filter(c=>c.op==='task').every(c=>JSON.parse(c.context).route?.model==='claude-sonnet-4-5'));
  await worker.evaluate(()=>{self.missing=true;self.sent=[];});
  await panel.reload();
  await panel.waitForFunction(()=>!!document.querySelector('.message.assistant'));
  assert.equal(await panel.evaluate(()=>!!window.readyStats.welcome),false,'restoring a conversation never flashes the welcome view');
  await box.fill('never send to another model');
  await box.press('Enter');
  await panel.waitForFunction(()=>document.querySelector('#model-warning:not([hidden])')||document.querySelector('#messages')?.textContent.includes('never send'),undefined,{timeout:3000});
  assert.equal(await box.evaluate(node=>node.value),'never send to another model');
  assert.equal(await panel.locator('#model-warning').isVisible(),true);
  assert.match(await panel.locator('#model').innerText(),/Sonnet/);
  assert.deepEqual(await worker.evaluate(()=>self.sent),[]);
  await worker.evaluate(()=>{self.missing=false;});
  await panel.locator('#model-warning button').click();
  await panel.locator('#model-warning').waitFor({state:'hidden'});
  await box.press('Enter');
  await panel.waitForFunction(()=>document.querySelectorAll('.message.assistant').length===2);
  const retry=await worker.evaluate(()=>self.sent.filter(c=>c.op==='conversation'));
  assert.equal(retry.length,1);
  assert.equal(retry[0].question,'never send to another model');
  assert.equal(retry[0].route.providerId,'anthropic');
  await worker.evaluate(tabId=>{
    const chat=[...self.service._chats.values()].find(c=>c.tabId===tabId);
    chat.messages=Array.from({length:20},(_,idx)=>[
      {role:'user',at:1000+idx*2,text:'第 '+idx+' 次询问'},
      {role:'assistant',at:1001+idx*2,text:'## 第 '+idx+' 节\n\n'+'| 标题 | 说明 |\n|---|---|\n'+'| 测试 | **正文** |\n'.repeat(20),
        timeline:Array.from({length:40},(_,n)=>({type:'step',kind:'read',status:n===30?'failed':'done',detail:'file '+idx+' / '+n})),worked:23001},
    ]).flat();
    self.held=0;
    self.hold=new Promise(resolve=>{self.resume=resolve;});
  },tabId);
  await panel.reload();
  await panel.waitForFunction(()=>document.querySelectorAll('.message.assistant table').length===20);
  const before=await panel.evaluate(()=>{
    window.previousRows=Array.from(document.querySelectorAll('#messages > [data-turn-at]'));
    const end=window.previousRows.at(-1).querySelector('.turn-action');
    return {rowCount:window.previousRows.length,ready:!end.disabled};
  });
  assert.deepEqual(before,{rowCount:40,ready:false});
  assert.equal(await panel.locator('#chat-change').isVisible(),false);
  await box.fill('不要覆盖这段草稿');
  const held=await worker.evaluate(()=>{self.hold=null;self.resume();return self.held;});
  t.diagnostic('simultaneous configuration requests '+held);
  assert.equal(held,1);
  await panel.waitForFunction(()=>document.querySelector('#messages > .assistant:last-child .turn-action:enabled'),undefined,{timeout:5000});
  const kept=await panel.evaluate(()=>window.previousRows.filter(row=>row.isConnected).length);
  t.diagnostic('rows still attached after configuration '+kept+'/40');
  assert.equal(kept,40);
  const sent=await worker.evaluate(()=>self.transcripts);
  t.diagnostic('full 20-turn transcripts sent during restore '+sent.join(','));
  assert.equal(sent.length,1);
  const details=panel.locator('#messages details.work');
  const counts=await panel.evaluate(()=>({nodes:document.querySelectorAll('#messages *').length,hiddenSteps:document.querySelectorAll('details.work:not([open]) .work-step').length}));
  t.diagnostic('restored transcript '+JSON.stringify(counts));
  assert.equal(await details.count(),20);
  assert.equal(counts.hiddenSteps,0);
  const firstBar=details.first().locator('.work-rhythm'),lastBar=details.last().locator('.work-rhythm');
  await lastBar.locator('.work-rhythm-beat').first().waitFor({state:'attached'});
  const mounted=await panel.locator('.work-rhythm .work-rhythm-beat').count();
  t.diagnostic('history rhythm markers initially mounted '+mounted+'/800');
  assert.ok(mounted<400);
  assert.equal(await firstBar.locator('.work-rhythm-beat').count(),0);
  const sizeBefore=await panel.locator('#messages').evaluate(node=>node.scrollHeight);
  await details.first().scrollIntoViewIfNeeded();
  await firstBar.locator('.work-rhythm-beat').first().waitFor({state:'visible'});
  assert.equal(await firstBar.locator('.work-rhythm-beat').count(),40);
  assert.equal(await panel.locator('#messages').evaluate(node=>node.scrollHeight),sizeBefore);
  await details.last().scrollIntoViewIfNeeded();
  await details.last().locator('summary').click();
  await panel.waitForFunction(()=>document.querySelectorAll('.work-body .work-step').length===40,undefined,{timeout:2000});
  assert.equal(await details.last().locator('.work-step[data-status=failed]').count(),1);
  await details.last().locator('.work-overview-failed').click();
  assert.equal(await panel.evaluate(()=>document.activeElement?.dataset.status),'failed');
  await details.last().locator('summary').click();
  assert.equal(await details.last().evaluate(n=>n.open),false);
  assert.equal(await box.evaluate(node=>node.value),'不要覆盖这段草稿');
  const pause=async()=>{
    await worker.evaluate(()=>{
      self.sent=[];self.held=0;
      self.hold=new Promise(resolve=>{self.resume=resolve;});
    });
    await panel.reload();
    await panel.waitForFunction(()=>document.querySelectorAll('#messages > [data-turn-at]').length===40,undefined,{timeout:3500});
  };
  const release=()=>worker.evaluate(()=>{self.hold=null;self.resume();});
  const waitToSend=()=>panel.waitForFunction(()=>document.querySelector('#status').textContent.includes('Esc'),undefined,{timeout:2300});
  await pause();
  await box.fill('连接期间取消');
  await box.press('Enter');
  await waitToSend();
  await box.press('Escape');
  await release();
  await panel.waitForSelector('#send:enabled',{timeout:3000});
  assert.equal(await box.evaluate(node=>node.value),'连接期间取消');
  assert.deepEqual(await worker.evaluate(()=>self.sent.filter(c=>c.op==='conversation')),[]);
  await pause();
  await box.fill('工作环境变化时保留原文');
  await box.press('Enter');await waitToSend();
  await worker.evaluate(tabId=>{
    const chat=[...self.service._chats.values()].find(c=>c.tabId===tabId);
    chat.detached=!chat.detached;
  },tabId);
  await release();
  await panel.waitForFunction(()=>document.querySelector('#status').textContent.includes('检查后再发送'),undefined,{timeout:3000});
  assert.equal(await box.evaluate(node=>node.value),'工作环境变化时保留原文');
  assert.deepEqual(await worker.evaluate(()=>self.sent.filter(c=>c.op==='conversation')),[]);
  await pause();
  await box.fill('重连不能自动发送');
  await box.press('Enter');await waitToSend();
  await worker.evaluate(()=>self.panelPort.disconnect());
  await panel.waitForFunction(()=>!document.querySelector('#status').textContent.includes('Esc'),undefined,{timeout:3000});
  await release();
  await panel.waitForSelector('#send:enabled',{timeout:3000});
  assert.equal(await box.evaluate(node=>node.value),'重连不能自动发送');
  assert.deepEqual(await worker.evaluate(()=>self.sent.filter(c=>c.op==='conversation')),[]);
  await pause();
  await box.fill('等待确认路由后发送一次');
  await box.press('Enter');
  await waitToSend();
  await box.press('Enter');
  await release();
  await panel.waitForFunction(()=>document.querySelector('#messages > .assistant:last-child .md')?.textContent.includes('received'),undefined,{timeout:3500});
  const early=await worker.evaluate(()=>self.sent.filter(c=>c.op==='conversation'));
  assert.equal(early.length,1);
  assert.equal(early[0].question,'等待确认路由后发送一次');
  assert.equal(early[0].route.providerId,'anthropic');
  assert.equal(early[0].route.model,'claude-sonnet-4-5');
  const mountForm=()=>panel.evaluate(()=>{
    const host=document.createElement('section');
    document.body.append(host);
    CindyRichAnswer.mount(host,{
      source:JSON.stringify({seq:1,version:1,op:'create',kind:'input',id:'qty',props:{label:'数量',type:'number',default:2}}),
      stateKey:'first-panel',complete:true,locale:'zh-CN',
    });
  });
  await mountForm();
  const field=panel.locator('input[data-number]');
  assert.equal(await field.inputValue(),'2');
  await field.fill('17');
  await panel.reload();
  await panel.locator('#question[contenteditable="plaintext-only"]').waitFor({timeout:5000});
  await panel.locator('#messages > .assistant').last().waitFor({timeout:5000});
  await mountForm();
  await panel.waitForFunction(()=>document.querySelector('input[data-number]')?.value==='17',undefined,{timeout:3000});
  assert.equal(await panel.evaluate(()=>window.stateReads),1);
  const saved=await panel.evaluate(key=>JSON.parse(localStorage.getItem(key)),stateKey);
  assert.deepEqual(saved.entries.find(([key])=>key==='second-panel'),['second-panel',{choice:'later'}]);
  await worker.evaluate(async()=>{
    await chrome.storage.local.remove('sidepanelModel');
    self.catalog=[];self.extras=[];self.auto=true;self.sent=[];
  });
  await panel.reload();
  await panel.locator('#model .trigger-engine').waitFor({timeout:4000});
  assert.deepEqual(await worker.evaluate(()=>[self.catalog,self.extras]),[['local'],[]]);
  await panel.locator('#project').click();
  await panel.locator('.menu-item').filter({hasText:'One'}).waitFor();
  assert.deepEqual(await worker.evaluate(()=>self.extras),['projects']);
  await panel.keyboard.press('Escape');
  await worker.evaluate(()=>{self.missingComputer=true;});
  await panel.locator('#model').click();
  const retryOther=panel.locator('.mp-more button');
  await retryOther.waitFor({timeout:3500});
  assert.match(await panel.locator('.mp-row.selected').first().innerText(),/Sonnet/);
  await worker.evaluate(()=>{self.missingComputer=false;});
  await retryOther.click();
  await retryOther.waitFor({state:'detached'});
  await panel.keyboard.press('Escape');
  assert.deepEqual(await worker.evaluate(()=>self.catalog),['local','full','full']);
  assert.deepEqual(await worker.evaluate(()=>self.sent.filter(c=>c.op==='conversation')),[]);
  assert.deepEqual(errors,[]);
});
