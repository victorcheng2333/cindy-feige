// Sandbox orchestration only; browser access stays in the bundled Node/Chrome bridge.
const policyReady = import('/extension/policy.js').then(() => globalThis.MyBrowserPolicy);
const channel = new BroadcastChannel('my-browser');
let writes = Promise.resolve();
const serialize = fn => { const next = writes.then(fn,fn); writes = next.catch(() => {}); return next; };
const fail = (error,message,execution = 'not_executed') => ({ok:false,error,message,execution});
// Cindy hosts that implement the browserExtension slot own the extension bridge: jobs,
// paired identities and learning relays travel over the plugin pipe and the bundled worker never
// binds a loopback port. Older hosts reject the pipe type, so the worker bridge stays the fallback;
// a refusal is never treated as a connection. Only that rejection marks a host as older: the host's
// pipe throws INVALID_PARAMS ("未知的管子消息类型") for a message type it does not know (or, older
// still, answers with nothing). Any other failure (HOST_NOT_READY while the bridge starts,
// PERMISSION_DENIED while the plugin is being enabled, a pipe timeout) is not remembered, so the next
// call asks again instead of starting the worker bridge and competing with the host for its ports.
const HOST_KINDS={status:'status',act:'act',setTrustedClients:'setTrustedClients',learningActive:'relayActive',learningProgress:'relayProgress',learningResult:'relayResult',leaseTab:'leaseTab',releaseTab:'releaseTab'};
let hostBridge=null;
async function hostRequest(kind,params = {},reach = 'not_executed') {
  let r;
  try { r=await cindy.send({type:'browser-extension-request',kind,...params}); }
  catch (e) {
    // Electron keeps only the message of a rejected pipe call: "… Error: [INVALID_PARAMS] …".
    const code=e?.code || /\[([A-Z][A-Z_]+)\]/.exec(e?.message || '')?.[1];
    return {...fail('HOST_BRIDGE_UNAVAILABLE',e?.message || 'Cindy did not accept the browser extension request.',reach),...(code ? {hostCode:code} : {}),...(/未知的管子消息类型|unknown (?:pipe )?message type/i.test(e?.message || '') ? {unknownPipeType:true} : {})};
  }
  if (r && typeof r === 'object' && r.ok === false && r.errorCode) return {...fail(r.errorCode,r.message || 'Cindy refused the browser extension request.',reach),hostRefused:true};
  // A host with the slot always answers with an object; no answer at all is an older host's pipe.
  if (!r || typeof r !== 'object') return {...fail('HOST_BRIDGE_UNAVAILABLE','Cindy returned no browser extension result.',reach),unknownPipeType:true};
  return r;
}
async function detectHostBridge() {
  if (hostBridge !== null) return hostBridge;
  const r=await hostRequest('status');
  // A host that answers (even HOST_NOT_READY while its bridge starts) has the slot.
  if (r.ok === true || r.error === 'HOST_NOT_READY') return hostBridge=true;
  // Only an older host's rejection of the unknown pipe type selects the bundled worker for good.
  if (r.hostCode === 'INVALID_PARAMS' || r.error === 'INVALID_PARAMS' || r.unknownPipeType) return hostBridge=false;
  // Anything else is transient and not remembered: this call goes to the host, which reports its own
  // error, and the next call probes again. The worker never starts a competing bridge on a guess.
  return true;
}
function hostParams(method,params) {
  if (method === 'act') return {action:params.action,payload:params.payload || {}};
  if (method === 'setTrustedClients') return {clients:params.clients || []};
  if (method === 'learningProgress') return {id:params.id,progress:params.progress};
  if (method === 'learningResult') return {id:params.id,result:params.result};
  if (method === 'learningActive') return {id:params.id};
  return {};
}
async function node(method, params = {}) {
  const kind=HOST_KINDS[method];
  if (kind && await detectHostBridge()) {
    const r=await hostRequest(kind,hostParams(method,params),method === 'act' ? 'unknown' : 'not_executed');
    if (method !== 'status' || !r.ok) return r;
    // The settings page shows where the developer-loadable extension lives; only the worker knows.
    const described=await node('describe');
    return {...r,...(described?.ok ? {extension_dir:described.extension_dir} : {})};
  }
  // A transport rejection (timeout, refused/broken stdio) can arrive after the worker already
  // accepted an act job, so it must not be reported as "not executed". This mirrors the
  // structured NODE_UNAVAILABLE path below instead of letting the exception escape to the
  // generic handler, which only knew about browser_act.
  const reach = ['act','openInstallation'].includes(method) ? 'unknown' : 'not_executed';
  let r;
  try {
    r = await cindy.node.request({method,params,timeoutMs:method === 'act' ? 65000 : method === 'openInstallation' ? 45000 : 10000});
  } catch (e) {
    return fail('NODE_UNAVAILABLE',e.message || 'Re-enable Cindy Chrome and check its connection.',reach);
  }
  if (!r.ok) return fail('NODE_UNAVAILABLE', r.message || 'Re-enable Cindy Chrome and check its connection.', reach);
  return r.result;
}
async function load() {
  const r = await fetch('/kv');
  if (!r.ok) throw new Error('Cannot read saved settings. Reload plugin settings; no browser action was started.');
  return {cfg:await r.json()};
}
// Pushes the paired browsers to the bridge (Cindy's, or the bundled worker on older Cindy). There are no
// site lists (2026-10-30): safety is the task's permission mode and review, as in Cindy's own browser;
// lists saved by older versions stay in storage unused.
function sync() {
  return serialize(async () => {
    const {cfg} = await load();
    const paired = await node('setTrustedClients',{clients:cfg.pairedClients || []});
    if (!paired?.ok) {
      const error = new Error(paired.message || 'Cannot synchronize paired browsers.');
      error.code = paired.error || 'SETTINGS_ERROR';
      error.execution = paired.execution || 'not_executed';
      throw error;
    }
  });
}
async function handleTool(name,args) {
  const P = await policyReady;
  if (!['browser_status','browser_tabs','browser_read','browser_act'].includes(name)) return fail('UNKNOWN_TOOL','Use a declared Cindy Chrome tool.');
  await sync(); // Every call: a restarted worker must not silently lose paired browsers.
  if (name === 'browser_status') {
    const status=await node('status'), installation=await node('installation');
    if (!status?.ok) return status||fail('STATUS_UNAVAILABLE','Cannot check browser connections. Re-enable Cindy Chrome and refresh its settings.');
    // Tool output is an explicit projection. The settings channel below retains
    // extension_dir and pairing identity details without sending them to AI.
    return {ok:true,version:status.version,protocol:status.protocol,extension_connected:status.extension_connected,nativeBinding:status.nativeBinding,
      clients:(status.clients || []).map(c=>({id:c.id,browser:c.browser,version:c.version,protocolVersion:c.protocolVersion,connected:c.connected,trusted:c.trusted,identitySupported:c.identitySupported,nativeBindingRequired:c.nativeBindingRequired})),
      installation:{ok:!!installation?.ok,browsers:(installation?.browsers || []).map(b=>({browser:b.browser,supported:b.supported,installed:b.installed,published:b.published,bundled:b.bundled}))},
      how_to_install:'Open Cindy Chrome plugin settings and choose Install extension. Chrome uses the official Chrome Web Store listing; Edge uses the developer directory fallback until an Edge store route is published. Keep Cindy Chrome enabled after installation; updated official extensions connect automatically. If nativeBinding is unavailable, re-enable the plugin; new profiles need Chrome extension 0.4.16 or later. Directory loading is the only developer fallback included in this plugin package.'};
  }
  if (name === 'browser_tabs') return node('act',{action:'tabs',payload:P.validate('tabs',args)});
  if (name === 'browser_read') {
    if (args.recipe) {
      if (args.recipe !== 'x_mentions' || (args.url && !/^https:\/\/(?:x\.com|twitter\.com)\/notifications\/mentions\/?$/.test(args.url))) return fail('INVALID_RECIPE','x_mentions reads only the signed-in X mentions page.');
      args={...args,url:args.url || 'https://x.com/notifications/mentions',mode:'extract',selector:'main',multiple:true,from:'article[data-testid="tweet"]',waitFor:'article[data-testid="tweet"]',emptySelector:'[data-testid="emptyState"]',fields:{author:'[data-testid="User-Name"]',text:'[data-testid="tweetText"]',time:{selector:'time',attr:'datetime'},url:{selector:'a:has(time)',attr:'href'}}};
    }
    const mode = args.mode || 'content';
    if (!['content','snapshot','text','extract'].includes(mode)) return fail('INVALID_MODE','Use content, snapshot, text or extract.');
    P.validate(mode,args);
    return node('act',{action:mode,payload:args});
  }
  P.validate(args.kind,args);
  const result = await node('act',{action:args.kind,payload:args});
  return result;
}
cindy.onHostMessage(async msg => {
  if (msg.type !== 'tool-call') return handleLearningHostMessage(msg);
  let result;
  try { result = await handleTool(msg.tool,msg.args || {}); }
  catch (e) {
    // Throws here are local validation or orchestration failures. Worker transport
    // already maps in-flight act failures to unknown inside node(); do not upgrade a
    // pre-dispatch error into an unknown side effect.
    result = fail('PLUGIN_ERROR',e.message || 'Reload Cindy Chrome settings and check the connection.','not_executed');
  }
  // Business errors stay structured so an unknown side-effect outcome is never lost in prose.
  await cindy.send({type:'tool-result',callId:msg.callId,ok:true,result});
});
channel.onmessage = async ev => {
  const m = ev.data || {};
  if (!['status-request','install-request','model-get','model-set'].includes(m.type) || typeof m.id !== 'string') return;
  let result;
  try {
    if (m.type === 'model-get') result = await modelSettings();
    else if (m.type === 'model-set') result = await saveModelRoute(m.route);
    else if (m.type === 'install-request') result = await node('openInstallation',{browser:m.browser,mode:m.mode});
    else { await sync(); result = {...await node('status'),installation:await node('installation')}; }
  } catch (e) { result = fail(e?.code || 'SETTINGS_ERROR',e.message || 'Reload plugin settings.',e?.execution || 'not_executed'); }
  channel.postMessage({type:'response',id:m.id,result});
};

// Browser-initiated learning requests are delivered by the paired local bridge.
let learningService,hostLocale='en';
// The side panel's model menu, built from what Cindy gives plugins: runnable routes from
// cindy.tasks, display data from the read-only catalog, and (when the user approved
// modelPreferences) the app's favorites and recently used models. On hosts with remoteRoutes
// it also lists the models of the account's other computers and provider shares; reading
// never calls a model.
// antigravity is Cindy's built-in Agy engine; acp covers the plugin engines installed in Cindy.
const MODEL_AGENT={'claude-code':'cc',codex:'codex',pi:'pi',antigravity:'antigravity',acp:'acp'};
const modelKey=(agent,providerId,model)=>[agent,providerId,model].join('\n');
// The store extension only relays agentKind/providerId/model/effort/fastMode, so a remote
// source travels inside providerId and is restored here before Cindy sees the route.
const REMOTE_PREFIX='remote~';
const encodeRemoteProvider=(deviceId,providerId)=>REMOTE_PREFIX+deviceId+'~'+providerId;
function decodeRoute(route) {
  if (!route || typeof route.providerId !== 'string' || !route.providerId.startsWith(REMOTE_PREFIX)) return route;
  const rest=route.providerId.slice(REMOTE_PREFIX.length),cut=rest.indexOf('~');
  if (cut <= 0 || cut === rest.length-1) throw Error('INVALID_INPUT');
  return {...route,agentDeviceId:rest.slice(0,cut),providerId:rest.slice(cut+1)};
}
const VALID_AGENT_KINDS=['cc','codex','pi','acp','antigravity'];
function validModelRoute(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  const str=(v,max)=>typeof v === 'string' && v.length > 0 && v.length <= max;
  return VALID_AGENT_KINDS.includes(r.agentKind) && str(r.providerId,300) && str(r.model,300) &&
    typeof (r.effort ?? '') === 'string' && [true,false,'ultrafast',undefined].includes(r.fastMode) &&
    (r.agentDeviceId === undefined || str(r.agentDeviceId,160)) && (r.modelGroup === undefined || str(r.modelGroup,300));
}
async function savedModelRoute() {
  const {cfg}=await load();
  return validModelRoute(cfg.modelRoute) ? cfg.modelRoute : null;
}
async function modelSettings() {
  const caps=await cindy.tasks?.capabilities?.().catch(()=>null);
  return {ok:true,route:await savedModelRoute(),remoteRoutes:caps?.remoteRoutes === true,pluginDefaultModel:caps?.pluginDefaultModel === true};
}
function saveModelRoute(route) {
  if (route !== null && !validModelRoute(route)) return fail('INVALID_INPUT','Choose a model again.');
  const clean=route && {agentKind:route.agentKind,providerId:route.providerId,model:route.model,effort:route.effort || '',fastMode:route.fastMode ?? false,
    ...(route.agentDeviceId !== undefined ? {agentDeviceId:route.agentDeviceId} : {}),...(route.modelGroup !== undefined ? {modelGroup:route.modelGroup} : {})};
  return serialize(async()=>{
    const {cfg}=await load();
    const next={...cfg};if (clean) next.modelRoute=clean;else delete next.modelRoute;
    const r=await fetch('/kv',{method:'PUT',body:JSON.stringify(next)});
    if (!r.ok) return fail('SAVE_FAILED','Cannot save the model. Try again.');
    return {ok:true,route:clean};
  });
}
// The translation model as the side panel sees it: a remote source is encoded like the menu entries.
async function sidePanelTranslationModel(req) {
  if (req.clear || req.route) {
    const saved=await saveModelRoute(req.clear ? null : decodeRoute(req.route));
    if (!saved.ok) throw Error(saved.error || 'SAVE_FAILED');
  }
  const route=await savedModelRoute();
  if (!route) return {route:null};
  const {agentDeviceId,modelGroup,...rest}=route;
  return {route:{...rest,providerId:agentDeviceId ? encodeRemoteProvider(agentDeviceId,route.providerId) : route.providerId},...(modelGroup ? {group:true} : {})};
}
async function sidePanelModels(initialProvider,localOnly=false) {
  const caps=await cindy.tasks.capabilities?.().catch(()=>null);
  if(!caps?.operations?.includes('models')||!caps.operations.includes('setModel'))return {models:[],favorites:[],recents:[],preferences:'unsupported'};
  const [{models=[]}={},catalog,prefs,{localTaskModels,readRemoteModels}]=await Promise.all([
    cindy.tasks.models(),
    fetch('/agent-models').then(r=>r.ok?r.json():null).catch(()=>null),
    fetch('/model-preferences').then(async r=>r.status===404?{state:'unsupported'}:r.status===403?{state:'denied'}:r.ok?{state:'ok',...await r.json()}:{state:'unavailable'}).catch(()=>({state:'unavailable'})),
    import('/model-catalog.js'),
  ]);
  const named=new Map();
  for(const m of catalog?.models||[])named.set(modelKey(MODEL_AGENT[m.agent],m.providerId,m.id),m);
  const out=[],seen=new Set(),str=(v,max)=>typeof v==='string'&&v.length<=max?v:undefined;
  for(const {route,efforts,supportsFastMode,name,providerName,visible} of localTaskModels(models,catalog)){
    const key=modelKey(route.agentKind,route.providerId,route.model);seen.add(key);
    const info=named.get(key)||{};
    const isAcp=route.agentKind==='acp';
    out.push({name:info.name||str(name,200)||route.model,provider:info.providerName||str(providerName,120)||'',visible:info.visible!==false&&visible!==false,
      harnessName:str(info.harnessName,80),
      description:str(info.description,600),icon:str(info.icon,64),group:str(info.group,64),logoKind:str(info.logoKind,64),
      contextWindow:Number.isSafeInteger(info.contextWindow)?info.contextWindow:undefined,
      efforts:Array.isArray(efforts)?efforts.filter(e=>typeof e==='string').slice(0,9):[],
      effortDisplayNames:info.effortDisplayNames&&typeof info.effortDisplayNames==='object'?info.effortDisplayNames:undefined,
      defaultEffort:route.effort||'',supportsFastMode:isAcp?false:(supportsFastMode===true||info.supportsFastMode===true),
      route:{agentKind:route.agentKind,providerId:route.providerId,model:route.model,effort:route.effort||'',fastMode:isAcp?false:(route.fastMode??false)}});
    if(out.length>=500)break;
  }
  let partial=false,moreUnavailable=false;
  if(caps.remoteRoutes===true){
    const remote=await readRemoteModels(catalog,initialProvider,{localOnly});
    partial=remote.partial;
    moreUnavailable=remote.unavailable;
    for(const {m,loc} of remote.rows){
      if(out.length>=640)break;
      const agentKind=MODEL_AGENT[m?.agent];
      if(!agentKind||typeof m.id!=='string'||typeof m.providerId!=='string')continue;
      const providerId=encodeRemoteProvider(loc.agentDeviceId,m.providerId);
      if(providerId.length>200||m.id.length>200)continue;
      const key=modelKey(agentKind,providerId,m.id);if(seen.has(key))continue;seen.add(key);
      const place=str(loc.name,80)||loc.agentDeviceId.slice(0,12);
      const isAcp=agentKind==='acp';
      out.push({name:str(m.name,200)||m.id,provider:(str(m.providerName,120)||m.providerId)+' · '+place,visible:m.visible!==false,
        harnessName:str(m.harnessName,80),
        description:str(m.description,600)?.slice(0,240),icon:str(m.icon,64),group:str(m.group,64),logoKind:str(m.logoKind,64),
        contextWindow:Number.isSafeInteger(m.contextWindow)?m.contextWindow:undefined,
        efforts:Array.isArray(m.efforts)?m.efforts.filter(e=>typeof e==='string').slice(0,9):[],
        effortDisplayNames:m.effortDisplayNames&&typeof m.effortDisplayNames==='object'?m.effortDisplayNames:undefined,
        defaultEffort:typeof m.defaultEffort==='string'?m.defaultEffort:'',supportsFastMode:isAcp?false:m.supportsFastMode===true,
        route:{agentKind,providerId,model:m.id,effort:typeof m.defaultEffort==='string'?m.defaultEffort:'',fastMode:false}});
    }
  }
  const local=item=>item&&seen.has(modelKey(item.agent,item.providerId,item.modelId));
  return {models:out,preferences:prefs.state,...(partial?{partial:true}:{}),...(moreUnavailable?{moreUnavailable:true}:{}),
    favorites:prefs.state==='ok'&&Array.isArray(prefs.favorites)?prefs.favorites.filter(local).slice(0,100):[],
    recents:prefs.state==='ok'&&Array.isArray(prefs.recents)?prefs.recents.filter(local).slice(0,20):[]};
}
// Star toggles in the side panel edit the app's own favorites (two-way, same list).
async function sidePanelFavorite(mutation) {
  const r=await fetch('/model-preferences/favorites',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(mutation)});
  if(r.status===404)throw Error('UPDATE_CINDY');
  const body=await r.json().catch(()=>null);
  if(!r.ok||!body?.ok)throw Error(body?.errorCode||'FAVORITE_FAILED');
  return {favorites:Array.isArray(body.favorites)?body.favorites:[]};
}
// The user's local projects in Cindy, offered by the side panel: a chat in one runs in that folder.
// Cindy's "Chats" entry is left out, since no project already means a chat there.
async function sidePanelProjects(){
  const caps=await cindy.tasks?.capabilities?.().catch(()=>null);
  if(caps?.imProjects!==true||caps?.imProjectOverrides!==true||typeof cindy.tasks?.imProjects!=='function')throw Error('UPDATE_CINDY');
  let r;
  try{r=await cindy.tasks.imProjects();}
  catch(e){throw Error(e?.code==='PERMISSION_DENIED'?'PROJECTS_NOT_ALLOWED':e?.code||'PROJECTS_UNAVAILABLE');}
  const text=(v,max)=>typeof v==='string'&&v.trim()&&v.length<=max?v:null;
  return (Array.isArray(r?.projects)?r.projects:[]).filter(p=>text(p?.directory,4096)&&text(p?.id,4096)&&p.id===p.directory)
    .map(p=>({id:p.id,label:text(p.label,200)||p.id.split('/').filter(Boolean).at(-1)||p.id})).slice(0,200);
}
// The version of the Chrome extension shipped in this package, read from the installed files: a developer
// build of the extension compares it with its own and reloads itself after the plugin was updated.
let bundledExtension=null;
function bundledExtensionVersion(){
  bundledExtension??=fetch('/extension/manifest.json',{cache:'no-store'}).then(r=>r.json()).then(m=>typeof m?.version==='string'?m.version:null).catch(()=>{bundledExtension=null;return null;});
  return bundledExtension;
}
async function getLearningService() {
  if(!learningService)learningService=Promise.all([import('/extension/learning-core.js'),import('/learning-service.js'),import('/translation-task.js'),import('/chat-usage.js'),import('/app-history.js')]).then(([,module,adapter,usage,apps])=>{
    const binding=(field,kind,extra={})=>adapter.createTranslationTask({...extra,tasks:cindy.tasks,locale:()=>hostLocale,kind,interval:kind==='chat'?200:700,
      // An agent at work (searching, running commands) needs longer than a translation; this still ends
      // well inside the time Cindy keeps a side panel request open.
      ...(kind==='chat'?{timeout:2*globalThis.CindyLearning.learningTiming.model,runningLimit:globalThis.CindyLearning.learningTiming.chatRunning}:{}),
      defaultRoute:()=>savedModelRoute().catch(()=>null),
      load:async()=>(await load()).cfg[field],
      save:value=>serialize(async()=>{const {cfg}=await load();const r=await fetch('/kv',{method:'PUT',body:JSON.stringify({...cfg,[field]:value})});if(!r.ok)throw Error('SAVE_FAILED');})
    });
    // Side panel chats keep their own task queue so a question never waits behind subtitle passages.
    const accountUsage=usage.createAccountUsage({call:cindy.host?.call?.bind(cindy.host)});
    const followUpBehavior=()=>fetch('/app-context').then(r=>r.json()).then(r=>r?.context?.followUpBehavior==='steer'?'steer':'queue').catch(()=>'queue');
    const translation=binding('translationTask','translation'),chat=binding('chatTask','chat',{accountUsage,targets:cindy.targets,followUpBehavior,leaseTab:(taskId,tabId,url,sites)=>hostRequest('leaseTab',{taskId,...(Number.isInteger(tabId)?{tabId}:{}),...(url?{url}:{}),...(Array.isArray(sites)&&sites.length?{sites}:{})}),releaseTab:taskId=>hostRequest('releaseTab',{taskId})});
    const model=(args,options)=>args?.purpose==='webpage-chat'
      ?chat(args.route?{...args,route:decodeRoute(args.route)}:args,options)
      :translation(args,options);
    const access=usage.createModelAccess({call:cindy.host?.call?.bind(cindy.host)});
    return module.createLearningService({
    core:globalThis.CindyLearning,locale:()=>hostLocale,tasks:cindy.tasks,
    model,
    library:args=>cindy.send({type:'library-request',...args}),
    models:async (initialProvider,localOnly)=>{
      const result=await sidePanelModels(initialProvider,localOnly);
      access.update(result.models);
      return result;
    },
    subscriptions:access.subscriptions,
    projects:sidePanelProjects,
    appHistory:apps.createAppHistory({call:cindy.host?.call?.bind(cindy.host),targets:cindy.targets,archive:cindy.tasks?.archive,accountUsage,
      followUpBehavior,
      locale:()=>hostLocale}),
    taskFiles:async()=>(await cindy.targets?.capabilities?.())?.taskFiles===true,
    extensionVersion:bundledExtensionVersion,
    favorite:sidePanelFavorite,
    translationModel:sidePanelTranslationModel,
    chatSettings:(...args)=>chat.settings(...args),
    revealChat:args=>chat.reveal(args),syncChat:args=>chat.sync(args),stateChat:args=>chat.state(args),rescopeChat:args=>chat.rescope(args),
    answerChat:args=>chat.answer(args),mediaChat:args=>chat.media(args),callChat:args=>chat.call(args),
    warmChat:args=>chat.prewarm(args.route?{...args,route:decodeRoute(args.route)}:args),
    resumeChat:(args,options)=>chat.resume(args,options),
    steerChat:args=>chat.steer(args),followUpBehavior,
    userBubble:()=>fetch('/app-context').then(r=>r.json()).then(r=>typeof r.context?.userBubble==='string'?r.context.userBubble:'default')
  });});
  return learningService;
}
async function handleLearningHostMessage(msg){
  if(msg.type==='host-context-changed'){hostLocale=msg.context?.locale||hostLocale;return;}
  // The host has no saved copy of the paired browsers and asks for them (the event keeps its published name).
  if(msg.type==='event'&&msg.name==='browser-extension-policy-request'){sync().catch(()=>{});return;}
  // Host-owned bridge delivers relays as its own event; the bundled worker uses a node notification.
  const relay=msg.type==='event'&&msg.name==='browser-extension-relay'?msg:msg.type==='event'&&msg.name==='node-notification'&&msg.method==='learning-request'?msg.params:null;
  if(!relay)return;
  const {id,clientId,request}=relay||{};
  let result,stage='accepted',timeline;
  try {
    await sync();
    const service=await getLearningService();
    result=await service.handle(clientId,request,async()=> (await node('learningActive',{id})).active===true,progress=>{
      stage=progress.stage;
      if(Array.isArray(progress.timeline))timeline=progress.timeline;
      return node('learningProgress',{id,progress});
    },{id});
  }catch(e){
    result={ok:false,error:e.message||'LEARNING_UNAVAILABLE',stage,...(typeof e.detail==='string'&&e.detail?{detail:e.detail.slice(0,300)}:{})};
    if(timeline&&(globalThis.CindyLearning.chatCanRecap(result.error)||result.error==='CHAT_NO_REPLY'))result.timeline=timeline;
  }
  await node('learningResult',{id,result});
}
// Resident logic establishes the bridge after paired browsers are loaded.
if(typeof document!=='undefined') {
  fetch('/app-context').then(r=>r.json()).then(r=>{hostLocale=r.context?.locale||'en';}).catch(()=>{});
  sync().then(()=>node('status')).catch(()=>{});
}
