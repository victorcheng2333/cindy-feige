import {test} from 'node:test';
import assert from 'node:assert/strict';
import {localTaskModels,readRemoteModels} from '../plugin/model-catalog.js';
import {createLearningService} from '../plugin/learning-service.js';
import '../plugin/extension/learning-core.js';

const catalog={locations:['one','two','three','two','../example',''].map(agentDeviceId=>({agentDeviceId}))};
const ok=id=>({ok:true,json:async()=>({models:[{id}]})});
const host=url=>new URL(url,'https://fixture.test').searchParams.get('agent_device_id');

test('Agy uses account-specific names from the later catalog and keeps the user’s exact route and tuning',()=>{
  const model='gemini-4-neon';
  const item=(providerId,effort='high')=>({route:{agentKind:'antigravity',providerId,model,effort,fastMode:false},efforts:['medium','high']});
  const main=item('antigravity','medium'),other=item('antigravity-abcdefgh'),hidden=item('antigravity-ijklmnop');
  const claude={route:{agentKind:'cc',providerId:'cc',model}};
  const named={...item('antigravity'),name:'Gemini Neon',providerName:'Agy'};
  const extra={...other,name:'Special Neon',providerName:'Work'};
  const rows=localTaskModels([main,other,hidden,claude,named,extra]);
  assert.equal(rows.length,4);
  assert.deepEqual(rows.map(r=>r.name),['Gemini Neon','Special Neon',undefined,undefined]);
  assert.equal(rows[0].route,main.route);
  assert.equal(rows[0].route.effort,'medium');
  assert.equal(rows[1].providerName,'Work');
  assert.equal(rows[2].visible,false);
  assert.equal(rows[3],claude);
  assert.deepEqual(localTaskModels([main,other,claude]),[main,other,claude]);
  assert.deepEqual(localTaskModels([named,main]),[named]);
});

test('localTaskModels hides built-in harnesses excluded by /agent-models and includes ACP plugin engines with fastMode false',()=>{
  const cc={route:{agentKind:'cc',providerId:'anthropic',model:'claude-opus-4',effort:'high',fastMode:false}};
  const pi={route:{agentKind:'pi',providerId:'anthropic',model:'claude-opus-4',effort:'',fastMode:false}};
  const agy={route:{agentKind:'antigravity',providerId:'antigravity',model:'gemini-4-neon',effort:'high',fastMode:false},name:'Gemini Neon',providerName:'Agy'};
  const grokTask={route:{agentKind:'acp',providerId:'acp-plugin:_ns__local__grok-build-acp:grok-build',model:'grok-4.7',effort:'high',fastMode:true},supportsFastMode:true,efforts:['low','high']};
  const catalogWithPiHidden={
    ok:true,
    models:[
      {agent:'claude-code',providerId:'anthropic',id:'claude-opus-4',name:'Claude Opus 4'},
      {agent:'acp',providerId:'acp-plugin:_ns__local__grok-build-acp:grok-build',id:'composer-2.5',name:'Composer 2.5',providerName:'Grok',harnessName:'Grok',efforts:['low','high'],defaultEffort:'high'},
    ],
  };
  const rows=localTaskModels([cc,pi,agy,grokTask],catalogWithPiHidden);
  assert.equal(rows.some(r=>r.route.agentKind==='pi'),false);
  assert.equal(rows.some(r=>r.route.agentKind==='cc'),true);
  assert.equal(rows.some(r=>r.route.agentKind==='antigravity'),true);
  const grokRows=rows.filter(r=>r.route.agentKind==='acp');
  assert.equal(grokRows.length,2);
  assert.equal(grokRows[0].route.fastMode,false);
  assert.equal(grokRows[0].supportsFastMode,false);
  assert.equal(grokRows[1].route.model,'composer-2.5');
});

test('a saved local model uses no remote round trips until the picker opens',async()=>{
  const reads=[];
  const fetcher=async url=>{reads.push(host(url));return ok(host(url));};
  const service=createLearningService({core:CindyLearning,library:async()=>({ok:true}),models:async (provider,localOnly)=>{
    const {rows,partial}=await readRemoteModels(catalog,provider,{fetcher,localOnly});
    return {partial,models:rows.map(entry=>entry.m.id)};
  }});
  const get=data=>service.handle('1'.repeat(36),{op:'models',context:JSON.stringify(data)});
  const recent=await get({localOnly:true});
  assert.equal(recent.partial,true);assert.deepEqual(recent.models,[]);assert.deepEqual(reads,[]);
  const local=await get({initialProvider:'local-provider'});
  assert.equal(local.partial,true);assert.deepEqual(local.models,[]);assert.deepEqual(reads,[]);
  const current=await get({initialProvider:'remote~two~chosen'});
  assert.deepEqual(current.models,['two']);assert.deepEqual(reads,['two']);
  const all=await get({});
  assert.equal(all.partial,false);
  assert.deepEqual(all.models,['one','two','three']);
  assert.deepEqual(reads,['two','one','two','three']);
});

test('selection can only narrow a trusted device list and a stalled device cannot hold the rest',async()=>{
  const reads=[];
  let closed=false;
  const fetcher=async(url,{signal})=>{
    const id=host(url);reads.push(id);
    if(id==='three')return new Promise(resolve=>signal.addEventListener('abort',()=>{closed=true;resolve(ok('late'));}));
    if(id==='one')throw Error('unavailable');
    return ok(id);
  };
  const options={fetcher,timeout:5};
  assert.deepEqual((await readRemoteModels(catalog,'remote~unknown~external',options)).rows,[]);
  assert.equal(reads.length,0);
  const current=await readRemoteModels(catalog,'remote~two~provider',options);
  assert.deepEqual(current.rows.map(r=>r.m.id),['two']);
  assert.deepEqual(reads,['two']);
  assert.equal(closed,false);
  const complete=await readRemoteModels(catalog,null,options);
  assert.equal(closed,true);
  assert.deepEqual(complete.rows.map(r=>r.m.id),['two']);
  assert.equal(complete.partial,false);
  assert.equal(complete.unavailable,true);
  assert.equal(current.unavailable,false);
});

test('an offline computer is distinguishable from a connected computer with no models',async()=>{
  const remote={locations:[{agentDeviceId:'office'}]};
  const get=reply=>readRemoteModels(remote,null,{fetcher:async()=>reply});
  assert.equal((await get({ok:false})).unavailable,true);
  assert.equal((await get({ok:true,json:async()=>({})})).unavailable,true);
  assert.deepEqual(await get({ok:true,json:async()=>({models:[]})}),{rows:[],partial:false,unavailable:false});
});
