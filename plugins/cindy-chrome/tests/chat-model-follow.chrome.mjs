import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

const {chromium}=createRequire(new URL('../../../apps/desktop/package.json',import.meta.url))('playwright-core');

function modelWorker(){
  importScripts('network-guard.js','learning-core.js','vendor/chat-quotes.js','page-reader.js','chat-service.js');
  const local={agentKind:'cc',providerId:'local',model:'local-standard',effort:'medium',fastMode:false};
  const remote={agentKind:'codex',providerId:'remote~deviceB~provider',model:'remote-code',effort:'high',fastMode:false};
  const grok={agentKind:'acp',providerId:'acp-plugin:_ns__local__grok-build-acp:grok-build',model:'grok-4.7',effort:'high',fastMode:false};
  const task='task-on-laptop';
  const log=self.log={models:[],questions:[],warm:[],settings:0,checks:[],app:[]};
  let app={taskModel:remote,permission:'bypassPermissions'};
  let current=remote,locked=self.deferred;
  self.change=which=>{current=which==='offline'?{...remote,providerId:'remote~offline~provider'}:which==='local'?local:remote;};
  self.resume=()=>{locked=false;self.release?.();};
  const service=CindyChatService.create({
    chrome,
    config:async()=>({ok:true,locale:'zh-CN',features:['webpage-chat-v1','webpage-chat-models-v1','webpage-chat-warm-v1','webpage-chat-settings-v1','app-tasks-v1']}),
    request:async m=>{
      const args=JSON.parse(m.request.context||'{}');
      if(m.app){
        if(m.request.text==='app-list')return {ok:true,items:[{id:'app-1',title:'发布计划',updated:Date.now()}],cursor:null};
        if(m.request.text==='app-configure'){log.app.push(args);app={taskModel:args.route||app.taskModel,permission:args.full===undefined?app.permission:args.full?'bypassPermissions':'auto'};return {ok:true,...app};}
        return {ok:true,...app,turns:[{id:'q1',question:'只回复好的',answer:'好的。',at:1000,answeredAt:2000}],cursor:'1000',busy:false,chatTitle:'发布计划'};
      }
      if(m.settings){
        log.settings++;
        if(locked)await new Promise(resolve=>{self.release=resolve;});
        return {ok:true,bound:true,task,project:'',full:false,...(args.includeModel?{taskModel:current}:{})};
      }
      if(m.sync)return {ok:true,turns:[],busy:false,...(args.modelTask===task&&!locked?{taskModel:current,modelTask:task}:{})};
      if(m.warm){log.warm.push(args.route);return {ok:true,warmed:true};}
      log.checks.push(args.matchTaskModel===true);
      if(self.conflict){
        self.conflict=false;
        current=local;
        return {ok:false,error:'TASK_MODEL_CHANGED'};
      }
      log.questions.push({text:m.request.instruction,route:m.request.route});
      current=m.request.route;
      return {ok:true,inCindy:true,task,text:'核对完成。',worked:4000,timeline:[{type:'elapsed',ms:4000}]};
    },
    cancel:async()=>({ok:true}),openTask:async()=>{},
  });
  chrome.runtime.onConnect.addListener(port=>{if(port.name==='cindy-chat')service.connect(port);});
  chrome.runtime.onMessage.addListener((m,_sender,reply)=>{
    if(m.request?.op!=='models')return;
    const q=JSON.parse(m.request.context||'{}');
    if(q.subscriptionEngine){reply({ok:true,providers:[]});return;}
    const selected=q.initialProvider||(q.localOnly?'local':'full');
    log.models.push(selected);
    const models=[{name:'本机标准',provider:'本机',visible:true,route:local,efforts:['medium']}];
    if(selected==='full'||selected===remote.providerId){
      models.push({name:'远程代码',provider:'OpenAI · Laptop',visible:true,route:remote,efforts:['medium','high']});
    }
    if(selected==='full'||selected===grok.providerId)models.push({name:'Grok 4.7',provider:'Grok',harnessName:'Grok',group:'Grok',visible:true,route:grok,efforts:['low','high'],supportsFastMode:false});
    reply({ok:true,models,partial:selected!=='full',recents:[],favorites:[],preferences:'ok'});
  });
  self.boot=async()=>{
    const [tab]=await chrome.tabs.query({active:true});
    await chrome.storage.local.set({
      cindyMenuLocale:'zh-CN',sidepanelModel:{agent:'cc',providerId:'local',modelId:local.model,label:'本机标准',effort:'medium'},
      cindyChats:[{id:'saved-chat',url:tab.url,title:'验收对话',draft:'',inCindy:true,syncTask:task,messages:[
        {role:'user',text:'第一次提问',at:500},{role:'assistant',text:'上次的回答',at:1000},
      ]}],
    });
    await chrome.storage.session.set({cindyChatTabs:[[tab.id,'saved-chat']]});
    return chrome.runtime.getURL('sidepanel.html?tab='+tab.id);
  };
}

async function openPanel(t,deferred=false){
  const dir=mkdtempSync(join(tmpdir(),'cindy-chat-route-')),ext=join(dir,'extension');
  let context;
  t.after(async()=>{try{await context?.close();}finally{rmSync(dir,{force:true,recursive:true});}});
  cpSync(join(import.meta.dirname,'../plugin/extension'),ext,{recursive:true});
  const file=join(ext,'manifest.json'),manifest=JSON.parse(readFileSync(file,'utf8'));
  manifest.background.service_worker='fixture.js';
  manifest.permissions=manifest.permissions.filter(p=>!['nativeMessaging','dns'].includes(p));
  manifest.content_scripts=[];
  writeFileSync(file,JSON.stringify(manifest));
  writeFileSync(join(ext,'fixture.js'),'self.deferred='+deferred+';('+modelWorker.toString()+')()');
  writeFileSync(join(ext,'reader.html'),'<!doctype html><title>Model check</title>');
  context=await chromium.launchPersistentContext(join(dir,'profile'),{
    channel:'chromium',headless:true,ignoreDefaultArgs:['--disable-extensions'],
    args:['--load-extension='+ext,'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:10000});
  await context.pages()[0].goto(await worker.evaluate(()=>chrome.runtime.getURL('reader.html')));
  const url=await worker.evaluate(()=>self.boot());
  const page=await context.newPage(),errors=[];
  page.setDefaultTimeout(4000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewportSize({width:365,height:606});
  await page.goto(url);
  try{await page.getByText('上次的回答',{exact:true}).first().waitFor({timeout:2400});}
  catch(error){
    t.diagnostic(JSON.stringify({errors:errors.map(e=>e.message),body:(await page.locator('body').innerText()).slice(0,155),
      data:await worker.evaluate(async()=>({log:self.log,binding:(await chrome.storage.session.get('cindyChatTabs')).cindyChatTabs}))}));
    throw error;
  }
  return {page,worker,errors,model:page.locator('#model'),input:page.locator('#question')};
}

test('a resumed task uses its own computer and effort, and new chats keep the preferred model',{timeout:20000},async t=>{
  const {page,worker,errors,input}=await openPanel(t);
  await page.waitForFunction(()=>document.querySelector('#model').title.includes('Laptop'));
  assert.deepEqual(await worker.evaluate(()=>self.log.models),['remote~deviceB~provider']);
  assert.equal(await worker.evaluate(async()=>(await chrome.storage.local.get('sidepanelModel')).sidepanelModel.modelId),'local-standard');
  await input.fill('继续处理');await input.press('Enter');
  await page.getByText('核对完成。',{exact:true}).first().waitFor();
  const duration=page.locator('.message.assistant .work-duration');
  assert.equal(await duration.innerText(),'已工作 4s');
  assert.equal(await duration.locator('button,summary').count(),0);
  const log=await worker.evaluate(()=>self.log);
  assert.equal(log.questions.length,1);
  assert.deepEqual(log.checks,[true]);
  assert.deepEqual(log.questions[0].route,{agentKind:'codex',providerId:'remote~deviceB~provider',model:'remote-code',effort:'high',fastMode:false});
  assert.ok(log.warm.every(route=>route?.providerId==='remote~deviceB~provider'));
  t.diagnostic('catalogs '+JSON.stringify(log.models));
  await page.locator('#new-chat').click();
  await page.waitForFunction(()=>document.querySelector('#model').innerText.includes('本机标准'));
  assert.equal(await input.evaluate(node=>node.value),'');
  assert.deepEqual(errors,[]);
});

test('choosing a model for an unsent task survives a cold edit and a different App selection',{timeout:20000},async t=>{
  const {page,worker,errors,model,input}=await openPanel(t);
  await page.waitForFunction(()=>document.querySelector('#model').title.includes('Laptop'));
  await model.click();
  await page.locator('.mp-engine-tab').filter({hasText:'Claude'}).click();
  await page.locator('.mp-row').filter({hasText:'本机标准'}).first().click();
  await input.fill('留在本机处理');
  await page.waitForFunction(async()=>{
    const state=await chrome.storage.local.get(['cindyChats','cindyChatDrafts']);
    const saved=state.cindyChats.find(c=>c.id==='saved-chat');
    const draft=state.cindyChatDrafts?.find(c=>c.id===saved?.id)?.draft||saved?.draft;
    return saved?.pickedRoute?.providerId==='local'&&draft==='留在本机处理';
  });
  await worker.evaluate(()=>self.change('remote'));
  await page.reload();
  await page.waitForFunction(()=>document.querySelector('#model .trigger-engine')&&document.querySelector('#model').title.includes('本机标准'));
  assert.equal(await input.evaluate(node=>node.value),'留在本机处理');
  await input.press('Enter');
  await page.getByText('核对完成。',{exact:true}).first().waitFor();
  const log=await worker.evaluate(()=>self.log);
  assert.deepEqual(log.checks,[false]);
  assert.equal(log.questions.length,1);
  assert.equal(log.questions[0].route.providerId,'local');
  assert.deepEqual(errors,[]);
});

test('a last-moment App change restores the draft without inventing an assistant reply or retrying',{timeout:20000},async t=>{
  const {page,worker,errors,input}=await openPanel(t);
  await page.waitForFunction(()=>document.querySelector('#model').title.includes('Laptop'));
  await worker.evaluate(()=>{self.conflict=true;});
  await input.fill('这条不能投到另一台电脑');await input.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('模型已变化'));
  await page.waitForFunction(()=>document.querySelector('#model').title.includes('本机标准'));
  assert.equal(await input.evaluate(node=>node.value),'这条不能投到另一台电脑');
  assert.equal(await page.locator('.message.assistant').count(),1);
  assert.equal(await page.locator('.turn.user').count(),1);
  assert.deepEqual(await worker.evaluate(()=>[self.log.questions,self.log.checks]),[[],[true]]);
  assert.deepEqual(errors,[]);
});

test('a task route received while Enter is waiting never silently sends on a different computer',{timeout:20000},async t=>{
  const {page,worker,errors,input}=await openPanel(t,true);
  await page.waitForFunction(()=>document.querySelector('#model').title.includes('本机标准'));
  assert.deepEqual(await worker.evaluate(()=>self.log.models),[]);
  await input.fill('核对前保留');await input.press('Enter');
  await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('Esc'));
  await worker.evaluate(()=>self.resume());
  await page.waitForFunction(()=>document.querySelector('#model').title.includes('Laptop'));
  assert.match(await page.locator('#status').innerText(),/检查后再发送/);
  assert.deepEqual(await worker.evaluate(()=>self.log.questions),[]);
  assert.equal(await input.evaluate(node=>node.value),'核对前保留');
  await worker.evaluate(()=>self.change('offline'));
  await page.reload();
  await page.locator('#model-warning').waitFor();
  await input.press('Enter');
  assert.deepEqual(await worker.evaluate(()=>self.log.questions),[]);
  assert.equal(await input.evaluate(node=>node.value),'核对前保留');
  assert.deepEqual(errors,[]);
});

test('a Cindy task opened from history shows the model and permissions it runs on and changes them there',{timeout:20000},async t=>{
  const {page,worker,errors,model}=await openPanel(t);
  await page.locator('#history').click();
  await page.locator('.history-row.from-app .history-open').click();
  await page.getByText('好的。',{exact:true}).waitFor();
  const act=page.locator('#act');
  await page.waitForFunction(()=>document.querySelector('#model').title.includes('远程代码'));
  assert.equal(await page.locator('.task-keeps').isVisible(),false);
  assert.match(await act.getAttribute('aria-label'),/Full/);
  await act.click();
  await page.locator('#menu [role=option]').filter({hasText:'Auto'}).click();
  await page.waitForFunction(()=>document.querySelector('#act').getAttribute('aria-label').includes('Auto'));
  await model.click();
  await page.locator('.mp-engine-tab').filter({hasText:'Claude'}).click();
  await page.locator('.mp-row').filter({hasText:'本机标准'}).first().click();
  await page.waitForFunction(()=>document.querySelector('#model').title.includes('本机标准'));
  const changes=await worker.evaluate(()=>self.log.app);
  assert.equal(changes.length,2);
  assert.equal(changes[0].full,false);
  assert.equal(changes[1].route.providerId,'local');
  assert.deepEqual(await worker.evaluate(()=>self.log.questions),[]);
  assert.deepEqual(errors,[]);
});

test('a Grok plugin model can be picked, asked and followed up from the side panel',{timeout:20000},async t=>{
  const {page,worker,errors,model,input}=await openPanel(t);
  const route={agentKind:'acp',providerId:'acp-plugin:_ns__local__grok-build-acp:grok-build',model:'grok-4.7',effort:'high',fastMode:false};
  await page.waitForFunction(()=>document.querySelector('#model').title.includes('Laptop'));
  await model.click();
  await page.locator('.mp-engine-tab').filter({hasText:'Grok'}).click();
  await page.locator('.mp-row').filter({hasText:'Grok 4.7'}).first().click();
  await page.waitForFunction(()=>document.querySelector('#model').title.includes('Grok 4.7'));
  assert.equal(await page.locator('#model .trigger-engine svg').getAttribute('viewBox'),'0 0 466.73 532.09');
  for(const question of ['用 Grok 回答','继续追问']){
    const before=await worker.evaluate(()=>self.log.questions.length);
    await input.fill(question);await input.press('Enter');
    await page.waitForFunction(text=>[...document.querySelectorAll('.turn.user')].some(node=>node.textContent.includes(text)),question);
    while(await worker.evaluate(()=>self.log.questions.length)===before)await page.waitForTimeout(50);
    await page.waitForFunction(()=>!document.querySelector('.message.assistant.pending'));
  }
  assert.deepEqual(await worker.evaluate(()=>self.log.questions.map(q=>q.route)),[route,route]);
  assert.deepEqual(errors,[]);
});
