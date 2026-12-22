'use strict';
(()=>{
  const id=Number(new URLSearchParams(location.search).get('tab'));
  const ownTab=Number.isSafeInteger(id)&&id>0?id:null;
  const preferences=chrome.storage.local.get(['sidepanelModel','sidepanelModelMemory','cindyMenuLocale','cindyPrompts','cindyUserBubble','cindyFontSize']).catch(()=>null);
  const key=ownTab&&chrome.storage.session?'cindyReadingPosition:'+ownTab:null;
  const position={key,read:key?chrome.storage.session.get(key).catch(()=>({})):Promise.resolve({})};
  const tabInfo=t=>t&&{id:t.id,url:t.url||'',title:t.title||'',favIconUrl:t.favIconUrl||''};
  const backlog=[];
  let port=null,receive=message=>backlog.push(message),disconnect=()=>{port=null;};
  let moved=false;
  const onMoved=(tabId,change)=>{if(tabId===ownTab&&change.url)moved=true;};
  if(ownTab!=null)chrome.tabs.onUpdated.addListener(onMoved);
  try{
    port=chrome.runtime.connect({name:'cindy-chat'});
    port.onMessage.addListener(message=>receive(message));
    port.onDisconnect.addListener(()=>disconnect());
    port.postMessage({type:'config'});
  }catch{port?.disconnect?.();port=null;}
  const current=ownTab==null?null:chrome.tabs.get(ownTab).then(tab=>{
    if(port&&tab&&!moved)port.postMessage({type:'watch',tab:tabInfo(tab),compactCheck:true});
    return tab;
  }).catch(()=>null);
  function take(onMessage,onDisconnect){
    if(ownTab!=null)chrome.tabs.onUpdated.removeListener(onMoved);
    if(moved){port?.disconnect();port=null;}
    if(!port){backlog.length=0;return null;}
    receive=onMessage;
    disconnect=()=>{port=null;onDisconnect();};
    queueMicrotask(()=>{for(const message of backlog.splice(0))if(port)onMessage(message);});
    return port;
  }
  globalThis.CindyPanelStart={ownTab,position,tabInfo,take,ready:Promise.all([current,preferences]),get moved(){return moved;}};
})();
