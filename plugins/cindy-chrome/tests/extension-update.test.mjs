import assert from 'node:assert/strict';
import { test } from 'node:test';
import '../plugin/extension/extension-update.js';
import '../plugin/extension/learning-core.js';
import '../plugin/extension/chat-service.js';

function setup({type='development',overrides={}}={}){
  const manifest={manifest_version:3,key:'fixture',name:'Before',version:'0.4.184',permissions:['storage'],background:{service_worker:'background.js'},...overrides};
  const state={now:100,reads:0,reloads:0,loads:0,busy:false,contexts:[],notices:[],storage:{},disk:{...manifest,version:'0.4.185',name:'After'}};
  state.chrome={
    management:{getSelf:async()=>({installType:type})},
    runtime:{
      getManifest:()=>manifest,
      getURL:file=>'chrome-extension://fixture/'+file,
      getContexts:async()=>state.contexts,
      reload:()=>{state.reloads++;},
    },
    storage:{local:{
      get:async key=>({[key]:state.storage[key]}),
      set:async values=>{Object.assign(state.storage,values);},
      remove:async key=>{delete state.storage[key];},
    }},
  };
  state.updater=CindyExtensionUpdate.create({
    chrome:state.chrome,blocked:()=>state.busy||!!state.service?.updateBlocked(),now:()=>state.now,
    notify:(version,manual)=>{state.notices.push(version);state.manual=manual;},
    tabs:()=>state.tabs||[],
    idlePanelTabs:()=>state.service?state.service.idlePanelTabs():[],
    load:async()=>{state.loads++;await state.onLoad?.();},
    read:async(url,options)=>{
      state.reads++;state.url=url;state.cache=options.cache;
      if(state.read)return state.read();
      return {ok:true,json:async()=>structuredClone(state.disk)};
    },
  });
  return state;
}

test('checks only its own manifest and loads a renamed, newer build without Cindy',async()=>{
  const s=setup();
  await Promise.all([s.updater.check(),s.updater.check(),s.updater.check()]);
  assert.equal(s.url,'chrome-extension://fixture/manifest.json');
  assert.equal(s.cache,'no-store');
  assert.equal(s.reads,2);
  assert.equal(s.reloads,1);
  assert.equal(s.storage.reloadedFor.version,'0.4.185');
});

test('does not touch store builds or other installation types',async()=>{
  for(const options of [{type:'normal'},{type:'admin'},{type:'sideload'},{overrides:{update_url:'https://example.org/update'}},{overrides:{key:''}}]){
    const s=setup(options);await s.updater.check();
    assert.equal(s.reads,0);assert.equal(s.reloads,0);
  }
});

test('never rolls back to an older bundled build, accepts numeric upgrades only',async()=>{
  for(const version of ['0.4.184','0.4.184.0','0.4.18','0.3.65535','0.4.65536','1.0.0-beta','1.000.0','2.3.4.5.6','1/../../',null]){
    const s=setup();s.disk.version=version;await s.updater.check();
    assert.equal(s.reloads,0,String(version));
  }
  for(const version of ['0.4.184.1','0.4.1000','0.10.0','1.0.0']){
    const s=setup();s.disk.version=version;await s.updater.check();
    assert.equal(s.reloads,1,version);
  }
});

test('a changed identity, worker or additional permission needs a manual review',async()=>{
  for(const changes of [{key:'other'},{manifest_version:2},{update_url:'https://example.org'},{background:{service_worker:'other.js'}},
    {permissions:['storage','cookies']},{host_permissions:['http://*/*']},{optional_permissions:['tabs']},{optional_host_permissions:['https://example.org/*']}]){
    const s=setup();Object.assign(s.disk,changes);await s.updater.check();
    assert.equal(s.reloads,0);assert.deepEqual(s.notices,[]);
  }
});

test('a partial write, missing file or failed read can recover on the next tick',async()=>{
  const s=setup();
  for(const read of [async()=>{throw Error('reading');},async()=>({ok:false}),async()=>({ok:true,json:async()=>{throw SyntaxError();}})]){
    s.read=read;await s.updater.check();assert.equal(s.reloads,0);
  }
  s.read=null;s.onLoad=()=>{s.disk.version='0.4.186';};
  await s.updater.check();assert.equal(s.reloads,0);
  await s.updater.check();assert.equal(s.reloads,1);assert.equal(s.storage.reloadedFor.version,'0.4.186');
});

test('a visible panel or work that starts during a check defers the reload',async()=>{
  const s=setup();
  s.busy=true;await s.updater.check();await s.updater.check();
  assert.equal(s.reloads,0);assert.deepEqual(s.notices,['0.4.185']);
  s.busy=false;s.contexts=[{contextType:'SIDE_PANEL'}];await s.updater.check();assert.equal(s.reloads,0);
  s.contexts=[];s.onLoad=()=>{s.busy=true;};await s.updater.check();assert.equal(s.reloads,0);
  s.onLoad=null;s.busy=false;await s.updater.check();assert.equal(s.reloads,1);
});

async function hiddenPanel(){
  const s=setup(),tab={id:7,url:'https://example.org/',title:'Test',active:false};
  const service=s.service=CindyChatService.create({chrome:s.chrome,now:()=>s.now});
  const sender={url:s.chrome.runtime.getURL('sidepanel.html?tab=7')};
  s.contexts=[{contextType:'SIDE_PANEL',documentUrl:sender.url,tabId:-1}];
  s.chrome.tabs={get:async id=>{assert.equal(id,tab.id);return tab;}};
  const messages=[];
  let receive;
  const saved=Promise.withResolvers(),write=s.chrome.storage.local.set;
  s.chrome.storage.local.set=async data=>{await write(data);if(data.cindyChats)saved.resolve();};
  await service.load();
  service.connect({name:'cindy-chat',sender,postMessage:m=>messages.push(m),onDisconnect:{addListener(){}},onMessage:{addListener:f=>{receive=f;}}});
  receive({type:'watch',tab});
  await saved.promise;
  await new Promise(resolve=>setImmediate(resolve));
  const chat=service._chats.get(messages[0].chat.id);
  const signal=(tabId,version=s.disk.version)=>receive({type:'updateIdle',version,tabId});
  service.notifyUpdate(s.disk.version);
  return {s,tab,chat,signal};
}

test('only a confirmed hidden, idle, clean panel on an unselected tab can update',async()=>{
  const {s,tab,chat,signal}=await hiddenPanel();
  const check=async()=>{await s.updater.check();assert.equal(s.reloads,0);};
  signal(8);s.now+=30000;await check();
  signal(7,'0.4.183');s.now+=30000;await check();
  signal(7);s.now+=29999;await check();
  s.now++;tab.active=true;await check();
  tab.active=false;tab.pendingUrl=tab.url;await check();delete tab.pendingUrl;
  for(const [key,value] of Object.entries({draft:'typing',pending:{},quotes:[{}],queue:[{}],tabs:[{}],shots:[{}],approval:{at:s.now}})){
    const before=chat[key];chat[key]=value;await check();chat[key]=before;
  }
  s.contexts.push({contextType:'SIDE_PANEL'});await check();s.contexts.pop();
  const previous=s.contexts[0].documentUrl;
  s.contexts[0].documentUrl=previous+'0';await check();s.contexts[0].documentUrl=previous;
  signal(null);await check();
  signal(7);s.now+=30000;s.tabs=[[7,chat.id,tab.url]];await check();
  s.chrome.webNavigation={getFrame:async()=>({documentId:'same',url:tab.url})};
  await s.updater.check();
  assert.equal(s.reloads,1);
  assert.deepEqual(s.storage.reloadedFor.tabs,[[7,chat.id,'same']]);
});

test('returning to a hidden panel during the last write preserves the panel and its retry budget',async()=>{
  const {s,signal,tab}=await hiddenPanel();
  signal(tab.id);s.now+=30000;
  const write=s.chrome.storage.local.set;
  s.chrome.storage.local.set=async data=>{await write(data);tab.active=true;};
  await s.updater.check();
  assert.equal(s.reloads,0);assert.equal(s.storage.reloadedFor,undefined);
  tab.active=false;s.chrome.storage.local.set=write;
  s.service.notifyUpdate(null);
  await s.updater.check();assert.equal(s.reloads,0);
});

test('a last-moment task prevents a reload and does not consume a retry',async()=>{
  const s=setup(),write=s.chrome.storage.local.set;
  s.chrome.storage.local.set=async v=>{await write(v);s.busy=true;};
  await s.updater.check();
  assert.equal(s.reloads,0);assert.equal(s.storage.reloadedFor,undefined);
  s.chrome.storage.local.set=write;s.busy=false;await s.updater.check();assert.equal(s.reloads,1);
});

test('a stale running worker cannot enter an endless reload loop',async()=>{
  const s=setup();
  await s.updater.check();await s.updater.check();assert.equal(s.reloads,1);
  s.now+=60000;await s.updater.check();assert.equal(s.reloads,2);
  s.now+=60000;await s.updater.check();assert.equal(s.reloads,2);assert.equal(s.manual,true);
  s.disk.version='0.4.186';await s.updater.check();assert.equal(s.reloads,3);assert.equal(s.manual,false);
});

test('a withdrawn update clears its notice without touching the running version',async()=>{
  const s=setup();s.busy=true;await s.updater.check();
  s.disk.version='0.4.184';await s.updater.check();
  assert.deepEqual(s.notices,['0.4.185',null]);assert.equal(s.reloads,0);
});

test('real chat state protects active panels, approvals, unsaved images and pending work',async()=>{
  const s=setup(),service=CindyChatService.create({chrome:s.chrome,now:()=>s.now});
  await service.load();
  let disconnect;
  const notices=[];
  service.connect({name:'cindy-chat',onDisconnect:{addListener:f=>{disconnect=f;}},onMessage:{addListener(){}},postMessage:v=>notices.push(v)});
  assert.equal(service.updateBlocked(),true);
  service.notifyUpdate('0.4.185');assert.deepEqual(notices,[{type:'extensionUpdate',version:'0.4.185'}]);
  disconnect();assert.equal(service.updateBlocked(),false);
  for(const transient of [{pending:{}},{syncing:true},{capturing:true},{shots:[{}]},{queue:[{shots:[{}]}]},{approval:{at:50}}]){
    service._chats.set('a',{shots:[],queue:[],...transient});
    assert.equal(service.updateBlocked(),true);
  }
  s.now+=650000;assert.equal(service.updateBlocked(),false);
});

test('an update reattaches drafts to the original document only, even with duplicate URLs',async()=>{
  const s=setup(),url='https://example.org/shared';
  const docs=new Map([[11,'doc-a'],[12,'doc-b'],[13,'doc-c']]);
  s.chrome.webNavigation={getFrame:async({tabId,frameId})=>{
    assert.equal(frameId,0);
    if(tabId===14)throw Error('Tab closed');
    return {documentId:docs.get(tabId),url};
  }};
  const session={cindyChatTabs:[[11,'a'],[12,'b'],[13,'c'],[14,'d']]};
  s.chrome.storage.session={get:async()=>session,set:async value=>Object.assign(session,value)};
  s.storage.cindyChats=['a','b','c','d'].map(id=>({id,url,draft:'draft '+id,messages:[]}));
  const before=CindyChatService.create({chrome:s.chrome});
  await before.load();
  s.tabs=before.updateTabs();
  await s.updater.check();
  assert.equal(s.reloads,1);
  assert.deepEqual(s.storage.reloadedFor.tabs,[[11,'a','doc-a'],[12,'b','doc-b'],[13,'c','doc-c']]);
  assert.equal(JSON.stringify(s.storage.reloadedFor).includes(url),false);
  assert.deepEqual(await CindyExtensionUpdate.restoreTabs(s.chrome),[]);
  delete session.cindyChatTabs;
  docs.set(12,'doc-new');docs.delete(13);
  s.chrome.runtime.getManifest=()=>s.disk;
  const after=CindyChatService.create({chrome:s.chrome,restoreTabs:CindyExtensionUpdate.restoreTabs});
  await after.load();
  assert.deepEqual(session.cindyChatTabs,[[11,'a']]);
  assert.equal(after._chats.get('a').draft,'draft a');
  assert.equal(after._chats.get('a').tabId,11);
  assert.equal(after._chats.get('b').tabId,null);
  assert.equal(after._chats.get('c').tabId,null);
  assert.equal(after.history().length,4);
  assert.equal(s.storage.reloadedFor,undefined);
});

test('a late panel sees the pending update and a withdrawn one stays cleared',async()=>{
  const s=setup(),service=CindyChatService.create({chrome:s.chrome});
  const notices=[],port={name:'cindy-chat',onDisconnect:{addListener(){}},onMessage:{addListener(){}},postMessage:v=>notices.push(v)};
  service.notifyUpdate('0.4.185',true);
  service.connect(port);
  service.notifyUpdate(null);
  service.connect(port);
  assert.deepEqual(notices,[{type:'extensionUpdate',version:'0.4.185',manual:true},{type:'extensionUpdate',version:null}]);
});

test('saving a draft prevents an update until the most recent write succeeds',async()=>{
  const s=setup(),service=CindyChatService.create({chrome:s.chrome});
  let receive,disconnect;
  const answers=[];
  service.connect({
    name:'cindy-chat',postMessage:message=>answers.push(message),
    onDisconnect:{addListener:f=>{disconnect=f;}},
    onMessage:{addListener:f=>{receive=f;}},
  });
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const tab={id:1,url:'https://example.org/',title:'Current'};
  await service.load();
  receive({type:'watch',tab});
  await tick();
  const chatId=answers.at(-1).chat.id;
  let writing=Promise.withResolvers(),saved=Promise.withResolvers();
  s.chrome.storage.local.set=data=>{writing.resolve(data);return saved.promise;};
  receive({type:'draft',chatId,draft:'first'});
  await tick();
  disconnect();
  assert.equal(service.updateBlocked(),true);
  assert.equal((await writing.promise).cindyChats[0].draft,'first');
  assert.equal(service.updateBlocked(),true);
  saved.reject(Error('Storage full'));
  await tick();
  assert.equal(service.updateBlocked(),true);
  writing=Promise.withResolvers();saved=Promise.withResolvers();
  receive({type:'draft',chatId,draft:'recovered'});
  assert.equal((await writing.promise).cindyChats[0].draft,'recovered');
  saved.resolve();await tick();
  assert.equal(service.updateBlocked(),false);
});
