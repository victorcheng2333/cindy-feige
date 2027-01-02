import assert from 'node:assert/strict';
const P=process.argv[2]||new URL('../plugin',import.meta.url).pathname;
const {createTranslationTask}=await import(P+'/translation-task.js');
function fakeHost({runMs=200}={}){
  const tasksById=new Map(),runs=new Map(),log=[];let seq=0,active=new Map(),maxParallel=0,overlapSameTask=false;
  const t0=Date.now();
  const tasks={
    capabilities:async()=>({operations:['create','get','send','getRun','readMessages','cancel','setModel','archive','setHidden','configureChat'],hiddenTasks:true,pluginDefaultModel:true,remoteRoutes:true}),
    create:async a=>{for(const t of tasksById.values())if(t.requestKey===a.requestKey)return {...t};const t={taskId:'t'+(++seq),requestKey:a.requestKey,revision:1,status:'active',title:a.title,messages:[],permissionMode:a.permissionMode||'ask'};tasksById.set(t.taskId,t);log.push(['create',a.requestKey,a.title,a.hidden===true,a.permissionMode]);return {...t};},
    configureChat:async a=>{
      const t=tasksById.get(a.taskId);
      assert.equal(t.revision,a.expectedRevision);
      log.push(['configureChat',a.taskId,a.imProject,a.permissionMode]);
      t.workingDir=a.imProject==='chat'?undefined:a.imProject;t.workspaceKind=t.workingDir?'project':'dialogue';
      if(a.permissionMode)t.permissionMode=a.permissionMode;
      t.revision++;return {...t};
    },
    setHidden:async a=>{log.push(['setHidden',a.taskId,a.hidden]);},
    get:async a=>{const t=tasksById.get(a.taskId);if(!t)throw Object.assign(Error('x'),{code:'TASK_NOT_FOUND'});return {...t};},
    setModel:async a=>{const t=tasksById.get(a.taskId);log.push(['setModel',a.taskId,a.route]);return {task:{...t}};},
    send:async a=>{const t=tasksById.get(a.taskId);if(active.get(a.taskId))overlapSameTask=true;active.set(a.taskId,true);
      const n=[...active.values()].filter(Boolean).length;maxParallel=Math.max(maxParallel,n);
      const runId='r'+(++seq),msgId='m'+seq;const r={runId,taskId:a.taskId,status:'running',done:Date.now()+runMs,outputMessageId:msgId,text:a.text};runs.set(runId,r);
      t.messages.push({id:msgId,role:'assistant',content:'OUT:'+a.text.slice(-12)});return {runId,taskId:a.taskId,status:'running'};},
    getRun:async a=>{const r=runs.get(a.runId);if(r.status==='running'&&Date.now()>=r.done){r.status='completed';active.set(r.taskId,false);}return {runId:r.runId,taskId:r.taskId,status:r.status,outputMessageId:r.outputMessageId,acceptedConfig:{model:'claude'}};},
    readMessages:async a=>({items:tasksById.get(a.taskId).messages}),
    cancel:async a=>{const r=runs.get(a.runId);r.status='cancelled';active.set(r.taskId,false);return {runId:r.runId,taskId:r.taskId,status:'cancelled'};},
    archive:async a=>{log.push(['archive',a.taskId]);},
  };
  return {tasks,log,stats:()=>({maxParallel,overlapSameTask,elapsed:Date.now()-t0})};
}
const mkStore=init=>{const s={value:init,saves:0};return {s,load:async()=>s.value===undefined?undefined:JSON.parse(JSON.stringify(s.value)),save:async v=>{s.saves++;await new Promise(r=>setTimeout(r,5));s.value=v;}};};
const opts={interval:20,sleep:ms=>new Promise(r=>setTimeout(r,ms))};

{
  await import(P+'/extension/learning-core.js');
  const h=fakeHost({runMs:0}),store=mkStore(),created=[],switched=[],sent=[];
  const project='/work/reports';
  let rejectSwitch=false,wrongModel=false;
  const tasks={...h.tasks,
    capabilities:async()=>({...(await h.tasks.capabilities()),imProjects:true,imProjectOverrides:true}),
    confirmImPermission:async()=>({granted:true,grant:'approved'}),
    create:async a=>{
      created.push(a);
      if(a.imOverride?.route?.agentKind==='antigravity')throw Error('Invalid task request');
      if(a.imOverride?.permissionMode==='bypassPermissions'&&!a.imOverride.permissionGrant)throw Object.assign(Error('Confirm'),{code:'CONFIRMATION_REQUIRED'});
      return h.tasks.create({...a,permissionMode:a.imOverride?.permissionMode});
    },
    setModel:async a=>{
      if(rejectSwitch)throw Object.assign(Error('Unavailable'),{code:'ROUTE_UNAVAILABLE'});
      switched.push(a);
      const task=await h.tasks.get(a);
      return {status:'applied',task:{...task,resolvedConfig:wrongModel?{...a.route,model:'other'}:a.route}};
    },
    send:async a=>{sent.push({id:a.taskId,model:switched.at(-1)?.route});return h.tasks.send(a);},
  };
  const chat=createTranslationTask({tasks,load:store.load,save:store.save,kind:'chat',...opts});
  const route={agentKind:'antigravity',providerId:'antigravity',model:'gemini-4-neon',effort:'high',fastMode:false};
  const ask=(scope,extra={})=>chat({scope,project,route,source:{url:'',title:''},purpose:'webpage-chat',question:'q',prompt:'q',...extra});
  const first=await ask('agy-project');
  assert.equal(created[0].imProject,project);
  assert.deepEqual(created[0].imOverride,{permissionMode:'auto'});
  assert.deepEqual(sent,[{id:first.taskId,model:route}]);
  assert.equal((await ask('agy-project')).taskId,first.taskId);
  assert.equal(created.length,1);
  const separate={...route,providerId:'antigravity-abcdefgh'};
  await ask('agy-full',{route:separate,fullAccess:true});
  assert.deepEqual(created.at(-1).imOverride,{permissionMode:'bypassPermissions',permissionGrant:'approved'});
  assert.deepEqual(sent.at(-1).model,separate);
  rejectSwitch=true;
  await assert.rejects(ask('unavailable'),/ROUTE_UNAVAILABLE/);
  rejectSwitch=false;wrongModel=true;
  await assert.rejects(ask('wrong-model'),/TASK_MODEL_CHANGED/);
  assert.equal(sent.length,3);
  wrongModel=false;
  const other={...route,agentKind:'cc',providerId:'anthropic',model:'sonnet'};
  await ask('other',{route:other});
  assert.deepEqual(created.at(-1).imOverride.route,other);
}

// 1. three lanes of one page run in parallel; same lane runs in order
{
  const h=fakeHost({runMs:300}),st=mkStore();
  const run=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,...opts});
  const src={url:'https://example.com/a',title:'A'};
  const jobs=[0,1,2].map(l=>run({scope:'c',source:src,prompt:'batch'+l,lane:l,expectJson:true}));
  jobs.push(run({scope:'c',source:src,prompt:'batch0b',lane:0,expectJson:true}));
  const res=await Promise.all(jobs);
  const st2=h.stats();
  assert.equal(res.length,4);assert.ok(res.every(r=>r.ok));
  assert.equal(st2.maxParallel,3,'three lanes in parallel');
  assert.equal(st2.overlapSameTask,false,'same task never overlaps');
  assert.ok(st2.elapsed<1200,'parallel elapsed '+st2.elapsed);
  assert.equal(Object.keys(st.s.value.entries).length,3);
  assert.ok(Object.values(st.s.value.entries).every(e=>!e.pending),'no pending left');
  console.log('1 ok lanes parallel, elapsed',st2.elapsed,'ms, saves',st.s.saves);
}
// 2. migration from the 0.4.99 state shape keeps bindings
{
  const h=fakeHost({runMs:50});
  const old={requestKey:'browser-translation-v1',title:'Browser translation',videos:{'youtube:abc':{taskId:'tOld',requestKey:'browser-translation-v2:x:1',title:'Subtitles · x',sends:3}},recent:['youtube:abc'],current:{c:'youtube:abc'},serial:1};
  await h.tasks.create({requestKey:'browser-translation-v2:x:1',title:'Subtitles · x'});
  const created=[...h.log][0];
  old.videos['youtube:abc'].taskId='t1';
  const st=mkStore(old);
  const run=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,...opts});
  const r=await run({scope:'c',source:{videoId:'youtube:abc',url:'https://www.youtube.com/watch?v=abc'},prompt:'p'});
  assert.equal(r.taskId,'t1','reuses migrated task');
  assert.equal(st.s.value.v,3);assert.equal(st.s.value.entries['youtube:abc'].sends,4);
  console.log('2 ok migration reuses task');
}
// 3. switching video retires the previous video's tasks (all lanes) for that tab
{
  const h=fakeHost({runMs:30}),st=mkStore();
  const run=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,...opts});
  await Promise.all([0,1].map(l=>run({scope:'tab1',source:{url:'https://a.com/1'},prompt:'x'+l,lane:l})));
  await run({scope:'tab1',source:{url:'https://a.com/2'},prompt:'y',lane:0});
  const archived=h.log.filter(x=>x[0]==='archive').length;
  assert.equal(archived,2,'both lanes of old page archived');
  assert.deepEqual(Object.keys(st.s.value.entries),['https://a.com/2#lane0']);
  console.log('3 ok retire old page lanes');
}
// 4. cancellation releases the lock and the next request proceeds
{
  const h=fakeHost({runMs:400}),st=mkStore();
  const run=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,...opts});
  let alive=true;const p1=run({scope:'c',source:{url:'https://b.com'},prompt:'long'},{active:async()=>{if(!alive)throw Error('REQUEST_CANCELLED');}});
  setTimeout(()=>{alive=false;},100);
  await assert.rejects(p1,/REQUEST_CANCELLED/);
  const r=await run({scope:'c',source:{url:'https://b.com'},prompt:'next'});
  assert.ok(r.ok);console.log('4 ok cancel then continue');
}
// 5. chat and translation of the same page run independently with a remote route
{
  const h=fakeHost({runMs:300}),a=mkStore(),b=mkStore();
  const tr=createTranslationTask({tasks:h.tasks,load:a.load,save:a.save,defaultRoute:async()=>({agentKind:'cc',providerId:'anthropic',model:'claude',effort:'',fastMode:false,agentDeviceId:'dev-x'}),...opts});
  const chat=createTranslationTask({tasks:h.tasks,load:b.load,save:b.save,kind:'chat',...opts});
  const t0=Date.now();
  await Promise.all([tr({scope:'c',source:{url:'https://c.com'},prompt:'t'}),chat({scope:'c',source:{url:'https://c.com'},purpose:'webpage-chat',question:'q',prompt:'q',route:{agentKind:'cc',providerId:'anthropic',model:'claude',effort:'',fastMode:false,agentDeviceId:'dev-y'}})]);
  const routes=h.log.filter(x=>x[0]==='setModel').map(x=>x[2].agentDeviceId);
  assert.deepEqual(routes.sort(),['dev-x','dev-y']);assert.ok(Date.now()-t0<700);
  console.log('5 ok chat+translation parallel, remote routes',routes.join(','));
}

// 6. side panel chats are background tasks (no task list entry or app notification)
{
  const h=fakeHost({runMs:30}),st=mkStore();
  const chat=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,kind:'chat',...opts});
  await chat({scope:'c',source:{url:'https://d.com'},purpose:'webpage-chat',question:'q',prompt:'q'});
  const created=h.log.find(x=>x[0]==='create');
  assert.equal(created[3],true,'chat task created hidden');
  const legacy=mkStore({v:3,entries:{'webpage-chat:c2':{taskId:'tX',requestKey:'k',title:'t',sends:1,base:'webpage-chat:c2',visible:true}},creating:{},recent:[],current:{},serial:1});
  await h.tasks.create({requestKey:'k',title:'t'});
  const entry=legacy.s.value.entries['webpage-chat:c2'];entry.taskId=[...h.log].reverse().find(x=>x[0]==='create')&&'t'+3;
  const chat2=createTranslationTask({tasks:h.tasks,load:legacy.load,save:legacy.save,kind:'chat',...opts});
  await chat2({scope:'c2',source:{url:'https://e.com/'},purpose:'webpage-chat',question:'q',prompt:'q'});
  assert.ok(h.log.some(x=>x[0]==='setHidden'&&x[2]===true),'old visible chat task moved to background');
  console.log('6 ok chat tasks hidden, old visible chat hidden on reuse');
}

// 7. one task per chat: follow-ups on the same page and model send only the question; a new page or model sends it all
{
  const h=fakeHost({runMs:20}),st=mkStore();
  const sent=[];const send=h.tasks.send;h.tasks.send=async a=>{sent.push(a.context||a.text);return send(a);};
  const chat=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,kind:'chat',...opts});
  const ask=(page,route)=>chat({scope:'p1',source:{url:'https://f.com'},purpose:'webpage-chat',question:'q',prompt:'FULL '+page,followUp:'FOLLOW',page,...(route?{route}:{})});
  await ask('https://f.com\ntext A');await ask('https://f.com\ntext A');await ask('https://f.com\ntext B');
  const codex={agentKind:'codex',providerId:'openai',model:'gpt',effort:'',fastMode:false};
  await ask('https://f.com\ntext B',codex);
  await ask('',codex);
  assert.deepEqual(sent.map(t=>t.includes('FOLLOW')?'follow':'full'),['full','follow','full','full','follow']);
  assert.equal(new Set(Object.keys(st.s.value.entries)).size,1,'one task for the whole chat');
  assert.ok(!sent[0].includes('Ignore earlier task messages'),'earlier turns are context now');
  console.log('7 ok follow-ups reuse the task conversation');
}
// 8. a chat without a page has its own task, and "continue in Cindy" shows that task
{
  const h=fakeHost({runMs:20}),st=mkStore();
  const chat=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,kind:'chat',...opts});
  const r=await chat({scope:'p2',source:{url:'',title:''},purpose:'webpage-chat',question:'hi',prompt:'FULL',followUp:'FOLLOW',page:''});
  assert.ok(r.ok);
  const shown=await chat.reveal({purpose:'webpage-chat',scope:'p2'});
  assert.equal(shown.taskId,r.taskId);
  assert.ok(h.log.some(x=>x[0]==='setHidden'&&x[1]===r.taskId&&x[2]===false),'task shown in the app');
  await assert.rejects(chat.reveal({purpose:'webpage-chat',scope:'nope'}),/NO_TASK/);
  console.log('8 ok pageless chat and reveal');
}

// 9. the same explicit model is not written to the task again before each question
{
  const h=fakeHost({runMs:20}),st=mkStore();
  const chat=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,kind:'chat',...opts});
  const route={agentKind:'cc',providerId:'anthropic',model:'claude',effort:'',fastMode:false};
  const ask=r=>chat({scope:'p3',source:{url:'https://g.com'},purpose:'webpage-chat',question:'q',prompt:'FULL',followUp:'F',page:'x',route:r});
  await ask(route);await ask(route);await ask({...route,model:'other'});
  const sets=h.log.filter(x=>x[0]==='setModel').map(x=>x[2].model);
  assert.deepEqual(sets,['claude','other'],'set once per change');
  const plain=createTranslationTask({tasks:h.tasks,load:mkStore().load,save:async()=>{},kind:'chat',...opts});
  const before=h.log.filter(x=>x[0]==='setModel').length;
  await plain({scope:'p4',source:{url:'https://g.com'},purpose:'webpage-chat',question:'q',prompt:'P'});
  await plain({scope:'p4',source:{url:'https://g.com'},purpose:'webpage-chat',question:'q',prompt:'P'});
  assert.equal(h.log.filter(x=>x[0]==='setModel').length-before,2,'plugin default re-applied each time');
  console.log('9 ok explicit model written once');
}
// 10. the side panel may pick Cindy's built-in Agy engine, never with Fast
{
  await import(P+'/extension/learning-core.js');
  const L=globalThis.CindyLearning;
  const req=route=>L.validate({op:'conversation',scenario:'webpage-chat',instruction:'q',text:'t',route});
  const agy={agentKind:'antigravity',providerId:'antigravity',model:'gemini-3-pro',effort:'',fastMode:false};
  const pi={agentKind:'pi',providerId:'pi-x',model:'pi-1',effort:'',fastMode:false};
  const grok={agentKind:'acp',providerId:'acp-plugin:_ns__local__grok-build-acp:grok-build',model:'grok-4.7',effort:'high',fastMode:false};
  assert.deepEqual(req(pi).route,pi);
  assert.deepEqual(req(agy).route,agy);
  assert.deepEqual(req(grok).route,grok);
  assert.throws(()=>req({...agy,fastMode:true}),/INVALID_INPUT/);
  assert.throws(()=>req({...grok,fastMode:true}),/INVALID_INPUT/);
  assert.throws(()=>req({...agy,agentKind:'acp'}),/INVALID_INPUT/);
  console.log('10 ok built-in Agy route accepted');
}
// 11. a failure without a code keeps its original message for the side panel
{
  const h=fakeHost({runMs:20}),st=mkStore();
  h.tasks.send=async()=>{throw Error('Antigravity requires its own model source');};
  const chat=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,kind:'chat',...opts});
  const err=await chat({scope:'p5',source:{url:'https://h.com'},purpose:'webpage-chat',question:'q',prompt:'P'}).catch(e=>e);
  assert.equal(err.message,'TASK_TRANSLATION_ERROR');
  assert.equal(err.detail,'Antigravity requires its own model source');
  console.log('11 ok uncoded failure keeps its detail');
}
// 12. the packaged extension and plugin manifests are valid and carry versions
{
  const {readFileSync}=await import('node:fs');
  const manifest=JSON.parse(readFileSync(P+'/extension/manifest.json','utf8'));
  const ghost=JSON.parse(readFileSync(P+'/ghost.json','utf8'));
  assert.match(manifest.version,/^\d+\.\d+\.\d+$/);assert.match(ghost.version,/^\d+\.\d+\.\d+$/);
  assert.equal(manifest.background?.service_worker,'background.js');
  console.log('12 ok manifests parse',ghost.version,manifest.version);
}
// 13. a version conflict that lost its code on the way in is still retried
{
  const h=fakeHost({runMs:20}),st=mkStore();
  const send=h.tasks.send;let failed=0;
  h.tasks.send=async a=>{if(!failed++)throw Error('Task configuration changed');return send(a);};
  const chat=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,kind:'chat',...opts});
  const r=await chat({scope:'r13',source:{url:'https://i.com'},purpose:'webpage-chat',question:'q',prompt:'P'});
  assert.ok(r.ok&&failed===2,'retried after a code-less conflict');
  const other=createTranslationTask({tasks:{...h.tasks,send:async()=>{throw Error('Something else');}},load:mkStore().load,save:async()=>{},kind:'chat',...opts});
  const err=await other({scope:'r14',source:{url:'https://i.com'},purpose:'webpage-chat',question:'q',prompt:'P'}).catch(e=>e);
  assert.equal(err.message,'TASK_TRANSLATION_ERROR');assert.equal(err.detail,'Something else');
  console.log('13 ok code-less conflict retried, other errors keep their detail');
}
// 14. the host's tasks object may be frozen, as Electron's context bridge hands it over
{
  const h=fakeHost({runMs:20}),st=mkStore();
  const chat=createTranslationTask({tasks:Object.freeze({...h.tasks}),load:st.load,save:st.save,kind:'chat',...opts});
  assert.ok((await chat({scope:'r15',source:{url:'https://j.com'},purpose:'webpage-chat',question:'q',prompt:'P'})).ok);
  console.log('14 ok frozen host tasks object');
}
{
  const h=fakeHost({runMs:20}),st=mkStore();
  const send=h.tasks.send;let refused=0;
  h.tasks.send=async a=>{if(a.taskId===firstTask&&!refused++)throw Error('Task permission exceeds plugin dispatch policy');return send(a);};
  let firstTask=null;
  const chat=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,kind:'chat',...opts});
  const ask=()=>chat({scope:'r16',source:{url:'https://k.com'},purpose:'webpage-chat',question:'q',prompt:'P',followUp:'F',page:'x'});
  firstTask=(await ask()).taskId;refused=0;
  await assert.rejects(ask(),/TASK_PERMISSION_EXCEEDED/);
  assert.equal((await ask()).taskId,firstTask);
  assert.equal(h.log.filter(x=>x[0]==='create').length,1);
  console.log('15 ok permission refusal never replaces a chat task');
}

// 16. a side panel chat reports the agent's tool calls as they happen and when it waits for the user
{
  const {toolStep}=await import(P+'/translation-task.js');
  assert.deepEqual(toolStep('mcp__cindy_exec__Bash',{command:'date',description:'Show current date'}),{kind:'run',detail:'Show current date'});
  assert.deepEqual(toolStep('WebSearch',{query:'  IANA\n operator '}),{kind:'search',detail:'IANA operator'});
  assert.deepEqual(toolStep('Write',{file_path:'/Users/x/dialogues/note.txt',content:'secret body'}),{kind:'edit',detail:'note.txt'});
  assert.deepEqual(toolStep('mcp__cindy_browser__call_tool',{name:'navigate',args:{url:'https://a.example'}}),{kind:'browse',detail:'navigate · a.example'});
  // Only short labels leave the task: no command lines, typed text, query strings or prompts.
  assert.deepEqual(toolStep('Bash',{command:'curl -H "Authorization: Bearer abc" https://api.example'}),{kind:'run',detail:'curl'});
  assert.deepEqual(toolStep('exec_command',{command:['bash','-lc','TOKEN=abc sudo git push']}),{kind:'run',detail:'git'});
  assert.deepEqual(toolStep('WebFetch',{url:'https://a.example/doc?token=abc#top'}),{kind:'fetch',detail:'a.example/doc'});
  assert.deepEqual(toolStep('mcp__cindy_browser__call_tool',{name:'type',args:{text:'hunter2',url:'https://bank.example/login?u=me'}}),{kind:'browse',detail:'type · bank.example/login'});
  assert.deepEqual(toolStep('Agent',{prompt:'the whole delegated prompt'}),{kind:'agent',detail:''});
  assert.equal(toolStep('ToolSearch',{query:'select:WebSearch'}),null);
  assert.equal(toolStep('mcp__cindy_browser__list_tools',{}),null);
  assert.deepEqual(toolStep('mcp__xd__lookup_ticket',{}),{kind:'tool',detail:'lookup ticket'});
  const h=fakeHost({runMs:400}),st=mkStore(),base=h.tasks;let run=null;
  const tasks={...base,
    send:async a=>{const r=await base.send(a);run={id:r.runId,at:Date.now()};const t=(await base.get({taskId:a.taskId}));
      const msgs=[{id:'old',role:'tool_use',createdAt:run.at-1000,content:JSON.stringify({toolName:'WebSearch',input:{query:'earlier turn'}})}];
      setTimeout(()=>msgs.push({id:'s1',role:'tool_use',createdAt:Date.now(),content:JSON.stringify({toolName:'WebSearch',input:{query:'IANA'}})},{id:'s1r',role:'tool_result',createdAt:Date.now(),content:'results'}),40);
      setTimeout(()=>msgs.push({id:'s2',role:'tool_use',createdAt:Date.now(),content:JSON.stringify({toolName:'ToolSearch',input:{}})},{id:'s3',role:'tool_use',createdAt:Date.now(),content:JSON.stringify({toolName:'Write',input:{file_path:'/a/note.txt'}})}),120);
      setTimeout(()=>msgs.push({id:'s4',role:'tool_use',toolUseId:'give',createdAt:Date.now(),content:JSON.stringify({toolUseId:'give',toolName:'mcp__cindy__deliver_files',input:{}})},
        {id:'s4r',role:'tool_result',toolUseId:'give',createdAt:Date.now(),content:JSON.stringify({ok:true,xdt_delivered_files:[{url:'xdt-file://open?path=%2Fa%2Fnote.txt',size:12,title:'Notes'}]})}),160);
      run.msgs=msgs;run.taskId=a.taskId;return r;},
    getRun:async a=>{const r=await base.getRun(a);const age=Date.now()-run.at;return {...r,acceptedAt:run.at,...(r.status==='running'&&age>150&&age<300?{waitingForUser:true}:{})};},
    readMessages:async a=>{const own=(await base.readMessages(a)).items;return {items:[...(run?.msgs||[]),...own],nextCursor:null};},
  };
  const chat=createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts,interval:10,stepEvery:30});
  const reports=[];
  const r=await chat({scope:'w',source:{url:'https://w.com'},purpose:'webpage-chat',question:'q',prompt:'q'},{progress:async(stage,detail)=>{reports.push({stage,...detail});}});
  assert.ok(r.ok);
  assert.deepEqual(r.steps.slice(0,2),[{kind:'search',detail:'IANA'},{kind:'edit',detail:'note.txt'}],'earlier turns and bookkeeping tools are left out');
  assert.deepEqual(r.files,[{name:'note.txt',title:'Notes',size:12,delivered:true,url:'xdt-file://open?path=%2Fa%2Fnote.txt'}],'a file handed over goes with the answer');
  assert.ok(reports.some(p=>p.steps?.length===1)&&reports.some(p=>p.steps?.length===2),'steps reported while running');
  assert.ok(reports.some(p=>p.waiting===true),'waiting for the user is reported');
  assert.ok(reports.at(-1).waiting!==true,'waiting clears once the user answered');
  const tr=createTranslationTask({tasks,load:mkStore().load,save:mkStore().save,...opts});
  const plain=await tr({scope:'v',source:{url:'https://v.com'},prompt:'t'});
  assert.equal(plain.steps,undefined,'translations never read steps');
  console.log('16 ok chat work steps and waiting');
}

// 17. a page screenshot goes with its chat question as a task attachment and is never saved
{
  const h=fakeHost({runMs:60}),st=mkStore(),sent=[];
  const tasks={...h.tasks,capabilities:async()=>({...(await h.tasks.capabilities()),messageAttachments:{kinds:['image']}}),send:async a=>{sent.push(a);return h.tasks.send(a);}};
  const chat=createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts});
  const image='/9j/'+'A'.repeat(400);
  const r=await chat({scope:'shot',source:{url:'https://s.com'},purpose:'webpage-chat',question:'what is in the chart?',prompt:'q',image});
  assert.ok(r.ok);
  assert.deepEqual(sent.at(-1).attachments,[{base64:image,name:'page-screenshot.jpg'}]);
  assert.ok(!JSON.stringify(st.s.value).includes(image.slice(0,40)),'the picture is not written to saved state');
  await chat({scope:'shot',source:{url:'https://s.com'},purpose:'webpage-chat',question:'and now?',prompt:'q',followUp:'q2'});
  assert.equal(sent.at(-1).attachments,undefined,'a later question without a screenshot sends none');
  await chat({scope:'shot',source:{url:'https://s.com'},purpose:'webpage-chat',question:'and this picture?',prompt:'q',followUp:'q2',image,imageName:'image.jpg'});
  assert.deepEqual(sent.at(-1).attachments,[{base64:image,name:'image.jpg'}],'a picture the user added keeps its own name');
  const three=[{image,name:'image-1.jpg'},{image:'/9j/'+'B'.repeat(400),name:'image-2.jpg'},{image:'/9j/'+'C'.repeat(400),name:'page-screenshot-3.jpg'}];
  await chat({scope:'shot',source:{url:'https://s.com'},purpose:'webpage-chat',question:'compare these',prompt:'q',followUp:'q2',images:three});
  assert.deepEqual(sent.at(-1).attachments,three.map(p=>({base64:p.image,name:p.name})),'several pictures go together, in order, with their names');
  await chat({scope:'shot',source:{url:'https://s.com'},purpose:'webpage-chat',question:'odd name',prompt:'q',followUp:'q2',images:[{image,name:'../x.exe'}]});
  assert.deepEqual(sent.at(-1).attachments,[{base64:image,name:'page-screenshot.jpg'}],'only known picture names are passed on');
  const capped={...tasks,capabilities:async()=>({...(await h.tasks.capabilities()),messageAttachments:{kinds:['image'],maxCount:2}})};
  const few=createTranslationTask({tasks:capped,load:mkStore().load,save:mkStore().save,kind:'chat',...opts});
  await few({scope:'few',source:{url:'https://s.com'},purpose:'webpage-chat',question:'q',prompt:'q',images:three});
  assert.equal(sent.at(-1).attachments.length,2,'no more pictures than Cindy takes in one message');
  const old=createTranslationTask({tasks:h.tasks,load:mkStore().load,save:mkStore().save,kind:'chat',...opts});
  const plain=await old({scope:'shot2',source:{url:'https://s.com'},purpose:'webpage-chat',question:'q',prompt:'q',image});
  assert.ok(plain.ok,'a Cindy without attachments still answers');
  console.log('17 ok screenshot attachment');
}

// 18. a screenshot lost to a plugin restart is not resent under the same request key
{
  const {withHostCodes}=await import(P+'/translation-task.js');
  const wrapped=withHostCodes({send:async()=>{throw Error('Request key was used with different input');}});
  await assert.rejects(wrapped.send({}),e=>e.code==='IDEMPOTENCY_CONFLICT');
  const h=fakeHost({runMs:40}),st=mkStore(),sent=[];
  const tasks={...h.tasks,capabilities:async()=>({...(await h.tasks.capabilities()),messageAttachments:{kinds:['image']}}),send:async a=>{sent.push(a);return h.tasks.send(a);}};
  const first=createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts});
  await first({scope:'lost',source:{url:'https://l.com'},purpose:'webpage-chat',question:'q0',prompt:'q0'});
  const entry=Object.values(st.s.value.entries).find(e=>e.taskId);
  entry.pending={key:'cut-off',image:true,text:'q1',revision:1,identity:'other',scope:'lost',url:'https://l.com'};
  const restarted=createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts});
  const before=sent.length;
  await assert.rejects(restarted({scope:'lost',source:{url:'https://l.com'},purpose:'webpage-chat',question:'q2',prompt:'q2'}),e=>e.message==='SCREENSHOT_LOST');
  assert.ok(!sent.slice(before).some(a=>a.requestKey==='cut-off'),'the cut-off question is not resent without its picture');
  const next=await restarted({scope:'lost',source:{url:'https://l.com'},purpose:'webpage-chat',question:'q3',prompt:'q3'});
  assert.ok(next.ok,'the chat keeps working afterwards');
  console.log('18 ok lost screenshot');
}

// 19. while a chat's run waits for the user, the panel gets what it waits for and can answer it
{
  const {interactionOf}=await import(P+'/translation-task.js');
  const ref='c'.repeat(32);
  assert.equal(interactionOf({ref:'x',kind:'permission'}),null);
  assert.deepEqual(interactionOf({ref,kind:'plan',plan:'p'.repeat(5000),truncated:false,allowHere:true}).truncated,true);
  const h=fakeHost({runMs:500}),st=mkStore(),answered=[];let run=null;
  const detail={ref,kind:'permission',action:'command',tool:'Bash',subject:null,preview:'date',allowHere:true};
  const tasks={...h.tasks,
    capabilities:async()=>({...(await h.tasks.capabilities()),operations:[...(await h.tasks.capabilities()).operations,'interaction','answer']}),
    send:async a=>{const r=await h.tasks.send(a);run={id:r.runId,at:Date.now()};return r;},
    getRun:async a=>{const r=await h.tasks.getRun(a);const age=Date.now()-run.at;return {...r,acceptedAt:run.at,...(r.status==='running'&&age>60&&age<300?{waitingForUser:true}:{})};},
    interaction:async a=>({interaction:a.runId===run.id?detail:null}),
    answer:async a=>{answered.push(a);return {answered:true};},
  };
  const chat=createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts,interval:10,stepEvery:20});
  const reports=[];let answeredResult=null;
  const asking=chat({scope:'ask',source:{url:'https://a.com'},purpose:'webpage-chat',question:'q',prompt:'q'},{progress:async(stage,d)=>{reports.push({stage,...d});
    if(d?.interaction&&!answeredResult)answeredResult=await chat.answer({purpose:'webpage-chat',scope:'ask',ref:d.interaction.ref,answer:{kind:'permission',decision:'deny'}});}});
  assert.ok((await asking).ok);
  assert.ok(reports.some(p=>p.waiting&&p.interaction?.preview==='date'),'the waiting request is reported');
  assert.deepEqual(answeredResult,{answered:true});
  assert.deepEqual(answered,[{runId:run.id,ref,answer:{kind:'permission',decision:'deny'}}]);
  await assert.rejects(chat.answer({purpose:'webpage-chat',scope:'ask',ref,answer:{kind:'permission',decision:'deny'}}),e=>e.message==='TARGET_UNAVAILABLE','no run is waiting any more');
  const old=createTranslationTask({tasks:h.tasks,load:mkStore().load,save:mkStore().save,kind:'chat',...opts});
  await assert.rejects(old.answer({purpose:'webpage-chat',scope:'ask',ref,answer:{kind:'permission',decision:'deny'}}),e=>e.message==='UPDATE_CINDY');
  console.log('19 ok answer what the run waits for');
}

// 20. a picture the user added is announced to the model as theirs, not as a page screenshot
{
  await import(P+'/extension/learning-core.js');
  const {createLearningService}=await import(P+'/learning-service.js');
  const calls=[];
  const service=createLearningService({model:async args=>{calls.push(args);return {ok:true,text:'fine',model:'m'};},core:globalThis.CindyLearning,library:async()=>({ok:true})});
  const config=await service.handle('00000000-0000-4000-8000-000000000001',{op:'config'});
  assert.ok(config.features.includes('webpage-chat-upload-v1'));
  const image='/9j/'+'A'.repeat(400),ask=context=>service.handle('00000000-0000-4000-8000-000000000001',{op:'conversation',scenario:'webpage-chat',instruction:'what is this?',text:'page words',source:{url:'https://p.com',title:'P'},context,image});
  assert.ok((await ask(JSON.stringify({v:2,image:'upload'}))).ok);
  assert.match(calls.at(-1).prompt,/user attached an image/);
  assert.doesNotMatch(calls.at(-1).prompt,/screenshot of the visible part/);
  assert.deepEqual(calls.at(-1).images,[{image,name:'image.jpg'}]);
  await ask(JSON.stringify({v:2}));
  assert.match(calls.at(-1).prompt,/screenshot of the visible part/);
  assert.deepEqual(calls.at(-1).images,[{image,name:'page-screenshot.jpg'}]);
  assert.ok(config.features.includes('webpage-chat-images-v1'));
  const second='/9j/'+'B'.repeat(400),many=await service.handle('00000000-0000-4000-8000-000000000001',{op:'conversation',scenario:'webpage-chat',instruction:'compare',text:'page words',source:{url:'https://p.com',title:'P'},context:JSON.stringify({v:2,images:['upload','shot']}),images:[image,second]});
  assert.ok(many.ok);
  assert.deepEqual(calls.at(-1).images,[{image,name:'image-1.jpg'},{image:second,name:'page-screenshot-2.jpg'}]);
  assert.match(calls.at(-1).prompt,/2 images are attached, in this order: 1\) a picture the user added; 2\) a screenshot of the visible part of the page/);
  const core=globalThis.CindyLearning,base={op:'conversation',scenario:'webpage-chat',instruction:'q',text:'t'};
  assert.throws(()=>core.validate({...base,images:[image]}),/INVALID_INPUT/,'one picture goes as image');
  assert.throws(()=>core.validate({...base,images:[image,image,image,image]}),/INVALID_INPUT/,'at most three');
  assert.throws(()=>core.validate({...base,image,images:[image,image]}),/INVALID_INPUT/,'not both');
  assert.throws(()=>core.validate({...base,images:[image,'not base64!']}),/INVALID_INPUT/);
  assert.throws(()=>core.validate({op:'translate',text:'t',images:[image,image]}),/INVALID_INPUT/,'only side panel questions');
  assert.equal(core.validate({...base,images:[image,second]}).images.length,2);
  await assert.rejects(service.handle('00000000-0000-4000-8000-000000000001',{op:'conversation',scenario:'webpage-chat',instruction:'compare',text:'page words',source:{url:'https://p.com',title:'P'},context:JSON.stringify({v:2,images:['upload','shot']})}),e=>e.message==='UPDATE_CINDY','pictures lost on the way are an error, not a silent text-only answer');
  console.log('20 ok an added picture is the user\'s own');
}

// 21. saved state stays within Cindy's 64 KB plugin storage: stale questions' page text gives way first
{
  const h=fakeHost({runMs:40}),st=mkStore();
  const tasks={...h.tasks,send:async()=>{throw Object.assign(Error('offline'),{code:'NETWORK'});}};
  const chat=createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts});
  const page='x'.repeat(15000);
  for(let i=0;i<3;i++)await chat({scope:'big'+i,source:{url:'https://b.com/'+i},purpose:'webpage-chat',question:'q'+i,prompt:page}).catch(()=>{});
  const saved=JSON.stringify(st.s.value);
  assert.ok(new TextEncoder().encode(saved).length<=28000,'saved state fits its share: '+saved.length);
  const kept=Object.values(st.s.value.entries).filter(e=>e.pending?.text);
  assert.equal(kept.length,1,'only the latest waiting question keeps its text');
  assert.ok(st.s.value.entries[st.s.value.recent[0]].pending?.text,'the latest one is the one kept');
  console.log('21 ok saved state fits Cindy plugin storage');
}

// 22. a question too big to save keeps its chat working; after a restart it is reported lost, not resent
{
  const h=fakeHost({runMs:40}),st=mkStore();
  const offline={...h.tasks,send:async()=>{throw Object.assign(Error('offline'),{code:'NETWORK'});}};
  const chat=createTranslationTask({tasks:offline,load:st.load,save:st.save,kind:'chat',...opts});
  await chat({scope:'cjk',source:{url:'https://c.com/'},purpose:'webpage-chat',question:'q',prompt:'页'.repeat(12000)}).catch(()=>{});
  assert.ok(new TextEncoder().encode(JSON.stringify(st.s.value)).length<=28000,'it still saves within its share');
  const kept=st.s.value.entries[st.s.value.recent[0]].pending;
  assert.ok(kept&&kept.textDropped===true&&!kept.text,'the question is saved without its text');
  const sent=[];
  const again=createTranslationTask({tasks:{...h.tasks,send:async a=>{sent.push(a);return h.tasks.send(a);}},load:st.load,save:st.save,kind:'chat',...opts});
  await assert.rejects(again({scope:'cjk',source:{url:'https://c.com/'},purpose:'webpage-chat',question:'q2',prompt:'small'}),e=>e.message==='QUESTION_LOST');
  assert.equal(sent.length,0,'nothing is resent without its text');
  const r=await again({scope:'cjk',source:{url:'https://c.com/'},purpose:'webpage-chat',question:'q3',prompt:'small'});
  assert.ok(r.ok,'the chat works again');
  console.log('22 ok an oversized question keeps its chat working');
}

// 23. a page chat leases the user's tab before sending, may act on it, and gives it back afterwards
{
  const h=fakeHost({runMs:40}),st=mkStore(),sent=[],log=[];
  const tasks={...h.tasks,send:async a=>{sent.push(a);log.push('send');return h.tasks.send(a);}};
  const chat=createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts,
    leaseTab:async(taskId,tabId)=>{log.push('lease:'+tabId+':'+(typeof taskId));return {ok:true};},
    releaseTab:async taskId=>{log.push('release:'+(typeof taskId));return {ok:true};}});
  const r=await chat({scope:'act',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'open the docs',prompt:'q',tabId:7});
  assert.ok(r.ok);
  assert.deepEqual(log.slice(0,2),['lease:7:string','send'],'the tab is leased before the question is sent');
  assert.match(sent.at(-1).text,/tab 7 in their own Chrome/);
  assert.match(sent.at(-1).text,/runs with auto-review.*CONFIRMATION_REQUIRED with a confirm value and was not taken.*request\.confirm set to exactly that value.*Cindy reviews it against the user's request/,'by default a step with consequences goes to Cindy\'s review');
  assert.equal(h.log.filter(x=>x[0]==='create').at(-1)[4],'auto','a chat task runs with auto-review');
  await chat({scope:'act-alone',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'set the date',prompt:'q',tabId:7,fullAccess:true});
  assert.match(sent.at(-1).text,/gave this chat full access/,'with full access the agent is told its steps run without asking');
  assert.equal(h.log.filter(x=>x[0]==='create').at(-1)[4],'bypassPermissions','a full-access chat task runs with full access');
  assert.doesNotMatch(sent.at(-1).text,/auto-review/,'with full access ordinary steps are not held back');
  assert.match(sent.at(-1).text,/when it does, take those steps too, as a task with full access in Cindy would/,'with full access money steps run like in Cindy');
  assert.doesNotMatch(sent.at(-1).text,/the side panel asks the user/,'with full access the side panel asks nothing');
  assert.match(sent.at(-1).text,/Tabs you opened earlier in this chat stay yours in later turns/,'the agent goes on in the tabs it opened before');
  assert.match(sent.at(-1).text,/Passwords, one-time codes and uploads .* the user does on the page themselves/,'passwords, codes and uploads are the user\'s own');
  assert.match(sent.at(-1).text,/with full access every site is open to you there, in the user's own Chrome/,'with full access other sites open without asking');
  assert.doesNotMatch(sent.at(-1).text,/PAGE_OUT_OF_SCOPE/,'with full access no site needs the user\'s OK');
  await new Promise(r=>setTimeout(r,10));
  assert.equal(log.at(-1),'release:string','the tab is given back afterwards');
  await chat({scope:'act-review',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'go on',prompt:'q',tabId:7});
  assert.match(sent.at(-1).text,/PAGE_OUT_OF_SCOPE, and the side panel then offers the user to allow that site for this chat/,'with auto-review another site needs the user\'s OK');
  assert.match(sent.at(-1).text,/Money steps \(.*\) go through the same review/,'with auto-review money steps go to Cindy\'s review, as in Cindy');
  await new Promise(r=>setTimeout(r,10));
  log.length=0;
  await chat({scope:'no-page',source:{url:'',title:''},purpose:'webpage-chat',question:'search the docs',prompt:'q',fullAccess:true});
  assert.deepEqual(log.slice(0,2),['lease:undefined:string','send'],'a chat without a page borrows the user browser before it asks');
  assert.match(sent.at(-1).text,/cindy_browser tool works in the user's own Chrome for this chat; no page of theirs is lent/,'a chat without a page browses in the user\'s Chrome');
  assert.match(sent.at(-1).text,/every site is open to you/);
  await new Promise(r=>setTimeout(r,10));
  assert.equal(log.at(-1),'release:string','the browser is given back afterwards');
  const refused=createTranslationTask({tasks,load:mkStore().load,save:mkStore().save,kind:'chat',...opts,leaseTab:async()=>({ok:false,errorCode:'PERMISSION_DENIED'}),releaseTab:async()=>({ok:true})});
  await refused({scope:'act2',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q',tabId:7});
  assert.match(sent.at(-1).text,/Do not change files or act on websites unless the user asks/,'without a lease the agent is told not to act');
  console.log('23 ok a page chat leases the tab it may act on');
}

// 24. a run becomes a timeline: narration, each real step with its outcome, thinking; nothing private
{
  const {createTimeline,TIMELINE_MAX}=await import(P+'/translation-task.js');
  const use=(input,name='mcp__cindy_browser__call_tool')=>({role:'tool_use',createdAt:t+=100,content:JSON.stringify({toolUseId:'u'+t,toolName:name,input})});
  const done=content=>({role:'tool_result',createdAt:t+=400,content:typeof content==='string'?content:JSON.stringify(content)});
  const browser=args=>use({name:'browser',args});
  let t=1000;
  const tl=createTimeline();
  for(const m of [
    {role:'user',createdAt:t,content:'click calc()'},
    {role:'thinking',createdAt:t+=50,content:JSON.stringify({kind:'thinking',text:'',durationMs:2400})},
    use({query:'select:mcp__cindy_browser__call_tool'},'ToolSearch'),
    browser({action:'snapshot',targetId:'2069894892'}),
    done('<tool_use_error>{"ok":false,"action":"snapshot","errorCode":"BROWSER_RUNTIME_INVALID_REQUEST","message":"未知 targetId 2069894892"}</tool_use_error>'),
    browser({action:'snapshot',targetId:'t1'}),
    done({ok:true,action:'snapshot',data:{title:'color-mix() - CSS | MDN',snapshot:'# color-mix()\n## interactive\n- a "calc()" [ref=8ba37bcccf7a6691]\n- textbox "Search" [ref=feed1234]'}}),
    {role:'assistant',createdAt:t+=10,content:'找到了 calc()，先点开它。'},
    browser({action:'batch',targetId:'t1',steps:[{action:'act',request:{kind:'click',ref:'8ba37bcccf7a6691'}},{action:'act',request:{kind:'type',ref:'feed1234',text:'my secret password'}},{action:'snapshot'}]}),
    done('<tool_use_error>'+JSON.stringify({ok:false,action:'batch',completed:1,total:3,failedStep:1,steps:[{ok:true,action:'act'},{ok:false,action:'act',errorCode:'BROWSER_RUNTIME_ACTION_FAILED',message:'CONFIRMATION_REQUIRED:这一步有实际后果'}]})+'</tool_use_error>'),
    use({command:'cat ~/.ssh/id_rsa',description:'Read key'},'Bash'),
    done('<tool_use_error>cat: secret output here</tool_use_error>'),
    {role:'assistant',createdAt:t+=10,content:'calc() 用来做运算。'},
  ])tl.add(m);
  const live=tl.items();
  assert.equal(live.at(-1).type,'text','while the run goes on, its latest words are kept');
  tl.finish(false);
  const items=tl.items(),json=JSON.stringify(items);
  assert.deepEqual(items.map(i=>i.type==='step'?i.kind+':'+i.status:i.type),['think','page:failed','page:done','text','click:done','type:failed','page:skipped','run:failed'],json);
  assert.equal(items[1].error,'未知 targetId 2069894892','the failed read keeps Cindy\'s reason, without the generic code');
  assert.equal(items[2].detail,'color-mix() - CSS | MDN','a read is named by the page it read');
  assert.equal(items[4].detail,'calc()','a click is named by the element the page calls it');
  assert.equal(items[5].detail,'Search','a field is named, never what was typed');
  assert.ok(!json.includes('secret'),'typed text, commands and command output stay in Cindy');
  assert.equal(items[7].error,undefined,'a failed command shows no output');
  assert.equal(items[7].detail,'Read key');
  assert.ok(items[2].ms>0&&items[0].ms===2400);
  assert.ok(!items.some(i=>i.type==='text'&&i.text.includes('运算')),'the answer itself is not narration');
  const big=createTimeline();
  for(let i=0;i<TIMELINE_MAX+5;i++){big.add(use({action:'tabs'}));}
  big.finish(true);
  const capped=big.items();
  assert.equal(capped.length,TIMELINE_MAX+1);
  assert.deepEqual(capped[0],{type:'more',count:5},'a long run folds its oldest steps and keeps the newest');
  assert.ok(capped.slice(1).every(i=>i.status==='unknown'),'a run that ended leaves no step running, and a step whose result never came back is neither done nor failed');
  const quiet=createTimeline();quiet.add(browser({action:'act',request:{kind:'click',ref:'e1'}}));quiet.finish(false);
  assert.deepEqual(quiet.items().map(i=>i.status),['unknown'],'a finished run does not call a step done without its result');
  assert.equal(big.steps().length,40,'older panels still get at most 40 plain steps');
  console.log('24 ok a run becomes a timeline');
}

// 25. a run as Cindy hands it back: decoded results, each paired with its call by id, held steps
{
  const {createTimeline}=await import(P+'/translation-task.js');
  let t=5000;
  const call=(id,input,name='mcp__cindy_browser__call_tool')=>({role:'tool_use',toolUseId:id,createdAt:t+=100,content:{toolUseId:id,toolName:name,input}});
  const back=(id,content)=>({role:'tool_result',toolUseId:id,createdAt:t+=300,content});
  const tl=createTimeline();
  for(const m of [
    call('q',{query:'select:mcp__cindy_browser__call_tool'},'ToolSearch'),
    back('q',{matches:['mcp__cindy_browser__call_tool']}),
    call('a',{name:'browser',args:{action:'snapshot',targetId:'7'}}),
    call('b',{name:'browser',args:{action:'snapshot',targetId:'7'}}),
    back('b',{ok:false,action:'snapshot',errorCode:'BROWSER_RUNTIME_NAVIGATION_FAILED',message:'could not open https://shop.example/cart?session=abc123&token=xyz'}),
    back('a',{ok:true,action:'snapshot',truncated:true,summary:{ok:true,action:'snapshot',data:{title:'Pizza order',snapshot:'- input " (empty)" [ref=empty001]\n- checkbox "Bacon (not checked)" [ref=bacon006]'}}}),
    call('k',{name:'browser',args:{action:'act',targetId:'7',request:{kind:'click',ref:'bacon006'}}}),
    back('k',{ok:true,action:'act',afterSnapshot:{ok:true,action:'snapshot',data:{snapshot:'- button "Place order" [ref=place007]'}}}),
    call('l',{name:'browser',args:{action:'act',targetId:'7',request:{kind:'hover',ref:'place007'}}}),
    back('l',{ok:true,action:'act'}),
    call('c',{name:'browser',args:{action:'readResult',resultId:'r1'}}),
    back('c',{ok:true,action:'readResult',text:'{\\"ok\\":true,\\"data\\":{\\"snapshot\\":\\"\\n- radio \\"Medium\\" [ref=size0002]\\n- button \\"Submit order\\" [ref=send0003]'}),
    call('d',{name:'browser',args:{action:'act',targetId:'7',request:{kind:'click',ref:'size0002'}}}),
    back('d',{ok:true,action:'act'}),
    call('e',{name:'browser',args:{action:'act',targetId:'7',request:{kind:'click',ref:'empty001'}}}),
    back('e',{ok:true,action:'act'}),
    call('f',{name:'browser',args:{action:'act',targetId:'7',request:{kind:'select',ref:'nope0004',values:['me@example.com']}}}),
    back('f',{ok:true,action:'act'}),
    call('g',{name:'browser',args:{action:'act',targetId:'7',request:{kind:'click',ref:'send0003'}}}),
    back('g',{ok:false,action:'act',errorCode:'BROWSER_RUNTIME_ACTION_FAILED',message:'CONFIRMATION_REQUIRED:这一步有实际后果',data:{error:'CONFIRMATION_REQUIRED',askedUser:true}}),
    call('i',{name:'browser',args:{action:'snapshot',targetId:'7'}}),
    back('i','<tool_use_error>'+JSON.stringify({ok:false,action:'snapshot',errorCode:'BROWSER_RUNTIME_ACTION_FAILED',message:'CONTENT_NOT_READY:Expected content did not appear before the deadline. Check sign-in.',data:{error:'CONTENT_NOT_READY'}})+'</tool_use_error>'),
    call('j',{name:'browser',args:{action:'act',targetId:'7',request:{kind:'scroll'}}}),
    back('j',{ok:false,action:'act',errorCode:'BROWSER_RUNTIME_ACTION_FAILED',message:'SOMETHING_NEW:页面没有响应。请稍后再试,不要换别的方式绕过。'}),
    call('h',{name:'browser',args:{action:'act',targetId:'7',request:{kind:'type',ref:'pw000005',text:'hunter2'}}}),
    back('h',{ok:false,action:'act',errorCode:'BROWSER_RUNTIME_ACTION_FAILED',message:'CONFIRMATION_REQUIRED:这一步有实际后果',data:{error:'CONFIRMATION_REQUIRED'}}),
  ])tl.add(m);
  tl.finish(false);
  const items=tl.items(),json=JSON.stringify(items);
  assert.equal(items.find(i=>i.kind==='click')?.detail,'Bacon','a control is named without its state');
  assert.equal(items.find(i=>i.kind==='hover')?.detail,'Place order','refs from the snapshot a step ends with are named too');
  items.splice(items.findIndex(i=>i.kind==='click'),1);items.splice(items.findIndex(i=>i.kind==='hover'),1);
  assert.deepEqual(items.map(i=>i.kind+':'+i.status),['page:done','page:failed','page:done','click:done','click:done','choose:done','click:waiting','page:failed','scroll:failed','type:failed'],json);
  assert.equal(items[7].error,'CONTENT_NOT_READY','a known failure is passed as its code, for the panel to word');
  assert.equal(items[8].error,'SOMETHING_NEW:页面没有响应','an unknown failure keeps what happened, not the advice to the agent');
  assert.equal(items[0].detail,'Pizza order','a decoded result names the page it read');
  assert.equal(items[1].error,'could not open https://shop.example/cart','an address in a reason loses its query');
  assert.equal(items[3].detail,'Medium','names come from a snapshot read back in pieces too');
  assert.equal(items[4].detail,'','a placeholder name is not shown');
  assert.equal(items[5].detail,'','a chosen value that looks like an address is left out');
  assert.equal(items[6].error,undefined,'a step the side panel asks about is waiting, not failed');
  assert.equal(items[9].error,'CONFIRMATION_REQUIRED','a step the user has to take is marked, without Cindy\'s words to the agent');
  assert.ok(!json.includes('hunter2')&&!json.includes('token')&&!json.includes('me@example'));
  console.log('25 ok a decoded run pairs results by call');
}

// 26. edges a review found: quiet steps inside a batch, wide characters, long runs, pieces of a page
{
  const {createTimeline,TIMELINE_MAX}=await import(P+'/translation-task.js');
  let t=9000;
  const call=(id,args)=>({role:'tool_use',toolUseId:id,createdAt:t+=100,content:{toolUseId:id,toolName:'mcp__cindy_browser__call_tool',input:{name:'browser',args}}});
  const back=(id,content)=>({role:'tool_result',toolUseId:id,createdAt:t+=300,content});
  const tl=createTimeline();
  tl.add(call('b',{action:'batch',targetId:'7',steps:[{action:'status'},{action:'act',request:{kind:'click',selector:'#a'}},{action:'act',request:{kind:'click',selector:'#b'}}]}));
  tl.add(back('b','<tool_use_error>'+JSON.stringify({ok:false,action:'batch',failedStep:2,steps:[{ok:true,action:'status'},{ok:true,action:'act'},{ok:false,action:'act',errorCode:'BROWSER_RUNTIME_ACTION_FAILED',message:'ELEMENT_NOT_FOUND:gone',data:{error:'ELEMENT_NOT_FOUND'}}]})+'</tool_use_error>'));
  tl.add(call('s',{action:'snapshot',targetId:'7',selector:'#main'}));
  tl.add(call('r',{action:'readResult',resultId:'x'}));
  tl.add(back('r',{ok:true,action:'readResult',text:'{"ok":true,"data":{"title":"Say \\"hi\\" page","snapshot":"- a'}));
  tl.add({role:'assistant',createdAt:t+=10,content:'看看 😀'.repeat(200)});
  tl.add(call('z',{action:'snapshot',targetId:'7'}));
  tl.add(back('z',{ok:true,action:'snapshot',data:{snapshot:'- select "Preferred language for all of the notices we send you about your account '+'and its billing (selected: English (US))" [ref=lang0008]'}}));
  tl.add(call('y',{action:'act',targetId:'7',request:{kind:'select',ref:'lang0008',values:['en-US']}}));
  const items=tl.items();
  assert.equal(items.at(-1).detail,'Preferred language for all of the notices we send you about your account and its billing','a long name with a bracketed choice is learned without its state');
  assert.deepEqual(items.slice(0,2).map(i=>i.detail+':'+i.status+':'+(i.error||'')),['#a:done:','#b:failed:ELEMENT_NOT_FOUND'],'a quiet step in a batch does not shift the outcomes after it');
  assert.equal(items[2].detail,'#main','a read of part of a page names that part');
  assert.equal(items[3].detail,'Say "hi" page','a page read back in pieces is named by its title');
  const said=items.find(i=>i.type==='text');
  assert.ok(said.text.length<=600&&!/[\uD800-\uDBFF]$/.test(said.text),'narration fits Cindy\'s length check and never ends in half a character');
  const long=createTimeline();
  for(let i=0;i<TIMELINE_MAX*3;i++){long.add({role:'assistant',createdAt:i,content:'说明 '+i+' '+'字'.repeat(80)});long.add(call('l'+i,{action:'tabs'}));long.add(back('l'+i,{ok:true,action:'tabs'}));}
  assert.ok(long.items().slice(-6).some(i=>i.type==='text'),'a long run keeps narrating as old narration leaves');
  console.log('26 ok edges of steps and narration');
}

// 27. a review's first round: the final record comes back, the model hears what the page text leaves out,
// a rewrite does not redo steps, a chat opened in Cindy stays there, and waiting for the user is not working time
{
  await import(P+'/extension/learning-core.js');
  const {createLearningService}=await import(P+'/learning-service.js');
  const calls=[],timeline=[{type:'step',kind:'click',detail:'Submit',status:'failed',error:'CONTENT_NOT_READY'}];
  const service=createLearningService({model:async args=>{calls.push(args);return {ok:true,text:'done',model:'m',steps:[{kind:'browse',detail:'Submit'}],timeline};},core:globalThis.CindyLearning,library:async()=>({ok:true})});
  const ask=context=>service.handle('00000000-0000-4000-8000-000000000001',{op:'conversation',scenario:'webpage-chat',instruction:'fill it',text:'page words',source:{url:'https://p.com',title:'P'},context:JSON.stringify(context)});
  const answer=await ask({v:2,cut:true,unseen:2});
  assert.deepEqual(answer.timeline,timeline,'the final timeline reaches the side panel');
  assert.match(calls.at(-1).prompt,/page text was cut to fit/);
  assert.match(calls.at(-1).prompt,/2 charts, drawings or embedded frames/);
  await ask({v:2,regenerate:true});
  assert.match(calls.at(-1).prompt,/Do not take any step on the page again/,'a rewrite does not repeat what was done');
  assert.doesNotMatch(calls.at(-1).prompt,/page text was cut/);

  const h=fakeHost({runMs:30}),st=mkStore();
  const chat=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,kind:'chat',...opts});
  await chat({scope:'shown',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q'});
  await chat.reveal({scope:'shown',purpose:'webpage-chat'});
  const entry=Object.values(st.s.value.entries)[0];
  assert.equal(entry.shown,true,'opening the chat in Cindy is remembered');
  h.log.length=0;
  await chat({scope:'shown',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'again',followUp:'again',prompt:'q'});
  assert.ok(!h.log.some(x=>x[0]==='setHidden'&&x[2]===true),'a later question from Chrome does not hide it again');

  const waiting=fakeHost({runMs:450}),ws=mkStore();
  const getRun=waiting.tasks.getRun;
  waiting.tasks.getRun=async a=>{const r=await getRun(a);return r.status==='running'?{...r,waitingForUser:Date.now()-started<400}:r;};
  let started=Date.now();
  const patient=createTranslationTask({tasks:waiting.tasks,load:ws.load,save:ws.save,kind:'chat',...opts,timeout:150});
  const r=await patient({scope:'wait',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q'});
  assert.ok(r.ok,'time spent waiting for the user does not use up the run\'s working time: '+JSON.stringify(r));
  const busy=fakeHost({runMs:450}),bs=mkStore();
  const impatient=createTranslationTask({tasks:busy.tasks,load:bs.load,save:bs.save,kind:'chat',...opts,timeout:150});
  const late=await impatient({scope:'busy',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q'}).catch(e=>({ok:false,error:e.message}));
  assert.equal(late.ok,false,'a run that works too long still times out');
  console.log('27 ok the review\'s first round');
}

// 28. a long chat that moves to a new task keeps how it began, without telling the user it moved
{
  await import(P+'/extension/learning-core.js');
  const {createLearningService}=await import(P+'/learning-service.js');
  const calls=[];
  const service=createLearningService({model:async args=>{calls.push(args);return {ok:true,text:'fine',model:'m',freshTask:args.hasEarlier===true};},core:globalThis.CindyLearning,library:async()=>({ok:true})});
  const r=await service.handle('00000000-0000-4000-8000-000000000001',{op:'conversation',scenario:'webpage-chat',instruction:'and now?',text:'page',source:{url:'https://p.com',title:'P'},context:JSON.stringify({v:2,first:'Always answer in a table.',earlier:'assistant: ok\n'})});
  assert.match(calls.at(-1).prompt,/firstRequest is how this conversation began/);
  assert.match(calls.at(-1).prompt,/"firstRequest":"Always answer in a table\."/);
  assert.equal(calls.at(-1).hasEarlier,true);
  assert.equal(r.freshTask,undefined,'the side panel is not told the chat moved to a new task');
  const h=fakeHost({runMs:30}),st=mkStore();
  const chat=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,kind:'chat',...opts});
  const first=await chat({scope:'long',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q',followUp:'f',hasEarlier:true});
  assert.equal(first.freshTask,undefined,'a chat with earlier turns on a new task does not announce it');
  const next=await chat({scope:'long',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q2',prompt:'q2',followUp:'f2',hasEarlier:true});
  assert.equal(next.freshTask,undefined,'the next turn on the same task does not');
  console.log('28 ok a long chat keeps how it began');
}

// 29. work that needs another site: the sites the user allowed reach Cindy's lease, the refused site is
// kept on its step so the side panel can offer it, and only plain site names get through
{
  const {createTimeline}=await import(P+'/translation-task.js');
  const h=fakeHost({runMs:30}),st=mkStore(),leases=[];
  const chat=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,kind:'chat',...opts,
    leaseTab:async(taskId,tabId,url,sites)=>{leases.push({tabId,url,sites});return {ok:true};},releaseTab:async()=>({ok:true})});
  await chat({scope:'wide',source:{url:'https://shop.test/cart'},purpose:'webpage-chat',question:'q',prompt:'q',tabId:7,sites:['docs.test']});
  assert.deepEqual(leases.at(-1),{tabId:7,url:'https://shop.test/cart',sites:['docs.test']},'the allowed sites go with the lease');
  await chat({scope:'narrow',source:{url:'https://shop.test/cart'},purpose:'webpage-chat',question:'q',prompt:'q',tabId:7});
  assert.deepEqual(leases.at(-1).sites,[],'a chat with no other site leases only its page');

  let t=1000;const tl=createTimeline();
  tl.add({role:'tool_use',createdAt:t+=10,content:JSON.stringify({toolUseId:'u1',toolName:'mcp__cindy_browser__call_tool',input:{name:'browser',args:{action:'open',url:'https://docs.test/guide'}}})});
  tl.add({role:'tool_result',toolUseId:'u1',createdAt:t+=10,content:'<tool_use_error>'+JSON.stringify({ok:false,action:'open',errorCode:'BROWSER_RUNTIME_INVALID_REQUEST',message:'PAGE_OUT_OF_SCOPE:这个对话只能在 shop.test 上操作',data:{error:'PAGE_OUT_OF_SCOPE',site:'docs.test'}})+'</tool_use_error>'});
  tl.add({role:'tool_use',createdAt:t+=10,content:JSON.stringify({toolUseId:'u2',toolName:'mcp__cindy_browser__call_tool',input:{name:'browser',args:{action:'open',url:'https://x.test/'}}})});
  tl.add({role:'tool_result',toolUseId:'u2',createdAt:t+=10,content:'<tool_use_error>'+JSON.stringify({ok:false,action:'open',message:'PAGE_OUT_OF_SCOPE:x',data:{error:'PAGE_OUT_OF_SCOPE',site:'Evil Site/"><img>'}})+'</tool_use_error>'});
  const [first,second]=tl.items().filter(i=>i.type==='step');
  assert.deepEqual([first.status,first.error,first.site],['failed','PAGE_OUT_OF_SCOPE','docs.test'],'the refused site stays on its step');
  assert.equal(second.site,undefined,'a site that is not a plain name is left out');
  // A read of several pages keeps only each page's address and words: the site comes from the address.
  const tl2=createTimeline();
  tl2.add({role:'tool_use',createdAt:t+=10,content:JSON.stringify({toolUseId:'u3',toolName:'mcp__cindy_browser__call_tool',input:{name:'browser',args:{action:'read',urls:['https://www.example.com/']}}})});
  tl2.add({role:'tool_result',toolUseId:'u3',createdAt:t+=10,content:'<tool_use_error>'+JSON.stringify({ok:false,action:'read',pages:[{ok:false,requested:'https://www.example.com/',message:'PAGE_OUT_OF_SCOPE:这个对话只能在 httpbin.org 上操作,example.com 不在范围内'}],message:'PAGE_OUT_OF_SCOPE:这个对话只能在 httpbin.org 上操作'})+'</tool_use_error>'});
  tl2.add({role:'tool_use',createdAt:t+=10,content:JSON.stringify({toolUseId:'u4',toolName:'mcp__cindy_browser__call_tool',input:{name:'browser',args:{action:'navigate',url:'https://m.docs.test/a'}}})});
  tl2.add({role:'tool_result',toolUseId:'u4',createdAt:t+=10,content:'<tool_use_error>'+JSON.stringify({ok:false,action:'navigate',message:'PAGE_OUT_OF_SCOPE:这个对话只能在 httpbin.org 上操作'})+'</tool_use_error>'});
  tl2.add({role:'tool_use',createdAt:t+=10,content:JSON.stringify({toolUseId:'u5',toolName:'mcp__cindy_browser__call_tool',input:{name:'browser',args:{action:'navigate',url:'https://httpbin.org/redirect-to?url=https://evil.test'}}})});
  tl2.add({role:'tool_result',toolUseId:'u5',createdAt:t+=10,content:'<tool_use_error>'+JSON.stringify({ok:false,action:'navigate',message:'PAGE_OUT_OF_SCOPE:这个地址里还夹带着另一个网址'})+'</tool_use_error>'});
  assert.deepEqual(tl2.items().filter(i=>i.type==='step').map(i=>i.site),['example.com','docs.test',undefined],'the site comes from the address turned away, never from one that hides another');

  await import(P+'/extension/learning-core.js');
  const {createLearningService}=await import(P+'/learning-service.js');
  const calls=[];
  const service=createLearningService({model:async args=>{calls.push(args);return {ok:true,text:'fine',model:'m'};},core:globalThis.CindyLearning,library:async()=>({ok:true})});
  await service.handle('00000000-0000-4000-8000-000000000002',{op:'conversation',scenario:'webpage-chat',instruction:'go on',text:'page',source:{url:'https://shop.test/cart',title:'Cart'},context:JSON.stringify({v:2,tab:{id:7},sites:['docs.test','Bad Site','docs.test','https://x.test']})});
  assert.deepEqual(calls.at(-1).sites,['docs.test'],'only plain site names reach the task, once each');
  assert.match(calls.at(-1).prompt,/the user allowed this chat to work on docs\.test: open those in new tabs/);
  await service.handle('00000000-0000-4000-8000-000000000003',{op:'conversation',scenario:'webpage-chat',instruction:'go on',text:'page',source:{url:'https://shop.test/cart',title:'Cart'},context:JSON.stringify({v:2,page:false,sites:['docs.test']})});
  assert.deepEqual(calls.at(-1).sites,['docs.test'],'a question without the page keeps the sites the user allowed, for tabs it opens');
  assert.equal(calls.at(-1).tabId,undefined,'a question without the page lends no tab');
  assert.match(calls.at(-1).prompt,/The user allowed this chat to work on docs\.test: open those in new tabs/);
  console.log('29 ok work on another site the user allowed');
}

// 30. a chat opened in Cindy goes on there: what is asked in Cindy, and the agent's last words on it,
// are read back; the side panel's own turns are not, and a chat never opened in Cindy reads nothing
{
  const h=fakeHost({runMs:30}),st=mkStore(),msgs=[];let n=0;
  const tasks={...h.tasks,
    send:async a=>{msgs.push({id:'p'+(++n),role:'user',content:a.text,createdAt:n});const r=await h.tasks.send(a);const out=(await h.tasks.readMessages({taskId:a.taskId})).items.at(-1);msgs.push({...out,createdAt:++n});return r;},
    readMessages:async()=>({items:msgs.slice()})};
  const chat=createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts});
  await chat({scope:'both',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q1',prompt:'q1',followUp:'f1'});
  assert.deepEqual(await chat.sync({scope:'both',purpose:'webpage-chat'}),{turns:[],cursor:null},'a chat never opened in Cindy reads nothing back');
  const shown=await chat.reveal({scope:'both',purpose:'webpage-chat'});
  assert.ok('cursor' in shown,'opening in Cindy hands the panel where to read from');
  msgs.push({id:'c1',role:'user',content:'asked in Cindy',createdAt:Date.now()-2000},{id:'c1t',role:'tool_use',content:{toolName:'Bash'},createdAt:Date.now()-1000});
  let r=await chat.sync({scope:'both',purpose:'webpage-chat',cursor:shown.cursor});
  assert.deepEqual(r.turns.map(t=>[t.id,t.question,t.answer,t.running]),[['c1','asked in Cindy','',true]],'a question still being answered in Cindy reads as running');
  msgs.push({id:'c1a',role:'assistant',content:[{type:'text',text:'answered in Cindy'}],createdAt:102});
  r=await chat.sync({scope:'both',purpose:'webpage-chat',cursor:r.cursor});
  assert.deepEqual(r.turns.map(t=>[t.id,t.answer,t.running]),[['c1','answered in Cindy',undefined]],'its last words come back once written');
  // Cindy keeps a question the panel sent with the plugin's part after a "[Plugin context]" line, and a
  // record between turns that has no words.
  msgs.push({id:'p9',role:'user',content:JSON.stringify({text:'fill it in\n\n[Plugin context]\n网页问答请求\n{"url":"https://a.com/"}'}),createdAt:102.5},{id:'p9a',role:'assistant',content:'filled',createdAt:102.6},
    {id:'rec',role:'assistant',content:JSON.stringify({version:1,turnId:'x:5',ownerInstanceId:'y'}),createdAt:102.7});
  msgs.push({id:'c2',role:'user',content:JSON.stringify({text:'kept as an object'}),createdAt:103});
  await chat({scope:'both',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q3',prompt:'q3',followUp:'f3'});
  r=await chat.sync({scope:'both',purpose:'webpage-chat',cursor:null});
  msgs.push({id:'c3',role:'user',content:'asked long ago',createdAt:Date.now()-11*60*1000},{id:'c3t',role:'tool_use',content:{toolName:'Bash'},createdAt:Date.now()-11*60*1000});
  assert.equal((await chat.sync({scope:'both',purpose:'webpage-chat',cursor:null})).turns.at(-1).running,undefined,'a turn quiet for long ended without words');
  msgs.splice(-2,2);
  assert.deepEqual(r.turns.map(t=>[t.id,t.question,t.answer,!!t.running]),[['c1','asked in Cindy','answered in Cindy',false],['c2','kept as an object','',false]],'the side panel\'s own turns are left out, however Cindy keeps them; a record between turns is no answer');
  const tl=(await import(P+'/translation-task.js')).createTimeline();
  tl.add({role:'assistant',createdAt:1,content:JSON.stringify({version:1,turnId:'x:5',ownerInstanceId:'y'})});
  assert.deepEqual(tl.items(),[],'a record between turns is not narration');

  await import(P+'/extension/learning-core.js');
  const {createLearningService}=await import(P+'/learning-service.js');
  const seen=[];
  const service=createLearningService({model:async()=>({ok:true,text:'x',model:'m'}),revealChat:async a=>{seen.push(['reveal',a.scope]);return {taskId:'t1',cursor:'k'};},syncChat:async a=>{seen.push(['sync',a.scope,a.cursor]);return {turns:[],cursor:a.cursor};},core:globalThis.CindyLearning,library:async()=>({ok:true})});
  const id='00000000-0000-4000-8000-0000000000a1';
  await service.handle('00000000-0000-4000-8000-0000000000c1',{op:'task',id,text:'sync',view:'page-chat:abc',context:JSON.stringify({cursor:'m9'}),source:{url:'',title:''}});
  await service.handle('00000000-0000-4000-8000-0000000000c1',{op:'task',id,text:'continue',view:'page-chat:abc',source:{url:'',title:''}});
  assert.deepEqual(seen,[['sync','00000000-0000-4000-8000-0000000000c1/page-chat:abc','m9'],['reveal','00000000-0000-4000-8000-0000000000c1/page-chat:abc']],'reading back and opening go to their own paths');
  console.log('30 ok a chat goes on in Cindy and reads back');
}

// 31. the second review: reading back leaves the panel's own questions out by the ids Cindy gave them,
// with context or without; Cindy's running state decides whether a question asked there is answered;
// waiting past the limit stops the run; Stop asks whether the run ended; a site taken back mid-answer
// lends the tab again; earlier requests reach the model
{
  const {WAIT_FOR_USER_MAX}=await import(P+'/translation-task.js');
  const h=fakeHost({runMs:1}),st=mkStore(),msgs=[];let n=0,busy=false;
  const tasks={...h.tasks,capabilities:async()=>({...await h.tasks.capabilities(),messageContext:true}),
    get:async a=>({...await h.tasks.get(a),running:busy}),
    send:async a=>{const id='p'+(++n);msgs.push({id,role:'user',content:JSON.stringify({text:a.text}),createdAt:n});const r=await h.tasks.send(a);msgs.push({...(await h.tasks.readMessages({taskId:a.taskId})).items.at(-1),createdAt:++n});return {...r,inputMessageId:id};},
    getRun:async a=>({...await h.tasks.getRun(a),inputMessageId:'p'+n}),
    readMessages:async()=>({items:msgs.slice()})};
  const chat=createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts});
  await chat({scope:'ctx',purpose:'webpage-chat',source:{url:'https://a.com'},question:'question sent from Chrome',prompt:'q'});
  await chat.reveal({scope:'ctx',purpose:'webpage-chat'});
  assert.deepEqual((await chat.sync({scope:'ctx',purpose:'webpage-chat'})).turns,[],'a question the panel sent is never read back, however Cindy keeps its text');
  msgs.push({id:'c1',role:'user',content:'asked in Cindy',createdAt:100},{id:'c1n',role:'assistant',content:'Let me check the page first.',createdAt:101});
  busy=true;
  let r=await chat.sync({scope:'ctx',purpose:'webpage-chat'});
  assert.deepEqual([r.turns[0].answer,r.turns[0].running,r.busy],['Let me check the page first.',true,true],'words written while Cindy still works are progress, not the answer');
  busy=false;
  r=await chat.sync({scope:'ctx',purpose:'webpage-chat'});
  assert.deepEqual([r.turns[0].running,r.busy],[undefined,false],'once Cindy says the task stopped working, the last words are the answer');
  msgs.push({id:'c2',role:'user',content:JSON.stringify({text:'leaked?\n\n[Plugin context]\n网页问答请求\n{"url":"https://a.com"}'}),createdAt:102});
  r=await chat.sync({scope:'ctx',purpose:'webpage-chat'});
  assert.ok(!JSON.stringify(r).includes('Plugin context')&&!JSON.stringify(r).includes('网页问答请求'),'what the plugin adds to a question is never shown back as the user\'s words');

  // Stop asks Cindy whether the run has ended.
  assert.deepEqual(await chat.state({scope:'ctx',purpose:'webpage-chat'}),{ended:true,status:'completed'},'a finished run has ended');
  assert.deepEqual(await chat.state({scope:'nothing-yet',purpose:'webpage-chat'}),{ended:true},'a chat with no run has nothing running');

  // Waiting for the user past the limit stops the run and leaves nothing pending.
  {
    const w=fakeHost({runMs:9999999}),ws=mkStore();let time=10000,cancels=0;
    const wt={...w.tasks,getRun:async a=>{const x=await w.tasks.getRun(a);return x.status==='running'?{...x,waitingForUser:true}:x;},cancel:async a=>{cancels++;return w.tasks.cancel(a);}};
    const waiting=createTranslationTask({tasks:wt,load:ws.load,save:ws.save,kind:'chat',timeout:500,now:()=>time,sleep:async()=>{time+=WAIT_FOR_USER_MAX/3;}});
    await assert.rejects(waiting({scope:'wait',purpose:'webpage-chat',source:{url:'https://a.com'},question:'q',prompt:'q'}),/WAITED_TOO_LONG/);
    assert.deepEqual({cancels,pending:!!ws.s.value.entries['webpage-chat:wait'].pending},{cancels:1,pending:false},'the run is stopped and nothing is left pending');
    assert.equal((await waiting.state({scope:'wait',purpose:'webpage-chat'})).ended,true,'and Cindy reports it ended');
  }

  // A site taken back while the chat answers: its tab is lent again with the sites left.
  {
    const l=fakeHost({runMs:400}),ls=mkStore(),leases=[];
    const leasing=createTranslationTask({tasks:l.tasks,load:ls.load,save:ls.save,kind:'chat',...opts,
      leaseTab:async(taskId,tabId,url,sites)=>{leases.push({tabId,url,sites});return {ok:true};},releaseTab:async()=>({ok:true})});
    const answering=leasing({scope:'scoped',purpose:'webpage-chat',source:{url:'https://shop.test/cart'},question:'q',prompt:'q',tabId:7,sites:['docs.test','mail.test']});
    await new Promise(res=>setTimeout(res,120));
    assert.deepEqual(await leasing.rescope({scope:'scoped',purpose:'webpage-chat',sites:['mail.test']}),{applied:true});
    assert.deepEqual(leases.map(x=>x.sites),[['docs.test','mail.test'],['mail.test']],'the tab it holds is lent again without the site');
    await answering;
    assert.deepEqual(await leasing.rescope({scope:'scoped',purpose:'webpage-chat',sites:[]}),{applied:true},'with nothing lent, the next turn simply asks with the sites left');
    assert.equal(leases.length,2,'nothing is lent after the answer');
  }

  // Requests made between how the chat began and the recent turns reach the model, with what was left out.
  await import(P+'/extension/learning-core.js');
  const {createLearningService}=await import(P+'/learning-service.js');
  const calls=[];
  const service=createLearningService({model:async args=>{calls.push(args);return {ok:true,text:'fine',model:'m'};},core:globalThis.CindyLearning,library:async()=>({ok:true})});
  await service.handle('00000000-0000-4000-8000-0000000000b1',{op:'conversation',scenario:'webpage-chat',instruction:'what is left?',text:'page',source:{url:'https://p.com',title:'P'},context:JSON.stringify({v:2,first:'Plan a Kyoto trip, answer in French.',asked:['Keep answers under 50 words.',7],askedLeftOut:3,earlier:'user: day 3?\nassistant: ...\n'})});
  assert.match(calls.at(-1).prompt,/"earlierRequests":\["Keep answers under 50 words\."\]/);
  assert.match(calls.at(-1).prompt,/3 older ones left out/);
  assert.equal(calls.at(-1).hasEarlier,true);
  console.log('31 ok the second review');
}

// 32. the third review: a site taken back while the tab is still being lent is applied once the grant
// lands, in order however many changes come; ids Cindy gives decide what the panel sent, so the same
// words typed in Cindy are kept
{
  const h=fakeHost({runMs:30}),st=mkStore(),leases=[],released=[];let entered,go;
  const atLease=new Promise(r=>entered=r),hold=new Promise(r=>go=r);let first=true;
  const chat=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,kind:'chat',...opts,
    leaseTab:async(taskId,tabId,url,sites)=>{leases.push([...sites]);if(first){first=false;entered();await hold;}return {ok:true};},
    releaseTab:async()=>{released.push(leases.length);return {ok:true};}});
  const answer=chat({scope:'race',purpose:'webpage-chat',source:{url:'https://a.test'},question:'q',prompt:'q',tabId:7,sites:['b.test','c.test']});
  await atLease;
  const takeB=chat.rescope({scope:'race',purpose:'webpage-chat',sites:['c.test']});
  const takeC=chat.rescope({scope:'race',purpose:'webpage-chat',sites:[]});
  let early=false;takeB.then(()=>{early=!leases.some(x=>x.length===0)&&leases.length<2;});
  go();
  assert.deepEqual([await takeB,await takeC],[{applied:true},{applied:true}],'each change is reported once Cindy holds it');
  assert.deepEqual(leases.at(-1),[],'the latest change is what Cindy ends up holding');
  assert.ok(!leases.slice(1).some(x=>x.includes('b.test')),'a site taken back is never lent again');
  assert.equal(early,false,'a change is not reported before the grant in flight has landed');
  await answer;
  assert.equal(released.length,1,'the tab is given back once, after the last grant');

  const g=fakeHost({runMs:1}),gs=mkStore(),msgs=[];
  const tasks={...g.tasks,capabilities:async()=>({...await g.tasks.capabilities(),messageContext:true}),
    send:async a=>{const r=await g.tasks.send(a);msgs.push({id:'panel-input',role:'user',content:JSON.stringify({text:a.text}),createdAt:1},...(await g.tasks.readMessages({taskId:a.taskId})).items);return {...r,inputMessageId:'panel-input'};},
    readMessages:async()=>({items:msgs.slice()})};
  const same=createTranslationTask({tasks,load:gs.load,save:gs.save,kind:'chat',...opts});
  await same({scope:'same',purpose:'webpage-chat',source:{url:'https://a.test'},question:'继续',prompt:'q'});
  await same.reveal({scope:'same',purpose:'webpage-chat'});
  msgs.push({id:'typed-in-cindy',role:'user',content:'继续',createdAt:100});
  assert.deepEqual((await same.sync({scope:'same',purpose:'webpage-chat'})).turns.map(t=>t.id),['typed-in-cindy'],'the same words typed in Cindy are kept when Cindy names what the panel sent');

  const o=fakeHost({runMs:1}),os=mkStore(),old=[];
  const oldTasks={...o.tasks,send:async a=>{const r=await o.tasks.send(a);old.push({id:'u'+old.length,role:'user',content:JSON.stringify({text:a.text}),createdAt:old.length},...(await o.tasks.readMessages({taskId:a.taskId})).items);return r;},readMessages:async()=>({items:old.slice()})};
  const older=createTranslationTask({tasks:{...oldTasks,capabilities:async()=>({...await o.tasks.capabilities(),messageContext:true})},load:os.load,save:os.save,kind:'chat',...opts});
  await older({scope:'old',purpose:'webpage-chat',source:{url:'https://a.test'},question:'继续',prompt:'q'});
  await older.reveal({scope:'old',purpose:'webpage-chat'});
  assert.deepEqual((await older.sync({scope:'old',purpose:'webpage-chat'})).turns,[],'a host that names nothing is matched by the words of what the panel sent');
  console.log('32 ok the third review');
}

// 33. a turn's tab is given back before the next turn of the same task leases it again, however late the
// giving back is answered
{
  const h=fakeHost({runMs:40}),st=mkStore(),events=[];let held=null,granted=0,releases=0,letGo;
  const slowRelease=new Promise(r=>letGo=r);
  const chat=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,kind:'chat',...opts,
    leaseTab:async()=>{held=++granted;events.push('grant '+held);return {ok:true};},
    releaseTab:async()=>{const n=++releases;if(n===1)await slowRelease;held=null;events.push('release '+n);return {ok:true};}});
  const args={scope:'turns',purpose:'webpage-chat',source:{url:'https://a.test'},question:'q',prompt:'q',tabId:7};
  await chat(args);
  const next=chat({...args,question:'q2',prompt:'q2'});
  await new Promise(r=>setTimeout(r,120));
  assert.deepEqual(events,['grant 1'],'the next turn waits while the last one is still giving its tab back');
  letGo();await next;
  assert.deepEqual(events,['grant 1','release 1','grant 2','release 2'],'give back, then lease again, in order');
  console.log('33 ok turns of one task lease in order');
}

{
  const h=fakeHost({runMs:20}),st=mkStore();
  const chat=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,kind:'chat',...opts});
  const creates=()=>h.log.filter(x=>x[0]==='create');
  await chat({scope:'mode',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q'});
  const first=st.s.value.entries['webpage-chat:mode'].taskId;
  assert.equal(creates().at(-1)[4],'auto');
  await chat({scope:'mode',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q2',prompt:'q2'});
  assert.equal(creates().length,1,'the same permission keeps the same task');
  await chat({scope:'mode',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q3',prompt:'q3',fullAccess:true});
  assert.equal(creates().length,1);
  assert.equal(st.s.value.entries['webpage-chat:mode'].taskId,first);
  assert.equal((await h.tasks.get({taskId:first})).permissionMode,'bypassPermissions');
  assert.equal((await chat.settings({scope:'mode',purpose:'webpage-chat'},{full:false})).full,false);
  assert.equal((await h.tasks.get({taskId:first})).permissionMode,'auto');
  const old=mkStore({v:3,entries:{'webpage-chat:old':{taskId:'t1',requestKey:creates()[0][1],title:'t',sends:1,base:'webpage-chat:old'}},creating:{},recent:[],current:{},serial:9});
  const chat2=createTranslationTask({tasks:h.tasks,load:old.load,save:old.save,kind:'chat',...opts});
  await chat2({scope:'old',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q'});
  assert.equal(creates().at(-1)[4],'auto','a chat task from before the two modes goes on with auto-review');
  const strict=fakeHost({runMs:20}),strictSt=mkStore(),made=[];
  const tasks={...strict.tasks,create:async a=>{made.push(a.permissionMode);if(a.permissionMode)throw Object.assign(Error('Requested permission exceeds plugin dispatch policy'),{code:'PERMISSION_DENIED'});return strict.tasks.create(a);}};
  const sent3=[];const tasks3={...tasks,send:async a=>{sent3.push(a.text);return strict.tasks.send(a);}};
  const chat4=createTranslationTask({tasks:tasks3,load:strictSt.load,save:strictSt.save,kind:'chat',...opts,leaseTab:async()=>({ok:true}),releaseTab:async()=>({ok:true})});
  const r=await chat4({scope:'strict',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q',tabId:3,fullAccess:true});
  assert.ok(r.ok);assert.deepEqual(made,['bypassPermissions',undefined],'a plugin limited to less gets its default permission');
  assert.equal(r.permission,'ask','the side panel hears the permission the chat actually ran with');
  assert.match(sent3.at(-1),/runs with Cindy's default permission, which asks the user.*Cindy asks the user to allow it/,'the agent is told the permission the task actually has');
  assert.doesNotMatch(sent3.at(-1),/full access/);
  await chat4({scope:'strict',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q2',prompt:'q2',tabId:3,fullAccess:true});
  assert.equal(made.length,2,'the chat stays on its task instead of trying again every question');
  const asking=fakeHost({runMs:20}),askingSt=mkStore(),asked=[],progressed=[];
  const grant={...asking.tasks,capabilities:async()=>({...(await asking.tasks.capabilities()),operations:[...(await asking.tasks.capabilities()).operations,'requestWriteAccess']}),
    create:async a=>{if(a.permissionMode)throw Object.assign(Error('Requested permission exceeds plugin dispatch policy'),{code:'PERMISSION_DENIED'});return asking.tasks.create(a);},
    requestWriteAccess:async a=>{asked.push(a.mode);const t=await asking.tasks.get({taskId:a.taskId});return {granted:true,task:{...t,permissionMode:a.mode}};}};
  const chat5=createTranslationTask({tasks:grant,load:askingSt.load,save:askingSt.save,kind:'chat',...opts});
  const granted=await chat5({scope:'grant',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q'},{progress:async(stage,extra)=>{progressed.push([stage,extra?.waiting===true]);}});
  assert.deepEqual(asked,['auto'],'Cindy is asked once for the permission the user chose');
  assert.equal(granted.permission,'review','a granted request runs the chat with it');
  const refusing=fakeHost({runMs:20}),refusingSt=mkStore(),refusedAsks=[];
  const refuse={...refusing.tasks,capabilities:async()=>({...(await refusing.tasks.capabilities()),operations:[...(await refusing.tasks.capabilities()).operations,'requestWriteAccess']}),
    create:async a=>{if(a.permissionMode)throw Object.assign(Error('Requested permission exceeds plugin dispatch policy'),{code:'PERMISSION_DENIED'});return refusing.tasks.create(a);},
    requestWriteAccess:async a=>{refusedAsks.push(a.mode);return {granted:false,reason:'declined'};}};
  const chat6=createTranslationTask({tasks:refuse,load:refusingSt.load,save:refusingSt.save,kind:'chat',...opts});
  const no1=await chat6({scope:'no-1',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q'});
  const no2=await chat6({scope:'no-2',source:{url:'https://b.com/'},purpose:'webpage-chat',question:'q',prompt:'q'});
  assert.deepEqual(refusedAsks,['auto'],'a no is not asked again for the next chat');
  assert.equal(no1.permission,'ask');assert.equal(no2.permission,'ask');
  console.log('34 ok chat permission follows the side panel');
}

// 35. asking Cindy for the chosen permission: the chat's task is bound before Cindy waits for the user, so
// the side panel can open it and Stop ends the turn; only the user's no is remembered, and a request Cindy
// could not show is asked again on the chat's next question, also after a restart
{
  const h=fakeHost({runMs:20}),st=mkStore(),asked=[],sent=[];let mode='busy',answer=null,arrived=null;
  const withAsk=over=>({...h.tasks,capabilities:async()=>({...(await h.tasks.capabilities()),operations:[...(await h.tasks.capabilities()).operations,'requestWriteAccess']}),
    create:async a=>{if(a.permissionMode)throw Object.assign(Error('Requested permission exceeds plugin dispatch policy'),{code:'PERMISSION_DENIED'});return h.tasks.create(a);},
    send:async a=>{sent.push(a.taskId);return h.tasks.send(a);},...over});
  const chat=createTranslationTask({tasks:withAsk({requestWriteAccess:async a=>{
    asked.push(a.mode);
    if(mode==='busy')throw Object.assign(Error('A permission request is already open'),{code:'TASK_BUSY'});
    if(mode==='wait')return new Promise(r=>{answer=r;arrived?.();});
    return {granted:true,task:{...await h.tasks.get({taskId:a.taskId}),permissionMode:a.mode}};}}),load:st.load,save:st.save,kind:'chat',...opts});
  const busy=await chat({scope:'busy',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q'});
  assert.equal(busy.permission,'ask');assert.equal(busy.unasked,'TASK_BUSY','the answer says Cindy could not ask');
  assert.equal(st.s.value.declined,undefined,'a busy Cindy is not the user\'s no');
  assert.equal(st.s.value.entries['webpage-chat:busy'].asking,'auto','the task keeps its request open');
  mode='grant';
  const later=await chat({scope:'busy',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q2',prompt:'q2'});
  assert.deepEqual(asked,['auto','auto'],'the same task asks again on the next question');
  assert.equal(later.permission,'review');assert.equal(later.unasked,undefined);
  assert.equal(st.s.value.entries['webpage-chat:busy'].asking,undefined);
  mode='wait';let cancelled=false;
  const entered=new Promise(r=>{arrived=r;});
  const waiting=chat({scope:'wait',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q'},{active:async()=>{if(cancelled)throw Error('REQUEST_CANCELLED');}});
  await entered;
  const shown=await chat.reveal({scope:'wait',purpose:'webpage-chat'});
  assert.equal(shown.taskId,st.s.value.entries['webpage-chat:wait'].taskId,'the chat opens in Cindy while Cindy waits for the user');
  assert.equal((await chat.state({scope:'wait',purpose:'webpage-chat'})).ended,false,'a turn waiting for the user has not ended');
  const sentBefore=sent.length;cancelled=true;
  await assert.rejects(waiting,/REQUEST_CANCELLED/);
  assert.equal(sent.length,sentBefore,'Stop while Cindy waits for the user sends nothing');
  assert.equal((await chat.state({scope:'wait',purpose:'webpage-chat'})).ended,true,'and the turn has ended');
  assert.equal(st.s.value.entries['webpage-chat:wait'].asking,'auto');
  answer({granted:false});await new Promise(r=>setTimeout(r,30));
  assert.equal(st.s.value.declined,undefined,'an answer the stopped turn no longer waits for decides nothing by itself');
  const yes=mkStore(JSON.parse(JSON.stringify(st.s.value))),yesAsked=[];
  const afterYes=createTranslationTask({tasks:withAsk({get:async a=>({...await h.tasks.get(a),permissionMode:'auto'}),requestWriteAccess:async a=>{yesAsked.push(a.mode);return {granted:true};}}),load:yes.load,save:yes.save,kind:'chat',...opts});
  const allowed=await afterYes({scope:'wait',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q2',prompt:'q2'});
  assert.deepEqual(yesAsked,[],'after a restart, a task the user allowed meanwhile is not asked again');
  assert.equal(allowed.permission,'review');assert.equal(yes.s.value.entries['webpage-chat:wait'].asking,undefined);
  const noAsked=[];
  const again=createTranslationTask({tasks:withAsk({requestWriteAccess:async a=>{noAsked.push(a.mode);return {granted:false,reason:'declined',remembered:true};}}),load:st.load,save:st.save,kind:'chat',...opts});
  const after=await again({scope:'wait',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q2',prompt:'q2'});
  assert.deepEqual(noAsked,['auto'],'after a restart, a task still waiting for an answer asks again');
  assert.equal(after.permission,'ask');assert.equal(after.unasked,undefined,'a no is not reported as Cindy being unable to ask');
  assert.ok(Number.isFinite(st.s.value.declined?.auto),'the user\'s no is remembered');
  await again({scope:'other',source:{url:'https://b.com/'},purpose:'webpage-chat',question:'q',prompt:'q'});
  assert.deepEqual(noAsked,['auto'],'after a no, another chat does not ask again for a week');
  const failSt=mkStore(),failAsked=[];let failMode='throw';
  const failing=createTranslationTask({tasks:withAsk({requestWriteAccess:async a=>{failAsked.push(a.mode);
    if(failMode==='throw')throw Object.assign(Error('Task changed while awaiting permission'),{code:'TASK_BUSY'});
    return failMode==='failed'?{granted:false,reason:'failed',remembered:true}:failMode==='pending'?{granted:false,reason:'pending'}:{granted:false};}}),load:failSt.load,save:failSt.save,kind:'chat',...opts});
  const f1=await failing({scope:'fail',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q'});
  failMode='failed';
  const f2=await failing({scope:'fail',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q2',prompt:'q2'});
  assert.equal(f1.unasked,'TASK_BUSY');assert.equal(f2.unasked,'RETRY_IN_CINDY','a failure Cindy remembers points to its own retry, not to the next question');
  assert.equal(failSt.s.value.declined,undefined,'a failure Cindy remembers is not the user\'s no');
  assert.equal(failSt.s.value.entries['webpage-chat:fail'].asking,undefined);
  await failing({scope:'fail',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q3',prompt:'q3'});
  assert.equal(failAsked.length,2,'that task does not ask again by itself');
  failMode='pending';
  const pend=await failing({scope:'pending',source:{url:'https://b.com/'},purpose:'webpage-chat',question:'q',prompt:'q'});
  assert.equal(pend.unasked,'PENDING');assert.equal(failSt.s.value.entries['webpage-chat:pending'].asking,'auto','a request still open keeps the task asking');
  failMode='old';
  const old1=await failing({scope:'old-1',source:{url:'https://c.com/'},purpose:'webpage-chat',question:'q',prompt:'q'});
  const before=failAsked.length;
  await failing({scope:'old-2',source:{url:'https://d.com/'},purpose:'webpage-chat',question:'q',prompt:'q'});
  assert.equal(old1.unasked,undefined);assert.equal(failSt.s.value.declined,undefined,'an older Cindy\'s bare no holds no other chat back');
  assert.equal(failAsked.length,before+1,'another chat still asks');
  await failing({scope:'old-1',source:{url:'https://c.com/'},purpose:'webpage-chat',question:'q2',prompt:'q2'});
  assert.equal(failAsked.length,before+1,'the same task is not asked again');
  console.log('35 ok asking Cindy for a permission');
}

// 36. a click held back after its press went to the page: its outcome is unknown, neither failed nor done
{
  const {createTimeline}=await import(P+'/translation-task.js');
  let t=9000;
  const tl=createTimeline();
  tl.add({role:'tool_use',toolUseId:'x',createdAt:t+=100,content:{toolUseId:'x',toolName:'mcp__cindy_browser__call_tool',input:{name:'browser',args:{action:'act',targetId:'7',request:{kind:'click',ref:'del00001'}}}}});
  tl.add({role:'tool_result',toolUseId:'x',createdAt:t+=300,content:{ok:false,action:'act',errorCode:'BROWSER_RUNTIME_ACTION_FAILED',message:'CONFIRMATION_REQUIRED:这一步开始了但没有完成',data:{error:'CONFIRMATION_REQUIRED',execution:'unknown',halted:true}}});
  tl.finish(false);
  const step=tl.items().find(i=>i.kind==='click');
  assert.equal(step?.status,'unknown','the press reached the page, so the step is not called not done');
  assert.equal(step?.error,'STEP_HALTED');
  console.log('36 ok a click held back mid-press is unknown');
}

// 37. side panel chats go to Cindy's task list quietly: shown there, muted before the first question; an
// older chat that was a background task is shown and muted once; a Cindy that cannot mute keeps them hidden
{
  const h=fakeHost({runMs:20}),st=mkStore(),calls=[];const muted=new Set(),hidden=new Set();
  const quiet={...h.tasks,
    capabilities:async()=>({...(await h.tasks.capabilities()),operations:[...(await h.tasks.capabilities()).operations,'setNotificationsMuted']}),
    create:async a=>{calls.push(['create',a.hidden===true]);const t=await h.tasks.create(a);if(a.hidden)hidden.add(t.taskId);return t;},
    get:async a=>({...await h.tasks.get(a),hidden:hidden.has(a.taskId),notificationsMuted:muted.has(a.taskId)}),
    setNotificationsMuted:async a=>{calls.push(['mute',a.taskId,a.muted]);if(a.muted)muted.add(a.taskId);},
    setHidden:async a=>{calls.push(['hide',a.taskId,a.hidden]);if(a.hidden)hidden.add(a.taskId);else hidden.delete(a.taskId);},
    send:async a=>{calls.push(['send',a.taskId,muted.has(a.taskId)]);return h.tasks.send(a);}};
  const chat=createTranslationTask({tasks:quiet,load:st.load,save:st.save,kind:'chat',...opts});
  await chat({scope:'quiet',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q'});
  const made=calls.find(c=>c[0]==='create'),firstSend=calls.find(c=>c[0]==='send');
  assert.equal(made[1],false,'a chat is created in Cindy\'s task list, not as a background task');
  assert.equal(firstSend[2],true,'it is muted before its first question is sent');
  assert.ok(calls.findIndex(c=>c[0]==='mute')<calls.findIndex(c=>c[0]==='send'));
  const old=st.s.value.entries['webpage-chat:quiet'];hidden.add(old.taskId);muted.delete(old.taskId);delete old.quiet;
  const before=mkStore(JSON.parse(JSON.stringify(st.s.value)));
  const again=createTranslationTask({tasks:quiet,load:before.load,save:before.save,kind:'chat',...opts});
  await again({scope:'quiet',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q2',prompt:'q2'});
  assert.ok(muted.has(old.taskId)&&!hidden.has(old.taskId),'an older background chat is shown in Cindy and muted');
  assert.equal(before.s.value.entries['webpage-chat:quiet'].quiet,true);
  const n=calls.filter(c=>c[0]==='mute').length;
  await again({scope:'quiet',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q3',prompt:'q3'});
  assert.equal(calls.filter(c=>c[0]==='mute').length,n,'and only once: a chat the user unmutes in Cindy stays unmuted');
  const plainHost=fakeHost({runMs:20}),plainSt=mkStore();
  const plain=createTranslationTask({tasks:plainHost.tasks,load:plainSt.load,save:plainSt.save,kind:'chat',...opts});
  await plain({scope:'loud',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q'});
  assert.equal(plainHost.log.find(x=>x[0]==='create')[3],true,'a Cindy that cannot mute keeps chats in the background');
  const answered=await chat({scope:'quiet',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q4',prompt:'q4'});
  assert.equal(answered.inCindy,true,'an answer says the chat is in Cindy\'s task list, so the side panel reads back what is asked there');
  const synced=await chat.sync({scope:'quiet',purpose:'webpage-chat'});
  assert.ok(Array.isArray(synced.turns),'a quietly delivered chat is read back without being opened from the side panel first');
  const failSt=mkStore(),failCalls=[];let muteWorks=false;
  const failing={...quiet,
    setNotificationsMuted:async a=>{failCalls.push('mute');if(!muteWorks)throw Error('mute unavailable');muted.add(a.taskId);},
    setHidden:async()=>{failCalls.push('hide');throw Error('hide unavailable');},
    send:async a=>{failCalls.push('send');return h.tasks.send(a);}};
  const strict=createTranslationTask({tasks:failing,load:failSt.load,save:failSt.save,kind:'chat',...opts});
  await assert.rejects(strict({scope:'nope',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q'}),/TASK_NOT_QUIET/,'neither muted nor hidden: nothing is sent');
  assert.ok(!failCalls.includes('send'));
  assert.equal(failSt.s.value.entries?.['webpage-chat:nope'],undefined,'the task is not bound to the chat yet');
  muteWorks=true;
  const retried=await strict({scope:'nope',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q'});
  assert.ok(retried.ok&&failCalls.at(-1)==='send','asking again mutes the same task and sends');
  const migrate=async({hiddenTask,shownEntry,muteWorks})=>{
    const mh=fakeHost({runMs:20}),ms=mkStore(),log=[];const state={hidden:hiddenTask,muted:false};
    const old=createTranslationTask({tasks:mh.tasks,load:ms.load,save:ms.save,kind:'chat',...opts});
    await old({scope:'old',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q',prompt:'q'});
    const e=ms.s.value.entries['webpage-chat:old'];delete e.quiet;if(shownEntry)e.shown=true;
    const t={...mh.tasks,
      capabilities:async()=>({...(await mh.tasks.capabilities()),operations:[...(await mh.tasks.capabilities()).operations,'setNotificationsMuted']}),
      get:async a=>({...await mh.tasks.get(a),hidden:state.hidden,notificationsMuted:state.muted}),
      setNotificationsMuted:async()=>{log.push('mute');if(!muteWorks())throw Error('mute unavailable');state.muted=true;},
      setHidden:async a=>{log.push(a.hidden?'hide':'show');state.hidden=a.hidden;},
      send:async a=>{log.push('send');return mh.tasks.send(a);}};
    const next=createTranslationTask({tasks:t,load:ms.load,save:ms.save,kind:'chat',...opts});
    const ask=()=>next({scope:'old',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'q2',prompt:'q2'});
    return {ask,log,state,entry:()=>ms.s.value.entries['webpage-chat:old']};
  };
  let works=false;
  const oldHidden=await migrate({hiddenTask:true,shownEntry:false,muteWorks:()=>works});
  await oldHidden.ask();
  assert.ok(oldHidden.log.includes('send')&&oldHidden.state.hidden&&!oldHidden.state.muted&&!oldHidden.entry().quiet,'an older background chat that cannot be muted stays in the background and is asked as before');
  works=true;await oldHidden.ask();
  assert.ok(oldHidden.state.muted&&!oldHidden.state.hidden&&oldHidden.entry().quiet,'and moves over once muting works');
  works=false;
  const oldShown=await migrate({hiddenTask:false,shownEntry:true,muteWorks:()=>works});
  await assert.rejects(oldShown.ask(),/TASK_NOT_QUIET/,'a chat the user opened in Cindy that cannot be muted waits instead of notifying');
  assert.ok(!oldShown.log.includes('send')&&!oldShown.log.includes('hide')&&!oldShown.state.hidden,'and is not hidden from the user');
  works=true;await oldShown.ask();
  assert.ok(oldShown.log.at(-1)==='send'&&oldShown.state.muted&&oldShown.entry().quiet,'asking again once muting works sends it, muted');
  works=false;
  const oldVisible=await migrate({hiddenTask:false,shownEntry:false,muteWorks:()=>works});
  await oldVisible.ask();
  assert.ok(oldVisible.state.hidden&&oldVisible.log.includes('send')&&!oldVisible.entry().quiet,'an older visible chat the user never opened goes back to the background when it cannot be muted');
  console.log('37 ok side panel chats go to Cindy quietly');
}

// 38. a chat in a local project is a task of that project; no project is a chat in Chats
{
  const h=fakeHost({runMs:20}),st=mkStore(),created=[],confirms=[];let grant=true,projectGone=false;
  const tasks={...h.tasks,
    capabilities:async()=>({...(await h.tasks.capabilities()),imProjects:true,imProjectOverrides:true}),
    confirmImPermission:async a=>{confirms.push(a);return grant?{granted:true,grant:'grant-1'}:{granted:false};},
    create:async a=>{
      created.push(a);
      if(a.imProject){
        if(projectGone)throw Object.assign(Error('The selected project is no longer available'),{code:'PROJECT_UNAVAILABLE'});
        const mode=a.imOverride?.permissionMode;
        if(mode==='bypassPermissions'&&!a.imOverride.permissionGrant)throw Object.assign(Error('Confirm this looser permission in Cindy first'),{code:'CONFIRMATION_REQUIRED'});
        const t=await h.tasks.create({...a,permissionMode:mode||'auto'});return {...t,workingDir:a.imProject,workspaceKind:'project'};
      }
      return h.tasks.create(a);
    }};
  const chat=createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts});
  const ask=(extra={})=>chat({scope:'proj',source:{url:'',title:''},purpose:'webpage-chat',question:'q',prompt:'q',...extra});

  assert.ok((await ask({project:'/Users/u/app'})).ok);
  let made=created.at(-1);
  assert.equal(made.imProject,'/Users/u/app','the task is made in the chosen project');
  assert.deepEqual(made.imOverride,{permissionMode:'auto'},'with the chosen permission');
  assert.equal('isolatedWorkspace' in made,false,'a project task works in the project folder');
  const projectTask=Object.values(st.s.value.entries).find(e=>e.project==='/Users/u/app');
  assert.ok(projectTask,'the chat remembers its project');

  assert.ok((await ask({project:'/Users/u/app'})).ok);
  assert.equal(created.length,1,'a follow-up in the same project stays in the same task');

  assert.ok((await ask()).ok);
  assert.equal(created.length,1);
  assert.equal((await h.tasks.get({taskId:projectTask.taskId})).workspaceKind,'dialogue');
  assert.equal((await ask({project:'/Users/u/site'})).taskId,projectTask.taskId);
  assert.equal((await ask({project:'/Users/u/app'})).taskId,projectTask.taskId);
  assert.equal(created.length,1);
  assert.ok((await ask({scope:'confirm',project:'/Users/u/app',fullAccess:true})).ok);
  assert.equal(confirms.length,1,'a looser permission than the project allows asks the user in Cindy');
  assert.deepEqual(confirms[0],{imProject:'/Users/u/app',permissionMode:'bypassPermissions',conversation:{label:'Cindy Chrome',kind:'direct'}});
  assert.deepEqual(created.at(-1).imOverride,{permissionMode:'bypassPermissions',permissionGrant:'grant-1'},'the yes is used for the task');

  grant=false;
  assert.ok((await ask({scope:'proj2',project:'/Users/u/app',fullAccess:true})).ok);
  assert.deepEqual(created.at(-1).imOverride,{permissionMode:'ask'},'without the yes the task starts with Cindy\'s default permission');

  projectGone=true;
  await assert.rejects(ask({scope:'proj3',project:'/Users/u/gone'}),e=>e.message==='PROJECT_UNAVAILABLE','a project removed in Cindy says so');
  console.log('38 ok a chat runs in the local project chosen in the side panel');
}

// 39. the agent in a project chat is told it works in that folder
{
  const h=fakeHost({runMs:20}),st=mkStore(),texts=[];
  const tasks={...h.tasks,
    capabilities:async()=>({...(await h.tasks.capabilities()),imProjects:true,imProjectOverrides:true}),
    confirmImPermission:async()=>({granted:false}),
    create:async a=>{const t=await h.tasks.create({...a,permissionMode:a.imOverride?.permissionMode||a.permissionMode});return a.imProject?{...t,workingDir:a.imProject}:t;},
    get:async a=>{const t=await h.tasks.get(a);return {...t,workingDir:'/Users/u/app'};},
    send:async a=>{texts.push(a.text);return h.tasks.send(a);}};
  const chat=createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts});
  assert.ok((await chat({scope:'p',source:{url:'',title:''},purpose:'webpage-chat',question:'q',prompt:'q',project:'/Users/u/app'})).ok);
  assert.match(texts.at(-1),/local project at "\/Users\/u\/app", which is your working directory/);
  assert.ok((await chat({scope:'q',source:{url:'',title:''},purpose:'webpage-chat',question:'q',prompt:'q'})).ok);
  assert.doesNotMatch(texts.at(-1),/local project/,'a chat without a project hears nothing about one');
  console.log('39 ok the agent knows its project folder');
}

// 40. a page title's invisible watermark stays out of the task's name
{
  const h=fakeHost({runMs:20}),st=mkStore();
  const chat=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,kind:'chat',...opts});
  assert.ok((await chat({scope:'title',source:{url:'https://xd.feishu.cn/wiki/x',title:'\u200d\u2062\u2063\ufeff\u2061 \u2064 游戏详情页 - 飞书云文档'},purpose:'webpage-chat',question:'q',prompt:'q'})).ok);
  assert.equal(h.log.filter(x=>x[0]==='create').at(-1)[2],'游戏详情页 - 飞书云文档','without Cindy\'s naming the page title alone names the task, without a prefix');
  const named=[],h2=fakeHost({runMs:20}),st2=mkStore();
  const tasks2={...h2.tasks,capabilities:async()=>({...(await h2.tasks.capabilities()),autoTitle:true}),create:async a=>{named.push(a);return h2.tasks.create({...a,title:a.title??'New task'});}};
  const chat2=createTranslationTask({tasks:tasks2,load:st2.load,save:st2.save,kind:'chat',...opts});
  assert.ok((await chat2({scope:'named',source:{url:'https://a.com/',title:'Page'},purpose:'webpage-chat',question:'q',prompt:'q'})).ok);
  assert.equal(named.at(-1).autoTitle,true,'Cindy names the chat from what is asked, like any task');
  assert.equal('title' in named.at(-1),false,'no title of its own is given then');
  console.log('40 ok a title watermark is left out');
}

{
  const {createLearningService}=await import(P+'/learning-service.js');
  const exercise=async supported=>{
    const h=fakeHost({runMs:1}),st=mkStore(),sent=[];
    const tasks={...h.tasks,capabilities:async()=>({...await h.tasks.capabilities(),autoTitle:true,messageContext:true,messageQuotes:true,...(supported?{sourceTitle:true}:{})}),
      send:async a=>{sent.push(a);return h.tasks.send(a);}};
    const model=createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts});
    const service=createLearningService({model,core:globalThis.CindyLearning,library:async()=>({ok:true})});
    const ask=async(id,title,page=true)=>{
      const result=await service.handle(id,{op:'conversation',scenario:'webpage-chat',instruction:'总结一下',text:'正文',source:{url:'https://example.org/?private=1',title},context:JSON.stringify({v:2,page})});
      assert.ok(result.ok,JSON.stringify(result));
      return sent.at(-1);
    };
    const client='00000000-0000-4000-8000-000000000001';
    const first=await ask(client,'\u2063周末书店\n  预算 https://example.org/?private=1');
    if(supported)assert.equal(first.text,'总结一下');
    else{
      assert.equal(first.quotesEncoded,true);
      assert.ok(globalThis.CindyQuotes.isPluginQuotedMessage(first.text));
      const segments=globalThis.CindyQuotes.parseChatQuoteSegments(first.text);
      assert.equal(globalThis.CindyQuotes.joinChatQuoteTextSegments(segments),'总结一下');
      assert.match(segments[0].quote.text,/周末书店 预算$/);
      assert.doesNotMatch(first.text,/private|正文/);
    }
    assert.equal(first.sourceTitle,supported?'周末书店 预算':undefined);
    assert.match(first.context,/正文/);
    const next=await ask(client,'新页面');
    assert.equal(next.sourceTitle,undefined);
    assert.equal(next.text,'总结一下');
    const detached=await ask('00000000-0000-4000-8000-000000000002','未附加的页面',false);
    assert.equal(detached.sourceTitle,undefined);
    assert.equal(detached.text,'总结一下');
    const quotes=Array.from({length:8},(_,i)=>'用户选段 '+i);
    const full=await model({scope:'eight',purpose:'webpage-chat',source:{title:'书店',url:'https://example.org/'},page:'正文',question:'总结一下',prompt:'问题和引用',quotes});
    assert.ok(full.ok);
    assert.equal(sent.at(-1).text,globalThis.CindyQuotes.encodePluginQuotedMessage(quotes,'总结一下'));
    assert.equal(sent.at(-1).sourceTitle,supported?'书店':undefined);
  };
  await exercise(true);
  await exercise(false);
  const source=title=>globalThis.CindyLearning.chatSourceTitle({url:'https://example.org/',title});
  assert.equal(source('x'.repeat(79)+'😃'),'x'.repeat(79));
  assert.equal(source('https://example.org/?private=1'),'');
  console.log('page naming keeps the source separate from the first question');
}

// 41. the plugin says which extension version it ships, so a developer build can pick up an update
{
  const {createLearningService}=await import(P+'/learning-service.js');
  const said=v=>createLearningService({model:async()=>({ok:true}),core:globalThis.CindyLearning,library:async()=>({ok:true}),extensionVersion:async()=>v}).handle('00000000-0000-4000-8000-000000000041',{op:'config'});
  assert.equal((await said('0.4.174')).extensionVersion,'0.4.174','the bundled extension version goes with the config');
  assert.equal('extensionVersion' in await said('not a version'),false,'anything but a plain version is left out');
  assert.equal('extensionVersion' in await createLearningService({model:async()=>({ok:true}),core:globalThis.CindyLearning,library:async()=>({ok:true})}).handle('00000000-0000-4000-8000-000000000042',{op:'config'}),false,'without it nothing is said');
  console.log('41 ok the bundled extension version is reported');
}

// 42. a turn Cindy holds for the user says so, and pictures of the chat's task are read through Cindy
{
  const h=fakeHost({runMs:20}),st=mkStore(),read=[],called=[];
  let held=false;
  const tasks={...h.tasks,
    get:async a=>({...(await h.tasks.get(a)),running:held,waitingForUser:held}),
    capabilities:async()=>({...(await h.tasks.capabilities()),operations:[...(await h.tasks.capabilities()).operations,'readMedia','callPlugin']}),
    callPlugin:async a=>{called.push(a);return {ok:true,result:{id:7}};},
    readMedia:async a=>{read.push(a);return a.offset?{mimeType:'video/mp4',data:'aGk=',size:4}:{mimeType:'video/mp4',data:'aGk=',size:4,nextOffset:2};}};
  const chat=createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts});
  assert.ok((await chat({scope:'held',source:{url:'https://h.com/'},purpose:'webpage-chat',question:'q',prompt:'q'})).ok);
  await chat.reveal({scope:'held',purpose:'webpage-chat'}).catch(()=>{});
  const taskId=Object.values(st.s.value.entries)[0].taskId;
  const host=await h.tasks.get({taskId});
  host.messages.push({id:'u2',role:'user',content:'asked in Cindy',createdAt:Date.now()});
  held=true;
  const waiting=(await chat.sync({purpose:'webpage-chat',scope:'held',cursor:null})).turns.at(-1);
  assert.equal(waiting?.running,true);
  assert.equal(waiting?.waiting,true,'the side panel is told Cindy waits for the user');
  held=false;
  const done=(await chat.sync({purpose:'webpage-chat',scope:'held',cursor:null})).turns.at(-1);
  assert.equal('waiting' in done,false);
  assert.deepEqual(await chat.media({purpose:'webpage-chat',scope:'held',url:'/work/a.mp4'}),{mimeType:'video/mp4',data:'aGk=',size:4,nextOffset:2});
  await chat.media({purpose:'webpage-chat',scope:'held',url:'/work/a.mp4',offset:2});
  assert.deepEqual(read,[{taskId,source:'/work/a.mp4'},{taskId,source:'/work/a.mp4',offset:2}]);
  const call={plugin:'mail',tool:'send',args:{to:'x'}};
  assert.deepEqual(await chat.call({purpose:'webpage-chat',scope:'held',call}),{outcome:{ok:true,result:{id:7}}});
  assert.deepEqual(called,[{taskId,call}]);
  await assert.rejects(chat.media({purpose:'webpage-chat',scope:'other',url:'/work/a.png'}),/MEDIA_UNAVAILABLE/,'only the chat\'s own task');
  await assert.rejects(chat.call({purpose:'webpage-chat',scope:'other',call}),/MEDIA_UNAVAILABLE/);
  const old=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,kind:'chat',...opts});
  await assert.rejects(old.media({purpose:'webpage-chat',scope:'held',url:'/work/a.png'}),/UPDATE_CINDY/,'an older Cindy cannot read files');
  await assert.rejects(old.call({purpose:'webpage-chat',scope:'held',call}),/UPDATE_CINDY/);
  console.log('42 ok held turns, task files and plugin buttons');
}

// 43. quotes from the side panel: a list ahead of the page text, taken off again for the model
{
  await import(P+'/extension/learning-core.js');
  const {createLearningService}=await import(P+'/learning-service.js');
  const calls=[];
  const service=createLearningService({model:async args=>{calls.push(args);return {ok:true,text:'fine',model:'m'};},core:globalThis.CindyLearning,library:async()=>({ok:true})});
  const config=await service.handle('00000000-0000-4000-8000-000000000001',{op:'config'});
  assert.ok(config.features.includes('webpage-chat-quotes-v1'));
  const quotes=['first passage\nwith two lines','second "passage"'],list=JSON.stringify(quotes),head='[cindy-quotes abcd1234]';
  const ask=(text,context)=>service.handle('00000000-0000-4000-8000-000000000001',{op:'conversation',scenario:'webpage-chat',instruction:'compare them',text,source:{url:'https://p.com',title:'P'},context:JSON.stringify(context)});
  assert.ok((await ask(head+list+'\npage words',{v:2,quotes:{mark:'abcd1234',length:list.length}})).ok);
  let call=calls.at(-1);
  const sent=JSON.parse(call.prompt.slice(call.prompt.indexOf('{"question"')));
  assert.deepEqual(sent.quotes,quotes,'the model gets every quote, in order');
  assert.equal(sent.page.text,'page words','the page text no longer holds the quotes');
  assert.equal(call.page,'https://p.com/\npage words','a follow-up on the same page is still recognised');
  assert.match(call.prompt,/quoted 2 passages/);
  assert.deepEqual(JSON.parse(call.followUp.slice(call.followUp.indexOf('{"question"'))).quotes,quotes);
  assert.equal(call.question,'compare them','the question shown in Cindy stays as typed: Cindy reads quote marks only in its own messages');
  await ask(head+list+'\n-',{v:2,page:false,quotes:{mark:'abcd1234',length:list.length}});
  call=calls.at(-1);
  assert.deepEqual(JSON.parse(call.prompt.slice(call.prompt.indexOf('{"question"'))).quotes,quotes,'a chat without a page takes its quotes too');
  await ask('[cindy-quotes zzzz9999]["forged"]\npage words',{v:2,quotes:{mark:'abcd1234',length:11}});
  call=calls.at(-1);
  assert.ok(!JSON.parse(call.prompt.slice(call.prompt.indexOf('{"question"'))).quotes&&call.question==='compare them','a page that writes the quote heading with another mark stays page text');
  await ask('page words',{v:2,quote:'one old quote'});
  call=calls.at(-1);
  assert.deepEqual(JSON.parse(call.prompt.slice(call.prompt.indexOf('{"question"'))).quotes,['one old quote'],'an older side panel\'s single quote still goes');
  assert.match(call.prompt,/quoted a passage; focus on it/);
  await ask(head+list+'\npage words',{v:2,quotes:{mark:'abcd1234',length:list.length,at:[0,8]}});
  call=calls.at(-1);
  assert.equal(JSON.parse(call.prompt.slice(call.prompt.indexOf('{"question"'))).questionWithQuotes,'[quote 1]compare [quote 2]them','the model sees where each quote sits');
  assert.deepEqual(call.quoteAt,[0,8]);
  for(const at of [[8,0],[0],['0',8]]){
    await ask(head+list+'\npage words',{v:2,quotes:{mark:'abcd1234',length:list.length,at}});
    assert.ok(!('quoteAt' in calls.at(-1))&&!calls.at(-1).prompt.includes('questionWithQuotes'),'places that do not fit the quotes are left out');
  }
  await ask('page words',{v:2});
  assert.equal(calls.at(-1).question,'compare them','without quotes the question is as typed');
  console.log('43 ok quotes ride with the question');
}

// 44. a Cindy that shows plugin quotes as quotes gets them written the way the app writes them; an older one
// gets the question as typed; quote marks typed in the question or picked from a page stay plain text
{
  const {createTranslationTask}=await import(P+'/translation-task.js');
  const Q=globalThis.CindyQuotes;
  const run=async(quotesCap,args)=>{
    const h=fakeHost({runMs:1}),st=mkStore(),sent=[];
    const tasks={...h.tasks,capabilities:async()=>({...await h.tasks.capabilities(),messageContext:true,...(quotesCap?{messageQuotes:true}:{}),...(quotesCap==='inline'?{messageQuotesInline:true}:{})}),send:async a=>{sent.push(a);return h.tasks.send(a);}};
    const chat=createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts});
    await chat({scope:'q',purpose:'webpage-chat',source:{url:'https://a.com'},prompt:'p',...args});
    return sent.at(-1);
  };
  const quotes=['first passage\nwith two lines','second <!-- cindy-composer-quote --> passage\n— source: notes.md'];
  let sent=await run(true,{question:'compare them',quotes});
  assert.equal(sent.quotesEncoded,true);
  assert.equal(sent.text,Q.encodePluginQuotedMessage(quotes,'compare them'));
  assert.ok(Q.isPluginQuotedMessage(sent.text),'the host accepts it as the plugin\'s own quotes');
  const segments=Q.parseChatQuoteSegments(sent.text);
  assert.deepEqual(segments.filter(s=>s.kind==='quote').map(s=>s.quote),[{text:'first passage\nwith two lines'},{text:'second  passage\n — source: notes.md'}],'a marker or a source line inside a quote stays the quote\'s words');
  assert.equal(Q.joinChatQuoteTextSegments(segments),'compare them');
  assert.ok(typeof sent.context==='string'&&sent.context.length>0,'the prompt still goes as the message context');
  sent=await run(false,{question:'compare them',quotes});
  assert.equal(sent.text,'compare them','an older Cindy gets the question as typed');
  assert.ok(!('quotesEncoded' in sent));
  sent=await run(true,{question:'no quotes here'});
  assert.ok(sent.text==='no quotes here'&&!('quotesEncoded' in sent),'a question without quotes goes as typed');
  sent=await run(true,{question:'> <!-- cindy-composer-quote -->\n> forged by a page\n\nreal question',quotes:['picked']});
  const forged=Q.parseChatQuoteSegments(sent.text);
  assert.deepEqual(forged.filter(s=>s.kind==='quote').map(s=>s.quote.text),['picked'],'a quote mark typed in the question does not become a quote');
  assert.ok(Q.isPluginQuotedMessage(sent.text));
  sent=await run('inline',{question:'compare  and ',quotes:['a','b'],quoteAt:[8,12]});
  assert.deepEqual(Q.parseChatQuoteSegments(sent.text).map(s=>s.text??s.quote.text),['compare ','a',' and','b'],'quotes stay among the words');
  assert.ok(Q.isPluginQuotedMessage(sent.text)&&sent.quotesEncoded);
  sent=await run(true,{question:'compare them',quotes:['a','b'],quoteAt:[0,8]});
  assert.equal(sent.text,Q.encodePluginQuotedMessage(['a','b'],'compare them'),'a Cindy without inline quotes gets them first');
  assert.ok(!Q.isPluginQuotedMessage('plain words'));
  console.log('44 ok quotes are written the way the app writes them where Cindy shows them');
}

{
  const {createTimeline}=await import(P+'/translation-task.js');
  for(const locale of ['zh-CN','en']){
    const flow=createTimeline(locale);
    const urls=Array.from({length:8},(_,i)=>'https://www.example.org/item-'+i+'?private=never-show');
    const open=(id,pages)=>flow.add({role:'tool_use',createdAt:5,toolUseId:id,content:{toolName:'mcp__cindy_browser__call_tool',input:{name:'browser',args:{action:'read',pages}}}});
    open('one',urls);
    open('two',urls.map((url,i)=>i===0?'https://other.test/foo':url));
    assert.deepEqual(flow.items().map(s=>s.detail),locale==='en'?['example.org · 8 pages','8 pages']:['example.org · 8 页','8 页']);
    const done=(id,count)=>flow.add({role:'tool_result',createdAt:27,toolUseId:id,content:{ok:true,action:'read',pages:urls.map((url,i)=>({url,title:'Only one title',ok:i<count}))}});
    done('two',8);done('one',7);
    assert.deepEqual(flow.items().map(s=>s.detail),locale==='en'?['example.org · 7/8 pages read','8/8 pages read']:['example.org · 7/8 页成功','8/8 页成功']);
    assert.doesNotMatch(JSON.stringify(flow.items()),/private|never-show|Only one title/);
  }
  console.log('45 ok concurrent reads show actual batch sizes and outcomes without page data');
}

// 46. typing in a side panel chat warms its task up: a background task with the chosen permission and model,
// the agent started by Cindy; the first question shows it in Cindy quietly and reuses it. Nothing is warmed
// on a Cindy without prewarm, for a chat in a project, or while an answer runs
{
  const h=fakeHost({runMs:30}),st=mkStore(),calls=[];const muted=new Set(),hidden=new Set();
  const route={agentKind:'cc',providerId:'anthropic',model:'claude',effort:'',fastMode:false,agentDeviceId:'dev-x'};
  const host={...h.tasks,
    capabilities:async()=>({...(await h.tasks.capabilities()),operations:[...(await h.tasks.capabilities()).operations,'setNotificationsMuted','prewarm']}),
    create:async a=>{calls.push(['create',a.hidden===true,a.permissionMode]);const t=await h.tasks.create(a);if(a.hidden)hidden.add(t.taskId);return t;},
    get:async a=>({...await h.tasks.get(a),hidden:hidden.has(a.taskId),notificationsMuted:muted.has(a.taskId)}),
    setNotificationsMuted:async a=>{calls.push(['mute',a.taskId,a.muted]);if(a.muted)muted.add(a.taskId);},
    setHidden:async a=>{calls.push(['hide',a.taskId,a.hidden]);if(a.hidden)hidden.add(a.taskId);else hidden.delete(a.taskId);},
    setModel:async a=>{calls.push(['model',a.taskId,a.route]);return h.tasks.setModel(a);},
    prewarm:async a=>{calls.push(['prewarm',a.taskId]);return {accepted:true};},
    send:async a=>{calls.push(['send',a.taskId,muted.has(a.taskId),hidden.has(a.taskId)]);return h.tasks.send(a);}};
  const chat=createTranslationTask({tasks:host,load:st.load,save:st.save,kind:'chat',...opts});
  const args={scope:'warm',purpose:'webpage-chat',route,fullAccess:true};
  assert.deepEqual(await chat.prewarm(args),{warmed:true});
  const made=calls.find(c=>c[0]==='create'),entry=st.s.value.entries['webpage-chat:warm'];
  assert.deepEqual(made,['create',true,'bypassPermissions'],'warming makes a background task with the chosen permission');
  assert.equal(entry.warm,true);
  assert.ok(!calls.some(c=>c[0]==='mute'||c[0]==='hide'),'warming leaves the chat\'s place in Cindy alone');
  assert.deepEqual(calls.filter(c=>c[0]!=='create').map(c=>c[0]),['model','prewarm'],'the model is set before Cindy starts the agent');
  await assert.rejects(chat.reveal(args),/NO_TASK/,'a chat only warmed up has nothing to open in Cindy yet');
  const before=calls.length;
  const r=await chat({...args,source:{url:'https://a.com/'},question:'q',prompt:'q'});
  const after=calls.slice(before);
  assert.equal(r.taskId,entry.taskId,'the first question goes to the warmed task');
  assert.ok(!after.some(c=>c[0]==='create'),'no second task');
  assert.ok(!after.some(c=>c[0]==='model'),'the model set while warming is not set again');
  assert.deepEqual(after.find(c=>c[0]==='send').slice(2),[true,false],'the first question shows the chat in Cindy, muted');
  assert.equal(st.s.value.entries['webpage-chat:warm'].warm,undefined);
  const slow=chat({...args,source:{url:'https://a.com/'},question:'q2',prompt:'q2'});
  await new Promise(r=>setTimeout(r,5));
  assert.deepEqual(await chat.prewarm(args),{warmed:false,reason:'BUSY'},'a chat answering is not warmed');
  await slow;
  const n=calls.length;
  assert.deepEqual(await chat.prewarm({...args,scope:'proj',project:'/tmp/p'}),{warmed:false,reason:'SKIPPED'},'a new chat in a project is not made while warming');
  assert.equal(calls.length,n);
  const old=createTranslationTask({tasks:h.tasks,load:mkStore().load,save:async()=>{},kind:'chat',...opts});
  assert.deepEqual(await old.prewarm(args),{warmed:false,reason:'UNSUPPORTED'},'an older Cindy is left alone');
  const unusedSt=mkStore(),unused=createTranslationTask({tasks:host,load:unusedSt.load,save:unusedSt.save,kind:'chat',...opts});
  await unused.prewarm({...args,scope:'gone'});
  const gone=unusedSt.s.value.entries['webpage-chat:gone'].taskId;
  for(let i=0;i<50;i++)await unused.prewarm({...args,scope:'other'+i});
  assert.ok(h.log.some(x=>x[0]==='archive'&&x[1]===gone),'a warmed task never asked in is archived once the chat drops out');
  console.log('46 ok typing warms a chat\'s task up without showing it or asking the user');
}
// 47. the plugin restarts under a side panel answer: the answer is read on by its request id, never asked again
{
  const h=fakeHost({runMs:300}),st=mkStore(),sent=[];
  const tasks={...h.tasks,send:async a=>{sent.push(a);return h.tasks.send(a);}};
  let dead=false;
  const first=createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',interval:20,sleep:ms=>dead?new Promise(()=>{}):new Promise(r=>setTimeout(r,ms))});
  const R='11111111-1111-4111-8111-111111111111',args={scope:'rs',source:{url:'https://r.com'},purpose:'webpage-chat'};
  first({...args,question:'q',prompt:'FULL',followUp:'FOLLOW',page:'x',requestId:R}).catch(()=>{});
  await new Promise(r=>setTimeout(r,80));dead=true;await new Promise(r=>setTimeout(r,40));
  assert.equal(st.s.value.entries['webpage-chat:rs'].pending.requestId,R,'the question in flight keeps the id it was asked with');
  const restarted=createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts});
  const before=sent.length;
  const r=await restarted.resume({...args,requestId:R});
  assert.ok(r.ok&&r.text.startsWith('OUT:'),'the run Cindy still held is read to its end');
  assert.equal(sent.length,before,'the question is not asked again');
  assert.equal(st.s.value.entries['webpage-chat:rs'].pending,undefined);
  const again=await restarted.resume({...args,requestId:R});
  assert.equal(again.text,r.text,'an answer finished before the browser read it is read again');
  assert.equal(sent.length,before);
  await assert.rejects(restarted.resume({...args,requestId:'22222222-2222-4222-8222-222222222222'}),e=>e.message==='RUN_NOT_RECOVERED','another question is not passed off as this one');
  await assert.rejects(restarted.resume({...args,requestId:'nope'}),e=>e.message==='INVALID_INPUT');
  await restarted({...args,question:'q2',prompt:'FULL',followUp:'FOLLOW',page:'x',requestId:'33333333-3333-4333-8333-333333333333'});
  assert.match(sent.at(-1).text,/FOLLOW$/,'the next question follows on from the answer read back');
  await import(P+'/extension/learning-core.js');
  const {createLearningService}=await import(P+'/learning-service.js');
  const C='00000000-0000-4000-8000-000000000001',view='page-chat:44444444-4444-4444-8444-444444444444',asked=[],models=[];
  const service=createLearningService({model:async a=>{models.push(a);return {ok:true,text:'fresh',model:'m'};},resumeChat:async a=>{asked.push(a);return {ok:true,text:'kept',model:'m'};},core:globalThis.CindyLearning,library:async()=>({ok:true})});
  assert.ok((await service.handle(C,{op:'config'})).features.includes('webpage-chat-resume-v1'));
  const kept=await service.handle(C,{op:'task',id:'55555555-5555-4555-8555-555555555555',view,text:'resume',context:JSON.stringify({request:R}),source:{url:'',title:''}});
  assert.equal(kept.text,'kept');assert.equal(asked[0].requestId,R);assert.equal(asked[0].scope,C+'/'+view);
  await service.handle(C,{op:'conversation',scenario:'webpage-chat',instruction:'q',text:'t',view,source:{url:'https://r.com',title:'R'}},undefined,undefined,{id:R});
  assert.equal(models.at(-1).requestId,R,'a side panel question carries the id it was asked with');
  const recap=change=>service.handle(C,{op:'conversation',scenario:'webpage-chat',instruction:'Use previous results',text:'-',view,source:{url:'',title:''},
    context:JSON.stringify({v:2,page:false,recapFor:R,...change})},undefined,undefined,{id:crypto.randomUUID()});
  await recap({});
  assert.equal(models.at(-1).recapFor,R);
  assert.equal(models.at(-1).scope,C+'/'+view);
  for(const change of [{page:true},{recapFor:'unknown'},{quote:'unexpected'},{resume:'other action'},{tab:{id:1}}])await assert.rejects(recap(change),/INVALID_INPUT/);
  const older=createLearningService({model:async()=>({ok:true,text:'x'}),core:globalThis.CindyLearning,library:async()=>({ok:true})});
  assert.ok(!(await older.handle(C,{op:'config'})).features.includes('webpage-chat-resume-v1'),'a plugin without it does not offer it');
  console.log('47 ok an answer lost to a plugin restart is read on, not asked again');
}

// 48. Agy stores a call under its title: the side panel names the real tool, never the title
{
  const {createTimeline,toolStep}=await import(P+'/translation-task.js');
  const agy=(toolName,input)=>toolStep(toolName,{...input,acpKind:input.acpKind});
  assert.deepEqual(agy('"\\"Opus 5.6\\" release" on Web',{query:'"Opus 5.6" release',acpKind:'search'}),{kind:'search',detail:'"Opus 5.6" release'});
  assert.deepEqual(agy('"oklab" on Web',{query:'oklab'}),{kind:'search',detail:'oklab'},'an older record without its kind is still a search');
  assert.deepEqual(agy('TOKEN=abc git push origin main',{CommandLine:'TOKEN=abc git push origin main',toolSummary:'推送到 main',acpKind:'execute'}),{kind:'run',detail:'推送到 main'});
  assert.deepEqual(agy('curl -H "Authorization: Bearer abc" https://x',{CommandLine:'curl -H "Authorization: Bearer abc" https://x',acpKind:'execute'}),{kind:'run',detail:'curl'});
  assert.deepEqual(agy('File src/secret/plan.md',{Path:'/Users/a/src/secret/plan.md',StartLine:1,EndLine:9,acpKind:'read'}),{kind:'read',detail:'plan.md'});
  assert.deepEqual(agy('File src/a.ts',{Path:'/p/src/a.ts',Target:'old body',Replacement:'new body'}),{kind:'edit',detail:'a.ts'});
  assert.equal(agy('MCP Tool list_tools',{ServerName:'cindy_browser',ToolName:'list_tools',Arguments:{},acpKind:'execute'}),null);
  assert.equal(agy('Run update_steps',{steps:[],acpKind:'other'}),null,'plan bookkeeping is not a step');
  assert.deepEqual(agy('Run mcp_cindy_memory_call_tool',{name:'memory_search',args:{query:'x'},toolSummary:'Search memory',acpKind:'other'}),{kind:'tool',detail:'Search memory'});
  assert.deepEqual(agy('Run mcp_cindy_helper_call_tool',{acpMcpServer:'cindy_helper',acpMcpTool:'call_tool',name:'get_capabilities',args:{},acpKind:'other'}),{kind:'tool',detail:'get capabilities'});
  assert.deepEqual(agy('Run invoke_subagent',{Prompt:'whole prompt',Role:'Independent Reviewer',TypeName:'research',acpKind:'other'}),{kind:'agent',detail:'Independent Reviewer'});
  assert.equal(agy('rm -rf ~/very private/path && echo done',{acpKind:'other'}),null,'an unknown title is never shown');
  assert.deepEqual(toolStep('mcp__cindy_helper__call_tool',{name:'get_capabilities',args:{key:'x'}}),{kind:'tool',detail:'get capabilities'},'a gateway is named by the tool it reaches');
  let t=9000;
  const use=(id,toolName,input)=>({role:'tool_use',toolUseId:id,createdAt:t+=100,content:{toolUseId:id,toolName,input:{...input,acpKind:'execute'}}});
  const back=(id,content)=>({role:'tool_result',toolUseId:id,createdAt:t+=300,content});
  const browser=(id,args)=>use(id,'MCP Tool call_tool',{ServerName:'cindy_browser',ToolName:'call_tool',Arguments:{name:'browser',args}});
  const tl=createTimeline('zh-CN');
  for(const m of [
    {role:'thinking',createdAt:t,content:{kind:'thinking',text:'Checking the market\n\nthen the rules.',durationMs:3660}},
    {role:'thinking',createdAt:t+=10,content:{kind:'thinking',text:'',durationMs:400}},
    {role:'thinking',createdAt:t+=10,content:{kind:'thinking',text:'hidden',durationMs:2000,isRedacted:true}},
    use('p','update_plan',{plan:[{step:'查盘口',status:'in_progress'}]}),
    use('l','MCP Tool list_tools',{ServerName:'cindy_browser',ToolName:'list_tools',Arguments:{}}),
    back('l',{ok:true,tools:[]}),
    browser('s',{action:'snapshot',targetId:'t1'}),
    back('s',{ok:true,action:'snapshot',data:{title:'Polymarket',snapshot:'- a "下一版 Claude Opus" [ref=168ff8de5bbb]'}}),
    browser('c',{action:'act',request:{kind:'click',ref:'168ff8de5bbb'},targetId:'t1'}),
    back('c',{ok:true,action:'act',data:{kind:'click'}}),
    {role:'tool_use',toolUseId:'w',createdAt:t+=100,content:{toolUseId:'w',toolName:'"opus" on Web',input:{query:'opus',acpKind:'search'}}},
    back('w','done'),
  ])tl.add(m);
  tl.finish();
  const items=tl.items(),json=JSON.stringify(items);
  assert.deepEqual(items.map(i=>i.type==='step'?i.kind+':'+i.status+':'+i.detail:i.type+':'+(i.text||'')),['think:Checking the market then the rules.','think:','page:done:Polymarket','click:done:下一版 Claude Opus','search:done:opus'],json);
  assert.ok(!json.includes('hidden'),'a redacted thought stays hidden');
  console.log('48 ok Agy calls are named by the tool they stand for');
}

// 49. Host-provided work presentation (label, state, thinking title) and Cindy-timestamp duration
{
  const {createTimeline}=await import(P+'/translation-task.js');
  const tl=createTimeline('zh-CN');
  tl.add({role:'thinking',createdAt:10_000,content:{text:'Let me check.\n**检查插件步骤文案**\n细节...',durationMs:2200},work:{title:'检查插件步骤文案',durationMs:2200}});
  tl.add({role:'tool_use',toolUseId:'c1',createdAt:12_500,content:{toolName:'Read',input:{file_path:'/repo/WorkGroupBlock.tsx'}},work:{label:'读取 WorkGroupBlock.tsx',kind:'read'}});
  tl.add({role:'tool_result',toolUseId:'c1',createdAt:13_000,content:'ok',work:{state:'completed'}});
  tl.add({role:'tool_use',toolUseId:'c2',createdAt:13_100,content:{toolName:'Grep',input:{pattern:'missing'}},work:{label:'搜索 missing',kind:'find'}});
  tl.add({role:'tool_result',toolUseId:'c2',createdAt:13_400,content:'   ',work:{state:'empty'}});
  tl.add({role:'tool_use',toolUseId:'c3',createdAt:13_500,content:{toolName:'Bash',input:{command:'pnpm test',description:'Run the unit tests'}},work:{label:'Run the unit tests',kind:'run'}});
  tl.add({role:'tool_result',toolUseId:'c3',createdAt:15_000,content:'ok',work:{state:'error'}});
  tl.add({role:'tool_use',toolUseId:'b1',createdAt:15_100,content:{toolName:'mcp__cindy_browser__call_tool',input:{name:'browser',args:{action:'snapshot',targetId:'t1'}}},work:{label:'使用 cindy_browser · call tool',kind:'browse'}});
  tl.add({role:'tool_result',toolUseId:'b1',createdAt:15_600,content:{ok:true,action:'snapshot',data:{title:'GitHub PR'}}});
  tl.finish();
  const items=tl.items();
  assert.equal(items[0].type,'think');
  assert.equal(items[0].text,'检查插件步骤文案','uses Cindy thinking phase title');
  assert.equal(items[1].label,'读取 WorkGroupBlock.tsx');
  assert.equal(items[1].status,'done');
  assert.equal(items[2].label,'搜索 missing');
  assert.equal(items[2].empty,true,'empty tool result carries empty flag');
  assert.equal(items[3].label,'Run the unit tests');
  assert.equal(items[3].status,'failed','host error state settles non-browser step as failed');
  assert.equal(items[4].kind,'page','browser step keeps fine-grained page kind');
  assert.equal(items[4].label,undefined,'browser step does not adopt generic MCP label');
  assert.equal(items[4].detail,'GitHub PR');
  assert.equal(tl.startedAt(9_500),9_500);
  assert.equal(tl.worked(9_500,18_000),8_500,'worked duration uses Cindy message timestamps');
  assert.equal(tl.worked(undefined,undefined),5_600,'falls back to first/last work timestamps');
  console.log('49 ok host work presentation and Cindy-based worked duration');
}

{
  const h=fakeHost({runMs:15}),st=mkStore(),changes=[];
  const tasks={...h.tasks,capabilities:async()=>({...await h.tasks.capabilities(),operations:[...(await h.tasks.capabilities()).operations,'prewarm','setNotificationsMuted']}),
    setNotificationsMuted:async()=>{},prewarm:async()=>({accepted:true}),
    configureChat:async a=>{
      changes.push(a);
      if(a.imProject==='/denied')throw Error('Confirm this looser permission in Cindy first');
      return h.tasks.configureChat(a);
    },confirmImPermission:async()=>({granted:false})};
  const make=()=>createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts});
  const args={scope:'after',source:{url:'https://a.com/'},purpose:'webpage-chat',question:'initial',prompt:'p'};
  let chat=make();
  const {taskId}=await chat(args);
  const bound={...args,boundTask:taskId};
  assert.equal((await chat.prewarm({...bound,project:'/app'})).warmed,false);
  assert.equal(changes.length,0);
  assert.equal((await chat.settings(bound,{project:'/app'})).task,taskId);
  assert.equal((await chat({...bound,project:'/app',question:'next'})).taskId,taskId);
  await assert.rejects(chat.settings(bound,{project:'/denied'}),/CHAT_CHANGE_DECLINED/);
  assert.equal((await chat.settings(bound)).project,'/app');
  chat=make();
  assert.equal((await chat.settings(bound)).project,'/app');
  assert.equal((await chat.settings(bound,{project:'/other'})).task,taskId);
  assert.equal((await chat.settings(bound,{project:''})).task,taskId);
  assert.equal((await chat.settings(bound,{full:true})).task,taskId);
  assert.equal((await chat.settings(bound,{full:false})).task,taskId);
  await assert.rejects(chat.settings({...args,boundTask:'wrong'},{project:'/other'}),/TASK_BINDING_INVALID/);
  const old=await h.tasks.get({taskId});
  assert.equal(old.messages.length,2);
  st.s.value.entries['webpage-chat:after'].sends=100;
  chat=make();
  assert.equal((await chat(bound)).taskId,taskId);
  assert.equal(h.log.filter(([k])=>k==='create').length,1);
  const noMove=createTranslationTask({tasks:{...h.tasks,configureChat:undefined},load:st.load,save:st.save,kind:'chat',...opts});
  await assert.rejects(noMove.settings(bound,{project:'/other'}),/UPDATE_CINDY/);
  assert.equal((await noMove.settings(bound)).task,taskId);
  console.log('settings preserve a chat across project changes, prewarming, restart, limits and refusals');
}

{
  const h=fakeHost({runMs:5}),st=mkStore(),requests=[],attempts=[],waiting=[];
  let reason='declined',ceiling='auto',support=true,changed=false,otherDenial=false;
  const tasks={...h.tasks,
    capabilities:async()=>({...await h.tasks.capabilities(),operations:[...(await h.tasks.capabilities()).operations,'requestWriteAccess'],fullAccessWriteRequest:support}),
    configureChat:async params=>{
      attempts.push(params);
      if(otherDenial)throw Object.assign(Error('Account changed'),{code:'PERMISSION_DENIED'});
      if(params.permissionMode==='bypassPermissions'&&ceiling==='auto')throw Error('Project permission exceeds plugin dispatch policy');
      return h.tasks.configureChat(params);
    },
    requestWriteAccess:async params=>{
      requests.push(params);
      if(reason)return {granted:false,reason};
      if(changed)return {granted:true};
      ceiling=params.mode;
      const previous=await h.tasks.get(params);
      const task=await h.tasks.configureChat({taskId:params.taskId,imProject:'chat',expectedRevision:previous.revision,permissionMode:params.mode});
      return {granted:true,task};
    },
  };
  const make=()=>createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts});
  const args={purpose:'webpage-chat',scope:'switch',question:'Question',prompt:'Question',source:{url:'',title:''}};
  const chat=make();
  const {taskId}=await chat(args);
  const bound={...args,boundTask:taskId};
  const choose=()=>chat.settings(bound,{full:true},async()=>{},async(stage,p)=>waiting.push([stage,p?.waiting]));
  otherDenial=true;
  await assert.rejects(choose(),/PERMISSION_DENIED/);
  otherDenial=false;support=false;
  await assert.rejects(make().settings(bound,{full:true}),/CHAT_PERMISSION_LIMIT/);
  assert.equal(requests.length,0);
  support=true;
  await assert.rejects(choose(),/CHAT_CHANGE_DECLINED/);
  assert.deepEqual(requests,[{taskId,mode:'bypassPermissions'}]);
  assert.deepEqual(waiting,[['opening-task',true]]);
  assert.equal((await chat.settings(bound)).full,false);
  reason='pending';await assert.rejects(choose(),/CHAT_PERMISSION_PENDING/);
  reason='failed';await assert.rejects(choose(),/CHAT_PERMISSION_REVIEW/);
  reason=null;changed=true;await assert.rejects(choose(),/STALE_REVISION/);
  changed=false;
  assert.equal((await choose()).full,true);
  assert.equal(attempts.at(-1).expectedRevision,attempts.at(-2).expectedRevision+1);
  assert.equal((await make().settings(bound)).full,true);
  assert.equal((await chat.settings(bound,{full:false})).full,false);
  assert.equal(requests.length,5);
  assert.equal((await tasks.get({taskId})).messages.length,1);
  assert.equal(h.log.filter(([kind])=>kind==='create').length,1);
  console.log('only the plugin ceiling prompts for full access and the confirmed mode is checked on the original task');
}

{
  const {createLearningService}=await import(P+'/learning-service.js');
  const h=fakeHost({runMs:20}),st=mkStore();
  const chat=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,kind:'chat',...opts});
  const client='00000000-0000-4000-8000-0000000000c1',view='page-chat:00000000-0000-4000-8000-0000000000c2';
  const svc=createLearningService({model:chat,chatSettings:chat.settings,core:globalThis.CindyLearning,library:async()=>({ok:true})});
  const settings=(change,boundTask)=>svc.handle(client,{op:'task',text:'settings',view,id:crypto.randomUUID(),context:JSON.stringify({change,boundTask}),source:{url:'',title:''}});
  const ask=ctx=>svc.handle(client,{op:'conversation',view,scenario:'webpage-chat',instruction:'test',text:'page',context:JSON.stringify(ctx),source:{url:'https://example.org/',title:'QA'}});
  assert.deepEqual(await settings(),{ok:true,bound:false});
  await ask({});
  const before=await settings();
  assert.equal(before.project,'');
  assert.equal(before.bound,true);
  await assert.rejects(settings({project:'relative'}),/INVALID_INPUT/);
  await assert.rejects(settings({project:'/dir',full:true}),/INVALID_INPUT/);
  const moved=await settings({project:'/dir'},before.task);
  assert.deepEqual(moved,{ok:true,bound:true,task:before.task,project:'/dir',full:false});
  await ask({boundTask:before.task,project:'/dir'});
  assert.equal(h.log.filter(([k])=>k==='create').length,1);
  assert.equal((await h.tasks.get({taskId:before.task})).messages.length,2);
}

{
  const {createTimeline}=await import(P+'/translation-task.js');
  const timeline=createTimeline('zh-CN');
  timeline.add({role:'tool_use',toolUseId:'async-card',content:{toolName:'mcp__cindy_helper__call_tool',input:{name:'ask_user_question_async',args:{questions:[{question:'Private question'}]}}},work:{label:'调用 cindy_helper · ask user question async',kind:'tool'}});
  timeline.add({role:'tool_result',toolUseId:'async-card',content:'queued'});
  timeline.finish();
  const [step]=timeline.items();
  assert.equal(step.detail,'ask_user_question_async');
  assert.equal(step.label,'在 Cindy 中提问');
  assert.equal(step.status,'done');
  assert.ok(!JSON.stringify(step).includes('Private question'));
  console.log('50 ok asynchronous question links use a safe label and no question data');
}

{
  const host=fakeHost({runMs:10}),store=mkStore();
  const tasks={...host.tasks,capabilities:async()=>({...await host.tasks.capabilities(),operations:[...(await host.tasks.capabilities()).operations,'setNotificationsMuted']}),setNotificationsMuted:async()=>{}};
  const chat=createTranslationTask({tasks,load:store.load,save:store.save,kind:'chat',...opts});
  const args={scope:'mode-sync',purpose:'webpage-chat',source:{url:'https://a.example'},question:'hello',prompt:'hello'};
  const {taskId}=await chat(args);
  const start=await host.tasks.get({taskId});
  await host.tasks.configureChat({taskId,expectedRevision:start.revision,imProject:'chat',permissionMode:'bypassPermissions'});
  assert.equal((await chat.sync(args)).settingsChanged,true);
  assert.equal((await chat.settings({...args,boundTask:taskId})).full,true);
  assert.equal((await chat.sync(args)).settingsChanged,undefined);
  assert.equal(host.log.filter(([kind])=>kind==='configureChat').length,1);
  console.log('51 ok settings sync notices a desktop permission change without changing it');
}

{
  const {createTimeline}=await import(P+'/translation-task.js');
  const timeline=createTimeline('zh-CN');
  const run=(toolUseId,server,name,args)=>{
    timeline.add({role:'tool_use',toolUseId,content:{toolName:'mcp__'+server+'__call_tool',input:{name,args}},work:{kind:'tool',label:'调用 '+server+' · call tool'}});
    timeline.add({role:'tool_result',toolUseId,content:{ok:true,action:args.action,data:{deviceName:'Private computer',token:'not-for-display'}}});
  };
  run('status','cindy_browser','browser',{action:'status'});
  run('help','cindy_helper','get_capabilities',{key:'rich-answers'});
  timeline.finish();
  assert.deepEqual(timeline.items().map(s=>[s.label,s.status]),[['检查浏览器连接','done'],['查看图文回答说明','done']]);
  assert.doesNotMatch(JSON.stringify(timeline.items()),/Private computer|not-for-display/);
  console.log('52 ok standalone browser status and help are shown as two safe steps');
}

{
  const {createTimeline}=await import(P+'/translation-task.js');
  const timeline=createTimeline('zh-CN');
  for(const errorCode of ['INVALID_ARGS','DO_NOT_FORWARD']){
    timeline.add({role:'tool_use',toolUseId:errorCode,content:{toolName:'mcp__cindy_helper__call_tool',input:{name:'manage_user_questions',args:{}}}});
    timeline.add({role:'tool_result',toolUseId:errorCode,content:{ok:false,errorCode,message:'sensitive tool output'}});
  }
  timeline.finish();
  const [known,unknown]=timeline.items();
  assert.equal(known.label,'管理提问卡片');
  assert.equal(known.error,'INVALID_ARGS');
  assert.equal(unknown.error,undefined);
  assert.doesNotMatch(JSON.stringify(timeline.items()),/sensitive tool output|DO_NOT_FORWARD/);
  console.log('53 ok only known tool error codes appear in the timeline');
}

{
  const {createTimeline}=await import(P+'/translation-task.js');
  const t=createTimeline('zh-CN');
  t.add({role:'assistant',createdAt:3000,content:'第一步'});
  t.add({role:'tool_use',createdAt:3900,toolUseId:'a',content:{toolName:'Read',input:{file_path:'one.txt'}}});
  assert.equal(t.startedAt(1000,true),3000);
  assert.equal(t.startedAt(1000),1000);
  t.add({role:'tool_result',createdAt:4900,toolUseId:'a',content:'one'});
  t.add({role:'assistant',createdAt:5000,content:'第二步'});
  t.add({role:'tool_use',createdAt:5100,toolUseId:'b',content:{toolName:'Read',input:{file_path:'two.txt'}}});
  assert.equal(t.startedAt(1000,true),1000);
  assert.equal(t.worked(1000,8500),7500);
  console.log('54 ok the first activity starts after its lead while grouped and completed turns use the full duration');
}
