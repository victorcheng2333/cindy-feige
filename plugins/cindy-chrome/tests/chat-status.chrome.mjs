import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

const {chromium}=createRequire(new URL('../../../apps/desktop/package.json',import.meta.url))('playwright-core');

test('new and active chats place their project on opposite sides of the composer and show only verified usage', {timeout:30000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'feige-status-')),ext=join(dir,'extension');
  let context;
  t.after(async()=>{
    try{await context?.close();}finally{rmSync(dir,{recursive:true,force:true});}
  });
  cpSync(join(import.meta.dirname,'../plugin/extension'),ext,{recursive:true});
  const file=join(ext,'manifest.json'),manifest=JSON.parse(readFileSync(file,'utf8'));
  manifest.background.service_worker='status-fixture.js';
  manifest.permissions=manifest.permissions.filter(p=>!['nativeMessaging','dns'].includes(p));
  manifest.content_scripts=[];
  writeFileSync(file,JSON.stringify(manifest));
  writeFileSync(join(ext,'status-fixture.js'),`
    importScripts('network-guard.js','learning-core.js','vendor/chat-quotes.js','page-reader.js','chat-service.js');
    const route={agentKind:'cc',model:'reading-test',providerId:'mock',effort:'high'};
    const ready=chrome.storage.local.set({cindyProject:{id:'/work/'+('夜读会'.repeat(10)),label:'周末书店活动方案与读书会安排'.repeat(2)},sidepanelModel:{providerId:'mock',modelId:'reading-test',agent:'cc',effort:'high'},cindyMenuLocale:'zh-CN'});
    self.stats=0;
    self.usage={scope:'session-total',tokens:840000,costUSD:2.75,costBasis:'reference',approximate:true,contextTokens:12500,contextWindow:50000};
    const service=CindyChatService.create({
      chrome,config:async()=>({locale:'zh-CN',features:['webpage-chat-v1','webpage-chat-models-v1','webpage-chat-projects-v1']}),
      request:async m=>{
        if(m.sync){self.chat=m.chatId;
          const status=JSON.parse(m.request.context).status;
          if(status)self.stats++;
          return {ok:true,chatTitle:'周末书店夜读会预算与流程核对',turns:[],...(status?{usage:self.usage,quota:self.quota}:{})};
        }
        return new Promise(resolve=>{self.finish=()=>resolve({ok:true,inCindy:true,task:'owned',text:'核对完成，夜读会结余为 **522 元**。',worked:6300,timeline:[{type:'step',kind:'run',label:'核对收支',status:'done'}]});});
      },
      cancel:async()=>({ok:true}),openTask:async()=>{},
    });
    chrome.runtime.onConnect.addListener(port=>{if(port.name==='cindy-chat'){self.panel=port;service.connect(port);}});
    chrome.runtime.onMessage.addListener((message,sender,reply)=>{
      if(message.request?.op==='models')reply({ok:true,projects:[{id:'/work/'+('夜读会'.repeat(10)),label:'周末书店活动方案与读书会安排'.repeat(2)}],models:[{name:'Opus 5.5',provider:'Test',route,contextWindow:90000,visible:true,efforts:['high']}],preferences:'ok',favorites:[],recents:[]});
    });
    self.start=ready.then(async()=>chrome.runtime.getURL('sidepanel.html?tab='+(await chrome.tabs.query({active:true}))[0].id));
  `);
  context=await chromium.launchPersistentContext(join(dir,'profile'),{
    headless:true,channel:'chromium',ignoreDefaultArgs:['--disable-extensions'],
    args:['--load-extension='+ext,'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:10000});
  const page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(4000);
  await page.setViewportSize({width:320,height:520});
  await page.emulateMedia({reducedMotion:'reduce',colorScheme:'light'});
  await page.goto(await worker.evaluate(()=>self.start));
  const capture=async file=>{if(process.env.CINDY_PANEL_CAPTURE)await page.screenshot({path:join(process.env.CINDY_PANEL_CAPTURE,file+'.png')});};
  const project=page.locator('#project'),editor=page.locator('#composer'),box=page.locator('#question');
  const position=async()=>{const p=await project.boundingBox(),c=await editor.boundingBox();return p.y+p.height<=c.y?'above':p.y>=c.y+c.height?'below':'overlap';};
  const stats=page.locator('.session-usage'),ring=page.locator('.session-context'),panel=page.locator('#session-details');
  await project.waitFor();
  assert.equal(await position(),'above');
  assert.equal(await stats.isVisible(),false);
  assert.equal(await page.locator('#status').textContent(),'');
  const size=async()=>box.evaluate(n=>({height:n.offsetHeight,composer:n.form.offsetHeight,line:parseFloat(getComputedStyle(n).lineHeight)}));
  const empty=await size();
  assert.ok(Math.abs(empty.height-empty.line)<1&&empty.composer<80);
  await box.fill('这个月的夜读会应该怎样安排预算、场地和点心，才能控制成本？');
  assert.ok((await size()).height>empty.height);
  await box.fill('');
  assert.deepEqual(await size(),empty);
  await capture('new-320');
  await box.fill('核对这份夜读会预算');
  await page.locator('#send').click();
  await page.locator('.assistant-live').waitFor();
  assert.deepEqual(await size(),empty);
  assert.equal(await position(),'below');
  assert.equal(await page.title(),'核对这份夜读会预算');
  await worker.evaluate(()=>self.finish());
  await page.waitForFunction(()=>document.title==='周末书店夜读会预算与流程核对');
  assert.deepEqual(await size(),empty);
  assert.equal(await position(),'below');
  assert.match(await stats.textContent(),/840K/);
  assert.equal(await ring.textContent(),'25%');
  assert.equal(await page.locator('#conversation-title').textContent(),await page.title());
  await page.waitForTimeout(420);
  assert.equal(await panel.isVisible(),false,'moving the footer underneath the send click must not open a card');
  await stats.hover();
  await panel.waitFor();
  assert.match(await panel.innerText(),/840,000/);
  await panel.hover();
  await page.waitForTimeout(300);
  assert.equal(await panel.isVisible(),true);
  await page.mouse.move(2,2);await panel.waitFor({state:'hidden'});
  await stats.hover();await panel.waitFor();
  await ring.hover();
  await page.waitForFunction(()=>document.querySelector('#session-details').getAttribute('aria-label')==='上下文窗口');
  await page.mouse.move(2,2);await panel.waitFor({state:'hidden'});
  for(const width of [320,380,660]){
    await page.setViewportSize({width,height:width===320?520:730});
    await page.emulateMedia({colorScheme:width===380?'dark':'light'});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    assert.ok((await project.boundingBox()).width>55);
    await capture('active-'+width);
    await ring.click();await panel.waitFor();
    assert.match(await panel.innerText(),/12,500/);
    assert.match(await panel.innerText(),/37,500/);
    const rect=await panel.boundingBox();
    assert.ok(rect.x>=0&&rect.x+rect.width<=width&&rect.y>=0);
    await capture('capacity-'+width);
    await page.keyboard.press('Escape');
    assert.equal(await panel.isVisible(),false);
  }
  await stats.click();
  assert.match(await panel.innerText(),/840,000/);
  assert.match(await panel.innerText(),/参考费用/);
  await capture('usage');
  await page.keyboard.press('Escape');
  await worker.evaluate(()=>{self.usage={scope:'session-total',tokens:1500000,costUSD:1.24,costBasis:'actual'};
    self.quota={status:'available',updatedAt:Date.now(),windows:[
      {windowMinutes:300,remainingPercent:77,resetsAt:Date.now()+3.5*3600000},
      {windowMinutes:10080,remainingPercent:40,resetsAt:Date.now()+18.5*3600000},
    ]};
    self.panel.postMessage({type:'chatStatus',chatId:self.chat,quota:self.quota,usage:self.usage,chatTitle:'周末书店夜读会预算与流程核对'});
  });
  await ring.click();
  await page.waitForFunction(()=>document.querySelector('.session-context span').textContent==='—');
  assert.match(await panel.innerText(),/90,000/);
  assert.doesNotMatch(await panel.innerText(),/12,500/);
  await page.keyboard.press('Escape');
  await stats.hover();
  await panel.waitFor();
  assert.match(await panel.innerText(),/剩余 77%/);
  assert.match(await panel.innerText(),/5h\s*剩余 77%/);
  assert.match(await panel.innerText(),/每周\s*剩余 40%/);
  assert.match(await panel.innerText(),/剩余 40%/);
  await capture('quota-660');
  await worker.evaluate(()=>{
    self.quota.status='stale';
    self.quota.updatedAt=Date.now()-600000;
    self.panel.postMessage({type:'chatStatus',chatId:self.chat,quota:self.quota,usage:self.usage,chatTitle:'周末书店夜读会预算与流程核对'});
  });
  await page.waitForFunction(()=>document.querySelector('.session-account').textContent.includes('上次记录'));
  assert.match(await panel.innerText(),/3小时后重置/);
  assert.match(await stats.innerText(),/上次记录.*77%.*40%/);
  await stats.press('Enter');
  await panel.waitFor();
  assert.equal(await panel.locator('.stat-heading button').evaluate(n=>document.activeElement===n),true);
  for(const width of [610,500,380,320]){
    await page.setViewportSize({width,height:580});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    const bar=await stats.innerText();
    assert.match(bar,/77%.*40%/s);
    if(width<=500)assert.match(bar,/上次 5h 77% · 周 40%/);
    if(width>=380)assert.match(bar,/\$1.24/);
    const label=stats.locator(width>580?'.session-account':'.session-account-short');
    assert.equal(await label.evaluate(node=>node.scrollWidth<=node.clientWidth+1),true,String(width));
  }
  await page.setViewportSize({width:660,height:730});
  await worker.evaluate(()=>{
    self.quota.windows[0].remainingPercent=100;
    self.quota.windows[1].remainingPercent=49;
    self.panel.postMessage({type:'chatStatus',chatId:self.chat,quota:self.quota,usage:self.usage,chatTitle:'周末书店夜读会预算与流程核对'});
  });
  await page.setViewportSize({width:440,height:660});
  await page.waitForFunction(()=>document.querySelector('.session-account-short').textContent==='上次 5h 100% · 周 49%');
  assert.equal(await page.locator('.session-account-short').evaluate(node=>node.scrollWidth<=node.clientWidth+1),true);
  await capture('quota-440');
  await page.setViewportSize({width:660,height:730});
  const setCosts=async recordedCosts=>worker.evaluate(recordedCosts=>{
    self.usage={scope:'session-total',tokens:2213220,costUSD:1.29,costBasis:'mixed',approximate:true,recordedCosts};
    self.panel.postMessage({type:'chatStatus',chatId:self.chat,quota:self.quota,usage:self.usage,chatTitle:'周末书店夜读会预算与流程核对'});
  },recordedCosts);
  const actual={amount:1.24,currency:'USD',approximate:false};
  await setCosts({actual:[actual],estimated:[],total:actual});
  await page.waitForFunction(()=>document.querySelector('#session-details').textContent.includes('按量费用'));
  assert.match(await stats.innerText(),/本任务\s*\$1\.24/);
  assert.match(await panel.innerText(),/2,213,220/);
  assert.doesNotMatch(await panel.innerText(),/1\.29/);
  assert.match(await panel.innerText(),/累计用量包含历次请求/);
  const metered={...actual,approximate:true};
  await setCosts({actual:[metered],estimated:[],total:metered});
  await page.waitForFunction(()=>document.querySelector('#session-details').textContent.includes('≈$1.24'));
  assert.match(await panel.innerText(),/费用为估算值/);
  assert.match(await stats.innerText(),/≈\$1\.24/);
  const tiny={amount:0.002,currency:'USD',approximate:true};
  await setCosts({actual:[],estimated:[tiny],total:tiny});
  await page.waitForFunction(()=>document.querySelector('.price-label').textContent.includes('本任务价值'));
  assert.match(await stats.innerText(),/<\$0\.01/);
  assert.match(await panel.innerText(),/订阅价值/);
  const other={amount:7,currency:'CNY',approximate:true};
  await setCosts({actual:[actual],estimated:[other],total:null});
  await page.waitForFunction(()=>document.querySelector('.session-price').textContent.includes('$1.24 + ¥7.00'));
  assert.match(await panel.innerText(),/¥7\.00/);
  assert.match(await panel.innerText(),/\$1\.24/);
  await setCosts({actual:[],estimated:[],total:null});
  await page.waitForFunction(()=>document.querySelector('.session-price').hidden);
  assert.equal(await panel.isVisible(),true);
  assert.doesNotMatch(await panel.innerText(),/1\.29/);
  assert.match(await panel.innerText(),/暂时没有已记录的费用/);
  await worker.evaluate(()=>{
    self.quota.windows[0].resetsAt=Date.now()-100;
    self.panel.postMessage({type:'chatStatus',chatId:self.chat,quota:self.quota,usage:self.usage,chatTitle:'周末书店夜读会预算与流程核对'});
  });
  await page.waitForFunction(()=>document.querySelector('#session-details').textContent.includes('等待刷新'));
  assert.doesNotMatch(await stats.innerText(),/77%|100%/);
  await page.keyboard.press('Escape');
  await project.click();
  await page.locator('#menu').waitFor();
  assert.ok((await page.locator('#menu').boundingBox()).y<(await editor.boundingBox()).y);
  await page.keyboard.press('Escape');
  await page.locator('#history').click();
  await page.locator('.history-row').first().waitFor();
  assert.equal(await page.locator('.history-title').first().textContent(),'周末书店夜读会预算与流程核对');
  await page.locator('.history-search').fill('夜读会预算');
  assert.equal(await page.locator('.history-row').count(),1);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await box.waitFor();
  await context.route('https://reading*.example/**',route=>{
    const n=new URL(route.request().url()).hostname.match(/\d+/)[0];
    return route.fulfill({contentType:'text/html; charset=utf-8',body:'<title>书店周报 '+n+'</title>'});
  });
  for(let i=1;i<=6;i++){
    const tab=await context.newPage();
    await tab.goto('https://reading'+i+'.example/test');
  }
  await page.bringToFront();
  await page.setViewportSize({width:320,height:520});
  await box.fill('保留草稿，先选择参考页面');
  await page.locator('#attach').click();
  await page.locator('.menu-item').filter({hasText:'添加标签页'}).click();
  const search=page.locator('.menu-search');
  await search.waitFor();
  await search.fill('reading5');
  await search.press('Enter');
  assert.equal(await page.locator('.menu-item[aria-selected=true]').count(),1);
  await search.press('Escape');
  assert.equal(await page.locator('.menu-item').count(),6);
  await page.locator('.menu-item').nth(1).click();
  await page.locator('.menu-item').nth(2).click();
  assert.equal(await page.locator('.menu-item:disabled').count(),3);
  assert.match(await page.locator('.menu-count').textContent(),/已达上限/);
  await capture('multi-320');
  await search.fill('reading4');
  await search.press('Enter');
  assert.equal(await page.locator('.assistant-live').count(),0);
  await search.fill('reading2');
  await search.press('Enter');
  await search.fill('reading4');
  await search.press('Enter');
  await page.locator('.menu-done').click();
  await page.waitForFunction(()=>document.querySelectorAll('#context .chip.tab').length===3);
  assert.deepEqual(await page.locator('#context .chip.tab .chip-text').allTextContents(),['书店周报 5','书店周报 3','书店周报 4']);
  assert.equal(await box.inputValue(),'保留草稿，先选择参考页面');
  assert.equal(await box.evaluate(node=>node===document.activeElement),true);
  await page.locator('#new-chat').click();
  await page.locator('#messages .empty').waitFor();
  assert.equal(await position(),'above');
  assert.equal(await page.title(),'新对话');
  assert.equal(await ring.isVisible(),false);
  assert.deepEqual(errors,[]);
});
