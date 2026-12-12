'use strict';
(()=>{
  const versions=/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){1,3}$/;
  function newer(next,current){
    if(![next,current].every(v=>typeof v==='string'&&versions.test(v)))return false;
    const a=next.split('.').map(Number),b=current.split('.').map(Number);
    if([...a,...b].some(n=>n>65535))return false;
    for(let i=0;i<4;i++)if((a[i]||0)!==(b[i]||0))return (a[i]||0)>(b[i]||0);
    return false;
  }

  function eligible(current,next){
    if(!next||next.manifest_version!==3||next.update_url||next.key!==current.key||
       next.background?.service_worker!==current.background?.service_worker||!newer(next.version,current.version))return false;
    return ['permissions','host_permissions','optional_permissions','optional_host_permissions'].every(key=>{
      const permissions=next[key]??[];
      return Array.isArray(permissions)&&permissions.every(p=>current[key]?.includes(p));
    });
  }

  async function documentFor(chrome,tabId){
    if(!Number.isInteger(tabId)||!chrome.webNavigation?.getFrame)return null;
    try{
      const frame=await chrome.webNavigation.getFrame({tabId,frameId:0});
      return frame?.documentId&&!frame.errorOccurred?frame:null;
    }catch{return null;}
  }
  async function captureTabs(chrome,tabs){
    const entries=await Promise.all(tabs.map(async([tabId,chatId,url])=>{
      const frame=await documentFor(chrome,tabId);
      return frame&&frame.url===url?[tabId,chatId,frame.documentId]:null;
    }));
    return entries.filter(Boolean);
  }
  async function restoreTabs(chrome){
    const {local,session}=chrome.storage;
    const {reloadedFor:marker}=await local.get('reloadedFor');
    if(!marker||marker.version!==chrome.runtime.getManifest().version||!Array.isArray(marker.tabs))return [];
    const matches=await Promise.all(marker.tabs.filter(Array.isArray).map(async([tabId,chatId,documentId])=>{
      const frame=await documentFor(chrome,tabId);
      return frame&&frame.documentId===documentId?[tabId,chatId]:null;
    }));
    const restored=matches.filter(Boolean);
    if(restored.length)await session.set({cindyChatTabs:restored});
    await local.remove('reloadedFor');
    return restored;
  }

  function create({chrome,load,blocked,notify,tabs=()=>[],idlePanelTabs=()=>[],now=Date.now,read=fetch}){
    const {runtime,management,storage}=chrome;
    const current=runtime.getManifest();
    let development=null,checking=null,pending=null,manual=false;
    function announce(version,needsReload=false){
      if(pending===version&&manual===needsReload)return;
      pending=version;manual=needsReload;notify(version,manual);
    }
    async function disk(){
      const response=await read(runtime.getURL('manifest.json'),{cache:'no-store',signal:AbortSignal.timeout(4000)});
      if(!response.ok)throw Error('MANIFEST_UNAVAILABLE');
      return response.json();
    }
    async function panelsReady(ids){
      const panels=await runtime.getContexts({contextTypes:['SIDE_PANEL']});
      if(panels.length!==ids.length)return false;
      if(!panels.length)return true;
      const urls=new Set(panels.map(p=>p.documentUrl));
      if(urls.size!==ids.length||ids.some(id=>!urls.has(runtime.getURL('sidepanel.html?tab='+id))))return false;
      const owners=await Promise.all(ids.map(id=>chrome.tabs.get(id)));
      return owners.every(tab=>tab?.active===false&&!tab.pendingUrl);
    }
    async function inspect(){
      if('update_url' in current||!current.key||!management?.getSelf)return;
      if(development===null)development=(await management.getSelf()).installType==='development';
      if(!development)return;
      const next=await disk();
      if(!eligible(current,next)){announce(null);return;}
      const {reloadedFor:previous}=await storage.local.get('reloadedFor');
      const tried=previous?.version===next.version&&previous.from===current.version;
      const exhausted=tried&&previous.attempt>=2;
      announce(next.version,exhausted);
      if(exhausted||blocked()||(tried&&now()-previous.at<60000))return;
      await load();
      if(blocked())return;
      const bindings=tabs();
      const savedTabs=await captureTabs(chrome,bindings);
      const confirmed=await disk();
      if(confirmed.version!==next.version||!eligible(current,confirmed)||blocked())return;
      const idle=idlePanelTabs();
      if(!idle||!await panelsReady(idle)||blocked())return;
      const restoredIds=new Set(savedTabs.map(([id])=>id));
      if(bindings.some(([id])=>idle.includes(id)&&!restoredIds.has(id)))return;
      const marker={from:current.version,version:next.version,attempt:tried?previous.attempt+1:1,at:now(),tabs:savedTabs};
      await storage.local.set({reloadedFor:marker});
      const stillReady=!blocked()&&await panelsReady(idle).catch(()=>false);
      if(!stillReady||blocked()){
        if(tried)await storage.local.set({reloadedFor:previous});
        else await storage.local.remove('reloadedFor');
        return;
      }
      runtime.reload();
    }
    function check(){
      return checking??=inspect().catch(()=>{}).finally(()=>{checking=null;});
    }
    return {check,get pending(){return pending;}};
  }

  globalThis.CindyExtensionUpdate={create,restoreTabs};
})();
