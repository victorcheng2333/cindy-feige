import assert from 'node:assert/strict';
import {test} from 'node:test';
import '../plugin/extension/learning-core.js';
import {createAccountUsage,createModelAccess} from '../plugin/chat-usage.js';

const task={taskId:'own-chat',status:'active',resolvedConfig:{agentKind:'cc',agentDeviceId:'computer',providerId:'pool',model:'reading'}};
const response=data=>({content:[{type:'text',text:JSON.stringify({ok:true,...data})}]});

test('App totals preserve the reported currency and reject untrusted or inconsistent rows',()=>{
  const base={scope:'session-total',tokens:2213220,costUSD:1.29,costBasis:'mixed',approximate:true};
  const actual={amount:1.24,currency:'USD',approximate:false};
  const recordedCosts={actual:[{...actual,account:'ignore'}],estimated:[],total:actual};
  const parse=costs=>globalThis.CindyLearning.chatUsage({...base,recordedCosts:costs});
  assert.deepEqual(parse(recordedCosts),{...base,recordedCosts:{actual:[actual],estimated:[],total:actual}});
  assert.deepEqual(parse(parse(recordedCosts).recordedCosts),parse(recordedCosts));
  const cny={amount:3.2,currency:'CNY',approximate:true};
  const mixed={actual:[actual],estimated:[cny],total:null};
  assert.deepEqual(parse(mixed).recordedCosts,mixed);
  for(const invalid of [
    {...mixed,total:actual},{...mixed,actual:[actual,actual]},{...mixed,estimated:[{...cny,amount:Infinity}]},
    {...mixed,estimated:[{...cny,currency:'other'}]},{...recordedCosts,total:{...actual,amount:1.29}},
    {...recordedCosts,actual:[null]},{...recordedCosts,total:null},{...recordedCosts,actual:[{...actual,amount:-1}]},
  ])assert.deepEqual(parse(invalid),base);
  const empty={actual:[],estimated:[],total:null};
  assert.deepEqual(parse(empty).recordedCosts,empty);
});

test('opening one model tab requests its visible providers once and exposes only confirmed subscription labels',async()=>{
  const requests=[];
  const labels=createModelAccess({call:async(server,op,args)=>{
    requests.push([server,op,args.providerId]);
    const providerId=args.providerId;
    return response({providerId,connected:true,accessKind:providerId==='none'?'api':'subscription',
      topology:providerId==='device:laptop:pool'?'device':'local',quota:{balance:123}});
  }});
  const route=(providerId,agentKind='cc',visible=true)=>({visible,route:{providerId,agentKind}});
  labels.update([route('local'),route('local'),route('none'),route('hidden','cc',false),route('remote~laptop~pool'),
    route('remote~unavailable~other'),route('codex','codex')]);
  assert.deepEqual(requests,[]);
  assert.deepEqual(await labels.subscriptions('cc'),['local','remote~laptop~pool']);
  assert.deepEqual(await labels.subscriptions('cc'),['local','remote~laptop~pool']);
  assert.deepEqual(requests.map(x=>x[2]),['local','none','device:laptop:pool','device:unavailable:other']);
  assert.equal(requests.every(([server,op])=>server==='provider-info'&&op==='inspect'),true);
  assert.deepEqual(await labels.subscriptions('arbitrary'),[]);
  labels.update([]);
  assert.deepEqual(await labels.subscriptions('cc'),[]);
});

test('an explicit task quota wins and only its percentages and reset timestamps reach Chrome',async()=>{
  const requests=[];
  const read=createAccountUsage({call:async(...args)=>{
    requests.push(args);
    return response({status:'available',identity:'not-for-ui',windows:[
      {windowMinutes:10080,usedPercent:10,account:'must not leave'},
      {windowMinutes:300,usedPercent:71,resetsAt:1830015310000},
    ]});
  }});
  const result=await read(task);
  assert.deepEqual(requests,[['cindy_helper','get_session_quota',{sessionId:'own-chat'}]]);
  assert.deepEqual(result,{status:'available',updatedAt:null,balance:null,windows:[
    {windowMinutes:300,remainingPercent:29,resetsAt:1830015310000,scoped:false},
    {windowMinutes:10080,remainingPercent:90,resetsAt:null,scoped:false},
  ]});
  const withAccount=await createAccountUsage({call:async()=>response({status:'available',accountIdentity:'me@example.com',windows:[{windowMinutes:300,usedPercent:10}]})})(task);
  assert.equal(withAccount.account,'me@example.com');
});

test('a provider fallback is limited to the task route, omits account ids and rejects a local result for a remote session',async()=>{
  let topology='device',at=1;
  const calls=[];
  const read=createAccountUsage({now:()=>at,call:async(server,tool,args)=>{
    calls.push([server,tool,args]);
    if(tool==='get_session_quota')return response({status:'unavailable'});
    return response({topology,connected:true,providerId:args.providerId,quota:{status:'stale',balances:[{unit:'credits',remaining:8.5}]}});
  }});
  const [a,b]=await Promise.all([read(task),read(task)]);
  assert.deepEqual(a,b);
  assert.deepEqual(a.balance,{unit:'credits',remaining:8.5,resetsAt:null});
  assert.equal(a.status,'stale');
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1],['provider-info','inspect',{sessionId:'own-chat',providerId:'pool',modelId:'reading',agentKind:'cc'}]);
  topology='local';at+=20000;
  assert.equal(await read(task),null);
  assert.equal(await read({...task,status:'archived'}),null);
});

test('a missing reading expires promptly on reconnect but confirmed readings still share the longer cache',async()=>{
  let clock=0,calls=0;
  const read=createAccountUsage({now:()=>clock,call:async()=>{
    calls++;
    return clock<5000?response({status:'available',windows:[]}):
      response({status:'available',windows:[{windowMinutes:300,remainingPercent:82}]});
  }});
  assert.equal(await read(task),null);
  clock=4500;
  assert.equal(await read(task),null);
  assert.equal(calls,1);
  clock=5000;
  assert.equal((await read(task)).windows[0].remainingPercent,82);
  clock=19000;
  assert.equal((await read(task)).windows[0].remainingPercent,82);
  assert.equal(calls,2);
  clock=20000;
  assert.equal((await read(task)).windows[0].remainingPercent,82);
  assert.equal(calls,3);
});

test('rejected, malformed or missing readings never become a valid percentage',async()=>{
  const invalid=[
    response({status:'available',windows:[{windowMinutes:300,usedPercent:null}]}),
    response({status:'unavailable',windows:[{windowMinutes:300,usedPercent:5}]}),
    response({status:'available',windows:[{windowMinutes:300,remainingPercent:-1}]}),
    {isError:true,content:[{text:'denied'}]},
    {content:[{type:'text',text:'not-json'}]},
  ];
  for(const result of invalid){
    const read=createAccountUsage({call:async()=>result});
    assert.equal(await read(task),null);
  }
  assert.equal(await createAccountUsage({})(task),null);
});
