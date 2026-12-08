'use strict';
const $ = s => document.querySelector(s);
const bc = new BroadcastChannel('my-browser');
const pending = new Map();
let checking = false, setupBusy = false;
const STRINGS = {
  en:{modelTitle:'Model for translation and chat',modelBody:'Webpage translation, video subtitles and side panel questions use this model unless you pick another one in the side panel. Models on your other computers (such as a remote Claude) are listed too.',modelPick:'Choose model',modelReset:'Use Cindy default',modelFollow:'Cindy plugin default',modelFollowHint:'Not set: follows the default model in Cindy plugin settings.',modelSaved:'Saved. New passages and questions use this model.',modelRemoteUnsupported:'This Cindy cannot run plugin tasks on other computers yet; update Cindy to use remote models.',modelPickerMissing:'Update Cindy to choose a model here.',modelOn:'on',modelThisComputer:'this computer',storeStep1:'Click Install extension to open the official Chrome Web Store listing.',storeStep2:'Finish the store installation. The extension connects automatically; no pairing confirmation is needed.',storeNote:'The store is the normal installation path. Directory loading is the only developer fallback included in this package; contributor build archives are not an installation route.',title:'Cindy Chrome',subtitle:'Your browsers. Your existing sessions.',refresh:'Refresh',checking:'Checking connection…',nativeRequired:'Update Cindy and its browser extension, then re-enable Cindy Chrome to restore automatic connection.',nativeUnavailable:'Automatic connection setup failed. Re-enable Cindy Chrome; if it still fails, check the plugin runtime log.',unsupportedIdentity:'Unsupported extension. Install Cindy from the Chrome Web Store.',ready:'Browser connected',noExt:'Waiting for browser connection',failed:'Connection check failed',installTitle:'Connect your browser',installFlow:'Chrome: install Cindy from the official Chrome Web Store. It connects automatically while Cindy Chrome is enabled. Edge uses the developer fallback until a published Edge store route exists.',developer:'Developer installation (fallback)',developerWarning:'Use this only when the store is unavailable: load the unpacked directory.',devOpen:'Open local setup',devReload:'Open extension settings',install:'Install extension',missing:'Browser not found',unsupported:'Safari requires macOS',connected:'Connected',confirming:'Finish installing the extension in your browser. It will connect automatically.',openUnknown:'Could not confirm opening. Check your browser; no installation success is claimed.',step2:'Enable Developer mode, then click “Load unpacked”.',step3:'Choose the directory below. Keep only one Cindy extension loaded.',copy:'Copy path',copied:'Copied',copyFallback:'Path selected — press ⌘C / Ctrl+C.',updateHint:'Store installations update normally. For developer installations, reload the directory. Keep only one copy.',privacy:'The bridge only listens on this device. Page content is passed to your AI model and may leave the device; browsing still contacts the target website. The agent works with your existing sign-ins under the permission mode of the task. Website content is untrusted.',timeout:'No response from the plugin. Re-enable Cindy Chrome, then refresh.',clientGuideTitle:'Cindy is not connected yet',clientGuideBody:'This browser extension cannot run by itself. Install or open the Cindy desktop app, then enable Cindy Chrome in Cindy’s plugin list.',clientGuideStep1:'Open Cindy and leave it running.',clientGuideStep2:'Open Plugins → Cindy Chrome and turn it on.',clientGuideStep3:'Install or enable the Cindy browser extension; it connects automatically.',clientGuideNote:'No browser data or credentials are sent while the client is disconnected.'},
  'zh-CN':{modelTitle:'翻译与问答使用的模型',modelBody:'网页翻译、视频字幕和侧边栏问答默认都用这个模型；侧边栏里单独选了模型时以侧边栏为准。其他电脑上的模型（比如远程的 Claude）也可以选。',modelPick:'选择模型',modelReset:'恢复 Cindy 默认',modelFollow:'跟随 Cindy 插件默认模型',modelFollowHint:'未单独设置：使用 Cindy 插件设置里的默认模型。',modelSaved:'已保存，之后的翻译和提问使用这个模型。',modelRemoteUnsupported:'当前 Cindy 还不支持让插件任务跑在其他电脑上，更新 Cindy 后才能用远程模型。',modelPickerMissing:'请更新 Cindy 后在这里选择模型。',modelOn:'运行于',modelThisComputer:'本机',storeStep1:'点击「安装浏览器扩展」，打开官方 Chrome 网上应用店页面。',storeStep2:'在商店完成安装后，扩展会自动连接，无需再确认配对。',storeNote:'商店是普通安装路径；正式包只在「开发者安装（备用）」中提供目录加载，贡献者构建的归档不用于安装。',title:'Cindy Chrome',subtitle:'连接日常浏览器，沿用已有登录态',refresh:'刷新',checking:'正在检查连接…',nativeRequired:'请更新 Cindy 插件和浏览器扩展，再重新启用 Cindy Chrome 以恢复自动连接。',nativeUnavailable:'自动连接组件准备失败。请重新启用 Cindy Chrome；若仍失败，请查看插件运行日志。',unsupportedIdentity:'不支持此扩展，请从 Chrome 网上应用店安装 Cindy。',ready:'浏览器已连接',noExt:'等待浏览器连接',failed:'连接检查失败',installTitle:'连接浏览器',installFlow:'Chrome：从官方 Chrome 网上应用店安装 Cindy，启用 Cindy Chrome 后会自动连接。Edge 在有正式商店入口前使用开发者备用安装。',developer:'开发者安装（备用）',developerWarning:'仅在商店不可用时使用：加载已解压目录。',devOpen:'打开本地安装向导',devReload:'打开扩展管理',install:'安装浏览器扩展',missing:'未检测到浏览器',unsupported:'Safari 仅支持 macOS',connected:'已连接',confirming:'请在浏览器完成扩展安装，随后会自动连接。',openUnknown:'无法确认是否已打开，请检查浏览器；尚未宣称安装成功。',step2:'开启「开发者模式」，点击「加载已解压的扩展程序」。',step3:'选择下面的目录。只保留一个「Cindy」扩展。',copy:'复制路径',copied:'已复制',copyFallback:'路径已选中，请按 ⌘C / Ctrl+C 复制。',updateHint:'商店安装会正常更新；开发者安装则在扩展管理页重新加载目录。只保留一个副本。',privacy:'连接服务只监听本机。页面内容会交给 AI 模型，可能离开本机；浏览网页仍会访问目标网站。Agent 沿用你已有的登录，受任务的权限档位约束。网页内容是不可信数据。',timeout:'插件未响应。请重新启用「Cindy Chrome」后刷新。',clientGuideTitle:'Cindy 还没有连接',clientGuideBody:'这个浏览器扩展不能单独运行。请先安装或打开 Cindy 客户端，再在 Cindy 的插件列表里启用 Cindy Chrome。',clientGuideStep1:'打开 Cindy，并保持客户端运行。',clientGuideStep2:'进入「插件」→「Cindy Chrome」，确认已开启。',clientGuideStep3:'安装或启用 Cindy 浏览器扩展，随后会自动连接。',clientGuideNote:'客户端未连接时，不会发送网页数据或凭证。'}
};
let T = STRINGS.en;
function hint(text,error = false) { $('#hint').textContent = text; $('#hint').classList.toggle('error',error); }
function connectionState(kind, diagnostic = '') {
  const guide = $('#client-guide');
  const missingClient = kind === 'client-missing';
  guide.hidden = !missingClient;
  $('#dot').classList.toggle('ready',kind === 'ready');
  $('#dot').classList.toggle('waiting',kind === 'waiting');
  $('#dot').classList.toggle('error',kind === 'client-missing' || kind === 'error');
  $('#diagnostic').textContent = diagnostic || (missingClient || kind === 'error' ? '' : $('#diagnostic').textContent);
}
function rpc(type,payload = {}) {
  const id = crypto.randomUUID();
  return new Promise((resolve,reject) => {
    const timer = setTimeout(() => {pending.delete(id);reject(new Error(T.timeout));},type === 'install-request' ? 65000 : 20000);
    pending.set(id,{resolve,reject,timer}); bc.postMessage({type,id,...payload});
  });
}
bc.onmessage = ev => {
  const m = ev.data || {};
  if (m.type === 'response') {
    const p = pending.get(m.id); if (!p) return;
    pending.delete(m.id); clearTimeout(p.timer); p.resolve(m.result);
  }
};
async function refresh() {
  if (checking) return;
  checking=true;$('#refresh').disabled=true;$('#status').textContent=T.checking;
  connectionState('waiting');
  try {
    const wake = await fetch('/wake'); if (!wake.ok) throw new Error(T.timeout);
    const result = await rpc('status-request');
    if (!result.ok) {const errorCode=result.error || 'UNKNOWN_ERROR';const error=new Error(globalThis.CindyUI.error(errorCode,T===STRINGS['zh-CN']?'zh-CN':'en'));error.code=errorCode;throw error;}
    $('#status').textContent=result.extension_connected ? T.ready : result.nativeBinding === 'unavailable' ? T.nativeUnavailable : T.noExt;
    $('.version').textContent='v'+result.version;
    connectionState(result.extension_connected ? 'ready' : result.nativeBinding === 'unavailable' ? 'error' : 'waiting','v'+result.version+' · '+(result.clients || []).filter(c => c.connected).length+' connected');
    hint('');
    $('#extdir').value=result.extension_dir || '';
    renderBrowsers(result);
  } catch(e) {
    const clientMissing=e.code==='NODE_UNAVAILABLE'||e.message===T.timeout||e.name==='TypeError';
    $('#status').textContent=T.failed;
    connectionState(clientMissing ? 'client-missing' : 'error');
    hint(clientMissing ? T.timeout : e.message,true);
  }
  finally {checking=false;$('#refresh').disabled=false;}
}
$('#copy').onclick = async () => {
  if (!$('#extdir').value) return;
  try {await navigator.clipboard.writeText($('#extdir').value);hint(T.copied);}
  catch {$('#extdir').focus();$('#extdir').select();hint(T.copyFallback);}
};
function renderBrowsers(result) {
  const target=$('#browsers');target.replaceChildren();
  for (const item of result.installation?.browsers || []) {
    const live=(result.clients || []).some(c => c.browser === item.browser && c.connected);
    // A disconnected browser card is actionable only when this device has the
    // browser installed and the catalog provides a published store route.
    // Developer loading stays in the explicit fallback section below.
    if (!item.supported || (!live && (!item.installed || !item.published))) continue;
    const card=document.createElement('div');card.className='browser-card';
    const name=document.createElement('strong');name.textContent={chrome:'Chrome',edge:'Edge',safari:'Safari'}[item.browser];
    const mode='store';
    const status=document.createElement('p');status.textContent=live ? T.connected : mode === 'store' ? T.install : T.developer;
    const button=document.createElement('button');button.textContent=live ? '✓ '+T.connected : T.install;
    button.disabled=setupBusy || live;
    button.onclick=() => setup(item.browser,mode);card.prepend(name,status);card.append(button);target.append(card);
  }
  const profiles=$('#profiles');profiles.replaceChildren();
  for (const client of result.clients || []) {
    const row=document.createElement('div');row.className='profile';
    const label=document.createElement('span');label.textContent=client.browser+' · '+client.id.slice(0,8)+(client.version?' · v'+client.version:'');row.append(label);
    const [major,minor,patch]=(client.version||'0.0.0').split('.').map(Number);
    const supportsNative=major>0 || minor>4 || (minor===4 && patch>=16);
    const status=document.createElement('span');status.textContent=client.connected ? T.connected : client.identitySupported === false ? T.unsupportedIdentity : result.nativeBinding === 'unavailable' ? T.nativeUnavailable : client.nativeBindingRequired && !supportsNative ? T.nativeRequired : T.checking;row.append(status);
    profiles.append(row);
  }
}
async function setup(browser,mode) {
  if (setupBusy) return;setupBusy=true;
  try {const result=await rpc('install-request',{browser,mode});$('#install-hint').textContent=result.ok ? T.confirming : result.error === 'BROWSER_NOT_INSTALLED' ? T.missing : result.error === 'SIGNATURE_REQUIRED' ? result.message : T.openUnknown;}
  catch(e) {$('#install-hint').textContent=e.message;}
  finally {setupBusy=false;await refresh();}
}
$('#dev-open').onclick=()=>setup($('#dev-browser').value,'developer');
$('#dev-reload').onclick=()=>setup($('#dev-browser').value,'reload');
let modelState={route:null,remoteRoutes:false},modelBusy=false;
function modelHint(text,error=false){$('#model-hint').textContent=text;$('#model-hint').classList.toggle('error',error);}
async function catalogFor(deviceId){
  try{const r=await fetch('/agent-models'+(deviceId?'?agent_device_id='+encodeURIComponent(deviceId):''));return r.ok?await r.json():null;}catch{return null;}
}
async function paintModel(){
  const box=$('#model-current'),route=modelState.route;box.replaceChildren();
  $('#model-reset').hidden=!route;
  if(!route){box.textContent=T.modelFollow;const s=document.createElement('small');s.textContent=T.modelFollowHint;box.append(s);return;}
  const local=await catalogFor();
  const remote=route.agentDeviceId?await catalogFor(route.agentDeviceId):local;
  const agentOf={cc:'claude-code',codex:'codex',pi:'pi'}[route.agentKind];
  const item=(remote?.models||[]).find(m=>m.id===route.model&&m.providerId===route.providerId&&(!agentOf||m.agent===agentOf));
  const group=route.modelGroup&&(local?.modelGroups||[]).find(g=>g.id===route.modelGroup);
  const place=route.agentDeviceId?((local?.locations||[]).find(l=>l.agentDeviceId===route.agentDeviceId)?.name||route.agentDeviceId):T.modelThisComputer;
  box.textContent=group?.name||item?.name||route.model;
  const s=document.createElement('small');
  s.textContent=[item?.providerName||route.providerId,route.effort||'',route.fastMode?'Fast':'',T.modelOn+' '+place].filter(Boolean).join(' · ');
  box.append(s);
}
async function loadModelSettings(){
  try{const r=await rpc('model-get');if(!r?.ok)throw Error(r?.message||'');modelState={route:r.route||null,remoteRoutes:r.remoteRoutes===true};if(!modelState.remoteRoutes)modelHint(T.modelRemoteUnsupported);}
  catch(e){modelHint(e.message||T.timeout,true);}
  await paintModel();
}
async function saveModel(route){
  const r=await rpc('model-set',{route});
  if(!r?.ok)throw Error(r?.message||'SAVE_FAILED');
  modelState={...modelState,route:r.route||null};await paintModel();modelHint(route?T.modelSaved:T.modelFollowHint);
}
$('#model-pick').onclick=async()=>{
  if(modelBusy)return;modelBusy=true;$('#model-pick').disabled=true;
  try{
    const initial=modelState.route&&(!modelState.route.agentDeviceId||modelState.remoteRoutes)?modelState.route:undefined;
    const allowRemote=modelState.remoteRoutes;
    let result;
    if(typeof window.cindyUI?.pickModel==='function'){
      const {x,y,width,height}=$('#model-pick').getBoundingClientRect();
      result=await window.cindyUI.pickModel({anchor:{x,y,width,height},allowRemote,...(initial?{initial}:{}),
        ...(window.cindyUI.supportsClearOption?{clearOption:{label:T.modelFollow,selected:!modelState.route}}:{})});
    }else{
      const r=await fetch('/model-picker',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({allowRemote,...(initial?{initial}:{})})});
      if(r.status===404){modelHint(T.modelPickerMissing,true);return;}
      result=await r.json();
    }
    if(!result?.ok){if(result?.errorCode!=='CANCELLED')modelHint(result?.message||result?.errorCode||'',true);return;}
    await saveModel(result.cleared?null:result.route);
  }catch(e){modelHint(e.message,true);}
  finally{modelBusy=false;$('#model-pick').disabled=false;}
};
$('#model-reset').onclick=async()=>{try{await saveModel(null);}catch(e){modelHint(e.message,true);}};
$('#refresh').onclick=refresh;
// Local status polling, not LLM calls. Never auto-replays an install or browser operation.
setInterval(()=>{if (!document.hidden && !setupBusy) refresh();},5000);
(async () => {
  try {const r=await (await fetch('/app-context')).json();T=STRINGS[r.context?.locale] || STRINGS.en;} catch {T=STRINGS.en;}
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent=T[el.dataset.i18n] || '';
  for (const el of document.querySelectorAll('[data-i18n-ph]')) el.placeholder=T[el.dataset.i18nPh] || '';
  await Promise.all([refresh(),loadModelSettings()]);
})();
