import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const { chromium } = createRequire(new URL('../../../apps/desktop/package.json', import.meta.url))('playwright-core');
const FILM=process.env.CINDY_MOTION_FILM;

async function launch(t,{reducedMotion='no-preference'}={}){
  const dir=mkdtempSync(join(tmpdir(),'feige-send-motion-'));
  let context;
  t.after(async()=>{try{await context?.close();}finally{rmSync(dir,{recursive:true,force:true});}});
  const root=join(dir,'extension');
  cpSync(join(import.meta.dirname,'../plugin/extension'),root,{recursive:true});
  const manifest=JSON.parse(readFileSync(join(root,'manifest.json'),'utf8'));
  manifest.background.service_worker='test-worker.js';
  manifest.permissions=manifest.permissions.filter(name=>!['nativeMessaging','dns'].includes(name));
  manifest.content_scripts=[];
  writeFileSync(join(root,'manifest.json'),JSON.stringify(manifest));
  writeFileSync(join(root,'test-worker.js'),`
    importScripts('network-guard.js','learning-core.js','vendor/chat-quotes.js','page-reader.js','chat-service.js');
    self.turns=[];self.queued=[];self.delivery={delivery:'queue',direct:true};
    const service=CindyChatService.create({
      chrome,config:async()=>({ok:true,locale:'zh-CN',features:['webpage-chat-v1','app-tasks-v1']}),
      cancel:async()=>({ok:true}),openTask:async()=>{},
      request:async message=>{
        const {request}=message;
        if(request.text==='app-list')return {ok:true,items:[{id:'task-a',title:'整理书单',updated:Date.now()}],cursor:null};
        if(request.text==='app-sync')return {ok:true,turns:self.turns,queued:self.queued,busy:self.turns.some(t=>t.running),cursor:null};
        if(request.op!=='conversation')return {ok:true};
        self.report=message.onProgress;
        return new Promise(resolve=>{self.finish=resolve;});
      }
    });
    chrome.runtime.onConnect.addListener(port=>{if(port.name==='cindy-chat')service.connect(port);});
  `);
  context=await chromium.launchPersistentContext(join(dir,'profile'),{
    headless:true,channel:'chromium',ignoreDefaultArgs:['--disable-extensions'],viewport:{width:380,height:640},deviceScaleFactor:2,reducedMotion,
    args:['--load-extension='+root,'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:10000});
  const url=await worker.evaluate(async()=>{const [tab]=await chrome.tabs.query({active:true});return chrome.runtime.getURL('sidepanel.html?tab='+tab.id);});
  const panel=await context.newPage();
  const errors=[];panel.on('pageerror',error=>errors.push(error.message));
  panel.setDefaultTimeout(6000);
  await panel.goto(url);
  return {panel,worker,errors};
}

const record=panel=>panel.evaluate(()=>{
  window.film=[];
  const visible=node=>node&&!node.hidden&&node.offsetParent!==null;
  const words=node=>[...node.querySelectorAll('.work-label,.activity-receipt,.activity-note,.in-cindy-running,.live-body,.md,.app-line')].filter(visible).map(n=>n.textContent.trim()).filter(Boolean).join(' / ');
  const step=()=>{
    const text=[words(document.getElementById('messages')),document.getElementById('status').textContent.trim()].filter(Boolean).join(' || ');
    if(text!==window.film.at(-1))window.film.push(text);
    window.filming=requestAnimationFrame(step);
  };
  step();
});
const film=panel=>panel.evaluate(()=>window.film.filter(Boolean));
const shoot=async(panel,name)=>{if(FILM)await panel.screenshot({path:join(FILM,name+'.png')});};
const mark=panel=>panel.evaluate(()=>{window.line=document.querySelector('.assistant-live .work');});
const kept=panel=>panel.evaluate(()=>!!window.line&&window.line===document.querySelector('.assistant-live .work'));
const openTask=async panel=>{
  await panel.locator('#history').click();
  await panel.locator('.history-row',{hasText:'整理书单'}).locator('button').first().click();
  await panel.locator('.app-task-empty').waitFor();
};
const ask=async(panel,text)=>{await panel.locator('#question').fill(text);await panel.locator('#question').press('Enter');};

test('sending in a browser chat moves from the question to the answer in one steady line',{timeout:40000},async t=>{
  const {panel,worker,errors}=await launch(t);
  await record(panel);
  await ask(panel,'今天适合读哪本书？');
  await panel.waitForTimeout(80);await shoot(panel,'chat-1-sent');
  await worker.evaluate(async()=>{while(!self.report)await new Promise(r=>setTimeout(r,20));});
  await mark(panel);
  for(const stage of ['opening-task','submitting-task','queued','accepted','model']){
    await worker.evaluate(stage=>self.report({stage}),stage);
    await panel.waitForTimeout(160);
    await shoot(panel,'chat-2-'+stage);
  }
  assert.deepEqual(await film(panel),['正在思考…']);
  const step={type:'step',kind:'search',label:'搜索书评',status:'running'};
  await worker.evaluate(step=>self.report({stage:'model',timeline:[step]}),step);
  await panel.waitForTimeout(300);await shoot(panel,'chat-3-step');
  await worker.evaluate(step=>self.report({stage:'generating',timeline:[{...step,status:'done'}],text:'推荐《山月记》。'}),step);
  await panel.waitForTimeout(400);await shoot(panel,'chat-4-writing');
  assert.ok(await kept(panel));
  const top=selector=>panel.locator(selector).evaluate(node=>Math.round(node.getBoundingClientRect().top));
  const writing=await top('.live-body p');
  await worker.evaluate(step=>self.finish({ok:true,text:'推荐《山月记》。',timeline:[{...step,status:'done'}],worked:3000}),step);
  await panel.locator('.message.assistant').waitFor();
  await panel.waitForTimeout(400);await shoot(panel,'chat-5-done');
  assert.ok(Math.abs(await top('.message.assistant .md p')-writing)<=1);
  if(FILM)console.log(JSON.stringify(await film(panel),null,1));
  assert.deepEqual(errors,[]);
});

test('sending into a Cindy task keeps the same line while the task picks the question up',{timeout:40000},async t=>{
  const {panel,worker,errors}=await launch(t);
  await openTask(panel);
  await record(panel);
  await ask(panel,'按作者排一下');
  await worker.evaluate(async()=>{while(!self.finish)await new Promise(r=>setTimeout(r,20));});
  await mark(panel);
  await panel.waitForTimeout(150);await shoot(panel,'app-1-sending');
  await worker.evaluate(()=>self.finish({ok:true,accepted:true,...self.delivery}));
  await panel.waitForTimeout(300);await shoot(panel,'app-2-delivered');
  const at=await worker.evaluate(()=>{const at=Date.now();self.turns=[{id:'t1',question:'按作者排一下',answer:'',running:true,at}];return at;});
  await panel.waitForTimeout(2000);await shoot(panel,'app-3-running');
  assert.deepEqual(await film(panel),['正在思考…']);
  const step={type:'step',kind:'read',detail:'书单.md',status:'running'};
  await worker.evaluate(([at,step])=>{self.turns=[{id:'t1',question:'按作者排一下',answer:'',running:true,at,timeline:[step]}];},[at,step]);
  await panel.waitForTimeout(2000);await shoot(panel,'app-4-step');
  assert.ok(await kept(panel));
  assert.equal(await panel.locator('.assistant-live .work-step').count(),1);
  await worker.evaluate(([at,step])=>{self.turns=[{id:'t1',question:'按作者排一下',answer:'排好了。',at,answeredAt:at+4000,worked:4000,timeline:[{...step,status:'done'}]}];},[at,step]);
  await panel.locator('.message.assistant',{hasText:'排好了'}).waitFor();
  await panel.waitForTimeout(400);await shoot(panel,'app-5-done');
  if(FILM)console.log(JSON.stringify(await film(panel),null,1));
  assert.equal(await panel.locator('.assistant-live').count(),0);
  assert.deepEqual(errors,[]);
});

test('what is still on its way is named only once it takes long',{timeout:40000},async t=>{
  const {panel,worker,errors}=await launch(t);
  await ask(panel,'今天适合读哪本书？');
  await worker.evaluate(async()=>{while(!self.report)await new Promise(r=>setTimeout(r,20));self.report({stage:'queued'});});
  const label=panel.locator('.assistant-live .work-label');
  await panel.waitForTimeout(3000);
  assert.equal(await label.textContent(),'正在思考…');
  await panel.waitForFunction(()=>document.querySelector('.assistant-live .work-label').textContent==='正在等待模型…');
  await worker.evaluate(()=>self.report({stage:'model'}));
  await panel.waitForFunction(()=>document.querySelector('.assistant-live .work-label').textContent==='正在思考…');
  await worker.evaluate(()=>self.report({stage:'generating',text:'推荐《山月记》。'}));
  const cue=panel.locator('.live-cue');
  await panel.waitForTimeout(600);
  assert.equal(await cue.isVisible(),false);
  await cue.waitFor();
  await shoot(panel,'cue');
  await worker.evaluate(()=>self.report({stage:'generating',text:'推荐《山月记》。篇幅不长。'}));
  await cue.waitFor({state:'hidden'});
  assert.deepEqual(errors,[]);
});

test('a question waiting its turn in Cindy says so in one short line and does not pretend to be thinking',{timeout:40000},async t=>{
  const {panel,worker,errors}=await launch(t);
  await worker.evaluate(()=>{self.delivery={delivery:'queue',queued:true,queueId:'q1',queuePosition:2};self.queued=[{id:'q1',position:2,text:'按作者排一下'}];});
  await openTask(panel);
  await ask(panel,'按作者排一下');
  await worker.evaluate(async()=>{while(!self.finish)await new Promise(r=>setTimeout(r,20));self.finish({ok:true,accepted:true,...self.delivery});});
  const line=panel.locator('.app-line');
  await line.waitFor();
  assert.equal(await line.textContent(),'排队第 2 条');
  assert.equal(await panel.locator('.assistant-live').count(),0);
  await shoot(panel,'queued');
  await worker.evaluate(()=>{self.queued=[];self.turns=[{id:'t1',question:'按作者排一下',answer:'',running:true,at:Date.now()}];});
  await panel.locator('.assistant-live').waitFor();
  assert.equal(await line.count(),0);
  assert.deepEqual(errors,[]);
});

test('reduced motion keeps the same line still',{timeout:40000},async t=>{
  const {panel,worker,errors}=await launch(t,{reducedMotion:'reduce'});
  await ask(panel,'今天适合读哪本书？');
  await worker.evaluate(async()=>{while(!self.report)await new Promise(r=>setTimeout(r,20));self.report({stage:'model'});});
  await panel.locator('.assistant-live .elapsed').waitFor();
  await worker.evaluate(()=>self.report({stage:'model',timeline:[{type:'step',kind:'search',label:'搜索书评',status:'running'}]}));
  await panel.locator('.work-tail .work-step').waitFor();
  assert.equal(await panel.evaluate(()=>document.getAnimations().length),0);
  assert.deepEqual(errors,[]);
});

const watchFlicker=panel=>panel.evaluate(()=>{
  const flaws=window.flaws=[],list=document.getElementById('messages'),shade=node=>{
    let value=1;for(let at=node;at&&at!==document.body;at=at.parentElement)value*=+getComputedStyle(at).opacity;return value;
  };
  let text='',lit=[],labelLit=false,line=null,bubble=null,rested=null,button=true;
  const step=()=>{
    const live=list.querySelector('.assistant-live'),answer=live?.querySelector('.live-body')||[...list.querySelectorAll('.message.assistant')].at(-1)?.querySelector(':scope > .md');
    if(answer&&(live||line)){
      const now=[];let said='';
      const walk=document.createTreeWalker(answer,NodeFilter.SHOW_TEXT);
      for(let node=walk.nextNode();node;node=walk.nextNode()){
        if(!node.data.trim()||node.parentElement.closest('.md-code-head,button'))continue;
        const value=shade(node.parentElement);
        for(const char of node.data){if(!char.trim())continue;said+=char;now.push(value);}
      }
      let same=0;while(same<text.length&&said[same]===text[same])same++;
      for(let i=0;i<same;i++)if(now[i]<lit[i]-.06){flaws.push('text dims at '+i+' '+lit[i].toFixed(2)+'>'+now[i].toFixed(2));break;}
      if(text&&same<text.length-3)flaws.push('text goes back '+text.length+'>'+same);
      text=said;lit=now;
    }
    const label=live?.querySelector('.work-label');
    if(label&&label.offsetParent){
      line??=live;
      const value=shade(label);if(labelLit&&value<.95)flaws.push('label blinks '+value.toFixed(2));labelLit||=value>=.95;
    }
    const asked=[...list.querySelectorAll('.message.user')].at(-1);
    if(live&&asked){if(bubble&&bubble!==asked)flaws.push('question rebuilt');bubble=asked;}
    const shown=['send','stop'].map(id=>document.getElementById(id)).filter(node=>!node.hidden);
    if(button&&(shown.length!==1||shade(shown[0])<.95)&&!shown[0]?.classList.contains('sending'))flaws.push('button blinks');
    const tall=list.scrollHeight-list.clientHeight;
    if(rested&&!live&&rested.live&&Math.abs(tall-rested.tall)>2&&tall>0)flaws.push('page jumps '+(tall-rested.tall));
    rested={live:!!live,tall};
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
});
const LONG='推荐《山月记》。它篇幅很短，但是读完以后会想很久。\n\n## 为什么是它\n\n- **语言凝练**：每一句都有分量\n- **主题清楚**：自尊与羞耻\n\n如果想读长一点的，可以再看《李陵》，两篇放在一起读会更有味道。';

test('nothing already on screen blinks or jumps from sending to the finished answer',{timeout:40000},async t=>{
  const {panel,worker,errors}=await launch(t);
  await panel.setViewportSize({width:380,height:400});
  await watchFlicker(panel);
  await ask(panel,'今天适合读哪本书？');
  await worker.evaluate(async()=>{while(!self.report)await new Promise(r=>setTimeout(r,20));});
  for(const stage of ['opening-task','submitting-task','model']){await worker.evaluate(stage=>self.report({stage}),stage);await panel.waitForTimeout(200);}
  const step={type:'step',kind:'search',label:'搜索书评',status:'running'},done=[{...step,status:'done'}];
  await worker.evaluate(step=>self.report({stage:'model',timeline:[step]}),step);
  await panel.waitForTimeout(400);
  for(let end=14;end<LONG.length;end+=14){await worker.evaluate(([timeline,text])=>self.report({stage:'generating',timeline,text}),[done,LONG.slice(0,end)]);await panel.waitForTimeout(80);}
  await worker.evaluate(([timeline,text])=>self.finish({ok:true,text,timeline,worked:3000}),[done,LONG]);
  await panel.locator('.message.assistant .meta').waitFor();
  await panel.waitForTimeout(1500);
  assert.deepEqual(await panel.evaluate(()=>window.flaws),[]);
  assert.equal(await panel.locator('.stream-word').count(),0);
  assert.match(await panel.locator('.message.assistant > .md').innerText(),/更有味道。$/);
  assert.deepEqual(errors,[]);
});

test('going on with a Cindy task does not blink either',{timeout:40000},async t=>{
  const {panel,worker,errors}=await launch(t);
  await openTask(panel);
  await panel.setViewportSize({width:380,height:400});
  await watchFlicker(panel);
  await ask(panel,'按作者排一下');
  await worker.evaluate(async()=>{while(!self.finish)await new Promise(r=>setTimeout(r,20));self.finish({ok:true,accepted:true,...self.delivery});});
  const at=Date.now(),turn=(more,wait=1700)=>worker.evaluate(turn=>{self.turns=[turn];},{id:'t1',question:'按作者排一下',answer:'',at,...more}).then(()=>panel.waitForTimeout(wait));
  const step={type:'step',kind:'read',detail:'书单.md',status:'running'},timeline=[{...step,status:'done'}];
  await turn({running:true});
  await turn({running:true,timeline:[step]});
  await turn({running:true,timeline,answer:LONG.slice(0,50)});
  await turn({running:true,timeline,answer:LONG.slice(0,90)});
  await turn({timeline,answer:LONG,answeredAt:at+7000,worked:7000},3200);
  assert.deepEqual(await panel.evaluate(()=>window.flaws),[]);
  assert.match(await panel.locator('.message.assistant > .md').innerText(),/更有味道。$/);
  assert.deepEqual(errors,[]);
});
