import assert from 'node:assert/strict';
import { test } from 'node:test';
import '../plugin/extension/learning-core.js';
import { createTimeline, createTranslationTask } from '../plugin/translation-task.js';

function fixture({ old = 0, immediate = false, missingOnce = false } = {}) {
  const events = [];
  const snapshots = [];
  const messages = Array.from({ length: old }, (_, i) => ({
    id: 'previous-' + i, role: 'assistant', content: 'prior context', createdAt: i + 1,
  }));
  const counts = { reads: 0, rows: 0, sends: 0, writes: 0, models: 0 };
  let time = 50000;
  let run;
  let task;
  let omitted = false;
  const announce = (event) => events.push(event);
  const tasks = {
    capabilities: async () => ({
      operations: ['create','get','send','getRun','readMessages','cancel','setModel','setHidden','prewarm','setNotificationsMuted','interaction'],
      hiddenTasks: true, messageContext: true, pluginDefaultModel: true,
    }),
    create: async () => {
      task = { taskId: 'task-one', title: 'test', revision: 1, permissionMode: 'auto', status: 'active', notificationsMuted: true };
      return task;
    },
    get: async () => task,
    setNotificationsMuted: async () => ({}),
    setHidden: async () => ({}),
    setModel: async () => { counts.models++; return { task }; },
    prewarm: async () => ({ accepted: true }),
    cancel: async () => ({ ...run, status: 'cancelled' }),
    send: async () => {
      const id=++counts.sends;
      run={runId:'run-'+id, taskId:task.taskId, inputMessageId:'question-'+id, acceptedAt:time,
        status:'running', preview:{text:'Live answer '+id}};
      messages.push({role:'user',id:run.inputMessageId,createdAt:time,content:'test '+id});
      messages.push({role:'tool_use',id:'use-'+id,createdAt:time+1,toolUseId:'work-'+id,content:{toolName:'Read',input:{file_path:'page-'+id+'.md'}}});
      announce('send');
      return immediate?complete():run;
    },
    getRun: async () => complete(),
    readMessages: async ({ taskId, limit, after }) => {
      assert.equal(taskId,task.taskId);
      announce('read');
      counts.reads++;
      const start=after?Number(after.split('-')[1]):0;
      if(missingOnce&&!omitted&&run.status==='completed'){
        omitted=true;
        return {items:messages.slice(0,-1)};
      }
      const items=messages.slice(start,start+limit);
      counts.rows+=items.length;
      return {items,nextCursor:start+items.length<messages.length?'cursor-'+(start+items.length):null};
    },
  };
  function complete(){
    if(run.status!=='completed'){
      time+=950;
      messages.push({role:'tool_result',id:'back-'+counts.sends,createdAt:time,toolUseId:'work-'+counts.sends,content:'ok'});
      run={...run,status:'completed',outputMessageId:'answer-'+counts.sends};
      messages.push({role:'assistant',id:run.outputMessageId,content:'Final answer '+counts.sends,createdAt:time+50});
      time+=100;
    }
    return run;
  }
  const options={
    tasks,kind:'chat',now:()=>time,load:async()=>snapshots.at(-1),
    save:async snapshot=>{counts.writes++;snapshots.push(structuredClone(snapshot));},
    sleep:async ms=>{time+=ms;},interval:50,
  };
  const adapter=createTranslationTask(options);
  const args={purpose:'webpage-chat',scope:'speed',source:{url:'https://site.example/'},
    prompt:'Test',question:'Test',route:{agentKind:'cc',providerId:'p',model:'a',effort:'high'}};
  const ask=()=>adapter(args,{progress:async (stage,p)=>{if(p?.text)announce('preview');}});
  return {adapter,args,ask,events,counts,snapshots,tasks,options,messages};
}

test('a completed long run uses one history pass for steps and its exact output',async t=>{
  const b=fixture({old:430,immediate:true});
  const out=await b.ask();
  t.diagnostic('long turn '+JSON.stringify(b.counts));
  assert.equal(out.text,'Final answer 1');
  assert.equal(out.worked,1000);
  assert.deepEqual(out.timeline.map(s=>[s.detail,s.status]),[['page-1.md','done']]);
  assert.equal(b.counts.reads,5);
  assert.equal(b.counts.rows,434);
  assert.equal(b.snapshots.at(-1).entries['webpage-chat:speed'].messageCursor,'cursor-400');
  assert.equal(b.snapshots.at(-1).entries['webpage-chat:speed'].lastRunId,'run-1');
});

test('the status view uses only its own task title and usage, and never confuses cumulative tokens with context',async()=>{
  const b=fixture({immediate:true});
  const capabilities=b.tasks.capabilities,ids=[];
  b.tasks.capabilities=async()=>{const c=await capabilities();c.operations.push('getTeam');return c;};
  const recorded={scope:'session-total',tokens:840000,costUSD:2.75,costBasis:'reference',approximate:true};
  b.tasks.getTeam=async({taskId})=>{ids.push(taskId);return {coordinatorUsage:{...recorded,unneeded:'ignore'},workers:[{token:'ignore'}]};};
  await b.ask();
  const task=await b.tasks.get();
  task.title='\u200b书店\n活动预算';
  await b.adapter.sync(b.args);
  assert.deepEqual(ids,[]);
  const legacy=await b.adapter.sync({...b.args,status:true});
  assert.equal(legacy.chatTitle,'书店 活动预算');
  assert.deepEqual(legacy.usage,recorded);
  assert.deepEqual(ids,['task-one']);
  Object.assign(recorded,{contextTokens:12500,contextWindow:50000});
  const latest=await b.adapter.sync({...b.args,status:true});
  assert.deepEqual(latest.usage,recorded);
  assert.equal(JSON.stringify(latest).includes('ignore'),false);
  task.running=true;
  assert.equal((await b.adapter.sync({...b.args,status:true})).usage,undefined);
  task.running=false;
  task.title='New Maker';
  b.tasks.getTeam=async()=>{throw Error('HOST_NOT_READY');};
  const unavailable=await b.adapter.sync({...b.args,status:true});
  assert.equal(unavailable.usage,undefined);
  assert.equal(unavailable.chatTitle,undefined);
  assert.ok(Array.isArray(unavailable.turns));
});

test('only complete work segments use message times and redacted work reveals no content',()=>{
  const flow=createTimeline('zh-CN');
  flow.add({role:'thinking',content:{isRedacted:true,text:'hidden'},createdAt:2500});
  flow.add({role:'assistant',content:'先核对',createdAt:5000});
  flow.add({role:'tool_use',toolUseId:'check',content:{toolName:'Read',input:{file_path:'test.txt'}},createdAt:6500});
  flow.add({role:'tool_result',toolUseId:'check',content:'sensitive',createdAt:6600});
  flow.add({role:'assistant',content:'已核对',createdAt:14000});
  flow.finish();
  const stages=flow.items(1000,14000);
  assert.deepEqual(stages.map(row=>[row.beforeMs,row.phaseMs]),[[4000,undefined],[undefined,9000]]);
  assert.equal(stages[1].ms,100);
  assert.doesNotMatch(JSON.stringify(stages),/sensitive|hidden|已核对/);
  for(const [from,to] of [[0,14000],[1000,6000],[6000,14000],[1000,Infinity],[1000,3601001]]){
    assert.deepEqual(flow.items(from,to),flow.items());
  }
});

test('a recorded silent work interval keeps only its duration, and plain text alone creates no timer',()=>{
  const flow=createTimeline('zh-CN');
  flow.add({role:'thinking',createdAt:1700,content:{isRedacted:true,text:'unavailable'}});
  flow.add({role:'assistant',createdAt:5000,content:'150 元'});
  flow.finish();
  assert.deepEqual(flow.items(1000,5000),[{type:'elapsed',ms:4000}]);
  assert.deepEqual(flow.items(),[]);
  assert.deepEqual(flow.items(2000,5000),[]);
  assert.deepEqual(flow.items(1000,1500),[]);
  const plain=createTimeline('zh-CN');
  plain.add({role:'assistant',createdAt:5000,content:'直接作答'});
  plain.finish();
  assert.deepEqual(plain.items(1000,5000),[]);
});

test('duration recovery is restricted to the matching answer in the same completed plugin task',async()=>{
  const b=fixture({immediate:true});
  await b.ask();
  const task=await b.tasks.get();
  task.running=false;
  b.messages.splice(1,2,{role:'thinking',id:'work',createdAt:50500,content:{isRedacted:true,text:'not visible'}});
  const marker=await CindyLearning.answerMarker('Final answer 1');
  const args={...b.args,status:true,timing:{task:task.taskId,at:51110,length:'Final answer 1'.length}};
  const reads=b.counts.reads;
  const got=await b.adapter.sync(args);
  assert.equal(b.counts.reads,reads+1);
  assert.deepEqual(got.timed,[{type:'elapsed',ms:1000}]);
  assert.equal(got.timedMarker,marker);
  assert.doesNotMatch(JSON.stringify(got),/Final answer 1|not visible/);
  for(const invalid of [{task:'other'},{at:91000},{length:1234}]){
    assert.equal((await b.adapter.sync({...args,timing:{...args.timing,...invalid}})).timed,undefined);
  }
});

test('only the verified task contributes a usable route, with no unrelated account or session data',async()=>{
  const b=fixture({immediate:true});
  await b.ask();
  const task=await b.tasks.get();
  task.running=false;
  task.resolvedConfig={...b.args.route,agentDeviceId:'laptop',owner:'private',token:'private'};
  const args={...b.args,includeModel:true,modelTask:task.taskId,boundTask:task.taskId};
  const route={...b.args.route,providerId:'remote~laptop~p',fastMode:false};
  assert.deepEqual((await b.adapter.settings(args)).taskModel,route);
  assert.deepEqual((await b.adapter.sync(args)).taskModel,route);
  assert.equal((await b.adapter.settings(b.args)).taskModel,undefined);
  assert.equal((await b.adapter.sync({...args,modelTask:'other'})).taskModel,undefined);
  task.running=true;
  assert.equal((await b.adapter.sync(args)).taskModel,undefined);
  for(const invalid of [{providerId:'remote~computer~spoof'},{modelGroup:'pool'},{agentKind:'acp',providerId:'not-plugin'},
    {agentDeviceId:'../not-allowed'},{agentKind:'unknown'},{effort:'unknown'},{model:'bad\nname'}]){
    task.resolvedConfig={...b.args.route,...invalid};
    assert.equal((await b.adapter.settings(args)).taskModel,undefined);
  }
});

test('a model changed in Cindy is never overwritten by stale prewarming or an inherited dispatch',async()=>{
  const b=fixture({immediate:true});
  await b.ask();
  const task=await b.tasks.get(),before=b.counts.models;
  const args={...b.args,boundTask:task.taskId,matchTaskModel:true};
  task.resolvedConfig={...args.route,fastMode:false};
  const saved=b.counts.writes;
  assert.equal((await b.adapter.prewarm(args)).warmed,true);
  assert.equal(b.counts.writes,saved);
  for(const change of [{agentDeviceId:'different'},{model:'elsewhere'},{effort:'low'},{fastMode:true},{agentKind:'pi'}]){
    task.revision++;
    task.resolvedConfig={...args.route,...change};
    await assert.rejects(b.adapter.prewarm(args),/TASK_MODEL_CHANGED/);
    await assert.rejects(b.adapter(args),/TASK_MODEL_CHANGED/);
  }
  assert.equal(b.counts.models,before);
  assert.equal(b.counts.sends,1);
  task.resolvedConfig={...args.route,fastMode:false};
  const answer=await b.adapter({...args,question:'Next'});
  assert.equal(answer.text,'Final answer 2');
  assert.equal(b.counts.models,before);
  assert.equal(b.counts.sends,2);
});

test('one existing sync page restores matching phase times only for the final owned and settled turn',async()=>{
  const b=fixture({immediate:true});
  const result=await b.ask();
  const task=await b.tasks.get();
  task.running=false;
  b.messages.splice(1,0,{id:'note',role:'assistant',createdAt:50001,content:'Opening the page'});
  const args={...b.args,status:true,timing:{task:task.taskId,worked:result.worked}};
  const before=b.counts.reads;
  const synced=await b.adapter.sync(args);
  assert.equal(b.counts.reads,before+1);
  assert.equal(synced.timed[1].phaseMs,999);
  assert.equal(synced.turns.length,0);
  assert.equal((await b.adapter.sync({...args,timing:{...args.timing,worked:1}})).timed,undefined);
  assert.equal((await b.adapter.sync({...args,timing:{...args.timing,task:'other'}})).timed,undefined);
  task.running=true;
  assert.equal((await b.adapter.sync(args)).timed,undefined);
  task.running=false;
  b.messages[0].id='other';
  assert.equal((await b.adapter.sync(args)).timed,undefined);
});

test('retrying a quota after launch reuses the task and skips account totals and model calls',async()=>{
  const b=fixture({immediate:true}),caps=b.tasks.capabilities;
  let costs=0,accounts=0;
  b.tasks.capabilities=async()=>{const c=await caps();c.operations.push('getTeam');return c;};
  b.tasks.getTeam=async()=>{costs++;return {};};
  const adapter=createTranslationTask({...b.options,accountUsage:async task=>{
    assert.equal(task.taskId,'task-one');accounts++;
    return {status:'available',windows:[{usedPercent:12,windowMinutes:300}]};
  }});
  await adapter(b.args,{progress:async()=>{}});
  const state=await adapter.sync({...b.args,quota:true});
  assert.equal(state.quota.windows[0].remainingPercent,88);
  assert.deepEqual([accounts,costs,b.counts.sends],[1,0,1]);
  assert.equal(state.usage,undefined);
});

test('a live answer reaches the panel before the pending history read returns',async t=>{
  const b=fixture();
  const read=b.tasks.readMessages;
  b.tasks.readMessages=async args=>{
    const result=await read(args);
    b.events.push('read-complete');
    return result;
  };
  const out=await b.ask();
  t.diagnostic(b.events.join(' > '));
  assert.equal(out.text,'Final answer 1');
  assert.ok(b.events.indexOf('preview')>=0&&b.events.indexOf('preview')<b.events.indexOf('read-complete'));
  assert.equal(out.timeline[0].status,'done');
  assert.equal(b.counts.sends,1);
});

test('a follow-up reuses model and binding and only persists the three restart checkpoints',async t=>{
  const b=fixture({immediate:true});
  await b.ask();
  const before={...b.counts};
  const answer=await b.ask();
  const delta=Object.fromEntries(Object.keys(before).map(k=>[k,b.counts[k]-before[k]]));
  t.diagnostic('follow-up '+JSON.stringify(delta));
  assert.equal(answer.text,'Final answer 2');
  assert.equal(delta.sends,1);
  assert.equal(delta.models,0);
  assert.equal(delta.writes,3);
  const entries=b.snapshots.slice(-3).map(s=>s.entries['webpage-chat:speed']);
  assert.ok(entries[0].pending?.key&&!entries[0].pending.runId);
  assert.equal(entries[1].pending?.runId,'run-2');
  assert.equal(entries[2].lastRunId,'run-2');
  assert.equal(entries[2].pending,undefined);
});

test('a missing output in the final steps page is looked up again without resending',async()=>{
  const b=fixture({immediate:true,missingOnce:true});
  const out=await b.ask();
  assert.equal(out.text,'Final answer 1');
  assert.equal(b.counts.reads,2);
  assert.equal(b.counts.sends,1);
});

test('a slow history read does not hold later text or overlap another history call',async t=>{
  const b=fixture();
  const started=Promise.withResolvers();
  const blocked=Promise.withResolvers();
  const seen=Promise.withResolvers();
  const original=b.tasks.readMessages;
  const getRun=b.tasks.getRun;
  let poll=0, live=0, peak=0;
  b.tasks.readMessages=async args=>{
    peak=Math.max(peak,++live);
    try{
      if(poll===0){started.resolve();await blocked.promise;}
      return await original(args);
    }finally{live--;}
  };
  b.tasks.getRun=async args=>{
    if(++poll===1)return {taskId:'task-one',runId:'run-1',acceptedAt:50000,status:'running',preview:{text:'Live answer 1, more'}};
    return getRun(args);
  };
  const answer=b.adapter(b.args,{progress:async (_stage,p)=>{
    if(p?.text==='Live answer 1, more')seen.resolve(true);
  }});
  await started.promise;
  const covered=await Promise.race([seen.promise,new Promise(resolve=>setImmediate(()=>resolve(false)))]);
  blocked.resolve();
  const result=await answer;
  t.diagnostic('second preview before history '+covered+', peak concurrent reads '+peak);
  assert.equal(covered,true);
  assert.equal(result.text,'Final answer 1');
  assert.equal(peak,1);
  assert.equal(b.counts.sends,1);
});

test('a failed state save can be retried and does not cause a duplicate run',async()=>{
  const b=fixture({immediate:true});
  let rejected=false;
  const adapter=createTranslationTask({...b.options,save:async s=>{
    if(!rejected&&s.entries['webpage-chat:speed']?.pending?.runId){
      rejected=true;
      throw Error('SAVE_FAILED');
    }
    return b.options.save(s);
  }});
  await assert.rejects(adapter(b.args),/SAVE_FAILED/);
  const resumed=await adapter(b.args);
  assert.equal(resumed.text,'Final answer 1');
  assert.equal(b.counts.sends,1);
  assert.equal(b.snapshots.at(-1).entries['webpage-chat:speed'].lastRunId,'run-1');
});

test('a result with an unexpected role cannot be rendered as an answer',async()=>{
  const b=fixture({immediate:true});
  const read=b.tasks.readMessages;
  b.tasks.readMessages=async args=>{
    const result=await read(args);
    result.items.at(-1).role='tool_result';
    return result;
  };
  await assert.rejects(b.ask(),/TASK_OUTPUT_MISSING/);
  assert.equal(b.counts.sends,1);
});

function noReply({read=true,denied=true,wrongId=false}={}){
  const b=fixture({immediate:true});
  const send=b.tasks.send,requests=[],leases=[],progress=[];
  let first;
  b.tasks.send=async args=>{
    requests.push(args);
    const run=await send(args);
    if(first)return run;
    b.messages.splice(1);
    const call=(action,content)=>{
      const id='call-'+b.messages.length;
      const input={ServerName:'cindy_browser',ToolName:'call_tool',Arguments:{name:'browser',args:{action,targetId:'t8'}}};
      b.messages.push({id,role:'tool_use',toolUseId:id,content:{toolName:'MCP Tool call_tool',input},createdAt:run.acceptedAt+b.messages.length});
      b.messages.push({id:'result-'+id,role:'tool_result',toolUseId:wrongId&&action==='close'?'unrelated':id,content,createdAt:run.acceptedAt+b.messages.length});
    };
    if(read)for(let i=0;i<7;i++)call('read',{ok:true,action:'read',pages:[{ok:true,text:'private result '+i}]});
    const refusal='<tool_use_error>permission check failed for mcp "cindy_browser/call_tool": user denied permission for mcp(cindy_browser/call_tool)\nprivate details</tool_use_error>';
    call('close',denied?refusal:{ok:false,message:'TAB_CLOSED',text:refusal});
    first={...run,outputMessageId:undefined};
    return first;
  };
  b.tasks.getRun=async()=>first;
  const options={...b.options,leaseTab:async(...args)=>{leases.push(args);return {ok:true};},releaseTab:async()=>{}};
  const adapter=createTranslationTask(options);
  const args={...b.args,requestId:crypto.randomUUID(),tabId:1};
  const ask=()=>adapter(args,{progress:async(stage,item)=>{if(item?.timeline)progress.push(item.timeline);}});
  const recap={...args,source:{url:'',title:''},tabId:undefined,prompt:'Use existing results',question:'Use existing results',requestId:crypto.randomUUID(),recapFor:args.requestId};
  return {...b,args,options,adapter,ask,requests,leases,progress,recap};
}

test('a denied cleanup after seven page reads does not become an answer or rerun on reconnect',async()=>{
  const b=noReply();
  await assert.rejects(b.ask(),/CHAT_CLOSE_DENIED/);
  assert.match(b.requests[0].context,/Do not close tabs for cleanup/);
  const timeline=b.progress.at(-1);
  assert.equal(timeline.filter(i=>i.kind==='page'&&i.status==='done').length,7);
  assert.equal(timeline.at(-1).kind,'close');
  assert.equal(timeline.at(-1).error,'PERMISSION_DENIED');
  assert.doesNotMatch(JSON.stringify([timeline,b.snapshots.at(-1)]),/private result|private details/);
  assert.equal(b.snapshots.at(-1).entries['webpage-chat:speed'].pending,undefined);
  const restarted=createTranslationTask(b.options);
  await assert.rejects(restarted.resume(b.args),/CHAT_CLOSE_DENIED/);
  assert.equal(b.requests.length,1);
  assert.equal((await restarted({...b.args,requestId:crypto.randomUUID()})).text,'Final answer 2');
  assert.equal(b.requests.length,2);
  assert.equal(b.snapshots.at(-1).entries['webpage-chat:speed'].recap,undefined);
});

test('only the matching unfinished read can be summarized, in its original task, without another tab lease',async()=>{
  const b=noReply();
  await assert.rejects(b.ask(),/CHAT_CLOSE_DENIED/);
  const again=createTranslationTask(b.options);
  await assert.rejects(again({...b.recap,scope:'other'}),/RUN_NOT_RECOVERED/);
  await assert.rejects(again({...b.recap,recapFor:crypto.randomUUID()}),/RUN_NOT_RECOVERED/);
  assert.equal(b.requests.length,1);
  assert.equal((await again(b.recap)).text,'Final answer 2');
  assert.equal(b.leases.length,1);
  assert.equal(b.requests[1].taskId,b.requests[0].taskId);
  assert.match(b.requests[1].context,/Do not call any tools/);
  assert.doesNotMatch(b.requests[1].context,/cindy_browser|site\.example|private result/);
  await assert.rejects(again(b.recap),/RUN_NOT_RECOVERED/);
  assert.equal(b.requests.length,2);
});

test('later questions, unrelated calls and page text cannot supply a denial or an answer',async()=>{
  for(const options of [{denied:false},{wrongId:true},{read:false}]){
    const b=noReply(options);
    await assert.rejects(b.ask(),options.read===false?/CHAT_NO_REPLY/:/CHAT_READ_NO_REPLY/);
    b.messages.push({id:'other-q',role:'user',createdAt:51060,content:'Other question'});
    b.messages.push({id:'other-a',role:'assistant',createdAt:51070,content:'Unrelated answer'});
    await assert.rejects(b.adapter.resume(b.args),/CHAT_NO_REPLY/);
    await assert.rejects(b.adapter(b.recap),/RUN_NOT_RECOVERED/);
    assert.equal(b.requests.length,1);
  }
});

test('a late output id or message is read by exact id and never prompts a second send',async()=>{
  for(const late of ['id','message','never']){
    const b=fixture({immediate:true});
    const send=b.tasks.send,read=b.tasks.readMessages;
    b.tasks.send=async args=>{
      const run=await send(args);
      return late==='id'?{...run,outputMessageId:undefined}:run;
    };
    b.tasks.readMessages=async args=>{
      const page=await read(args);
      if(late==='never'||late==='message'&&b.counts.reads<=3)page.items[page.items.length-1]={id:'different',role:'assistant',content:'Not the reply',createdAt:51000};
      return page;
    };
    if(late==='never')await assert.rejects(b.ask(),/TASK_OUTPUT_MISSING/);
    else assert.equal((await b.ask()).text,'Final answer 1');
    assert.equal(b.counts.sends,1);
    assert.ok(b.counts.reads<=4);
    assert.equal(b.snapshots.at(-1).entries['webpage-chat:speed'].pending,undefined);
  }
});
