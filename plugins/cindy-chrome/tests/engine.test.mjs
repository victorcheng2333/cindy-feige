import assert from 'node:assert/strict';
const P=process.argv[2]||new URL('../plugin',import.meta.url).pathname;
const {createTranslationTask}=await import(P+'/translation-task.js');
function fakeHost({runMs=200}={}){
  const tasksById=new Map(),runs=new Map(),log=[];let seq=0,active=new Map(),maxParallel=0,overlapSameTask=false;
  const t0=Date.now();
  const tasks={
    capabilities:async()=>({operations:['create','get','send','getRun','readMessages','cancel','setModel','archive','setHidden'],hiddenTasks:true,pluginDefaultModel:true,remoteRoutes:true}),
    create:async a=>{for(const t of tasksById.values())if(t.requestKey===a.requestKey)return {...t};const t={taskId:'t'+(++seq),requestKey:a.requestKey,revision:1,status:'active',title:a.title,messages:[]};tasksById.set(t.taskId,t);log.push(['create',a.requestKey,a.title,a.hidden===true]);return {...t};},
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
  assert.deepEqual(req(agy).route,agy);
  assert.throws(()=>req({...agy,fastMode:true}),/INVALID_INPUT/);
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
// 15. a chat task raised past the plugin's permission is replaced by a new task once
{
  const h=fakeHost({runMs:20}),st=mkStore();
  const send=h.tasks.send;let refused=0;
  h.tasks.send=async a=>{if(a.taskId===firstTask&&!refused++)throw Error('Task permission exceeds plugin dispatch policy');return send(a);};
  let firstTask=null;
  const chat=createTranslationTask({tasks:h.tasks,load:st.load,save:st.save,kind:'chat',...opts});
  const ask=()=>chat({scope:'r16',source:{url:'https://k.com'},purpose:'webpage-chat',question:'q',prompt:'P',followUp:'F',page:'x'});
  firstTask=(await ask()).taskId;refused=0;
  const again=await ask();
  assert.ok(again.ok&&again.taskId!==firstTask,'moved to a new task');
  console.log('15 ok over-permissioned chat task replaced');
}
