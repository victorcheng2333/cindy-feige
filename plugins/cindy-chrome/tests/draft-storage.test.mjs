import {test} from 'node:test';
import assert from 'node:assert/strict';
import '../plugin/extension/learning-core.js';
import '../plugin/extension/page-reader.js';
import '../plugin/extension/chat-service.js';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(){
  const writes=[],badges=[],saved={cindyChats:Array.from({length:16},(_,n)=>({
    id:'c'+n,url:'chrome://newtab/',created:1000+n,updated:2000+n,draft:'old',
    messages:[{role:'user',text:'question '+n,at:1001+n},{role:'assistant',text:'long text '.repeat(3000),at:1010+n}],
  }))};
  const store=state=>({
    get:async k=>Object.fromEntries([].concat(k).map(key=>[key,structuredClone(state[key])])),
    set:async value=>{Object.assign(state,structuredClone(value));},
  });
  const local=store(saved),session=store({cindyChatTabs:[[1,'c0'],[2,'c1']]});
  let next=null,block=null,reject=false;
  local.set=async data=>{
    writes.push(structuredClone(data));
    const gate=block;block=null;
    if(gate)await gate.promise;
    if(reject){reject=false;throw Error('quota');}
    Object.assign(saved,structuredClone(data));
    next?.resolve();next=null;
  };
  const start=async(options={})=>{
    const service=CindyChatService.create({chrome:{storage:{local,session},tabs:{get:async id=>({id,url:'chrome://newtab/'})}},config:async()=>({features:['webpage-chat-v1']}),cancel:async()=>({ok:true}),
      request:async()=>({ok:true,text:'new answer'}),...options});
    let receive,disconnect;
    service.connect({name:'cindy-chat',postMessage:m=>badges.push(m),onMessage:{addListener:fn=>{receive=fn;}},onDisconnect:{addListener:fn=>{disconnect=fn;}}});
    await service.load();
    return {service,receive,disconnect};
  };
  return {start,writes,saved,badges,
    wait(){next=Promise.withResolvers();return next.promise;},
    block(){block=Promise.withResolvers();return block;},
    fail(){reject=true;},
  };
}

test('new chats inherit the last explicit choice, never a failed change, sync or history visit',async()=>{
  const f=fixture(),tab={id:1,url:'chrome://newtab/'};
  let granted=false,calls=0;
  const {receive,service}=await f.start({config:async()=>({features:['webpage-chat-v1','webpage-chat-settings-v1']}),
    request:async msg=>{
      const {change}=JSON.parse(msg.request.context);
      if(change){
        calls++;
        msg.onProgress({waiting:true});
        if(!granted)return {ok:false,error:'CHAT_CHANGE_DECLINED'};
      }
      return {ok:true,bound:true,project:'',task:msg.chatId,full:change?.full??false};
    }});
  const send=async m=>{receive(m);await tick();};
  await send({type:'watch',tab});
  const choose=(chatId,full)=>send({type:'changeSettings',chatId,change:{full}});
  await choose('c0',true);
  assert.equal(service._chats.get('c0').settings.full,false);
  assert.ok(f.badges.some(m=>m.chat?.confirmingMode));
  assert.equal(f.saved.cindyAgentMode,undefined);
  granted=true;
  await choose('c0',true);
  assert.equal(service._chats.get('c0').settings.full,true);
  assert.equal(f.saved.cindyAgentMode,'full');
  await send({type:'new',tab});
  assert.equal(f.badges.at(-1).chat.settings.full,true);
  const restarted=await f.start();
  restarted.receive({type:'new',tab:{...tab,id:3}});await tick();
  assert.equal(f.badges.at(-1).chat.settings.full,true);
  await send({type:'open',tab,chatId:'c1'});
  assert.equal(service._chats.get('c1').settings.full,false);
  assert.equal(f.saved.cindyAgentMode,'full');
  await choose('c1',false);
  assert.equal(calls,2);
  assert.equal(f.saved.cindyAgentMode,'auto');
  await send({type:'new',tab});
  assert.equal(f.badges.at(-1).chat.settings.full,false);
  assert.equal(service._chats.get('c0').settings.full,true);
});

test('answering from existing results after a reload keeps all composer inputs and ignores stale or repeated clicks',async()=>{
  const f=fixture(),sent=[],tab={id:1,url:'chrome://newtab/'};
  const options={config:async()=>({features:['webpage-chat-v1','webpage-chat-recap-v1','learning-image-v1','webpage-chat-upload-v1']}),
    request:async(msg,id)=>{
      sent.push({msg,id});
      return sent.length===1?{ok:false,error:'CHAT_READ_NO_REPLY'}:{ok:true,text:'From the previous results'};
    }};
  const first=await f.start(options);
  first.receive({type:'watch',tab});await tick();
  first.receive({type:'ask',chatId:'c0',question:'Read these pages'});await tick();
  const done=f.wait();
  first.disconnect();await done;
  const {receive,service}=await f.start(options);
  const send=async(type,payload={})=>{receive({type,chatId:'c0',...payload});await tick();};
  await send('watch',{tab});
  const chat=service._chats.get('c0');
  assert.equal(chat.messages.at(-1).requestId,sent[0].id);
  await send('draft',{draft:'private draft',at:Date.now()});
  await send('addQuote',{text:'private quote'});
  await send('image',{image:{base64:'/9j/AAAA',thumb:'AAAA'}});
  await send('tabs',{tabs:[{id:5,title:'private extra tab',url:'https://example.org/'}]});
  await send('brief',{tabId:1,url:tab.url,enabled:true});
  const recover=recapFor=>send('ask',{recapFor,question:'Use only existing results'});
  await recover(crypto.randomUUID());
  assert.equal(sent.length,1);
  await Promise.all([recover(sent[0].id),recover(sent[0].id)]);
  await recover(sent[0].id);
  assert.equal(sent.length,2);
  assert.equal(sent[1].msg.pageless,true);
  assert.equal(sent[1].msg.tabId,undefined);
  assert.deepEqual(JSON.parse(sent[1].msg.request.context),{v:2,page:false,recapFor:sent[0].id});
  assert.doesNotMatch(JSON.stringify(sent[1].msg.request),/private|example\.org|image|AAAA/);
  assert.equal(chat.draft,'private draft');
  assert.deepEqual(chat.quotes.map(q=>q.text),['private quote']);
  assert.equal(chat.tabs.length,1);
  assert.equal(chat.shots.length,1);
  assert.equal(chat.brief,true);
  assert.equal(chat.messages.at(-1).text,'From the previous results');
});

test('configuration requests share only the current connection and a failed lookup can retry',async()=>{
  const f=fixture(),pending=[];
  let current={};
  const {receive}=await f.start({connection:()=>current,config:()=>{
    const group=Promise.withResolvers();
    pending.push(group);
    return group.promise;
  }});
  receive({type:'config'});receive({type:'config'});await tick();
  assert.equal(pending.length,1);
  current={};receive({type:'config'});await tick();
  assert.equal(pending.length,2);
  pending[0].reject(Error('SESSION_CHANGED'));
  await tick();
  receive({type:'config'});await tick();
  assert.equal(pending.length,2);
  pending[1].resolve({locale:'zh-CN',features:[]});await tick();
  assert.equal(f.badges.filter(m=>m.ok).length,2);
  assert.equal(f.badges.filter(m=>m.error==='SESSION_CHANGED').length,2);
  receive({type:'config'});await tick();
  assert.equal(pending.length,3);
  pending[2].reject(Error('CINDY_DISCONNECTED'));await tick();
  receive({type:'config'});await tick();
  assert.equal(pending.length,4);
  pending[3].resolve({locale:'zh-CN',features:[]});await tick();
  assert.equal(f.badges.at(-1).ok,true);
});

test('typing in a saved conversation persists only drafts and restores the right tabs',async t=>{
  const f=fixture(),{receive,disconnect,service}=await f.start();
  const historySize=JSON.stringify(f.saved.cindyChats).length;
  for(const [id,draft] of [['c0','red'],['c1','blue'],['c0','']]){
    const done=f.wait();
    receive({type:'draft',chatId:id,draft,at:Date.now()});
    await done;
  }
  disconnect();await tick();
  const sizes=f.writes.map(w=>JSON.stringify(w).length);
  t.diagnostic(JSON.stringify({historySize,sizes}));
  assert.ok(sizes.every(size=>size<1024));
  assert.equal(service.updateBlocked(),false);
  const after=await f.start();
  assert.equal(after.service._chats.get('c0').draft,'');
  assert.equal(after.service._chats.get('c1').draft,'blue');
  assert.equal(after.service._chats.get('c2').draft,'old');
  assert.equal(after.service._chats.get('c0').tabId,1);
  assert.equal(after.service._chats.get('c1').tabId,2);
  assert.equal(after.service._chats.get('c2').messages.at(-1).text.length,30000);
});

test('reopening an unchanged chat does not rewrite history and a new tab binding is still restored',async t=>{
  const f=fixture(),{receive,disconnect}=await f.start();
  for(let count=0;count<3;count++){
    receive({type:'watch',tab:{id:1,url:'chrome://newtab/'}});
    await new Promise(resolve=>setTimeout(resolve,310));
  }
  const bytes=f.writes.reduce((total,entry)=>total+JSON.stringify(entry).length,0);
  t.diagnostic(JSON.stringify({opens:3,writes:f.writes.length,bytes}));
  assert.equal(bytes,0);
  assert.equal(f.badges.filter(m=>m.type==='chat').length,6);
  const next=f.wait();
  receive({type:'open',chatId:'c1',tab:{id:1,url:'chrome://newtab/'}});
  await next;
  disconnect();await tick();
  const {service}=await f.start();
  assert.equal(service._chats.get('c1').tabId,1);
  assert.equal(service._chats.get('c0').tabId,null);
});

test('opening and closing empty side panels leaves saved chat contents untouched',async()=>{
  const f=fixture(),{receive,service}=await f.start();
  for(const id of [20,21,22]){
    receive({type:'watch',tab:{id,url:'chrome://newtab/'}});
    await tick();await service.tabClosed(id);
  }
  await new Promise(resolve=>setTimeout(resolve,310));
  assert.deepEqual(f.writes,[]);
  assert.equal(service._chats.size,16);
});

test('opening history refreshes status immediately and rejects timing for a different same-length answer',async()=>{
  for(const matching of [false,true]){
    const f=fixture(),history=f.saved.cindyChats[1],requests=[];
    history.inCindy=true;history.syncTask='bound-task';
    const answer=history.messages.at(-1);
    answer.text='余款 150 元';
    const timedMarker=await CindyLearning.answerMarker(matching?answer.text:'余款 160 元');
    const {service,receive}=await f.start({request:async message=>{
      if(!message.sync)return {ok:true};
      requests.push(JSON.parse(message.request.context));
      return {ok:true,busy:false,turns:[],timedMarker,timed:[{type:'elapsed',ms:4360}],
        usage:{scope:'session-total',tokens:2000}};
    }});
    const save=f.wait();
    receive({type:'open',chatId:history.id,tab:{id:1,url:history.url}});
    await save;
    const restored=service._chats.get(history.id);
    assert.equal(requests.length,1);
    assert.deepEqual(requests[0].timing,{task:history.syncTask,at:answer.at,length:answer.text.length});
    assert.doesNotMatch(JSON.stringify(requests),/余款/);
    assert.equal(restored.usage.tokens,2000);
    assert.equal(restored.messages.at(-1).worked,matching?4360:undefined);
    assert.equal(restored.messages.at(-1).timeline?.[0]?.type,matching?'elapsed':undefined);
    assert.equal(restored.updated,history.updated);
    receive({type:'sync',chatId:history.id,refreshUsage:true});await tick();
    assert.equal(requests.at(-1).timing,undefined);
  }
});

test('a cold host fills in account limits on existing refreshes without rereading task totals',async()=>{
  const f=fixture(),requests=[];
  let now=1000;
  f.saved.cindyChats[0].inCindy=true;
  f.saved.cindyChats[0].syncTask='known-task';
  const totals={scope:'session-total',tokens:43000,contextTokens:16000,contextWindow:32000};
  const quota={status:'available',windows:[{usedPercent:30,windowMinutes:300}]};
  const {receive,service}=await f.start({now:()=>now,request:async msg=>{
    if(!msg.sync)return {ok:true};
    const data=JSON.parse(msg.request.context);
    requests.push(data);
    return {ok:true,turns:[],...(data.status?{usage:totals}:{}),...(data.quota&&now>=18000?{quota}:{})};
  }});
  receive({type:'watch',tab:{id:1,url:'chrome://newtab/'}});
  await tick();
  const sync=async at=>{now=at;receive({type:'sync',chatId:'c0'});await tick();};
  for(const at of [5500,10000,14500,19000,28000,37000,46000,61000,76000,91000,106000])await sync(at);
  const actual=service._chats.get('c0');
  assert.equal(actual.quota?.windows[0].remainingPercent,70);
  assert.equal(requests.length,12);
  assert.equal(requests.filter(r=>r.status).length,1);
  assert.equal(requests.filter(r=>r.quota).length,1);
  assert.equal(actual.usage.tokens,43000);
  assert.equal(actual.usage.contextTokens,16000);
  assert.equal(f.badges.filter(m=>m.type==='chatStatus').length,2);
  assert.deepEqual(f.writes,[]);
});

test('opening usage while history is loading schedules just one refresh after it finishes',async()=>{
  const f=fixture(),pending=Promise.withResolvers(),calls=[];
  const chatId='c0';
  Object.assign(f.saved.cindyChats[0],{inCindy:true,syncTask:'active'});
  const {receive,service}=await f.start({request:async message=>{
    if(!message.sync)return {ok:true};
    const params=JSON.parse(message.request.context);
    calls.push(params.status?'status':'history');
    if(calls.length===2)await pending.promise;
    return {ok:true,turns:[],usage:{scope:'session-total',tokens:1900+calls.length}};
  }});
  receive({type:'watch',tab:{id:1,url:'chrome://newtab/'}});
  await tick();
  receive({type:'sync',chatId});
  await tick();
  receive({type:'sync',chatId,refreshUsage:true});
  receive({type:'sync',chatId,refreshUsage:true});
  await tick();
  assert.deepEqual(calls,['status','history']);
  pending.resolve();await tick();
  assert.deepEqual(calls,['status','history','status']);
  assert.equal(service._chats.get(chatId).usage.tokens,1903);
});

test('a missing account read is retried twice then returns to the ordinary refresh schedule',async()=>{
  const f=fixture(),calls=[];
  let clock=0;
  Object.assign(f.saved.cindyChats[0],{inCindy:true,syncTask:'active'});
  const {receive}=await f.start({now:()=>clock,request:async message=>{
    if(message.sync){
      const context=JSON.parse(message.request.context);
      if(context.status||context.quota)calls.push([clock,context.status?'status':'account']);
    }
    return {ok:true,turns:[]};
  }});
  receive({type:'watch',tab:{id:1,url:'chrome://newtab/'}});await tick();
  for(clock=5000;clock<=120000;clock+=5000){receive({type:'sync',chatId:'c0'});await tick();}
  assert.deepEqual(calls,[[0,'status'],[15000,'account'],[45000,'account'],[120000,'status']]);
});

test('a previously visible quota recovers on the next eligible sync without stale percentages or extra history calls',async()=>{
  const f=fixture(),calls=[];
  let clock=0,history=0;
  Object.assign(f.saved.cindyChats[0],{inCindy:true,syncTask:'active'});
  const {receive,service}=await f.start({now:()=>clock,request:async message=>{
    const params=JSON.parse(message.request.context);
    history++;
    if(params.status||params.quota)calls.push([clock,params.status?'status':'account']);
    const quota=clock===0||clock>=35000?{status:'available',windows:[{windowMinutes:300,remainingPercent:clock===0?88:71}]}:null;
    return {ok:true,turns:[],quota,usage:params.status?{scope:'session-total',tokens:555}:null};
  }});
  const current=()=>service._chats.get('c0');
  receive({type:'watch',tab:{id:1,url:'chrome://newtab/'}});await tick();
  assert.equal(current().quota.windows[0].remainingPercent,88);
  clock=5000;
  receive({type:'sync',chatId:'c0',refreshUsage:true});await tick();
  assert.equal(current().quota,null);
  for(clock=10000;clock<65000;clock+=5000){
    receive({type:'sync',chatId:'c0'});await tick();
    assert.equal(current().quota?.windows[0].remainingPercent,clock>=35000?71:undefined);
    assert.equal(current().usage.tokens,555);
  }
  assert.equal(history,13);
  assert.deepEqual(calls,[[0,'status'],[5000,'status'],[10000,'account'],[20000,'account'],[35000,'account']]);
});

test('sending consumes saved text and never resurrects the sent question as a draft',async()=>{
  const f=fixture(),{receive}=await f.start();
  const first=f.wait();
  receive({type:'draft',chatId:'c0',draft:'hello',at:Date.now()});
  await first;
  const sent=f.wait();
  receive({type:'ask',chatId:'c0',question:'hello'});
  await sent;await tick();
  const settled=f.wait();
  receive({type:'draft',chatId:'c1',draft:'keep',at:Date.now()});
  await settled;
  const next=await f.start();
  assert.equal(next.service._chats.get('c0').draft,'');
  assert.equal(next.service._chats.get('c0').messages.at(-1).text,'new answer');
  assert.equal(next.service._chats.get('c1').draft,'keep');
});

test('rejected draft persistence falls back to a complete snapshot before allowing an update',async()=>{
  const f=fixture(),{receive,disconnect,service}=await f.start();
  f.fail();
  const done=f.wait();
  receive({type:'draft',chatId:'c0',draft:'still here',at:Date.now()});
  disconnect();
  await tick();
  assert.equal(service.updateBlocked(),true);
  await done;await tick();
  assert.ok(f.writes.at(-1).cindyChats);
  assert.equal(service.updateBlocked(),false);
  assert.equal((await f.start()).service._chats.get('c0').draft,'still here');
});

test('a stale overlay cannot replace a newer draft or a different chat',async()=>{
  const f=fixture();
  f.saved.cindyChatDrafts=[
    {id:'c0',created:1000,updated:1001,draft:'stale'},
    {id:'c1',created:1000,updated:9999,draft:'wrong conversation'},
    {id:'missing',created:0,updated:9999,draft:'no row'},
    null,
  ];
  const {service}=await f.start();
  assert.equal(service._chats.get('c0').draft,'old');
  assert.equal(service._chats.get('c1').draft,'old');
  assert.equal(service._chats.has('missing'),false);
});

test('a slow draft write cannot undo a later completed answer',async()=>{
  const f=fixture();
  const {receive,service,disconnect}=await f.start();
  const barrier=f.block();
  const started=Promise.withResolvers();
  const localWrites=f.writes;
  const push=localWrites.push.bind(localWrites);
  localWrites.push=value=>{started.resolve();return push(value);};
  receive({type:'draft',chatId:'c0',draft:'please review',at:Date.now()});
  await started.promise;
  receive({type:'ask',chatId:'c0',question:'please review'});
  await tick();
  assert.equal(service._chats.get('c0').messages.at(-1).text,'new answer');
  disconnect();
  assert.equal(service.updateBlocked(),true);
  assert.equal(localWrites.length,1);
  barrier.resolve();
  const settled=f.wait();
  await settled;await tick();
  if(service.updateBlocked())await f.wait();
  await tick();
  assert.equal(service.updateBlocked(),false);
  const restored=await f.start();
  assert.equal(restored.service._chats.get('c0').draft,'');
  assert.equal(restored.service._chats.get('c0').messages.at(-1).text,'new answer');
});
