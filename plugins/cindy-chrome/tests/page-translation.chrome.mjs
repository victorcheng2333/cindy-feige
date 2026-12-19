import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {test} from 'node:test';

const {chromium}=createRequire(new URL('../../../apps/desktop/package.json',import.meta.url))('playwright-core');
const root=join(import.meta.dirname,'../plugin/extension');

async function start(t,body,{panel=false}={}){
  const browser=await chromium.launch({headless:true,channel:'chromium',args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:680,height:600}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  t.after(()=>assert.deepEqual(errors,[]));
  await page.route('https://reader.example/**',route=>route.fulfill({contentType:'text/html',body:
    '<!doctype html><html lang="en"><meta charset="utf-8"><title>Reading</title><style>body{margin:0}p{height:36px;margin:0;font:16px/30px sans-serif}</style><body>'+body+'</body></html>'}));
  await page.goto('https://reader.example/main');
  await page.evaluate(()=>{
    const native=Object.getOwnPropertyDescriptor(HTMLElement.prototype,'innerText');
    const measured={reads:0,offscreen:0,calls:[],pending:[],events:[],cancels:0,lanes:[]};
    let hidden=false;
    Object.defineProperty(document,'hidden',{get:()=>hidden});
    Object.defineProperty(HTMLElement.prototype,'innerText',{...native,get(){
      if(this.matches('p')){
        measured.reads++;
        const bounds=this.getBoundingClientRect();
        if(bounds.top>innerHeight*2||bounds.bottom<0)measured.offscreen++;
      }
      return native.get.call(this);
    }});
    let listener,root;
    const attach=Element.prototype.attachShadow;
    Element.prototype.attachShadow=function(options){
      const result=attach.call(this,options);
      if(this.hasAttribute('data-cindy-panel'))root=result;
      return result;
    };
    window.browser={
      runtime:{
        id:'test-extension',getURL:file=>'https://reader.example/'+file,
        onMessage:{addListener:fn=>{listener=fn;}},
        sendMessage:async message=>{
          if(message.type==='cindy-cancel'){measured.cancels++;return {ok:true};}
          if(message.type!=='cindy-learning')return {};
          const req=message.request;
          if(req.op==='config')return {ok:true,features:[],locale:'zh-CN'};
          if(req.op!=='translate')return {ok:true};
          measured.lanes.push(req.lane);
          measured.calls.push(req.texts.slice());
          return new Promise(resolve=>measured.pending.push({resolve,texts:req.texts}));
        },
      },
      storage:{local:{get:async()=>({cindyReadingPreferences:{webTarget:'zh-CN',webMode:'translation',autoVideo:false}})}},
    };
    window.reading={
      open(){listener({type:'cindy-ui',action:'translate-page'},{id:'test-extension'},result=>measured.events.push(result));},
      ui(){return {status:root.querySelector('.status').textContent,action:root.querySelector('main button.primary')?.textContent,hint:root.querySelector('main small')?.textContent,cancel:!root.querySelector('footer button').hidden};},
      position(selector){const rect=root.querySelector(selector).getBoundingClientRect();return [rect.x+rect.width/2,rect.y+rect.height/2];},
      toggle(){listener({type:'cindy-page',action:'translate'},{id:'test-extension'},result=>measured.events.push(result));},
      reply(i,word){const request=measured.pending[i];request.resolve({ok:true,translations:request.texts.map((_,n)=>word+n)});},
      fail(i){measured.pending[i].resolve({ok:false,error:'TIMEOUT'});},
      hide(value){hidden=value;document.dispatchEvent(new Event('visibilitychange'));},
      reset(){measured.reads=measured.offscreen=0;},
      stats(){return {...measured,pending:measured.pending.length,waiting:document.querySelectorAll('[data-cindy-pending]').length};},
    };
  });
  for(const name of ['learning-core','subtitle-playback','ui','reading-ui','content'])await page.addScriptTag({path:join(root,name+'.js')});
  await page.evaluate(panel=>panel?reading.open():reading.toggle(),panel);
  await page.waitForFunction(()=>reading.stats().calls.length>0);
  return page;
}

test('the real translation panel reports progress and updates its action on cancellation, completion and restore', {timeout:15000},async t=>{
  const page=await start(t,'<p>A short passage</p>',{panel:true});
  const click=async selector=>page.mouse.click(...await page.evaluate(sel=>reading.position(sel),selector));
  const ui=()=>page.evaluate(()=>reading.ui());
  assert.match((await ui()).status,/正在翻译 1 段/);
  assert.doesNotMatch((await ui()).hint,/双语/);
  assert.equal((await ui()).cancel,true);
  await click('footer button');
  await page.waitForFunction(()=>!reading.ui().cancel);
  assert.equal((await ui()).action,'翻译此页面');
  assert.match((await ui()).status,/已取消/);
  await click('main button.primary');
  await page.waitForFunction(()=>reading.stats().pending===2);
  await page.evaluate(()=>{reading.reply(0,'旧译');reading.reply(1,'新译');});
  await page.waitForFunction(()=>document.querySelector('p').textContent==='新译0');
  assert.deepEqual([ (await ui()).action,(await ui()).status,(await ui()).cancel ],['恢复原文','已翻译 1 段',false]);
  await click('main button.primary');
  await page.waitForFunction(()=>document.querySelector('p').textContent==='A short passage');
  assert.equal((await ui()).action,'翻译此页面');
  assert.equal((await ui()).status,'');
});

test('reading a long page only inspects visible and near-visible text', {timeout:30000},async t=>{
  const page=await start(t,Array.from({length:3000},(_,i)=>'<p>Paragraph '+i+' is ready for translation.</p>').join(''));
  const stats=await page.evaluate(()=>reading.stats());
  t.diagnostic(JSON.stringify({reads:stats.reads,outside:stats.offscreen,calls:stats.calls.length}));
  assert.equal(stats.calls.length,3);
  assert.equal(stats.calls.flat().length,24);
  assert.equal(stats.offscreen,0);
  assert.ok(stats.reads<100);
  await page.evaluate(()=>{for(let i=0;i<3;i++)reading.reply(i,'翻译');});
  await page.waitForFunction(()=>reading.stats().events.length===1);
  await page.evaluate(()=>reading.toggle());
  assert.equal(await page.locator('p').first().textContent(),'Paragraph 0 is ready for translation.');
});

test('the next visible page resumes on return without reading the previous screen', {timeout:15000},async t=>{
  const page=await start(t,Array.from({length:300},(_,i)=>'<p>Test paragraph '+i+' in this document.</p>').join(''));
  await page.evaluate(()=>{
    reading.hide(true);
    for(let i=0;i<3;i++)reading.reply(i,'第一屏');
  });
  await page.waitForFunction(()=>reading.stats().events.length===1);
  await page.evaluate(()=>{reading.reset();window.scrollTo(0,6000);});
  await page.waitForTimeout(550);
  assert.deepEqual(await page.evaluate(()=>[reading.stats().pending,reading.stats().reads]),[3,0]);
  await page.evaluate(()=>reading.hide(false));
  await page.waitForFunction(()=>reading.stats().pending===6);
  const stats=await page.evaluate(()=>reading.stats());
  assert.equal(stats.offscreen,0);
  assert.match(stats.calls[3][0],/paragraph 16[0-9]/);
  assert.deepEqual(stats.lanes,[0,1,2,0,1,2]);
  await page.evaluate(()=>reading.toggle());
  assert.equal(await page.locator('p').first().textContent(),'Test paragraph 0 in this document.');
  assert.equal(await page.locator('[data-cindy-pending]').count(),0);
});

test('a new request starts fresh after three errors and stale failures cannot free active lanes', {timeout:15000},async t=>{
  const page=await start(t,Array.from({length:32},(_,i)=>'<p>Test paragraph '+i+' with multiple attempts.</p>').join(''));
  await page.evaluate(()=>{for(let i=0;i<3;i++)reading.fail(i);});
  await page.waitForFunction(()=>reading.stats().events.length===1);
  assert.equal(await page.evaluate(()=>reading.stats().events[0].error),'TIMEOUT');
  await page.evaluate(()=>reading.toggle());
  await page.waitForFunction(()=>reading.stats().pending===6);
  await page.evaluate(()=>{reading.toggle();reading.toggle();});
  await page.waitForFunction(()=>reading.stats().pending===9);
  await page.evaluate(()=>{
    for(let i=3;i<6;i++)reading.fail(i);
    setTimeout(()=>window.scrollBy(0,700),10);
  });
  await page.waitForTimeout(560);
  assert.deepEqual(await page.evaluate(()=>[reading.stats().waiting,reading.stats().pending]),[24,9]);
  await page.evaluate(()=>{for(let i=6;i<9;i++)reading.reply(i,'重试');});
  await page.waitForFunction(()=>document.querySelector('p').textContent.startsWith('重试'));
  await page.evaluate(()=>reading.toggle());
  assert.equal(await page.locator('[data-cindy-pending]').count(),0);
  assert.equal(await page.locator('p').first().textContent(),'Test paragraph 0 with multiple attempts.');
});

test('retrying a single paragraph after a permanent failure resets its attempts', {timeout:15000},async t=>{
  const page=await start(t,'<p>Retry this paragraph</p>');
  for(let i=0;i<3;i++){
    await page.waitForFunction(i=>reading.stats().pending===i+1,i);
    await page.evaluate(i=>reading.fail(i),i);
  }
  await page.waitForFunction(()=>reading.stats().waiting===0);
  await page.evaluate(()=>reading.toggle());
  await page.waitForFunction(()=>reading.stats().pending===4);
  await page.evaluate(()=>reading.reply(3,'已恢复'));
  await page.waitForFunction(()=>document.querySelector('p').textContent==='已恢复0');
});

test('a cancelled translation cannot remove a replacement placeholder or overwrite newer text', {timeout:30000},async t=>{
  const page=await start(t,'<p>Original text</p>');
  await page.evaluate(()=>reading.toggle());
  await page.waitForFunction(()=>reading.stats().waiting===0);
  await page.evaluate(()=>reading.toggle());
  await page.waitForFunction(()=>reading.stats().pending===2);
  await page.evaluate(()=>reading.reply(0,'旧结果'));
  await page.waitForFunction(()=>reading.stats().events.length===2);
  assert.equal(await page.evaluate(()=>reading.stats().waiting),1);
  assert.equal(await page.locator('p').innerText(),'Original text');
  await page.evaluate(()=>reading.reply(1,'新结果'));
  await page.waitForFunction(()=>reading.stats().events.length===3);
  assert.equal(await page.locator('p').innerText(),'新结果0');
  await page.evaluate(()=>reading.toggle());
  assert.equal(await page.locator('p').innerText(),'Original text');
});

test('interactive content, hidden text and page replacements survive translation and restore', {timeout:30000},async t=>{
  const page=await start(t,'<nav><p>Navigation</p></nav><p id="one">Chapter one</p><p hidden>Hidden text</p><p><a href="/next">Next chapter</a></p><p id="editor" contenteditable="true">Editor</p>');
  assert.deepEqual(await page.evaluate(()=>reading.stats().calls.flat()),['Chapter one','Next chapter']);
  await page.evaluate(()=>{document.querySelector('#one').textContent='Updated chapter';reading.reply(0,'译文');});
  await page.waitForFunction(()=>reading.stats().events.length===1);
  assert.equal(await page.locator('#one').textContent(),'Updated chapter');
  assert.equal(await page.locator('a').textContent(),'Next chapter');
  await page.waitForFunction(()=>reading.stats().pending>=2);
  assert.deepEqual(await page.evaluate(()=>reading.stats().calls[1]),['Updated chapter']);
  await page.evaluate(()=>reading.reply(1,'更新'));
  await page.waitForFunction(()=>document.getElementById('one').textContent==='更新0');
  await page.evaluate(()=>{document.querySelector('#one').textContent='New version';reading.toggle();});
  assert.equal(await page.locator('#one').textContent(),'New version');
  assert.equal(await page.locator('[data-cindy-translation]').count(),0);
  assert.equal(await page.locator('a').getAttribute('href'),'/next');
});
