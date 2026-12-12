'use strict';
(()=>{
  const groupStyle={title:'Cindy',color:'green'};
  const validId=id=>Number.isSafeInteger(id)&&id>=0;
  function create({chrome,owned,calls}){
    const {tabs,windows}=chrome;
    const opening=new Map();
    const activeByWindow=new Map();
    const foregroundClosed=Symbol('foregroundClosed');
    const currentCalls=()=>[...calls()].filter(c=>!c.cancelled&&Object.hasOwn(c,'panelTabId'));
    function observe(payload,taskId){
      if(!taskId||payload.guard!==true||payload.own===true||!validId(payload.tabId))return;
      const matches=currentCalls().filter(c=>c.panelTabId===payload.tabId);
      if(matches.length===1)matches[0].panelTaskId=taskId;
    }
    function source(payload,taskId){
      if(payload.guard!==true)return null;
      if(Object.hasOwn(payload,'sourceTabId'))return validId(payload.sourceTabId)?payload.sourceTabId:null;
      const active=currentCalls();
      const matches=taskId?active.filter(c=>c.panelTaskId===taskId):[];
      if(matches.length===1)return matches[0].panelTabId;
      if(active.length!==1||active[0].panelTaskId&&active[0].panelTaskId!==taskId)return null;
      return active[0].panelTabId;
    }
    const find=id=>opening.get(id)||[...owned.values()].find(r=>r.id===id&&r.panelWindow!=null);
    const unchanged=(r,t)=>!!t&&!r.claimed&&t.windowId===r.panelWindow&&!t.pinned&&t.groupId===r.panelGroup;
    function removed(id,{windowId,isWindowClosing}={}){
      opening.delete(id);
      if(!activeByWindow.has(windowId))return;
      const remaining=r=>r.id!==id&&r.panelWindow===windowId&&r.temporaryRead&&!r.claimed;
      if(isWindowClosing!==false||![...opening.values(),...owned.values()].some(remaining))activeByWindow.delete(windowId);
      else if(activeByWindow.get(windowId)===id)activeByWindow.set(windowId,foregroundClosed);
    }
    function detached(id,windowId){
      if(activeByWindow.get(windowId)===id)activeByWindow.delete(windowId);
    }
    function autoSelected(id,windowId){
      if(!activeByWindow.has(windowId))return false;
      const closed=activeByWindow.get(windowId)===foregroundClosed;
      activeByWindow.set(windowId,id);
      if(!closed)return false;
      const r=find(id);
      return r?.temporaryRead===true&&r.panelWindow===windowId;
    }
    function protectedTab(tab){
      const r=find(tab.id);
      if(!r)return false;
      if(tab.active||!unchanged(r,tab))return true;
      return r.temporaryRead===true&&(!!tab.pendingUrl||(!!r.actualUrl&&tab.url!==r.actualUrl));
    }
    async function discardLoadError(tab,remove){
      const r=opening.get(tab.id);
      if(!r||!chrome.webNavigation?.getFrame)return false;
      const safe=t=>!!t&&opening.get(t.id)===r&&unchanged(r,t)&&!t.active&&t.status==='complete'&&!t.pendingUrl&&t.url===tab.url;
      const failedDocument=async()=>{
        const frame=await chrome.webNavigation.getFrame({tabId:tab.id,frameId:0}).catch(()=>null);
        return frame?.errorOccurred&&frame.url===tab.url?frame.documentId:null;
      };
      if(!safe(tab))return false;
      const failed=await failedDocument();
      if(!failed||!safe(tab))return false;
      return remove(tab,async current=>{
        if(!safe(current)||await failedDocument()!==failed)return false;
        return safe(await tabs.get(tab.id).catch(()=>null));
      }).catch(()=>false);
    }
    function claim(id){
      const r=find(id);
      if(r)r.claimed=true;
      return !!r;
    }
    async function liveGroup(windowId){
      for(const r of owned.values()){
        if(r.panelWindow!==windowId||r.claimed||!validId(r.panelGroup))continue;
        const member=await tabs.get(r.id).catch(()=>null);
        if(unchanged(r,member))return r.panelGroup;
      }
      return null;
    }
    async function style(groupId){
      if(!chrome.tabGroups?.update)return;
      const group=await chrome.tabGroups.get(groupId).catch(()=>null);
      if(!group||group.title)return;
      const members=await tabs.query({groupId}).catch(()=>[]);
      if(!members.length||members.some(t=>{
        const r=find(t.id);
        return !r||!unchanged(r,t)||t.active;
      }))return;
      await chrome.tabGroups.update(groupId,{...groupStyle,collapsed:true}).catch(()=>{});
    }
    async function upgradeGroups(previousVersion,marked){
      if(!['0.4.186','0.4.187','0.4.188','0.4.189'].includes(previousVersion)||!marked.size||!chrome.tabGroups?.query)return;
      const legacy={title:'Cindy · Feige',color:previousVersion==='0.4.189'?'green':'red'};
      const groups=await chrome.tabGroups.query(legacy).catch(()=>[]);
      for(const {id} of groups){
        const members=await tabs.query({groupId:id}).catch(()=>[]);
        const current=await chrome.tabGroups.get(id).catch(()=>null);
        if(!current||current.shared||current.title!==legacy.title||current.color!==legacy.color)continue;
        if(!members.length||members.some(t=>t.pinned||!marked.has(t.id)))continue;
        await chrome.tabGroups.update(id,groupStyle).catch(()=>{});
      }
    }
    async function styleExisting(){
      const ids=new Set();
      for(const r of owned.values())if(r.panelWindow!=null&&!r.claimed&&validId(r.panelGroup))ids.add(r.panelGroup);
      for(const id of ids)await style(id);
    }
    async function group(r){
      if(!tabs.group)return;
      const existing=await liveGroup(r.panelWindow);
      const place=async id=>{
        const tab=await tabs.get(r.id).catch(()=>null);
        if(!unchanged(r,tab)||tab.active||validId(tab.groupId))return false;
        r.panelGroup=await tabs.group({tabIds:[r.id],...(id===null?{createProperties:{windowId:r.panelWindow}}:{groupId:id})});
        return true;
      };
      if(existing!==null&&await place(existing).catch(()=>false))return;
      if(await place(null).catch(()=>false))await style(r.panelGroup);
    }
    async function open(payload,taskId){
      const sourceId=source(payload,taskId);
      if(!validId(sourceId))return null;
      const prefs=await chrome.storage.local.get('cindyReadingPreferences').catch(()=>({}));
      const mode=prefs.cindyReadingPreferences?.panelTabMode;
      if(mode==='window')return null;
      const origin=await tabs.get(sourceId).catch(()=>null);
      if(!origin||origin.incognito||!validId(origin.windowId))return null;
      const win=await windows.get(origin.windowId).catch(()=>null);
      if(win?.type!=='normal')return null;
      let tab;
      try{tab=await tabs.create({windowId:win.id,active:false,url:payload.url});}
      catch(error){
        if(error?.message===`No window with id: ${win.id}.`)return null;
        throw error;
      }
      const temporaryRead=payload.temporaryRead===true;
      if(temporaryRead&&!activeByWindow.has(win.id))activeByWindow.set(win.id,origin.active?origin.id:undefined);
      const placement={id:tab.id,panelWindow:win.id,panelGroup:tab.groupId,claimed:!!tab.active,temporaryRead};
      opening.set(tab.id,placement);
      if(mode!=='background')await group(placement).catch(()=>{});
      return tab;
    }
    function take(id){
      const placement=opening.get(id);
      opening.delete(id);
      return placement;
    }
    return {open,observe,claim,take,removed,detached,autoSelected,protectedTab,discardLoadError,styleExisting,upgradeGroups};
  }
  globalThis.CindyAgentTabs={create};
})();
