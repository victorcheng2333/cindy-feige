async function readUsage(call,server,tool,args){
  const result=await call(server,tool,args);
  if(result?.isError||!Array.isArray(result?.content))return null;
  const text=result.content.find(item=>item?.type==='text')?.text;
  if(typeof text!=='string'||text.length>100000)return null;
  const value=JSON.parse(text);
  return value?.ok===true?value:null;
}

export function createModelAccess({call,now=Date.now}){
  let catalog=[];
  const known=new Map();
  async function check(route){
    const external=/^remote~([^~]+)~(.+)$/.exec(route.providerId);
    const providerId=external?'device:'+external[1]+':'+external[2]:route.providerId;
    const query={providerId,agentKind:route.agentKind};
    const response=await readUsage(call,'provider-info','inspect',query).catch(()=>null);
    return response?.providerId===providerId&&response?.connected===true&&response.accessKind==='subscription'&&
      response.topology===(external?'device':'local');
  }
  async function subscriptions(agent){
    if(typeof call!=='function'||!['cc','codex','pi','antigravity'].includes(agent))return [];
    const routes=new Map();
    for(const item of catalog){
      if(item.visible===false||item.route?.agentKind!==agent||!item.route.providerId)continue;
      routes.set(item.route.providerId,item.route);
      if(routes.size>=24)break;
    }
    const flags=await Promise.all([...routes.values()].map(async route=>{
      const key=JSON.stringify([route.agentKind,route.providerId]);
      let hit=known.get(key);
      if(!hit||now()-hit.at>=60000){
        hit={at:now(),value:check(route)};
        if(known.size>=96)known.delete(known.keys().next().value);
        known.set(key,hit);
      }
      return await hit.value?route.providerId:null;
    }));
    return flags.filter(Boolean);
  }
  return {update:models=>{catalog=Array.isArray(models)?models:[];},subscriptions};
}

export function createAccountUsage({call,now=Date.now,timeout=3500}){
  const cache=new Map();
  async function load(task){
    const sessionId=task.taskId;
    const direct=await readUsage(call,'cindy_helper','get_session_quota',{sessionId});
    if(!direct)return null;
    const scoped=globalThis.CindyLearning.chatQuota(direct);
    if(scoped||direct.status!=='unavailable')return scoped;
    const {providerId,model:modelId,agentKind,agentDeviceId}=task.resolvedConfig||{};
    if(!providerId||!modelId||!agentKind)return null;
    const snapshot=await readUsage(call,'provider-info','inspect',{sessionId,providerId,modelId,agentKind});
    if(!snapshot?.connected||snapshot.providerId!==providerId)return null;
    if(agentDeviceId&&agentDeviceId!=='local'&&snapshot.topology==='local')return null;
    return globalThis.CindyLearning.chatQuota(snapshot.quota);
  }
  return async task=>{
    if(typeof call!=='function'||!task?.taskId||task.status!=='active')return null;
    const route=task.resolvedConfig||{};
    const key=JSON.stringify([task.taskId,route.agentKind,route.providerId,route.agentDeviceId,route.model]);
    const hit=cache.get(key);
    if(hit&&now()<hit.expires)return hit.result;
    let timer;
    const entry={expires:now()+15000};
    const result=Promise.race([
      load(task).catch(()=>null),
      new Promise(resolve=>{timer=setTimeout(()=>resolve(null),timeout);}),
    ]).then(value=>{
      if(!value)entry.expires=now()+5000;
      return value;
    }).finally(()=>clearTimeout(timer));
    cache.delete(key);
    if(cache.size>=32)cache.delete(cache.keys().next().value);
    entry.result=result;
    cache.set(key,entry);
    return result;
  };
}
