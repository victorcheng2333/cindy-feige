import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {build} from 'esbuild';

const {chromium}=createRequire(new URL('../../../apps/desktop/package.json',import.meta.url))('playwright-core');

function startWorker(createLearningService,createTranslationTask){
  const client=crypto.randomUUID(),route={agentKind:'antigravity',providerId:'antigravity',model:'gemini-helium',effort:'high',fastMode:false};
  const task={taskId:'summary',status:'active',revision:1,permissionMode:'auto',resolvedConfig:route};
  const requests=[],messages=[],runs=new Map(),leases=[];
  let reads=0;
  const tasks={
    capabilities:async()=>({operations:['create','get','send','setModel','setHidden','getRun','readMessages','cancel'],hiddenTasks:true,messageContext:true}),
    create:async()=>task,get:async()=>task,setModel:async()=>({task}),setHidden:async()=>{},
    getRun:async({runId})=>runs.get(runId),readMessages:async()=>({items:messages}),
    send:async params=>{
      requests.push(params);
      const id=requests.length,acceptedAt=Date.now();
      const run={taskId:task.taskId,runId:'run-'+id,inputMessageId:'ask-'+id,acceptedConfig:route,acceptedAt,completedAt:acceptedAt+2};
      const text=params.context?params.text+'\n\n[Plugin context]\n'+params.context+'\n[/Plugin context]':params.text;
      messages.push({id:run.inputMessageId,role:'user',createdAt:acceptedAt,content:{text}});
      if(id===1){
        run.status='failed';
        messages.push({id:'error',role:'error',createdAt:acceptedAt+2,content:{reason:'acp-request-failed',message:'Request contains an invalid argument.'}});
      }else{
        run.status='completed';run.outputMessageId='output-'+id;
        messages.push({id:run.outputMessageId,role:'assistant',createdAt:acceptedAt+2,content:id===2?'已根据原有资料完成总结。':'这里有一个例子。'});
      }
      runs.set(run.runId,run);return run;
    },
  };
  let stored;
  const adapter=createTranslationTask({kind:'chat',tasks,load:async()=>stored,save:async data=>{stored=structuredClone(data);},
    leaseTab:async(...args)=>{leases.push(args);return {ok:true};},releaseTab:async()=>{}});
  const service=createLearningService({model:adapter,core:CindyLearning,locale:()=>'zh-CN',chatSettings:adapter.settings,resumeChat:adapter.resume,
    models:async()=>({models:[{name:'Gemini Helium',provider:'Agy',route,efforts:['medium','high'],visible:true}],
      favorites:[],recents:[{agent:'antigravity',providerId:route.providerId,modelId:route.model}],preferences:'ok'})});
  const tracked={storage:chrome.storage,tabs:chrome.tabs,scripting:{executeScript:options=>{reads++;return chrome.scripting.executeScript(options);}}};
  const chat=CindyChatService.create({chrome:tracked,config:()=>service.handle(client,{op:'config'}),cancel:async()=>({ok:true}),
    request:async(m,id)=>{
      try{return await service.handle(client,{...m.request,view:'page-chat:'+m.chatId},async()=>true,m.onProgress,{id});}
      catch(err){return {ok:false,error:err.message};}
    }});
  chrome.runtime.onConnect.addListener(port=>chat.connect(port));
  chrome.runtime.onMessage.addListener((m,_sender,reply)=>{
    if(m.request?.op!=='models')return;
    service.handle(client,m.request).then(reply);return true;
  });
  self.state=()=>({requests,leases,reads});
}

for(const typed of [false,true])test('Chrome summarizes a long article and recovers without rereading the tab via '+(typed?'typed continuation':'the recap button'),{timeout:35000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'feige-summary-')),ext=join(dir,'extension'),plugin=join(import.meta.dirname,'../plugin');
  let context;
  t.after(async()=>{try{await context?.close();}finally{rmSync(dir,{recursive:true,force:true});}});
  cpSync(join(plugin,'extension'),ext,{recursive:true});
  const file=join(ext,'manifest.json'),manifest=JSON.parse(readFileSync(file,'utf8'));
  manifest.background.service_worker='summary-test.js';
  manifest.permissions=manifest.permissions.filter(name=>!['nativeMessaging','dns'].includes(name));
  manifest.content_scripts=[];
  writeFileSync(file,JSON.stringify(manifest));
  await build({stdin:{resolveDir:plugin,contents:[
    'import "./extension/network-guard.js";import "./extension/learning-core.js";import "./extension/page-reader.js";import "./extension/chat-service.js";',
    'import {createLearningService} from "./learning-service.js";import {createTranslationTask} from "./translation-task.js";',
    '('+startWorker.toString()+')(createLearningService,createTranslationTask);',
  ].join('\n')},bundle:true,platform:'browser',outfile:join(ext,'summary-test.js')});
  context=await chromium.launchPersistentContext(join(dir,'profile'),{
    channel:'chromium',headless:true,ignoreDefaultArgs:['--disable-extensions'],
    args:['--load-extension='+ext,'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:10000});
  await context.route('https://docs.example/**',request=>request.fulfill({contentType:'text/html; charset=utf-8',
    body:'<!doctype html><title>项目文档</title><article><h1>设计规范合集</h1><p>从仓库选取规范</p><h2>品牌列表</h2><p>'+'网页内容'.repeat(5100)+
      '</p><h2>使用说明</h2><p>将设计文档放入项目目录</p><textarea>隐藏的草稿</textarea></article>'}));
  const source=context.pages()[0];
  await source.goto('https://docs.example/README');
  const url=await worker.evaluate(async()=>{
    const [tab]=await chrome.tabs.query({url:'https://docs.example/*'});
    return chrome.runtime.getURL('sidepanel.html?tab='+tab.id);
  });
  const panel=await context.newPage(),errors=[];
  panel.on('pageerror',e=>errors.push(e.message));
  panel.setDefaultTimeout(6000);
  await panel.setViewportSize({width:330,height:595});
  await panel.emulateMedia({colorScheme:'light',reducedMotion:'reduce'});
  await panel.goto(url);
  const input=panel.locator('#question');
  await panel.getByText('Gemini Helium',{exact:true}).first().waitFor();
  await input.fill('总结这个页面');
  await input.press('Enter');
  const recap=panel.getByRole('button',{name:'用已有结果回答'});
  await recap.waitFor();
  assert.match(await panel.locator('.turn-error').innerText(),/参数无效/);
  assert.equal(await panel.locator('#status').textContent(),'');
  const before=await worker.evaluate(()=>self.state());
  assert.equal(before.requests.length,1);
  assert.equal(before.reads,1);
  assert.deepEqual(before.leases,[]);
  assert.match(before.requests[0].context,/从仓库选取规范/);
  assert.match(before.requests[0].context,/使用说明.*将设计文档放入项目目录/);
  assert.doesNotMatch(before.requests[0].context,/隐藏的草稿/);
  assert.doesNotMatch(before.requests[0].context,/cindy_browser|read more of the page/);
  if(process.env.CINDY_PANEL_CAPTURE)await panel.screenshot({path:join(process.env.CINDY_PANEL_CAPTURE,'summary-retry.png')});
  await source.locator('article').evaluate(element=>{element.textContent='Different page content';});
  await panel.reload();
  await recap.waitFor();
  await panel.emulateMedia({colorScheme:'dark'});
  if(typed){
    await input.fill('继续');
    await input.press('Enter');
  }else{
    await input.fill('先保留这条草稿');
    await recap.click();
  }
  await panel.getByText('已根据原有资料完成总结。',{exact:true}).waitFor();
  const after=await worker.evaluate(()=>self.state());
  assert.equal(after.requests.length,2);
  assert.equal(after.reads,1);
  assert.equal(after.requests[0].taskId,after.requests[1].taskId);
  assert.match(after.requests[1].context,/Do not call any tools/);
  assert.match(after.requests[1].context,/将设计文档放入项目目录/);
  assert.doesNotMatch(JSON.stringify(after.requests[1]),/先保留这条草稿|Different page content|cindy_browser/);
  assert.deepEqual(after.leases,[]);
  assert.equal(await input.evaluate(node=>node.value),typed?'':'先保留这条草稿');
  assert.equal(await panel.locator('.turn-resume').count(),0);
  if(typed){
    await source.locator('article').evaluate(element=>{element.textContent='当前项目的设计规范包含字体、颜色和控件的样式。'.repeat(15);});
    await input.fill('没太懂， 有什么作用， 给我拿一些 case 展开讲讲');
    await input.press('Enter');
    await panel.getByText('这里有一个例子。',{exact:true}).waitFor();
    const explained=await worker.evaluate(()=>self.state());
    assert.equal(explained.requests.length,3);
    assert.deepEqual(explained.leases,[]);
    assert.match(explained.requests[2].context,/已根据原有资料完成总结/);
    assert.match(explained.requests[2].context,/Give concrete examples/);
    assert.doesNotMatch(explained.requests[2].context,/cindy_browser|read more of the page/);
  }
  assert.deepEqual(errors,[]);
});
