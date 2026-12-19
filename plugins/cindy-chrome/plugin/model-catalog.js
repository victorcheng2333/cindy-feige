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
