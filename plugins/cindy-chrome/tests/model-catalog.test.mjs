import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readRemoteModels} from '../plugin/model-catalog.js';
import {createLearningService} from '../plugin/learning-service.js';
import '../plugin/extension/learning-core.js';

const catalog={locations:['one','two','three','two','../example',''].map(agentDeviceId=>({agentDeviceId}))};
const ok=id=>({ok:true,json:async()=>({models:[{id}]})});
const host=url=>new URL(url,'https://fixture.test').searchParams.get('agent_device_id');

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
