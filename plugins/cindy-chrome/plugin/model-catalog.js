export function localTaskModels(models){
  const local=new Map(),agy=new Map();
  for(const item of models){
    const route=item?.route;
    if(!route||route.agentDeviceId||route.agentKind==='acp')continue;
    const key=JSON.stringify([route.agentKind,route.providerId,route.model]);
    if(!local.has(key))local.set(key,item);
    if(route.agentKind!=='antigravity'||typeof item.name!=='string'||!item.name.trim())continue;
    const prior=agy.get(key);
    if(!prior||prior.name===route.model&&item.name!==route.model)agy.set(key,item);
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
