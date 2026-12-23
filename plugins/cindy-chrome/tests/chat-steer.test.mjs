import test from 'node:test';
import assert from 'node:assert/strict';
import '../plugin/extension/network-guard.js';
import '../plugin/extension/learning-core.js';
import '../plugin/extension/page-reader.js';
import '../plugin/extension/chat-service.js';
const {createTranslationTask}=await import('../plugin/translation-task.js');
const {createLearningService}=await import('../plugin/learning-service.js');

const settle=async()=>{for(let i=0;i<20;i++)await new Promise(resolve=>setImmediate(resolve));};

async function panel(answerSteer){
  const sent=[],messages=[],answers=[];
  const memory={get:async()=>({cindyChats:[]}),set:async()=>{}};
  const page={id:1,title:'Article',url:'https://article.example/reader'};
  const service=CindyChatService.create({
    chrome:{storage:{local:memory,session:memory},tabs:{get:async()=>({...page})},
      scripting:{executeScript:async()=>[{frameId:0,documentId:'doc',result:{text:'Page contents',source:{url:page.url,title:page.title},truncated:false}}]}},
    config:async()=>({features:['webpage-chat-v1','webpage-chat-steer-v1','webpage-chat-quotes-v1']}),
    request:async message=>{
      const request=message.request;sent.push(request);
      if(request.op==='task'&&request.text==='steer')return answerSteer(JSON.parse(request.context));
      if(request.op!=='conversation')return {ok:true};
      return new Promise(resolve=>answers.push(resolve));
    },
    cancel:async()=>({ok:true}),
  });
  let receive;
  service.connect({name:'cindy-chat',postMessage:m=>messages.push(m),
    onMessage:{addListener:listener=>{receive=listener;}},onDisconnect:{addListener(){}}});
  await service.load();
  receive({type:'watch',tab:page});await settle();
  const chatId=messages.at(-1).chat.id;
  const send=async props=>{receive({chatId,...props});await settle();};
  const chat=()=>messages.findLast(m=>m.chat)?.chat;
  const asked=()=>sent.filter(r=>r.op==='conversation').map(r=>r.instruction);
  return {sent,send,chat,asked,answers};
}

test('a follow-up joins the running answer and stays with the question it was added to',async()=>{
  const steers=[];
  const f=await panel(context=>{steers.push(context);return {ok:true,steered:true};});
  await f.send({type:'ask',question:'Explain this page'});
  await f.send({type:'ask',question:'Only the second part',alternateDelivery:true});
  assert.deepEqual(steers.map(s=>[s.question,s.alternate]),[['Only the second part',true]]);
  assert.equal(f.chat().queue.length,0);
  f.answers[0]({ok:true,text:'Done'});await settle();
  assert.deepEqual(f.chat().messages.map(m=>m.role),['user','assistant']);
  assert.deepEqual(f.chat().messages[0].steers.map(s=>s.text),['Only the second part']);
  assert.deepEqual(f.asked(),['Explain this page']);
});

test('a follow-up the turn cannot take waits and is sent after the answer',async()=>{
  const f=await panel(()=>({ok:true,steered:false}));
  await f.send({type:'ask',question:'First'});
  await f.send({type:'ask',question:'Second'});
  assert.deepEqual(f.chat().queue.map(q=>q.question),['Second']);
  f.answers[0]({ok:true,text:'Done'});await settle();
  assert.deepEqual(f.asked(),['First','Second']);
});

test('an answer that ends while Cindy is deciding does not lose or repeat the follow-up',async()=>{
  const decision=Promise.withResolvers();
  const f=await panel(()=>decision.promise);
  await f.send({type:'ask',question:'First'});
  await f.send({type:'ask',question:'Second'});
  f.answers[0]({ok:true,text:'Done'});await settle();
  assert.deepEqual(f.asked(),['First']);
  decision.resolve({ok:true,steered:false});await settle();
  assert.deepEqual(f.asked(),['First','Second']);
  assert.equal(f.chat().queue.length,0);
});

function engine({preferred='steer',delivery='steer'}={}){
  let state,status='running';
  const targets=[],cancelled=[],history=[];
  const task={taskId:'task-1',revision:1,status:'active',permissionMode:'auto',resolvedConfig:{}};
  const run=()=>({runId:'run-1',taskId:'task-1',status,inputMessageId:'input-1',acceptedAt:1000,...(status==='completed'?{outputMessageId:'reply-1'}:{})});
  const tasks={
    capabilities:async()=>({operations:['create','get','setHidden','setNotificationsMuted','send','getRun','readMessages','cancel'],hiddenTasks:true,messageContext:true}),
    create:async()=>task,get:async()=>task,setHidden:async()=>{},setNotificationsMuted:async()=>{},
    send:async params=>{history.push({role:'user',id:'input-1',createdAt:1001,content:params.text});return run();},
    getRun:async()=>run(),
    readMessages:async({after})=>({items:history.slice(Number(after)||0),nextCursor:null}),
  };
  const chat=createTranslationTask({tasks,kind:'chat',interval:1,
    load:async()=>structuredClone(state),save:async s=>{state=structuredClone(s);},
    followUpBehavior:async()=>preferred,
    targets:{
      send:async params=>{
        targets.push(params);
        if(delivery==='steer')history.push({role:'user',id:'steer-1',createdAt:1100,content:params.text+'\n\n[Plugin context]\n'+params.context+'\n[/Plugin context]'});
        return {accepted:true,delivery};
      },
      cancel:async params=>{cancelled.push(params);return {cancelled:true};},
    },
  });
  const api=createLearningService({core:CindyLearning,model:chat,steerChat:chat.steer});
  const client=crypto.randomUUID(),view='page-chat:'+crypto.randomUUID(),requestId=crypto.randomUUID();
  const ask=()=>api.handle(client,{op:'conversation',scenario:'webpage-chat',view,instruction:'Explain',text:'-',
    source:{url:'',title:''},context:JSON.stringify({v:2,page:false})},undefined,undefined,{id:requestId});
  const steer=()=>api.handle(client,{op:'task',view,id:crypto.randomUUID(),text:'steer',source:{url:'',title:''},
    context:JSON.stringify({run:requestId,id:crypto.randomUUID(),question:'Shorter please'})});
  const running=async()=>{while(!Object.values(state?.entries||{}).some(e=>e.pending?.runId))await new Promise(r=>setTimeout(r,1));};
  const finish=()=>{
    history.push({role:'tool_use',id:'call-1',createdAt:1150,content:{toolUseId:'t1',toolName:'WebFetch',input:{url:'https://after-steer.example/doc'}}},{role:'tool_result',id:'back-1',createdAt:1160,content:{toolUseId:'t1',content:'ok'}},{role:'assistant',id:'reply-1',createdAt:1200,content:'Short answer'});status='completed';
  };
  return {ask,steer,running,finish,targets,cancelled};
}

test('the answer is still read after a message is steered into its run',async()=>{
  const f=engine();
  const answer=f.ask();await f.running();
  assert.deepEqual(await f.steer(),{ok:true,steered:true});
  assert.equal(f.targets[0].delivery,'steer');
  assert.deepEqual(f.targets[0].target,{kind:'task',id:'task-1'});
  f.finish();
  const result=await answer;
  assert.equal(result.text,'Short answer');
  assert.ok(result.timeline?.length||result.steps?.length,'steps taken after the steered message are kept');
});

test('nothing is sent when the user queues by default, and a message Cindy only queued is taken back',async()=>{
  const queueing=engine({preferred:'queue'});
  const first=queueing.ask();await queueing.running();
  assert.equal((await queueing.steer()).steered,false);
  assert.equal(queueing.targets.length,0);
  queueing.finish();await first;
  const refused=engine({delivery:'queue'});
  const second=refused.ask();await refused.running();
  assert.equal((await refused.steer()).steered,false);
  assert.equal(refused.cancelled.length,1);
  refused.finish();await second;
});

test('an answer still at work is not cut off at the usual limit, but a run that never ends is',async()=>{
  const lasting=({runningLimit,ticks})=>{
    let state,clock=0,reads=0,cancelled=false;
    const task={taskId:'long',revision:1,status:'active',permissionMode:'auto',resolvedConfig:{}};
    const run=()=>({runId:'run',taskId:'long',inputMessageId:'in',acceptedAt:1,
      status:cancelled?'cancelled':reads>ticks?'completed':'running',...(reads>ticks?{outputMessageId:'out'}:{})});
    const chat=createTranslationTask({kind:'chat',timeout:1000,runningLimit,now:()=>clock,sleep:async()=>{clock+=300;},
      load:async()=>structuredClone(state),save:async s=>{state=structuredClone(s);},
      tasks:{capabilities:async()=>({operations:['create','get','setHidden','send','getRun','readMessages','cancel'],hiddenTasks:true}),
        create:async()=>task,get:async()=>task,setHidden:async()=>{},send:async()=>run(),
        getRun:async()=>{reads++;return run();},cancel:async()=>{cancelled=true;return run();},
        readMessages:async()=>({items:reads>ticks?[{role:'assistant',id:'out',createdAt:2,content:'Finished'}]:[],nextCursor:null})}});
    const api=createLearningService({core:CindyLearning,model:chat});
    return api.handle(crypto.randomUUID(),{op:'conversation',scenario:'webpage-chat',view:'page-chat:'+crypto.randomUUID(),instruction:'Count',text:'-',
      source:{url:'',title:''},context:JSON.stringify({v:2,page:false})});
  };
  assert.equal((await lasting({runningLimit:60000,ticks:20})).text,'Finished');
  await assert.rejects(lasting({runningLimit:3000,ticks:1000}),/TIMEOUT/);
});
