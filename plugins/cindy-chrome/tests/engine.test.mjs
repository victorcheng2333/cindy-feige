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
      run.msgs=msgs;run.taskId=a.taskId;return r;},
    getRun:async a=>{const r=await base.getRun(a);const age=Date.now()-run.at;return {...r,acceptedAt:run.at,...(r.status==='running'&&age>150&&age<300?{waitingForUser:true}:{})};},
    readMessages:async a=>{const own=(await base.readMessages(a)).items;return {items:[...(run?.msgs||[]),...own],nextCursor:null};},
  };
  const chat=createTranslationTask({tasks,load:st.load,save:st.save,kind:'chat',...opts,interval:10,stepEvery:30});
  const reports=[];
  const r=await chat({scope:'w',source:{url:'https://w.com'},purpose:'webpage-chat',question:'q',prompt:'q'},{progress:async(stage,detail)=>{reports.push({stage,...detail});}});
  assert.ok(r.ok);
  assert.deepEqual(r.steps,[{kind:'search',detail:'IANA'},{kind:'edit',detail:'note.txt'}],'earlier turns and bookkeeping tools are left out');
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
  assert.match(sent.at(-1).text,/CONFIRMATION_REQUIRED and was not taken/);
  await new Promise(r=>setTimeout(r,10));
  assert.equal(log.at(-1),'release:string','the tab is given back afterwards');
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
  assert.ok(capped.slice(1).every(i=>i.status==='failed'),'a failed run leaves no step running');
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
