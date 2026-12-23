import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const { chromium } = createRequire(new URL('../../../apps/desktop/package.json', import.meta.url))('playwright-core');

async function launch(t,{holdMeasurement=false}={}){
  const dir=mkdtempSync(join(tmpdir(),'feige-question-nav-'));
  let context;
  t.after(async()=>{
    try{await context?.close();}finally{rmSync(dir,{recursive:true,force:true});}
  });
  const root=join(dir,'extension');
  cpSync(join(import.meta.dirname,'../plugin/extension'),root,{recursive:true});
  const manifest=JSON.parse(readFileSync(join(root,'manifest.json'),'utf8'));
  manifest.background.service_worker='test-worker.js';
  manifest.permissions=manifest.permissions.filter(name=>!['nativeMessaging','dns'].includes(name));
  manifest.content_scripts=[];
  writeFileSync(join(root,'manifest.json'),JSON.stringify(manifest));
  writeFileSync(join(root,'test-worker.js'),`
    importScripts('network-guard.js','learning-core.js','vendor/chat-quotes.js','page-reader.js','chat-service.js');
    self.answers=0;
    self.stops=0;
    self.calls=[];
    const service=CindyChatService.create({
      chrome,config:async()=>({ok:true,locale:'zh-CN',features:['webpage-chat-v1','learning-answer-v1','webpage-chat-answer-v1']}),
      cancel:async()=>{self.stops++;return {ok:true};},
      request:async message=>{
        if(message.request.op==='answer'){
          self.answers++;self.payload=message.request.answer;
          if(self.answers===1)return {ok:false,error:'ANSWER_FAILED'};
          return {ok:true,answered:true};
        }
        self.calls.push(message.request.instruction);
        if(['hold','请核对书单和活动安排'].includes(message.request.instruction)){
          self.report=message.onProgress;
          return new Promise(resolve=>{self.finish=resolve;});
        }
        const answer=self.calls.length===3?'一只黑色的企鹅在岸边休息。':'第一段说明。';
        return {ok:true,text:answer+'\\n\\n'+'这是阅读测试。'.repeat(95)};
      }
    });
    chrome.runtime.onConnect.addListener(port=>{if(port.name==='cindy-chat')service.connect(port);});
  `);
  context=await chromium.launchPersistentContext(join(dir,'profile'),{
    headless:true,channel:'chromium',ignoreDefaultArgs:['--disable-extensions'],
    args:['--load-extension='+root,'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:10000});
  const url=await worker.evaluate(async()=>{
    const [tab]=await chrome.tabs.query({active:true});
    return chrome.runtime.getURL('sidepanel.html?tab='+tab.id);
  });
  const panel=await context.newPage();
  if(holdMeasurement)await panel.addInitScript(()=>{
    const queued=[];
    let hold=true;
    window.ResizeObserver=class extends ResizeObserver{
      constructor(callback){
        super((entries,observer)=>{
          if(hold&&entries.some(e=>e.target.matches('.user-content')))queued.push(()=>callback(entries,observer));
          else callback(entries,observer);
        });
      }
    };
    window.finishMeasurement=()=>{hold=false;for(const run of queued.splice(0))run();};
  });
  const errors=[];
  panel.on('pageerror',e=>errors.push(e.message));
  panel.setDefaultTimeout(4000);
  await panel.setViewportSize({width:320,height:520});
  await panel.emulateMedia({reducedMotion:'reduce'});
  await panel.goto(url);
  return {panel,worker,errors};
}

test('a quote survives automatic question clamping but user scrolling still hides the action', {timeout:20000},async t=>{
  const {panel,worker,errors}=await launch(t,{holdMeasurement:true});
  const input=panel.locator('#question');
  await input.fill('请核对书单和活动安排');await input.press('Enter');
  await panel.locator('.assistant-live').waitFor();
  await worker.evaluate(()=>self.finish({ok:true,text:'书单内容'.repeat(1100)}));
  const answer=panel.locator('.message.assistant .md');
  await answer.waitFor();
  const quote=panel.locator('.selection-quote');
  await panel.evaluate(async()=>{
    const list=document.querySelector('#messages');
    document.querySelector('.user-content').style.minHeight='1200px';
    list.scrollTop=list.scrollHeight;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const range=document.createRange();
    range.selectNodeContents(document.querySelector('.message.assistant .md'));
    getSelection().removeAllRanges();getSelection().addRange(range);
    document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
  });
  await quote.waitFor();
  const delta=await panel.evaluate(async()=>{
    const list=document.querySelector('#messages'),top=list.scrollTop;
    window.finishMeasurement();
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    list.dispatchEvent(new Event('scroll'));
    return top-list.scrollTop;
  });
  assert.ok(delta>300,String(delta));
  assert.equal(await quote.isVisible(),true);
  await panel.evaluate(()=>{
    const list=document.getElementById('messages');
    list.scrollTop-=40;
    list.dispatchEvent(new Event('scroll'));
  });
  assert.equal(await quote.isVisible(),false);
  assert.deepEqual(errors,[]);
});

test('keyboard and pointer navigation preview a work phase, then jump to the first failed step', {timeout:25000},async t=>{
  const {panel,worker,errors}=await launch(t);
  const capture=async name=>{
    if(process.env.CINDY_PANEL_CAPTURE)await panel.screenshot({path:join(process.env.CINDY_PANEL_CAPTURE,name+'.png')});
  };
  const input=panel.locator('#question');
  await input.fill('请核对书单和活动安排');await input.press('Enter');
  await panel.locator('.assistant-live').waitFor();
  const send=timeline=>worker.evaluate(timeline=>self.report({stage:'model',timeline}),timeline);
  const first=[
    {type:'text',text:'核对书单里的 **三本书**'},
    {type:'step',kind:'read',detail:'清单.md',status:'done'},
    {type:'step',kind:'read',detail:'清单.md',status:'done'},
    {type:'step',kind:'find',detail:'周六',status:'done'},
  ];
  const phases=panel.locator('.work-rhythm-cluster'),tip=panel.locator('#work-phase-card');
  await send(first);
  await phases.first().waitFor();
  assert.equal(await phases.count(),1);
  assert.equal(await phases.first().locator('i').count(),3);
  assert.match(await panel.locator('.work-label').textContent(),/读取 1 个文件 · 搜索 1 次/);
  const steps=[...first,
    {type:'text',text:'## 整理活动安排'},
    {type:'think',text:'核对日期和时间',ms:1600},
    {type:'step',kind:'edit',detail:'活动.md',status:'done'},
    {type:'step',kind:'run',label:'检查报名人数',detail:'检查',status:'failed',error:'TIMEOUT'},
  ];
  await send(steps);
  await phases.nth(1).waitFor();
  await phases.first().hover();
  await tip.waitFor();
  assert.match(await tip.textContent(),/核对书单里的 三本书/);
  assert.equal(await tip.locator('a,img').count(),0);
  await panel.mouse.move(1,1);
  await phases.first().focus();
  await panel.keyboard.press('ArrowRight');
  await tip.waitFor();
  assert.match(await tip.innerText(),/整理活动安排/);
  assert.match(await tip.innerText(),/修改了 活动.md/);
  assert.match(await tip.innerText(),/检查报名人数/);
  assert.equal(await phases.nth(1).getAttribute('aria-describedby'),'work-phase-card');
  const bounds=await tip.boundingBox();
  assert.ok(bounds.x>=7&&bounds.x+bounds.width<=313&&bounds.y>=7&&bounds.y+bounds.height<=513,JSON.stringify(bounds));
  const anchor=await phases.nth(1).boundingBox();
  assert.ok(bounds.y+bounds.height<=anchor.y,JSON.stringify({anchor,bounds}));
  await capture('rhythm-light-320');
  await panel.keyboard.press('Escape');
  await tip.waitFor({state:'hidden'});
  assert.equal(await worker.evaluate(()=>self.stops),0);
  await panel.keyboard.press('Enter');
  await panel.waitForFunction(()=>document.activeElement.dataset.status==='failed');
  assert.equal(await panel.locator('.work-body .work-step').count(),5);
  const overview=panel.locator('.work-overview');
  assert.deepEqual(await overview.locator(':scope > *').allTextContents(),['共 6 步','思考 1','查看 3','执行 1','修改 1','出错 1']);
  await overview.locator('[data-kind="4"]').hover();
  assert.equal(await panel.locator('.work-rhythm').getAttribute('data-brush'),'4');
  await panel.emulateMedia({colorScheme:'dark'});
  await panel.setViewportSize({width:380,height:720});
  await panel.mouse.move(1,1);
  await capture('rhythm-expanded-dark');
  await worker.evaluate(timeline=>self.finish({ok:true,text:'已整理好活动安排。',timeline,worked:11000}),steps);
  await panel.locator('.assistant-live').waitFor({state:'detached'});
  assert.equal(await panel.locator('.work-body').count(),0);
  await phases.nth(1).click();
  await panel.waitForFunction(()=>document.activeElement.dataset.status==='failed');
  assert.equal(await panel.locator('.work-body .work-step').count(),5);
  assert.deepEqual(errors,[]);
});

test('successive narration remains visible exactly once when live previews turn into tool records', {timeout:25000},async t=>{
  const {panel,worker,errors}=await launch(t);
  const box=panel.locator('#question');
  await box.fill('请核对书单和活动安排');await box.press('Enter');
  const live=panel.locator('.assistant-live');
  await live.waitFor();
  const first='先按票种核对收入。',second='第一步计算全价票和半价票。';
  const third='中间结果为 1035 元。',fourth='第二步扣除场地和茶点费用。';
  const record=text=>({type:'text',text});
  const read={type:'step',kind:'run',label:'计算收入',detail:'计算收入',status:'done'};
  const check=async(timeline,text,visible)=>{
    await worker.evaluate(({timeline,text})=>self.report({stage:text?'generating':'model',timeline,text}),{timeline,text});
    await panel.waitForFunction(needle=>document.querySelector('.assistant-live').innerText.includes(needle),visible.at(-1),{timeout:2000});
    await panel.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const result=await live.innerText();
    for(const piece of visible)assert.equal(result.split(piece).length-1,1,result);
  };
  await check([],first,[first]);
  await check([record(first)],'',[first]);
  await check([record(first)],second,[first,second]);
  await check([record(first),record(second)],second,[first,second]);
  const opening=[record(first),record(second),read];
  await check(opening,'',[first,second,read.label]);
  await check(opening,third,[third]);
  const middle=[...opening,record(third)];
  await check(middle,'',[third]);
  await check(middle,fourth,[third,fourth]);
  await check(middle,third+'\n\n'+fourth,[third,fourth]);
  const complete=[...middle,record(fourth),{...read,label:'核算结余',detail:'核算结余'}];
  await check(complete,'',[third,fourth,'核算结余']);
  assert.equal(await live.locator('.work-rhythm-cluster').count(),2);
  await worker.evaluate(timeline=>self.finish({ok:true,text:'核算完成。',timeline}),complete);
  await live.waitFor({state:'detached'});
  const answer=panel.locator('.message.assistant').last();
  await answer.locator('summary').click();
  assert.deepEqual(await answer.locator('.work-body .work-note').allInnerTexts(),[first,second,third,fourth]);
  assert.equal(await answer.locator(':scope > .md').innerText(),'核算完成。');
  assert.deepEqual(errors,[]);
});

test('reading one line above a streaming reply pauses follow until the reader returns to the bottom', {timeout:25000},async t=>{
  const {panel,worker,errors}=await launch(t);
  const box=panel.locator('#question'),list=panel.locator('#messages');
  const part=Array.from({length:30},(_,i)=>'第 '+(i+1)+' 段核对费用和书目。').join('\n\n');
  const next=part+'\n\n这里是新增的一行。';
  const complete=next+'\n\n确认余款为 234 元。';
  const stream=text=>worker.evaluate(text=>self.report({stage:'model',text}),text);
  const measure=()=>list.evaluate(root=>({top:root.scrollTop,gap:root.scrollHeight-root.scrollTop-root.clientHeight}));
  const waitForBottom=()=>panel.waitForFunction(()=>{
    const root=document.querySelector('#messages');
    return root.scrollHeight>root.clientHeight+100&&root.scrollHeight-root.scrollTop-root.clientHeight<2;
  });
  await box.fill('hold');await box.press('Enter');
  await panel.locator('.assistant-live').waitFor();
  await stream(part);
  await waitForBottom();
  await list.hover();
  await panel.mouse.wheel(0,-24);
  await panel.waitForFunction(()=>{
    const root=document.querySelector('#messages'),gap=root.scrollHeight-root.scrollTop-root.clientHeight;
    return gap>=20&&gap<48;
  });
  const before=await measure();
  await stream(next);
  await panel.waitForFunction(()=>document.querySelector('.live-body').innerText.includes('这里是新增的一行'));
  const during=await measure();
  t.diagnostic('one line up '+JSON.stringify({before,during}));
  assert.ok(Math.abs(during.top-before.top)<=1);
  await worker.evaluate(text=>self.finish({ok:true,text}),complete);
  await panel.locator('.assistant-live').waitFor({state:'detached'});
  assert.ok(Math.abs((await measure()).top-before.top)<=1);
  const jump=panel.locator('#to-bottom');
  assert.match(await jump.innerText(),/新回复/);
  await jump.click();
  await waitForBottom();
  await box.fill('hold');await box.press('Enter');
  await panel.locator('.assistant-live').waitFor();
  await stream(part);
  await waitForBottom();
  await list.hover();await panel.mouse.wheel(0,-24);
  await panel.waitForFunction(()=>document.querySelector('#messages').scrollTop>0&&
    Math.abs(document.querySelector('#messages').scrollHeight-document.querySelector('#messages').scrollTop-document.querySelector('#messages').clientHeight-24)<4);
  await panel.mouse.wheel(0,35);
  await waitForBottom();
  await stream(next);
  await panel.waitForFunction(()=>document.querySelector('.live-body').innerText.includes('这里是新增的一行'));
  await waitForBottom();
  await worker.evaluate(text=>self.finish({ok:true,text}),complete);
  await panel.locator('.assistant-live').waitFor({state:'detached'});
  await waitForBottom();
  assert.deepEqual(errors,[]);
});

test('scrolling code leaves the chat following, a small upward wheel in the chat holds the current line', {timeout:25000},async t=>{
  const {panel,worker,errors}=await launch(t);
  const input=panel.locator('#question'),list=panel.locator('#messages');
  const stream=text=>worker.evaluate(text=>self.report({stage:'model',text}),text);
  await input.fill('hold');await input.press('Enter');
  await panel.locator('.assistant-live').waitFor();
  await panel.addStyleTag({content:'.md-code pre{max-height:140px;overflow:auto}'});
  const block='这是对照表。\n\n'.repeat(18)+'\n```js\n'+'const line = 18;\n'.repeat(25)+'```';
  const start=await list.evaluate(n=>n.clientHeight);
  await stream(block);
  const nested=panel.locator('.live-body .md-code pre');
  await nested.waitFor();
  await panel.waitForFunction(()=>{const n=document.querySelector('#messages');return n.scrollTop>0&&n.scrollHeight-n.scrollTop-n.clientHeight<=1;});
  assert.ok((await list.evaluate(n=>n.scrollHeight))>start+100);
  await nested.evaluate(n=>n.scrollTop=68);
  await nested.hover();await panel.mouse.wheel(0,-14);
  await panel.waitForFunction(()=>document.querySelector('.live-body .md-code pre').scrollTop<68);
  const withTail=block+'\n\n第一项已核对。';
  await stream(withTail);
  await panel.waitForFunction(()=>document.querySelector('.live-body').innerText.includes('第一项已核对'));
  assert.ok(await list.evaluate(n=>n.scrollHeight-n.scrollTop-n.clientHeight<=1));
  const rect=await list.boundingBox();
  await panel.mouse.move(rect.x+10,rect.y+12);
  await panel.mouse.wheel(0,-4);
  await panel.waitForFunction(()=>{const n=document.querySelector('#messages'),gap=n.scrollHeight-n.scrollTop-n.clientHeight;return gap>=3&&gap<=6;});
  const held=await list.evaluate(n=>n.scrollTop);
  const final=withTail+'\n\n第二项已核对。';
  await stream(final);
  await panel.waitForFunction(()=>document.querySelector('.live-body').innerText.includes('第二项已核对'));
  assert.equal(await list.evaluate(n=>n.scrollTop),held);
  await worker.evaluate(text=>self.finish({ok:true,text}),final);
  await panel.locator('.assistant-live').waitFor({state:'detached'});
  assert.equal(await list.evaluate(n=>n.scrollTop),held);
  await panel.reload();
  await panel.locator('.assistant .md-code pre').waitFor();
  await panel.waitForFunction(expected=>Math.abs(document.querySelector('#messages').scrollTop-expected)<2,held);
  assert.deepEqual(errors,[]);
});

test('expanding work refreshes the jump action and the disclosure survives return to the bottom and reload', {timeout:25000},async t=>{
  const {panel,worker,errors}=await launch(t);
  const box=panel.locator('#question');
  await box.fill('请核对书单和活动安排');await box.press('Enter');
  await panel.locator('.assistant-live').waitFor();
  await worker.evaluate(()=>self.finish({
    ok:true,text:'核算完成。',worked:18000,
    timeline:Array.from({length:22},(_,i)=>({type:'step',kind:'read',detail:'清单'+i+'.md',status:'done'})),
  }));
  const work=panel.locator('.assistant details.work'),jump=panel.locator('#to-bottom');
  await work.waitFor();
  assert.equal(await jump.isVisible(),false);
  await work.locator('.work-label').click();
  await panel.waitForFunction(()=>document.querySelectorAll('.work-body .work-step').length===22);
  const gap=()=>panel.locator('#messages').evaluate(list=>list.scrollHeight-list.scrollTop-list.clientHeight);
  assert.ok(await gap()>=160);
  assert.equal(await jump.isVisible(),false);
  await panel.locator('#messages').hover();
  await panel.mouse.wheel(0,40);
  await jump.waitFor({state:'visible',timeout:1800});
  assert.equal(await jump.innerText(),'跳到底部');
  if(process.env.CINDY_PANEL_CAPTURE)await panel.screenshot({path:join(process.env.CINDY_PANEL_CAPTURE,'jump-down.png')});
  await panel.mouse.wheel(0,-20);
  await jump.waitFor({state:'hidden',timeout:1000});
  await panel.mouse.wheel(0,20);
  await jump.waitFor({state:'visible',timeout:1000});
  await jump.waitFor({state:'hidden',timeout:3000});
  assert.ok(await gap()>=160);
  await panel.mouse.wheel(0,20);
  await jump.click();
  await jump.waitFor({state:'hidden'});
  assert.ok(await gap()<2);
  await panel.reload();
  await work.waitFor();
  await panel.waitForFunction(()=>document.querySelector('details.work[open] .work-body'),undefined,{timeout:2000});
  assert.equal(await work.locator('.work-step').count(),22);
  assert.ok(await gap()<2);
  await work.locator('.work-label').click();
  await panel.reload();
  await work.waitFor();
  assert.equal(await work.evaluate(d=>d.open),false);
  assert.deepEqual(errors,[]);
});

test('search and jump within one live chat without sending a draft or answering an unseen card', {timeout:35000}, async t=>{
  const {panel,worker,errors}=await launch(t);
  const input=panel.locator('#question'),toggle=panel.locator('#question-index'),list=panel.locator('#messages');
  const filter=panel.locator('.question-filter'),options=panel.locator('.question-option');
  for(let i=1;i<=8;i++){
    await input.fill('第'+i+'个提问，一个中文小标题');
    await panel.locator('#send').click();
    await panel.waitForFunction(n=>document.querySelectorAll('.message.assistant').length===n,i);
    assert.equal(await toggle.isVisible(),i>=4);
  }
  await input.fill('保留我的草稿');
  await toggle.click();
  if(process.env.CINDY_PANEL_CAPTURE)await panel.screenshot({path:join(process.env.CINDY_PANEL_CAPTURE,'questions-light.png')});
  assert.equal(await options.count(),8);
  assert.equal(await filter.evaluate(el=>el===document.activeElement),true);
  await filter.fill('企鹅');
  assert.equal(await options.count(),1);
  assert.match(await options.innerText(),/第3个提问/);
  assert.equal(await options.locator('mark').textContent(),'企鹅');
  assert.equal(await panel.locator('.question-nav-title').innerText(),'1 / 8 条提问');
  await filter.press('Enter');
  assert.equal(await input.evaluate(node=>node.value),'保留我的草稿');
  const jumped=panel.locator('.turn.nav-located');
  assert.match(await jumped.innerText(),/第3个提问/);
  assert.ok(Math.abs((await jumped.boundingBox()).y-(await list.boundingBox()).y-12)<2);
  await toggle.click();
  await filter.fill('没有这个问题');
  assert.equal(await options.count(),0);
  assert.equal(await panel.locator('.question-nav-empty').isVisible(),true);
  await filter.press('Escape');
  assert.equal(await options.count(),8);
  await filter.press('ArrowDown');
  await filter.press('Enter');
  assert.match(await jumped.innerText(),/第4个提问/);
  await panel.waitForFunction(()=>{
    const row=document.querySelectorAll('.turn.user')[3];
    return !!row&&Math.abs(row.getBoundingClientRect().top-document.querySelector('#messages').getBoundingClientRect().top-12)<3;
  },undefined,{timeout:2500});
  await panel.reload();
  await panel.waitForFunction(()=>document.querySelectorAll('.turn.user').length===8);
  const restored=panel.locator('.turn.user').nth(3);
  await panel.waitForFunction(()=>{
    const row=document.querySelectorAll('.turn.user')[3];
    return !!row&&Math.abs(row.getBoundingClientRect().top-document.querySelector('#messages').getBoundingClientRect().top-12)<3;
  },undefined,{timeout:2500});
  assert.match(await restored.innerText(),/第4个提问/);
  assert.equal(await input.evaluate(node=>node.value),'保留我的草稿');
  await panel.emulateMedia({colorScheme:'dark'});
  await panel.setViewportSize({width:380,height:720});
  await input.fill('hold');await input.press('Enter');
  await panel.locator('.assistant-live').waitFor();
  await toggle.click();
  await filter.fill('第2个提问');await options.first().click();
  await panel.waitForFunction(()=>document.querySelector('#messages').scrollTop>0);
  await worker.evaluate(()=>self.report({stage:'model',waiting:true,interaction:{
    ref:'a'.repeat(32),kind:'permission',action:'command',tool:'Command',subject:'Example',preview:'example',allowHere:true,
  }}));
  await panel.waitForFunction(()=>document.querySelector('#to-bottom')?.textContent.includes('确认'));
  if(process.env.CINDY_PANEL_CAPTURE)await panel.screenshot({path:join(process.env.CINDY_PANEL_CAPTURE,'waiting-dark.png')});
  await panel.keyboard.press('Enter');await panel.keyboard.press('Escape');
  await toggle.click();await filter.press('Escape');
  assert.equal(await filter.isVisible(),false);
  assert.deepEqual(await worker.evaluate(()=>[self.answers,self.stops]),[0,0]);
  await panel.locator('#to-bottom').click();
  const card=panel.locator('.assistant-live .waiting.card');
  assert.ok((await card.boundingBox()).y<(await list.boundingBox()).y+(await list.boundingBox()).height);
  await worker.evaluate(()=>self.report({stage:'model',waiting:false}));
  await toggle.click();await filter.fill('第1个提问');await filter.press('Enter');
  await worker.evaluate(()=>self.finish({ok:true,text:'已经完成'}));
  await panel.waitForFunction(()=>document.querySelector('#to-bottom')?.textContent.includes('新回复'));
  if(process.env.CINDY_PANEL_CAPTURE)await panel.screenshot({path:join(process.env.CINDY_PANEL_CAPTURE,'unread-dark.png')});
  assert.equal(await list.evaluate(el=>el.scrollTop),0);
  await panel.locator('#to-bottom').click();
  await panel.locator('#to-bottom').waitFor({state:'hidden'});
  assert.equal(await panel.locator('#to-bottom').isVisible(),false);
  assert.ok(await list.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight<2));
  assert.deepEqual(await worker.evaluate(()=>[self.calls.length,self.answers,self.stops]),[9,0,0]);
  assert.equal(await panel.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await panel.setViewportSize({width:320,height:520});
  await input.fill('hold');await input.press('Enter');
  await panel.locator('.assistant-live').waitFor();
  await worker.evaluate(()=>self.report({stage:'model',waiting:true,interaction:{
    ref:'b'.repeat(32),kind:'question',questions:[
      {question:'要选什么主题？',header:'主题',multiSelect:false,options:[{label:'第一种主题',description:'一段足够长的说明文字。'.repeat(5)},{label:'另一种主题',description:'不同的说明'}]},
      {question:'在哪里举行？',header:'场地',multiSelect:true,options:[{label:'室内'},{label:'室外'}]},
    ],
  }}));
  const next=card.locator('[data-act=submit]'),other=card.locator('.waiting-input');
  await card.locator('.waiting-option').first().waitFor();
  assert.equal(await card.locator('.waiting-description').count(),2);
  assert.equal(await next.isDisabled(),true);
  await card.locator('.waiting-option').first().press('ArrowDown');
  assert.equal(await card.locator('.waiting-option').last().getAttribute('aria-checked'),'true');
  await next.click();
  assert.equal(await card.locator('.waiting-count').innerText(),'2 / 2');
  await card.locator('.waiting-option').first().click();
  await card.locator('.waiting-option').last().click();
  await other.fill('有空调\n不要靠近马路');
  await card.getByRole('button',{name:'上一题'}).click();
  assert.equal(await card.locator('.waiting-option').last().getAttribute('aria-checked'),'true');
  await next.click();
  assert.equal(await other.inputValue(),'有空调\n不要靠近马路');
  await next.click();
  await panel.waitForFunction(()=>!!document.getElementById('status').textContent);
  assert.equal(await other.inputValue(),'有空调\n不要靠近马路');
  assert.equal(await card.locator('.waiting-option.on').count(),2);
  assert.ok(await panel.evaluate(()=>document.getElementById('messages').scrollWidth<=document.getElementById('messages').clientWidth));
  await next.click();
  await panel.waitForFunction(()=>!document.getElementById('status').textContent&&!!document.querySelector('.waiting-state'));
  assert.deepEqual(await worker.evaluate(()=>self.payload),{kind:'question',answers:[
    {choices:['另一种主题']},{choices:['室内','室外'],text:'有空调\n不要靠近马路'},
  ]});
  assert.equal(await worker.evaluate(()=>self.answers),2);
  await worker.evaluate(()=>self.finish({ok:true,text:'完成'}));
  await panel.locator('.assistant-live').waitFor({state:'detached'});
  assert.deepEqual(errors,[]);
});
