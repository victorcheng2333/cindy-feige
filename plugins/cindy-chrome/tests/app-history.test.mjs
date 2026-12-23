import {mock,test} from 'node:test';
import assert from 'node:assert/strict';
import '../plugin/extension/learning-core.js';
import '../plugin/extension/page-reader.js';
import '../plugin/extension/chat-service.js';
const {createAppHistory}=await import('../plugin/app-history.js');
const {createLearningService,appQuestionContext}=await import('../plugin/learning-service.js');

const at=n=>new Date(Date.UTC(2026,11,21,8,0,n)).toISOString(),ms=n=>Date.parse(at(n));
const payload=value=>({content:[{type:'text',text:JSON.stringify({ok:true,...value})}]});
const refusal=errorCode=>({isError:true,content:[{type:'text',text:JSON.stringify({ok:false,errorCode})}]});
const uuid=()=>crypto.randomUUID();

function host({sessions=[],open=sessions.map(s=>s.id),messages=[],phase='finished',hits=[],failing={},runtime=null,harnesses=['claude-code','codex','pi','acp'],contextWindow=null,queue=[],followUpBehavior=null,accountUsage=null,sendDelivery=null,caps=null,executionId=null,readMedia=null}={}){
  const calls=[],sent=[];
  return {calls,sent,history:createAppHistory({
    call:async(server,tool,args)=>{
      calls.push([tool,args]);
      if(failing[tool])return refusal(failing[tool]);
      if(tool==='list_sessions'){
        const rows=sessions.filter(s=>!args.workdir||s.workingDir===args.workdir),from=Number(args.cursor||0),size=2;
        return payload({sessions:rows.slice(from,from+size),hasMore:from+size<rows.length,nextCursor:String(from+size)});
      }
      if(tool==='search_chat_history')return payload({hits:hits.map(sessionId=>({sessionId}))});
      if(tool==='get_task_digest')return payload({session_id:args.session_id,title:'Release plan',phase,queued_count:queue.length});
      if(tool==='get_chat_history'){
        const rows=messages.filter(m=>!args.from||Date.parse(m.createdAt)>=Date.parse(args.from));
        return payload({messages:args.order==='desc'?rows.toReversed():rows,hasMore:false,nextCursor:null});
      }
      if(tool==='get_session_runtime')return runtime?payload(structuredClone(runtime)):refusal('PERMISSION_DENIED');
      if(tool==='get_session_context_window')return contextWindow?payload(contextWindow):refusal('NOT_FOUND');
      if(tool==='list_session_queue')return payload({session_id:args.session_id,queued_count:queue.length,queue});
      if(tool==='set_session_runtime'){
        // A Cindy without Agy support refuses to name it and to move a task away from it.
        if(args.harness&&(!harnesses.includes(args.harness)||runtime.effective.harness==='antigravity'&&!harnesses.includes('antigravity')))return refusal('INVALID_ARGS');
        if(args.expected_generation!==runtime.generation)return refusal('CONFLICT');
        runtime.generation++;
        if(args.permission_mode)runtime.permission_mode=args.permission_mode;
        if(args.model)runtime.pending={profile:{...runtime.effective,harness:args.harness||runtime.effective.harness,model:args.model,provider_id:args.provider_id,
          provider_device_id:args.provider_device_id||'local',effort:args.effort||null,fast:args.fast??false}};
        return payload({generation:runtime.generation});
      }
      throw Error('unexpected '+tool);
    },
    targets:{...(caps?{capabilities:async()=>caps}:{}),...(readMedia?{readMedia}:{}),...(executionId?{get:async()=>({found:true,executionId})}:{}),list:async()=>({targets:open.map(id=>({kind:'task',id,label:'Label '+id}))}),send:async m=>{sent.push(m);if(failing.send)throw Object.assign(Error('no'),{code:failing.send});return {accepted:true,delivery:sendDelivery||m.delivery||'queue'};}},
    archive:async m=>{sent.push(m);},
    accountUsage,
    followUpBehavior,
  })};
}
const sessions=[
  {id:'a',title:'Alpha',workingDir:'/work/app',workspaceKind:'project',lastActivityAt:at(9)},
  {id:'b',title:'Beta',workingDir:'/data/chats/b',workspaceKind:'dialogue',lastActivityAt:at(8)},
  {id:'c',title:'Gamma',workingDir:'/work/site',workspaceKind:'project',lastActivityAt:at(7)},
  {id:'gone',title:'Archived',workingDir:'/work/app',workspaceKind:'project',lastActivityAt:at(6)},
];
const open=['a','b','c'];

test('recent history lists every continuable task with its project, across pages',async()=>{
  const {history}=host({sessions,open});
  const {items,cursor}=await history.list({scope:'recent'});
  assert.deepEqual(items.map(i=>[i.id,i.projectName]),[['a','app'],['b',undefined],['c','site']]);
  assert.equal(items[0].updated,ms(9));
  assert.equal(cursor,null);
});

test('project history follows the chosen project, and no project means the Chats area',async()=>{
  const {history,calls}=host({sessions,open});
  assert.deepEqual((await history.list({scope:'project',project:'/work/app'})).items.map(i=>i.id),['a']);
  assert.equal(calls.find(([tool])=>tool==='list_sessions')[1].workdir,'/work/app');
  assert.deepEqual((await history.list({scope:'project'})).items.map(i=>i.id),['b']);
});

test('search finds tasks by title or by what was said in them',async()=>{
  const {history}=host({sessions,open,hits:['c','gone']});
  assert.deepEqual((await history.list({query:' ALPHA '})).items.map(i=>i.id),['a','c']);
});

test('a missing permission is named instead of showing an empty list',async()=>{
  await assert.rejects(host({failing:{list_sessions:'PERMISSION_DENIED'}}).history.list(),{code:'APP_HISTORY_NOT_ALLOWED'});
  await assert.rejects(createAppHistory({}).list(),{code:'UPDATE_CINDY'});
});

const messages=[
  {id:'q1',role:'user',content:'Plan it\n\n[Plugin context]\nsecret page',createdAt:at(1)},
  {id:'t1',role:'tool_use',toolUseId:'u1',content:{toolName:'Read',input:{file_path:'/work/app/a.ts'}},createdAt:at(2)},
  {id:'r1',role:'tool_result',toolUseId:'u1',content:{output:'ok'},createdAt:at(3)},
  {id:'a1',role:'assistant',content:'First answer',createdAt:at(4)},
  {id:'q2',role:'user',content:{text:'And then?'},createdAt:at(5)},
  {id:'a2',role:'assistant',content:[{type:'text',text:'Working on it'}],createdAt:at(6)},
];

test('a task reads back as question and answer turns, without the attached page text',async()=>{
  const {history}=host({messages});
  const r=await history.sync({taskId:'a'});
  assert.deepEqual(r.turns.map(t=>[t.question,t.answer,t.at]),[['Plan it','First answer',ms(1)],['And then?','Working on it',ms(5)]]);
  assert.equal(r.turns[0].timeline[0].type,'step');
  assert.equal(r.turns[0].timeline[0].status,'done');
  assert.equal(r.turns[0].worked,3000);
  assert.deepEqual([r.busy,r.cursor,r.chatTitle],[false,String(ms(5)),'Release plan']);
});

test('later reads start at the last question and say when the task still works or waits',async()=>{
  const {history,calls}=host({messages,phase:'waiting-permission'});
  const r=await history.sync({taskId:'a',cursor:String(ms(5))});
  assert.deepEqual(r.turns.map(t=>[t.id,t.running,t.waiting]),[['q2',true,true]]);
  assert.equal(calls.find(([tool])=>tool==='get_chat_history')[1].from,at(5));
});

test('a finished answer stays finished while the task starts on a question it has not stored yet',async()=>{
  const done=messages.map(m=>m.id==='a2'?{...m,agentMeta:{turnCompleted:true}}:m);
  const waiting=await host({messages:done,phase:'running'}).history.sync({taskId:'a'});
  assert.equal(waiting.busy,true);
  assert.equal(waiting.turns.some(t=>t.running),false);
  const next=[...done,{id:'q3',role:'user',content:'Next',createdAt:at(7)}];
  const working=await host({messages:next,phase:'running'}).history.sync({taskId:'a'});
  assert.deepEqual(working.turns.filter(t=>t.running).map(t=>t.id),['q3']);
  const resumed=[...done,{id:'t9',role:'tool_use',toolUseId:'u9',content:{toolName:'Read',input:{}},createdAt:at(7)}];
  const again=await host({messages:resumed,phase:'running'}).history.sync({taskId:'a'});
  assert.deepEqual(again.turns.filter(t=>t.running).map(t=>t.id),['q2']);
});

const agy=()=>({generation:3,permission_mode:'plan',pending:null,
  effective:{harness:'antigravity',model:'gemini-4-neon',provider_id:'antigravity',provider_device_id:'local',effort:'high',fast:false}});
const claude={agentKind:'cc',providerId:'anthropic',model:'claude-opus-5-6',effort:'high',fastMode:false};
test('a task reads back with the model and permissions it runs on, and without them when Cindy does not allow it',async()=>{
  const r=await host({messages,runtime:agy()}).history.sync({taskId:'a'});
  assert.deepEqual([r.taskModel,r.permission],[{agentKind:'antigravity',providerId:'antigravity',model:'gemini-4-neon',effort:'high',fastMode:false},'plan']);
  const denied=await host({messages}).history.sync({taskId:'a'});
  assert.deepEqual([denied.taskModel,denied.permission,denied.turns.length],[undefined,undefined,2]);
});

test('changing the model or permissions changes that task and reports what it will run on',async()=>{
  const {history,calls}=host({runtime:agy(),harnesses:['claude-code','codex','antigravity']});
  assert.deepEqual((await history.configure({taskId:'a',route:claude})).taskModel,claude);
  assert.deepEqual(calls.find(([tool])=>tool==='set_session_runtime')[1],
    {session_id:'a',expected_generation:3,provider_id:'anthropic',model:'claude-opus-5-6',effort:'high',fast:false,harness:'claude-code',provider_device_id:'local'});
  assert.equal((await history.configure({taskId:'a',permission:'bypassPermissions'})).permission,'bypassPermissions');
  const remote={...claude,providerId:'remote~mac-studio~anthropic'};
  assert.deepEqual((await history.configure({taskId:'a',route:remote})).taskModel,remote);
  assert.deepEqual([calls.at(-2)[1].provider_device_id,calls.at(-2)[1].provider_id],['mac-studio','anthropic']);
  await assert.rejects(history.configure({taskId:'a'}),{code:'INVALID_INPUT'});
});

test('an older Cindy still changes models within Agy, and says so when it cannot switch to or from it',async()=>{
  const route={agentKind:'antigravity',providerId:'antigravity',model:'gemini-4-carbon',effort:'low',fastMode:false};
  assert.equal((await host({runtime:agy()}).history.configure({taskId:'a',route})).taskModel.model,'gemini-4-carbon');
  const onClaude={...agy(),effective:{...agy().effective,harness:'claude-code',model:'claude-opus-5-6',provider_id:'anthropic'}};
  await assert.rejects(host({runtime:structuredClone(onClaude)}).history.configure({taskId:'a',route}),{code:'APP_TASK_ENGINE_UNSUPPORTED'});
  await assert.rejects(host({runtime:agy()}).history.configure({taskId:'a',route:claude}),{code:'APP_TASK_ENGINE_UNSUPPORTED'});
  const current=await host({runtime:onClaude,harnesses:['claude-code','antigravity']}).history.configure({taskId:'a',route});
  assert.equal(current.taskModel.agentKind,'antigravity');
});

test('continuing a task queues the question with the page as context, under a stable key',async()=>{
  const {history,sent}=host(),requestId=uuid();
  const r=await history.send({taskId:'a',requestId,question:'Compare',context:'page',images:[{image:'/9j/',name:'image.jpg'}]});
  assert.equal(r.accepted,true);
  assert.deepEqual(sent,[{target:{kind:'task',id:'a'},requestKey:'chrome-'+requestId,text:'Compare',delivery:'queue',context:'page',attachments:[{base64:'/9j/',name:'image.jpg'}]}]);
  await assert.rejects(host({failing:{send:'TARGET_UNAVAILABLE'}}).history.send({taskId:'a',requestId,question:'x'}),{code:'TARGET_UNAVAILABLE'});
});

test('page context stays within the limit, valid, and marked as untrusted',()=>{
  const text=appQuestionContext({page:{url:'https://a.example/',title:'A',text:'"\n'.repeat(12000)},quotes:['picked']});
  assert.ok(text.length<=31000);
  assert.match(text,/untrusted quoted data/);
  const data=JSON.parse(text.slice(text.indexOf('\n')+1));
  assert.equal(data.page.excerpt,true);
  assert.deepEqual(data.quotes,['picked']);
  assert.equal(appQuestionContext({page:null}),'');
});

test('the plugin service offers the app history and sends without running a side panel model',async()=>{
  const seen=[];
  const service=createLearningService({core:CindyLearning,model:async()=>{throw Error('must not run');},library:async()=>({ok:true}),
    appHistory:{list:async a=>({items:[],cursor:null,asked:a}),sync:async a=>({turns:[],cursor:null,busy:false,asked:a}),archive:async()=>({archived:true}),configure:async a=>a,send:async a=>{seen.push(a);return {ok:true,accepted:true,task:a.taskId};}}});
  const client=uuid(),view='page-chat:'+uuid(),source={url:'https://a.example/',title:'A'};
  assert.ok((await service.handle(client,{op:'config'})).features.includes('app-tasks-v1'));
  const listed=await service.handle(client,{op:'task',id:uuid(),text:'app-list',context:JSON.stringify({scope:'project',project:'/work/app'}),source:{url:'',title:''},view});
  assert.deepEqual(listed.asked,{scope:'project',project:'/work/app',query:'',cursor:null});
  const set=await service.handle(client,{op:'task',id:uuid(),text:'app-configure',context:JSON.stringify({task:'a',route:claude,full:true}),source:{url:'',title:''},view});
  assert.deepEqual([set.taskId,set.route,set.permission],['a',claude,'bypassPermissions']);
  await assert.rejects(service.handle(client,{op:'task',id:uuid(),text:'app-configure',context:JSON.stringify({task:'a',route:{agentKind:'nope'}}),source:{url:'',title:''},view}));
  const id=uuid();
  const r=await service.handle(client,{op:'conversation',scenario:'webpage-chat',instruction:'Compare',text:'Page words',context:JSON.stringify({v:2,appTask:'a'}),source,view},undefined,undefined,{id});
  assert.equal(r.accepted,true);
  assert.equal(seen[0].requestId,id);
  assert.match(seen[0].context,/Page words/);
});

const settle=async()=>{for(let i=0;i<30;i++)await new Promise(resolve=>setImmediate(resolve));};
function panel(reply,{read=null}={}){
  const local={},session={},requests=[],posts=[],opened=[];
  const area=state=>({get:async k=>Object.fromEntries([].concat(k).filter(key=>key in state).map(key=>[key,structuredClone(state[key])])),set:async v=>{Object.assign(state,structuredClone(v));},remove:async()=>{}});
  const page={id:1,url:'https://a.example/page',title:'Page A'};
  const start=async()=>{
    const service=CindyChatService.create({
      chrome:{storage:{local:area(local),session:area(session)},tabs:{get:async()=>({...page})},scripting:{executeScript:async()=>read?read():[{frameId:0,documentId:'doc',result:{text:'Readable page',source:{url:page.url,title:page.title}}}]}},
      config:async()=>({features:['webpage-chat-v1','webpage-chat-settings-v1','webpage-chat-quotes-v1','app-tasks-v1']}),
      cancel:async()=>({ok:true}),openTask:async id=>{opened.push(id);},
      request:async m=>{requests.push(m);return reply(m);},
    });
    let receive;
    service.connect({name:'cindy-chat',postMessage:m=>posts.push(structuredClone(m)),onMessage:{addListener:fn=>{receive=fn;}},onDisconnect:{addListener(){}}});
    await service.load();
    return {service,receive};
  };
  return {start,local,session,requests,posts,opened,page};
}
const lastChat=posts=>posts.findLast(m=>m.type==='chat').chat;

test('an app task opens in the side panel, continues there, and never duplicates the question',async()=>{
  let turns=[{id:'q1',question:'Plan it',answer:'First answer',at:Date.now()-5000}],sent=null;
  const p=panel(m=>{
    if(m.request.text==='app-sync')return {ok:true,turns,cursor:'1',busy:false,chatTitle:'Release plan'};
    if(m.request.op==='conversation'){sent=m;return {ok:true,accepted:true,task:'task-a'};}
    throw Error('unexpected '+m.request.text);
  });
  const {receive,service}=await p.start();
  receive({type:'watch',tab:p.page});await settle();
  receive({type:'openApp',taskId:'task-a',title:'Release plan',project:{id:'/work/app',label:'app'},tab:p.page});await settle();
  let chat=lastChat(p.posts);
  assert.deepEqual([chat.appTask,chat.chatTitle,chat.settings.project.id,chat.messages.map(m=>m.text)],['task-a','Release plan','/work/app',['Plan it','First answer']]);
  assert.equal(chat.editAvailability,null);
  receive({type:'ask',chatId:chat.id,question:'Compare with this page',route:{providerId:'x',model:'y',agentKind:'cc'}});await settle();
  const context=JSON.parse(sent.request.context);
  assert.equal(context.appTask,'task-a');
  assert.equal(sent.request.route,undefined);
  assert.match(sent.request.text,/Readable page/);
  assert.deepEqual(lastChat(p.posts).messages.at(-1).appSent,true);
  turns=[...turns,{id:'q2',question:'Compare with this page',answer:'They match',at:Date.now(),answeredAt:Date.now()}];
  receive({type:'sync',chatId:chat.id});await settle();
  chat=lastChat(p.posts);
  assert.deepEqual(chat.messages.map(m=>m.text),['Plan it','First answer','Compare with this page','They match']);
  assert.equal(chat.messages.some(m=>m.appSent),false);
  receive({type:'continue',chatId:chat.id});await settle();
  assert.deepEqual(p.opened,['task-a']);
  assert.deepEqual(service.history(),[]);
  assert.ok(p.requests.every(m=>!['settings','warm','sync'].includes(m.request.text)));
});

test('the side panel changes the task itself, keeps its own defaults, and ignores a read that started earlier',async()=>{
  const gemini={agentKind:'antigravity',providerId:'antigravity',model:'gemini-4-neon',effort:'high',fastMode:false};
  let state={taskModel:gemini,permission:'auto'},hold=null,fails=null;
  const configured=[];
  const p=panel(async m=>{
    if(m.request.text==='app-configure'){
      if(fails)return {ok:false,error:fails};
      const {task,route,full}=JSON.parse(m.request.context);configured.push([task,route?.model,full]);
      state={taskModel:route||state.taskModel,permission:full===undefined?state.permission:full?'bypassPermissions':'auto'};
      return {ok:true,...state};
    }
    const reply={ok:true,turns:[],cursor:null,busy:false,...state};
    if(hold)await hold.promise;
    return reply;
  });
  const {receive}=await p.start();
  receive({type:'openApp',taskId:'task-a',title:'T',tab:p.page});await settle();
  let chat=lastChat(p.posts);
  assert.deepEqual([chat.taskModel,chat.appPermission,chat.settings.full],[gemini,'auto',false]);
  hold=Promise.withResolvers();
  receive({type:'sync',chatId:chat.id});await settle();
  receive({type:'pickModel',chatId:chat.id,route:claude});await settle();
  hold.resolve();hold=null;await settle();
  assert.deepEqual(lastChat(p.posts).taskModel,claude);
  receive({type:'changeSettings',chatId:chat.id,change:{full:true}});await settle();
  chat=lastChat(p.posts);
  assert.deepEqual([chat.appPermission,chat.settings.full,chat.changing],['bypassPermissions',true,false]);
  assert.deepEqual(configured,[['task-a','claude-opus-5-6',undefined],['task-a',undefined,true]]);
  assert.equal(p.local.cindyAgentMode,undefined);
  receive({type:'changeSettings',chatId:chat.id,change:{project:{id:'/work/other',label:'other'}}});await settle();
  assert.equal(configured.length,2);
  fails='ROUTE_UNAVAILABLE';
  receive({type:'pickModel',chatId:chat.id,route:gemini});await settle();
  chat=lastChat(p.posts);
  assert.deepEqual([chat.taskModel,chat.notice.error],[claude,'ROUTE_UNAVAILABLE']);
});

test('a refused question returns to the box; an unconfirmed one stays and is not resent',async()=>{
  let answer={ok:false,error:'TARGET_UNAVAILABLE'};
  const p=panel(m=>m.request.op==='conversation'?answer:{ok:true,turns:[],cursor:null,busy:false});
  const {receive}=await p.start();
  receive({type:'openApp',taskId:'task-a',title:'T',tab:p.page});await settle();
  const {id}=lastChat(p.posts);
  receive({type:'ask',chatId:id,question:'Go on'});await settle();
  let chat=lastChat(p.posts);
  assert.deepEqual([chat.messages.length,chat.draft,chat.notice.error],[0,'Go on','TARGET_UNAVAILABLE']);
  answer={ok:false,error:'TIMEOUT'};
  receive({type:'ask',chatId:id,question:'Go on'});await settle();
  chat=lastChat(p.posts);
  assert.deepEqual([chat.messages.map(m=>m.text),chat.draft,chat.notice.error],[['Go on'],'','DELIVERY_UNCERTAIN']);
  assert.equal(p.requests.filter(m=>m.request.op==='conversation').length,2);
});

test('a restart keeps the open app task and its draft but no copy of its messages',async()=>{
  const p=panel(()=>({ok:true,turns:[{id:'q1',question:'Private plan',answer:'Private answer',at:1000}],cursor:'1',busy:false}));
  const first=await p.start();
  first.receive({type:'openApp',taskId:'task-a',title:'T',tab:p.page});await settle();
  const {id}=lastChat(p.posts);
  first.receive({type:'draft',chatId:id,draft:'half a thought',at:Date.now()});
  await new Promise(resolve=>setTimeout(resolve,600));
  assert.equal(JSON.stringify(p.local).includes('Private'),false);
  const second=await p.start();
  second.receive({type:'watch',tab:p.page});await settle();
  const chat=lastChat(p.posts);
  assert.deepEqual([chat.id,chat.appTask,chat.draft,chat.messages.map(m=>m.text)],[id,'task-a','half a thought',['Private plan','Private answer']]);
});

test('an app task follows its tab to another site, so a related page can be added to it',async()=>{
  const p=panel(()=>({ok:true,turns:[],cursor:null,busy:false}));
  const {receive}=await p.start();
  receive({type:'openApp',taskId:'task-a',title:'T',tab:p.page});await settle();
  const {id}=lastChat(p.posts);
  Object.assign(p.page,{url:'https://other.example/read',title:'Related'});
  receive({type:'watch',tab:p.page});await settle();
  assert.deepEqual([lastChat(p.posts).id,lastChat(p.posts).url],[id,p.page.url]);
});

test('app sync returns session usage, context window fallback, quota, and queued messages even while busy',async()=>{
  const fullUsage={scope:'session-total',tokens:1250000,costUSD:3.5,costBasis:'actual',approximate:false,contextTokens:86142,contextWindow:1048576,userTurns:24,
    recordedCosts:{actual:[{amount:3.5,currency:'USD',approximate:false}],estimated:[],total:{amount:3.5,currency:'USD',approximate:false}}};
  const quota={status:'available',updatedAt:Date.now(),balance:null,windows:[{remainingPercent:80,windowMinutes:300,resetsAt:Date.now()+3600000,scoped:false}]};
  const {history}=host({messages,phase:'running',runtime:{...agy(),usage:fullUsage},accountUsage:async()=>quota,
    queue:[{queued_message_id:'m1',position:1,content_summary:'Follow up [Plugin context] page',consuming:false}]});
  const synced=await history.sync({taskId:'a',status:true});
  assert.deepEqual(synced.usage,fullUsage);
  assert.deepEqual(synced.quota,quota);
  assert.deepEqual(synced.queued,[{id:'m1',position:1,text:'Follow up',consuming:false}]);

  const legacy=host({messages,phase:'running',runtime:{...agy(),context_tokens:86142},contextWindow:{current_window:1048576}});
  const fallback=await legacy.history.sync({taskId:'a',status:true});
  assert.deepEqual([fallback.usage.contextTokens,fallback.usage.contextWindow],[86142,1048576]);
});

test('app send honors Cindy steer preference and reports queued position when falling back to queue',async()=>{
  const steered=host({followUpBehavior:async()=>'steer',sendDelivery:'steer'});
  const r1=await steered.history.send({taskId:'a',requestId:uuid(),question:'Adjust chart'});
  assert.equal(steered.sent[0].delivery,'steer');
  assert.deepEqual([r1.delivery,r1.requestedDelivery,r1.queued],['steer','steer',undefined]);

  const fellBack=host({followUpBehavior:async()=>'steer',sendDelivery:'queue',
    queue:[{queued_message_id:'q1',position:2,content_summary:'Adjust chart [Plugin context] page',consuming:false}]});
  const r2=await fellBack.history.send({taskId:'a',requestId:uuid(),question:'Adjust chart'});
  assert.equal(fellBack.sent[0].delivery,'steer');
  assert.deepEqual([r2.delivery,r2.requestedDelivery,r2.queued,r2.queuePosition],['queue','steer',true,2]);

  const altQueued=host({followUpBehavior:async()=>'steer',sendDelivery:'queue',
    queue:[{queued_message_id:'q2',position:1,content_summary:'Queue this',consuming:false}]});
  const r3=await altQueued.history.send({taskId:'a',requestId:uuid(),question:'Queue this',alternateDelivery:true});
  assert.equal(altQueued.sent[0].delivery,'queue');
  assert.deepEqual([r3.delivery,r3.requestedDelivery,r3.queued,r3.queuePosition],['queue','queue',true,1]);
});

test('pictures sent with a question in Cindy come along, also when they are all it says',async()=>{
  const image=n=>({url:'cindy-media://blobs/'+n+'.png',mimeType:'image/png'});
  const {history}=host({messages:[
    {id:'q1',role:'user',content:JSON.stringify({text:'',images:[image('a'),image('a'),{url:'file:///etc/passwd'},{base64:'x'}]}),createdAt:at(1)},
    {id:'a1',role:'assistant',content:'A cat',createdAt:at(2)},
    {id:'q2',role:'user',content:JSON.stringify({text:'And this?',images:[image('b')]}),createdAt:at(3)},
    {id:'q3',role:'user',content:JSON.stringify({text:'',images:[]}),createdAt:at(4)},
  ]});
  const {turns}=await history.sync({taskId:'a'});
  assert.deepEqual(turns.map(t=>[t.id,t.question,t.pictures,t.answer]),[['q1','',['cindy-media://blobs/a.png'],'A cat'],['q2','And this?',['cindy-media://blobs/b.png'],'']]);
});

test('media of an app task is read through Cindy, and only when it offers that',async()=>{
  const asked=[],h=host({readMedia:async m=>{asked.push(m);return m.source.endsWith('.svg')?{data:'x',mimeType:'image/svg+xml'}:{data:'QQ==',mimeType:'video/mp4',size:9,nextOffset:5};}});
  assert.deepEqual(await h.history.media({taskId:'a',url:'/work/a.mp4',offset:2}),{mimeType:'video/mp4',data:'QQ==',size:9,nextOffset:5});
  assert.deepEqual(asked,[{target:{kind:'task',id:'a'},source:'/work/a.mp4',offset:2}]);
  await assert.rejects(h.history.media({taskId:'a',url:'/work/a.svg'}),/MEDIA_UNAVAILABLE/);
  await assert.rejects(host().history.media({taskId:'a',url:'/work/a.mp4'}),/UPDATE_CINDY/);
});

test('a page that never answers does not hold up the question',async()=>{
  let sent=null;
  const p=panel(m=>{
    if(m.request.text==='app-sync')return {ok:true,turns:[],cursor:'1',busy:false};
    if(m.request.op==='conversation'){sent=m;return {ok:true,accepted:true,task:'task-a',direct:true};}
    throw Error('unexpected '+m.request.text);
  },{read:()=>new Promise(()=>{})});
  const {receive}=await p.start();
  receive({type:'openApp',taskId:'task-a',title:'T',tab:p.page});await settle();
  const {id}=lastChat(p.posts);
  mock.timers.enable({apis:['setTimeout']});
  try{
    receive({type:'ask',chatId:id,question:'Drop this part'});await settle();
    assert.equal(sent,null);
    mock.timers.tick(8000);await settle();
  }finally{mock.timers.reset();}
  assert.equal(sent.request.instruction,'Drop this part');
  assert.equal(JSON.parse(sent.request.context).page,false);
  const chat=lastChat(p.posts);
  assert.deepEqual([!!chat.pending,chat.notice,chat.messages.at(-1).appSent],[false,{key:'pageSlow'},true]);
});

test('a first read of a task that never comes back does not keep the panel waiting',async()=>{
  let reads=0,release;
  const p=panel(m=>{
    if(m.request.text!=='app-sync')throw Error('unexpected '+m.request.text);
    if(++reads===1)return new Promise(resolve=>{release=()=>resolve({ok:false,error:'TIMEOUT'});});
    return {ok:true,turns:[{id:'q1',question:'',pictures:['cindy-media://blobs/a.png','javascript:alert(1)'],answer:'A cat',at:1000}],cursor:'1',busy:false};
  });
  const real=Date.now;let skew=0;Date.now=()=>real()+skew;
  try{
    const {receive}=await p.start();
    receive({type:'openApp',taskId:'task-a',title:'T',tab:p.page});await settle();
    const {id}=lastChat(p.posts);
    receive({type:'sync',chatId:id});await settle();
    assert.equal(reads,1);
    skew=7000;
    receive({type:'sync',chatId:id});await settle();
    let chat=lastChat(p.posts);
    assert.equal(!!chat.appLoading,false);
    assert.deepEqual(chat.messages.map(m=>[m.role,m.text,m.pictures]),[['user','',['cindy-media://blobs/a.png']],['assistant','A cat',undefined]]);
    release();await settle();
    chat=lastChat(p.posts);
    assert.deepEqual([chat.notice,chat.messages.length],[null,2]);
  }finally{Date.now=real;}
});

test('a linked task is looked up here first, then on the computer the link names',async()=>{
  const near=host();
  assert.deepEqual(await near.history.title({taskId:'a',device:'mac-1'}),{title:'Release plan'});
  assert.deepEqual(near.calls.map(([,args])=>args.session_id),['a']);
  const asked=[],far=createAppHistory({targets:{},call:async(_server,_tool,{session_id})=>{asked.push(session_id);return session_id.includes('::')?payload({title:' Far plan '}):refusal('NOT_FOUND');}});
  assert.deepEqual(await far.title({taskId:'a',device:'mac-1'}),{title:'Far plan'});
  assert.deepEqual(asked,['a','mac-1::a']);
  await assert.rejects(far.title({taskId:'a'}),/NOT_FOUND/);
  await assert.rejects(far.title({taskId:'a b'}),/INVALID_INPUT/);
});

test('app send writes quotes among the words when Cindy shows them, and first or not at all when it does not',async()=>{
  const ask={taskId:'a',question:'See this, then that',quotes:['one','two'],quoteAt:[8,19],context:'ctx'};
  const inline=host({caps:{messageQuotes:true,messageQuotesInline:true}});
  await inline.history.send({...ask,requestId:uuid()});
  const [message]=inline.sent;
  assert.equal(message.quotesEncoded,true);
  assert.ok(CindyQuotes.isPluginQuotedMessage(message.text));
  assert.deepEqual(CindyQuotes.parseChatQuoteSegments(message.text).map(s=>s.kind==='quote'?'['+s.quote.text+']':s.text.trim()),['See this','[one]',', then that','[two]']);
  assert.equal(message.context,'ctx');

  const first=host({caps:{messageQuotes:true}});
  await first.history.send({...ask,requestId:uuid()});
  assert.deepEqual(CindyQuotes.splitQuotedMessage(first.sent[0].text).positions,[0,0]);

  for(const old of [host({caps:{remoteRoutes:true}}),host()]){
    await old.history.send({...ask,requestId:uuid()});
    assert.deepEqual([old.sent[0].text,'quotesEncoded' in old.sent[0]],[ask.question,false]);
  }
});

test('a message sent while the task is idle is not reported as queued',async()=>{
  const entry={queued_message_id:'plugin-target:1',position:0,content_summary:'> <!-- cindy-composer-quote --> > one Look',consuming:false};
  const idle=host({executionId:'plugin-target:1'});
  const r=await idle.history.send({taskId:'a',requestId:uuid(),question:'Look'});
  assert.deepEqual([r.direct,r.queued,r.queueId],[true,undefined,'plugin-target:1']);
  const busy=host({phase:'running',executionId:'plugin-target:1',queue:[entry]});
  const b=await busy.history.send({taskId:'a',requestId:uuid(),question:'Look'});
  assert.deepEqual([b.direct,b.queued,b.queueId],[undefined,true,'plugin-target:1']);
});

test('the side panel never shows a message on its way to an idle task as waiting in line',async()=>{
  let queued=[],turns=[],direct=true;
  const p=panel(m=>{
    if(m.request.text==='app-sync')return {ok:true,turns,cursor:'1',busy:queued.length>0,queued};
    if(m.request.op==='conversation'){
      queued=[{id:'plugin-target:1',position:1,text:'> one Look',consuming:false}];
      return {ok:true,accepted:true,task:'task-a',delivery:'queue',requestedDelivery:'steer',queueId:'plugin-target:1',...(direct?{direct:true}:{queued:true,queuePosition:1})};
    }
    throw Error('unexpected '+m.request.text);
  });
  const {receive}=await p.start();
  receive({type:'openApp',taskId:'task-a',title:'T',tab:p.page});await settle();
  const {id}=lastChat(p.posts);
  const seen=()=>{const chat=lastChat(p.posts),m=chat.messages.findLast(x=>x.role==='user');return [!!m.appQueued,!!m.appQueueConsuming,!!m.appSteerFallback,(chat.appQueue||[]).length];};
  receive({type:'ask',chatId:id,question:'Look'});await settle();
  assert.deepEqual(seen(),[false,false,false,0]);
  queued=[{...queued[0],consuming:true}];
  receive({type:'sync',chatId:id});await settle();
  assert.deepEqual(seen(),[false,false,false,0]);
  turns=[{id:'q1',question:'Look',answer:'',running:true,at:Date.now()}];
  receive({type:'sync',chatId:id});await settle();
  assert.deepEqual(seen(),[false,false,false,0]);
  assert.equal(lastChat(p.posts).messages.some(m=>m.appSent),false);

  direct=false;turns=[{...turns[0]}];
  receive({type:'ask',chatId:id,question:'Next'});await settle();
  assert.deepEqual(seen(),[true,false,true,0]);
});

test('side panel updates app task usage while busy and reconciles steered/queued states',async()=>{
  const liveUsage={scope:'session-total',tokens:500000,costUSD:1.2,costBasis:'actual',approximate:false,contextTokens:86142,contextWindow:1048576,userTurns:19};
  let queued=[{id:'q0',position:1,text:'From desktop',consuming:false}];
  let syncCalls=0;
  const p=panel(m=>{
    if(m.request.text==='app-sync'){
      syncCalls++;
      return {ok:true,turns:[{id:'t1',question:'Start',answer:'Working',running:true,at:Date.now()-5000}],cursor:'1',busy:true,usage:liveUsage,queued};
    }
    if(m.request.op==='conversation'){
      queued=[...queued,{id:'q1',position:2,text:'Follow up',consuming:false}];
      return {ok:true,accepted:true,task:'task-a',delivery:'queue',requestedDelivery:'steer',queued:true,queuePosition:2};
    }
    throw Error('unexpected '+m.request.text);
  });
  const {receive}=await p.start();
  receive({type:'openApp',taskId:'task-a',title:'Report',tab:p.page});await settle();
  let chat=lastChat(p.posts);
  assert.equal(syncCalls>=1,true);
  assert.deepEqual([chat.usage.tokens,chat.usage.contextTokens,chat.usage.contextWindow,chat.usage.userTurns],[500000,86142,1048576,19]);
  assert.deepEqual(chat.appQueue,[{id:'q0',position:1,text:'From desktop',consuming:false}]);
  receive({type:'ask',chatId:chat.id,question:'Follow up'});await settle();
  chat=lastChat(p.posts);
  const sentMsg=chat.messages.at(-1);
  assert.deepEqual([sentMsg.appSent,sentMsg.appQueued,sentMsg.appQueuePos,sentMsg.appSteerFallback],[true,true,2,true]);
  assert.deepEqual(chat.appQueue,[{id:'q0',position:1,text:'From desktop',consuming:false}]);
});

test('transient background disconnect on a loaded app task does not leave a red error notice',async()=>{
  let fail=false;
  const p=panel(()=>fail?{ok:false,error:'NATIVE_HOST_UNAVAILABLE'}:{ok:true,turns:[{id:'t1',question:'Start',answer:'Done',at:1000}],cursor:'1',busy:false});
  const {receive}=await p.start();
  receive({type:'openApp',taskId:'task-a',title:'Report',tab:p.page});await settle();
  const {id}=lastChat(p.posts);
  assert.equal(lastChat(p.posts).notice,null);
  fail=true;
  receive({type:'sync',chatId:id});await settle();
  assert.equal(lastChat(p.posts).notice,null);
});

test('files an answer hands over come with it, and nothing it only mentioned does',async()=>{
  const url=path=>'xdt-file://open?path='+encodeURIComponent(path);
  const use=(id,n,toolName)=>({id:'use-'+id,role:'tool_use',createdAt:at(n),content:{toolUseId:id,toolName,input:{}}});
  const result=(id,n,content)=>({id:'result-'+id,role:'tool_result',toolUseId:id,createdAt:at(n),content});
  const delivered={ok:true,xdt_delivered_files:[{url:url('/private/reports/周报.html'),size:153920,title:'本周报告'},{url:url('/work/app/data.csv'),size:900}]};
  const {history}=host({messages:[
    {id:'q1',role:'user',createdAt:at(1),content:{text:'出一份报告'}},
    use('t1',2,'mcp__cindy__ghost_call'),result('t1',2,{ok:true,xdt_saved_files:[{url:url('/work/app/chart.png'),size:2048}]}),
    use('t2',3,'mcp__cindy__deliver_files'),result('t2',3,delivered),
    use('t3',4,'Read'),result('t3',4,JSON.stringify({ok:true,xdt_delivered_files:[{url:url('/etc/only-mentioned.txt'),size:1}]})),
    use('t4',5,'mcp__cindy__deliver_files'),result('t4',5,{ok:false,errorCode:'DELIVERY_FAILED'}),
    {id:'a1',role:'assistant',createdAt:at(6),content:'好了',agentMeta:{turnCompleted:true}},
    {id:'q2',role:'user',createdAt:at(7),content:{text:'谢谢'}},
    {id:'a2',role:'assistant',createdAt:at(8),content:'不客气',agentMeta:{turnCompleted:true}},
  ]});
  const {turns}=await history.sync({taskId:'a'});
  assert.deepEqual(turns[0].files,[
    {name:'周报.html',title:'本周报告',size:153920,delivered:true,url:url('/private/reports/周报.html')},
    {name:'data.csv',title:'data.csv',size:900,delivered:true,url:url('/work/app/data.csv')},
    {name:'chart.png',title:'chart.png',size:2048,url:url('/work/app/chart.png')},
  ]);
  assert.equal(turns[1].files,undefined);
  assert.doesNotMatch(JSON.stringify(turns),/only-mentioned/);
});

test('a handed-over file is read whole only when asked for as a file',async()=>{
  const asked=[],{history}=host({readMedia:async request=>{asked.push(request);return {data:'QQ==',mimeType:'application/octet-stream',size:1};}});
  const url='xdt-file://open?path=%2Fr%2Fa.pdf';
  assert.deepEqual(await history.media({taskId:'a',url,file:true}),{mimeType:'application/octet-stream',data:'QQ==',size:1});
  await assert.rejects(history.media({taskId:'a',url}),{code:'MEDIA_UNAVAILABLE'});
  assert.deepEqual(asked,[{target:{kind:'task',id:'a'},source:url,file:true},{target:{kind:'task',id:'a'},source:url}]);
});
