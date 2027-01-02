const CATALOG_AGENT = { 'claude-code': 'cc', codex: 'codex', pi: 'pi', antigravity: 'antigravity', acp: 'acp' };
const CATALOG_FILTERED_BUILTINS = new Set(['cc', 'codex', 'pi']);

export function localTaskModels(models, catalog){
  const hasCatalog = Boolean(catalog && catalog.ok === true && Array.isArray(catalog.models));
  const catalogBuiltins = new Set();
  if(hasCatalog){
    for(const m of catalog.models){
      const mapped = CATALOG_AGENT[m?.agent];
      if(mapped && CATALOG_FILTERED_BUILTINS.has(mapped)) catalogBuiltins.add(mapped);
    }
  }
  const local=new Map(),agy=new Map();
  for(const item of models || []){
    const route=item?.route;
    if(!route||route.agentDeviceId)continue;
    if(hasCatalog && CATALOG_FILTERED_BUILTINS.has(route.agentKind) && !catalogBuiltins.has(route.agentKind))continue;
    if(route.agentKind==='acp' && (typeof route.providerId!=='string' || !route.providerId.startsWith('acp-plugin:')))continue;
    const key=JSON.stringify([route.agentKind,route.providerId,route.model]);
    const normalized = route.agentKind==='acp'
      ? {...item,supportsFastMode:false,route:{...route,fastMode:false}}
      : item;
    if(!local.has(key))local.set(key,normalized);
    if(route.agentKind!=='antigravity'||typeof item.name!=='string'||!item.name.trim())continue;
    const prior=agy.get(key);
    if(!prior||prior.name===route.model&&item.name!==route.model)agy.set(key,item);
  }
  if(hasCatalog){
    for(const m of catalog.models){
      if(m?.agent!=='acp'||typeof m.providerId!=='string'||!m.providerId.startsWith('acp-plugin:')||typeof m.id!=='string'||!m.id)continue;
      const key=JSON.stringify(['acp',m.providerId,m.id]);
      if(local.has(key))continue;
      local.set(key,{
        name:m.name||m.id,
        providerName:m.providerName||m.harnessName||'',
        visible:m.visible!==false,
        efforts:Array.isArray(m.efforts)?m.efforts:[],
        supportsFastMode:false,
        route:{agentKind:'acp',providerId:m.providerId,model:m.id,effort:typeof m.defaultEffort==='string'?m.defaultEffort:'',fastMode:false},
      });
    }
  }
  return Array.from(local,([key,item])=>{
    if(item.route.agentKind!=='antigravity')return item;
    const info=agy.get(key);
    if(!info)return agy.size?{...item,visible:false}:item;
    return {...item,name:info.name,providerName:info.providerName||item.providerName};
  });
}

export async function readRemoteModels(catalog,initialProvider,{fetcher=fetch,timeout=6000,localOnly=false}={}){
  const unique=new Map();
  for(const loc of Array.isArray(catalog?.locations)?catalog.locations:[]){
    const id=loc?.agentDeviceId;
    if(typeof id==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(id)&&!unique.has(id))unique.set(id,loc);
  }
  const all=[...unique.values()].slice(0,8);
  const selected=/^remote~([^~]+)~.+$/.exec(initialProvider||'')?.[1];
  const wanted=initialProvider?all.filter(loc=>loc.agentDeviceId===selected):localOnly?[]:all;
  const lists=await Promise.all(wanted.map(async loc=>{
    const controller=new AbortController();
    let timer;
    try{
      const deadline=new Promise(resolve=>{
        timer=setTimeout(()=>{controller.abort();resolve(null);},timeout);
      });
      const result=fetcher('/agent-models?agent_device_id='+encodeURIComponent(loc.agentDeviceId),{signal:controller.signal})
        .then(r=>r.ok?r.json():null)
        .then(body=>Array.isArray(body?.models)?body.models.map(m=>({m,loc})):null);
      return await Promise.race([deadline,result]);
    }catch{return null;}
    finally{clearTimeout(timer);}
  }));
  return {rows:lists.filter(Boolean).flat(),partial:wanted.length<all.length,unavailable:!catalog||lists.includes(null)};
}
