import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import '../plugin/extension/agent-tabs.js';

const policy=createRequire(import.meta.url)('../plugin/extension/policy.js');
const url='https://example.test/article';
const request={guard:true,sourceTabId:1,url};

function fixture({mode,permission=true,calls=[],now,unlabeled}={}){
  const owned=new Map(),tabs=new Map(),groups=new Map(),events=[];
  let groupId=100;
  for(const id of [1,2])tabs.set(id,{id,windowId:id*10,active:true,groupId:-1});
  const chrome={
    storage:{local:{get:async()=>({cindyReadingPreferences:{panelTabMode:mode}})}},
    windows:{get:async id=>({type:'normal',id})},
    tabs:{
      get:async id=>{if(!tabs.has(id))throw Error('closed');return {...tabs.get(id)};},
      query:async({groupId})=>[...tabs.values()].filter(t=>t.groupId===groupId),
      create:async options=>{
        const tab={id:1000+events.length,groupId:-1,...options};
        events.push(['create',options]);tabs.set(tab.id,tab);return {...tab};
      },
      group:async options=>{
        const tab=tabs.get(options.tabIds[0]);
        assert.equal(tab.active,false);assert.equal(options.tabIds.length,1);
        const id=options.groupId??++groupId;
        if(!options.groupId)groups.set(id,{id,windowId:options.createProperties.windowId,collapsed:false});
        if(!groups.has(id))throw Error('closed group');
        assert.equal(groups.get(id).windowId,tab.windowId);
        tab.groupId=id;events.push(['group',id]);return id;
      },
    },
    tabGroups:permission?{
      query:async filter=>[...groups.values()].filter(g=>g.title===filter.title&&g.color===filter.color),
      get:async id=>groups.get(id),
      update:async(id,update)=>{Object.assign(groups.get(id),update);events.push(['update',id]);},
    }:undefined,
  };
  const router=CindyAgentTabs.create({chrome,owned,calls:()=>calls,now,unlabeled});
  async function open(payload=request,task='a'){
    const tab=await router.open(payload,task);
    if(!tab)return null;
    owned.set(tab.id,router.take(tab.id));return tabs.get(tab.id);
  }
  return {open,router,chrome,tabs,groups,owned,events,calls};
}

test('two batches share a live group in the source window and never touch other tabs',async()=>{
  const f=fixture();
  f.groups.set(10,{id:10,title:'Cindy',color:'green',windowId:10});
  f.tabs.get(1).groupId=10;
  const opened=[];
  for(let i=0;i<16;i++)opened.push(await f.open({...request,url:url+i}));
  assert.equal(new Set(opened.map(t=>t.groupId)).size,1);
  assert.ok(opened.every(t=>t.windowId===10&&!t.active&&t.groupId!==10&&t.groupId!==-1));
  assert.equal(f.tabs.get(1).groupId,10);
  assert.equal(f.events.filter(([kind])=>kind==='update').length,1);
  const group=f.groups.get(opened[0].groupId);
  assert.equal(group.collapsed,false);
  assert.equal(group.color,'green');
  assert.equal(group.title,'Cindy');
  assert.deepEqual(f.groups.get(10),{id:10,title:'Cindy',color:'green',windowId:10});
  group.collapsed=false;group.title='My research';
  const next=await f.open();
  assert.equal(next.groupId,group.id);assert.equal(group.collapsed,false);assert.equal(group.title,'My research');
});

test('naming a group after permission is granted preserves a manual collapse and later expansion',async()=>{
  const f=fixture(),access=f.chrome.tabGroups;
  f.chrome.tabGroups=undefined;
  const first=await f.open(),group=f.groups.get(first.groupId);
  assert.equal(group.collapsed,false);
  group.collapsed=true;
  f.chrome.tabGroups=access;
  await f.router.styleExisting();
  assert.equal(group.title,'Cindy');
  assert.equal(group.color,'green');
  assert.equal(group.collapsed,true);
  for(const collapsed of [true,false,true]){
    group.collapsed=collapsed;
    const next=await f.open({...request,temporaryRead:true});
    assert.equal(next.groupId,group.id);
    assert.equal(group.collapsed,collapsed);
  }
  assert.equal(f.events.filter(([kind])=>kind==='update').length,1);
});

test('a new group without tab group access asks for the label once per group and still groups the page',async()=>{
  let asked=0;
  const f=fixture({permission:false,unlabeled:()=>{asked++;}});
  const first=await f.open();
  assert.notEqual(first.groupId,-1);
  assert.equal(asked,1);
  const next=await f.open({...request,url:url+'2'});
  assert.equal(next.groupId,first.groupId);
  assert.equal(asked,1);
});

test('a failing label request never blocks grouping, and granted access never asks',async()=>{
  const failing=fixture({permission:false,unlabeled:()=>{throw Error('storage');}});
  assert.notEqual((await failing.open()).groupId,-1);
  let asked=0;
  const granted=fixture({unlabeled:()=>{asked++;}});
  await granted.open();
  assert.equal(asked,0);
});

test('upgrading only restyles legacy groups still entirely managed by the extension',async()=>{
  for(const change of ['red','green','shared','pinned','unmarked','custom','renamed','removed','future']){
    const f=fixture(),a=await f.open(),b=await f.open();
    const group=f.groups.get(a.groupId),marked=new Set([a.id,b.id]);
    group.title='Cindy · Feige';group.color=change==='green'?'green':'red';group.collapsed=false;
    if(change==='shared')group.shared=true;
    if(change==='pinned')b.pinned=true;
    if(change==='unmarked')marked.delete(a.id);
    if(change==='custom')group.color='purple';
    if(change==='renamed')group.title='Research';
    if(change==='removed')f.groups.delete(group.id);
    const before={...group};
    await f.router.upgradeGroups(change==='green'?'0.4.189':change==='future'?'0.4.190':'0.4.188',marked);
    assert.deepEqual(group,['red','green'].includes(change)?{...before,title:'Cindy',color:'green'}:before,change);
  }
  await fixture({permission:false}).router.upgradeGroups('0.4.188',new Set([1]));
});

test('Chrome can group without the optional API, and plain tabs or separate windows stay selectable',async()=>{
  const basic=fixture({permission:false});
  const a=await basic.open(),b=await basic.open();
  assert.equal(a.groupId,b.groupId);assert.notEqual(a.groupId,-1);
  assert.equal(basic.events.some(([e])=>e==='update'),false);
  const plain=fixture({mode:'background'});
  assert.deepEqual(await plain.open(),{id:1000,active:false,windowId:10,groupId:-1,url});
  const separate=fixture({mode:'window'});
  assert.equal(await separate.open(),null);assert.equal(separate.events.length,0);
});

test('concurrent conversations in two windows get different groups and explicit source wins',async()=>{
  const f=fixture({calls:[{panelTabId:2},{panelTabId:1}]});
  const a=await f.open(),b=await f.open({...request,sourceTabId:2},'b');
  assert.notEqual(a.groupId,b.groupId);
  assert.equal(a.windowId,10);assert.equal(b.windowId,20);
  assert.equal((await f.open()).groupId,a.groupId);
});

test('an older host uses only an unambiguous active sidebar call or a confirmed task binding',async()=>{
  const old={url,guard:true};
  const f=fixture({calls:[{panelTabId:2}]});
  assert.equal((await f.open(old)).windowId,20);
  f.calls.push({panelTabId:1});
  assert.equal(await f.open(old),null);
  f.router.observe({tabId:1,guard:true,own:true},'a');
  assert.equal(await f.open(old),null);
  f.router.observe({tabId:1,guard:true},'a');
  assert.equal((await f.open(old)).windowId,10);
  f.calls[1].cancelled=true;
  assert.equal(await f.open({url}),null);
  assert.equal(await f.open({url,sourceTabId:1}),null);
});

test('a missing or unsuitable source does not target an arbitrary window',async()=>{
  const f=fixture({calls:[{panelTabId:1}]});
  assert.equal(await f.open({...request,sourceTabId:99}),null);
  f.tabs.get(1).incognito=true;
  assert.equal(await f.open(),null);
  f.tabs.get(1).incognito=false;f.chrome.windows.get=async id=>({id,type:'popup'});
  assert.equal(await f.open(),null);assert.equal(f.events.length,0);
});

test('only a definitively missing target window can retry a rejected create elsewhere',async()=>{
  for(const message of ['No window with id: 10.','No window with id: 99.','Permission denied','Timed out']){
    const f=fixture();
    let attempts=0;
    f.chrome.tabs.create=async()=>{attempts++;throw Error(message);};
    if(message==='No window with id: 10.')assert.equal(await f.open(),null);
    else await assert.rejects(f.open(),error=>error.message===message);
    assert.equal(attempts,1);
    assert.equal(f.owned.size,0);
  }
});

test('only the first automatic selection after a known foreground closure is exempt from takeover',async()=>{
  for(const mode of ['group','background']){
    const f=fixture({mode});
    const tab=await f.open({...request,temporaryRead:true});
    const removed=id=>f.router.removed(id,{windowId:10,isWindowClosing:false});
    removed(99);
    assert.equal(f.router.autoSelected(tab.id,10),false);
    assert.equal(f.router.autoSelected(1,10),false);
    removed(1);
    assert.equal(f.router.autoSelected(2,20),false);
    assert.equal(f.router.autoSelected(tab.id,10),true);
    assert.equal(f.router.protectedTab({...tab,active:true}),true);
    assert.equal(f.router.autoSelected(3,10),false);
    assert.equal(f.router.protectedTab(tab),false);
    assert.equal(f.router.autoSelected(tab.id,10),false);
    f.router.claim(tab.id);
    assert.equal(f.router.protectedTab(tab),true);
  }
});

test('uncertain activations and ordinary tabs keep the normal takeover protection',async()=>{
  for(const scenario of ['window-closing','missing-info','unknown-active','another-activation','detached','ordinary']){
    const f=fixture();
    if(scenario==='unknown-active')f.tabs.get(1).active=false;
    const tab=await f.open({...request,temporaryRead:scenario!=='ordinary'});
    if(scenario==='detached')f.router.detached(1,10);
    f.router.removed(1,scenario==='missing-info'?{windowId:10}:{windowId:10,isWindowClosing:scenario==='window-closing'});
    if(scenario==='another-activation')assert.equal(f.router.autoSelected(3,10),false);
    assert.equal(f.router.autoSelected(tab.id,10),false,scenario);
  }
});

test('a temporary page that started navigating cannot be closed as the original page',async()=>{
  const f=fixture(),tab=await f.open({...request,temporaryRead:true});
  f.owned.get(tab.id).actualUrl=tab.url;
  assert.equal(f.router.protectedTab({...tab,pendingUrl:url+'/next'}),true);
  assert.equal(f.router.protectedTab({...tab,url:url+'/next'}),true);
  assert.equal(f.router.protectedTab(tab),false);
});

test('brief previews release only observed temporary reads and keep a longer look',async()=>{
  for(const ms of [0,14999,15000,60000,-1]){
    let time=1000;
    const f=fixture({now:()=>time});
    const tab=await f.open({...request,temporaryRead:true});
    const record=f.owned.get(tab.id);
    Object.assign(record,{actualUrl:url,created:true});
    f.router.observing(tab.id,'first',url);
    const began=f.router.activate(tab.id,10);
    assert.equal(began.preview,true);
    assert.equal(f.router.protectedTab({...tab,active:true}),true);
    assert.equal(f.router.defer({...tab,active:true}),true);
    time+=ms;
    const {left}=f.router.activate(1,10);
    assert.equal(left,record);
    assert.equal(left.closeWhenHidden,true);
    assert.equal(f.router.protectedTab(tab),ms<0||ms>=15000,String(ms));
  }
});

test('preview cleanup verifies the same document, tab, interaction state and final focus',async()=>{
  for(const which of ['safe','document','no-observer','clicked','focus','replaced','unknown','request']){
    const f=fixture(),tab=await f.open({...request,temporaryRead:true}),record=f.owned.get(tab.id);
    Object.assign(record,{actualUrl:url,created:true});
    tab.status='complete';
    f.router.observing(tab.id,'first',url);
    f.router.activate(tab.id,10);f.router.activate(1,10);
    f.chrome.webNavigation={getFrame:async()=>({documentId:which==='document'?'second':'first',url})};
    f.chrome.tabs.sendMessage=async(id,message,options)=>{
      assert.equal(id,tab.id);
      assert.deepEqual(options,{documentId:'first'});
      if(which==='no-observer')throw Error('closed');
      if(which==='clicked')f.router.claim(id);
      if(which==='focus')tab.active=true;
      if(which==='replaced')f.owned.delete(id);
      return {untouched:which!=='unknown'};
    };
    assert.equal(await f.router.canRelease(tab,which==='request'?{...record}:record),which==='safe',which);
  }
});

test('end-of-turn cleanup and page counts are isolated even when conversations share a source',async()=>{
  const counts=[],first={panelTabId:1,panelTaskId:'a',onTabOpened:n=>counts.push(n)},second={panelTabId:1,panelTaskId:'b'};
  const f=fixture({calls:[first,second]});
  const open=async task=>{
    const tab=await f.open({...request,temporaryRead:true},task);
    Object.assign(f.owned.get(tab.id),{actualUrl:url,created:true,panelDocument:'doc'+tab.id});
    return tab.id;
  };
  const a=await open('a'),b=await open('b'),a2=await open('a');
  await open('unrelated');await f.open();
  assert.deepEqual(counts,[1,2]);
  assert.deepEqual(f.router.remaining(first).map(r=>r.id),[a,a2]);
  assert.deepEqual(f.router.remaining(second).map(r=>r.id),[b]);
  f.router.claim(a2);f.owned.delete(a);
  assert.deepEqual(f.router.remaining(first),[]);
  assert.deepEqual(f.router.remaining(second).map(r=>r.id),[b]);
});

test('lost groups recover without a second open, and a group failure leaves the page intact',async()=>{
  const f=fixture();
  const a=await f.open();f.groups.delete(a.groupId);
  const b=await f.open();
  assert.notEqual(b.groupId,a.groupId);
  f.chrome.tabs.group=async()=>{throw Error('unavailable');};
  const c=await f.open();
  assert.equal(c.groupId,-1);assert.equal(c.active,false);
  assert.equal(f.events.filter(([e])=>e==='create').length,3);
});

test('selection, pinning, dragging, regrouping or takeover prevents automatic removal',async()=>{
  const f=fixture(),tab=await f.open();
  assert.equal(f.router.protectedTab(tab),false);
  for(const edit of [{active:true},{pinned:true},{windowId:21},{groupId:123},{groupId:-1}])
    assert.equal(f.router.protectedTab({...tab,...edit}),true);
  assert.equal(f.router.claim(tab.id),true);
  assert.equal(f.router.protectedTab(tab),true);
  const next=await f.open();assert.notEqual(next.groupId,tab.groupId);
});

test('a claimed tab is protected even before loading finishes',async()=>{
  const f=fixture(),tab=await f.router.open(request,'a');
  assert.equal(f.router.claim(tab.id),true);
  assert.equal(f.router.take(tab.id).claimed,true);
});

test('source tab is not a general browser target',()=>{
  assert.doesNotThrow(()=>policy.validate('open',request));
  assert.throws(()=>policy.validate('open',{url,sourceTabId:1}),/source tab/);
  assert.throws(()=>policy.validate('close',{...request,tabId:2}),/source tab/);
  assert.throws(()=>policy.validate('open',{...request,sourceTabId:-1}),/source tab/);
  assert.doesNotThrow(()=>policy.validate('open',{...request,temporaryRead:true}));
  assert.throws(()=>policy.validate('open',{url,temporaryRead:true}),/temporary read/);
  assert.throws(()=>policy.validate('open',{...request,temporaryRead:'true'}),/temporary read/);
  assert.throws(()=>policy.validate('close',{url,tabId:2,guard:true,temporaryRead:true}),/temporary read/);
});

test('only a confirmed, unchanged network error in a newly opened tab can be discarded',async()=>{
  for(const scenario of ['error','active','pinned','regrouped','detached','loading','pending','retry','loaded','unknown','claimed','previous']){
    const f=fixture(),created=await f.router.open(request,'a');
    const tab=f.tabs.get(created.id);
    tab.status='complete';
    let checks=0;
    f.chrome.webNavigation={getFrame:async({tabId,frameId})=>{
      assert.equal(tabId,tab.id);assert.equal(frameId,0);
      if(scenario==='unknown')throw Error('unavailable');
      return {url,documentId:scenario==='retry'&&++checks>1?'new':'initial',errorOccurred:scenario!=='loaded'};
    }};
    if(scenario==='previous')f.router.take(tab.id);
    const removed=await f.router.discardLoadError({...tab},async(_,canRemove)=>{
      if(scenario==='claimed')f.router.claim(tab.id);
      if(scenario==='active')tab.active=true;
      if(scenario==='regrouped')tab.groupId=89;
      if(scenario==='pinned')tab.pinned=true;
      if(scenario==='detached')tab.windowId=20;
      if(scenario==='loading')tab.status='loading';
      if(scenario==='pending')tab.pendingUrl=url;
      return canRemove({...tab});
    });
    assert.equal(removed,scenario==='error',scenario);
  }
});
