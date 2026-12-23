import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const { chromium } = createRequire(new URL('../../../apps/desktop/package.json', import.meta.url))('playwright-core');
const picture=readFileSync(join(import.meta.dirname,'../plugin/extension/icons/mark-128.png')).toString('base64');

test('an app task shows its pictures, the ones the user sent, and survives a broken link to Cindy',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'feige-app-media-'));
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
    self.asked=[];
    const image=n=>'cindy-media://blobs/'+n+'.png';
    const turns=[
      {id:'q1',question:'',pictures:[image('mine')],answer:'看到了：\\n\\n![图表]('+image('chart')+')\\n\\n![没了]('+image('gone')+')',at:Date.now()-60000,answeredAt:Date.now()-50000},
      {id:'q2',question:'再看这两张',pictures:[image('mine'),image('second')],answer:'好',at:Date.now()-40000,answeredAt:Date.now()-30000},
    ];
    const service=CindyChatService.create({
      chrome,config:async()=>({ok:true,locale:'zh-CN',features:['webpage-chat-v1','app-tasks-v1']}),
      cancel:async()=>({ok:true}),openTask:async()=>{},
      request:async({request})=>{
        if(request.text==='app-list')return {ok:true,items:[{id:'task-a',title:'年度报告',updated:Date.now()}],cursor:null};
        if(request.text==='app-sync')return {ok:true,turns,cursor:'1',busy:false};
        if(request.text==='app-media'){
          const {task,url}=JSON.parse(request.context);self.asked.push([task,url]);
          if(url===image('gone')&&!self.updated)return {ok:false,error:'TARGET_UNAVAILABLE'};
          if(url===image('chart')&&self.asked.filter(a=>a[1]===url).length===1)throw Error('CINDY_DISCONNECTED');
          return {ok:true,mimeType:'image/png',data:'${picture}',size:10};
        }
        return {ok:true};
      },
    });
    chrome.runtime.onConnect.addListener(port=>{if(port.name==='cindy-chat')service.connect(port);});
  `);
  context=await chromium.launchPersistentContext(join(dir,'profile'),{
    headless:true,channel:'chromium',ignoreDefaultArgs:['--disable-extensions'],viewport:{width:380,height:900},deviceScaleFactor:2,
    args:['--load-extension='+root,'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:10000});
  const url=await worker.evaluate(async()=>{const [tab]=await chrome.tabs.query({active:true});return chrome.runtime.getURL('sidepanel.html?tab='+tab.id);});
  const panel=await context.newPage();
  const errors=[];panel.on('pageerror',error=>errors.push(error.message));
  await panel.goto(url);
  await panel.locator('#history').click();
  await panel.locator('.history-open',{hasText:'年度报告'}).click();

  const loaded=selector=>panel.waitForFunction(s=>{const all=[...document.querySelectorAll(s)];return all.length>0&&all.every(i=>i.complete&&i.naturalWidth>0);},selector);
  await loaded('.message.user img.md-image');
  assert.equal(await panel.locator('.message.user img.md-image').count(),3);
  assert.equal(await panel.locator('.message.user').first().locator('.user-text').isVisible(),false);
  await panel.locator('.message.assistant img.md-image[alt="图表"]').waitFor({timeout:8000});
  await loaded('.message.assistant img.md-image');
  assert.equal(await panel.locator('.message.assistant [data-open-cindy]').textContent(),'图片在 Cindy 中查看没了');
  const asked=await worker.evaluate(()=>self.asked);
  assert.ok(asked.every(([task])=>task==='task-a'));
  assert.deepEqual(Object.fromEntries(['mine','chart','gone','second'].map(n=>[n,asked.filter(([,u])=>u.includes(n)).length])),{mine:1,chart:2,gone:1,second:1});

  // Cindy was updated since: what it could not give then is read again without reopening the panel.
  await worker.evaluate(()=>{self.updated=true;});
  await panel.evaluate(()=>{const real=Date.now;Date.now=()=>real()+11000;window.dispatchEvent(new Event('focus'));});
  await panel.locator('.message.assistant img.md-image[alt="没了"]').waitFor({timeout:8000});
  assert.equal(await panel.locator('.message.assistant [data-open-cindy]').count(),0);
  assert.equal(await worker.evaluate(()=>self.asked.filter(([,u])=>u.includes('mine')).length),1);

  await panel.evaluate(()=>{
    const box=document.querySelector('#question');box.focus();document.execCommand('insertText',false,'对比 ');
    const chip=document.createElement('span');chip.className='quote-chip';chip.dataset.quoteId='x';
    chip.innerHTML='<span class="quote-chip-icon"></span><span class="quote-chip-text">'+'很长的一段网页引用'.repeat(12)+'</span>';box.insertQuote(chip);
  });
  const width=await panel.locator('#question .quote-chip').evaluate(chip=>chip.getBoundingClientRect().width);
  assert.ok(width<=132,'chip '+width);
  if(process.env.SHOT)await panel.screenshot({path:process.env.SHOT});
  assert.deepEqual(errors,[]);
});
