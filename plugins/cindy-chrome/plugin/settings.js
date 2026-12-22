'use strict';
const $ = s => document.querySelector(s);
const bc = new BroadcastChannel('my-browser');
const pending = new Map();
let checking = false, setupBusy = false, setupInitialized = false;
const STRINGS = {
  en:{browserLabel:'Browser',localOpened:'Check your browser and file manager. Connected browsers need no further setup.',modelTitle:'Model for translation and chat',modelBody:'Webpage translation, video subtitles and side panel questions use this model unless you pick another one in the side panel. Models on your other computers (such as a remote Claude) are listed too.',modelPick:'Choose model',modelReset:'Use Cindy default',modelFollow:'Cindy plugin default',modelFollowHint:'Not set: follows the default model in Cindy plugin settings.',modelSaved:'Saved. New passages and questions use this model.',modelRemoteUnsupported:'This Cindy cannot run plugin tasks on other computers yet; update Cindy to use remote models.',modelPickerMissing:'Update Cindy to choose a model here.',modelOn:'on',modelThisComputer:'this computer',versionLabel:'Plugin',extensionLabel:'Extension',store:'Switch to the official store version',storeStep1:'Click Install extension to open the official Chrome Web Store listing.',storeStep2:'Finish the store installation. The extension connects automatically; no pairing confirmation is needed.',storeNote:'If you switch to the store version, turn off the local Cindy extension in that browser profile.',title:'Cindy for Chrome · Feige',subtitle:'Your browsers. Your existing sessions.',refresh:'Refresh',checking:'Checking connection…',nativeRequired:'This extension is too old for automatic connection. Update the extension first.',nativeUnavailable:'Re-enable this plugin. If the issue persists, check its runtime log.',unsupportedIdentity:'Unsupported extension. Check that you loaded the Feige directory or the official store version.',ready:'Browser connected',noExt:'Waiting for browser connection',failed:'Connection check failed',installTitle:'Browser extension',installFlow:'Enable one extension per browser profile. Find the running version in the Cindy side panel settings.',developer:'Set up Feige',developerWarning:'Already connected? Keep your current setup. If you need to switch folders, wait for tasks to finish. Uninstalling can erase chats.',devOpen:'Open extensions and folder',install:'Install extension',missing:'Browser not found',unsupported:'Safari requires macOS',connected:'Connected',confirming:'Finish installing the extension in your browser. It will connect automatically.',openUnknown:'Check your browser to see if setup opened.',step2:'Enable Developer mode, then click “Load unpacked”.',step3:'Select the extension folder installed with this plugin.',bundled:'Installed extension folder',copy:'Copy path',copied:'Copied',copyFallback:'Path selected — press ⌘C / Ctrl+C.',updateHint:'Once a newer version is in this folder, close the panel or switch tabs. The extension waits for idle time and keeps pending work and drafts safe.',privacy:'The bridge only listens on this device. Page content is passed to your AI model and may leave the device; browsing still contacts the target website. The agent works with your existing sign-ins under the permission mode of the task. Website content is untrusted.',timeout:'No response from the plugin. Re-enable it and refresh.',clientGuideTitle:'Cindy is not connected yet',clientGuideBody:'The extension needs the local browser plugin in the Cindy desktop app.',clientGuideStep1:'Open Cindy and leave it running.',clientGuideStep2:'In Plugins, enable Cindy for Chrome · Feige.',clientGuideStep3:'Install or enable the Cindy browser extension; it connects automatically.',clientGuideNote:'No browser data or credentials are sent while the client is disconnected.'},
  'zh-CN':{browserLabel:'浏览器',localOpened:'请查看扩展管理页和刚打开的目录。已连接的浏览器无需重新安装。',modelTitle:'翻译与问答使用的模型',modelBody:'网页翻译、视频字幕和侧边栏问答默认都用这个模型；侧边栏里单独选了模型时以侧边栏为准。其他电脑上的模型（比如远程的 Claude）也可以选。',modelPick:'选择模型',modelReset:'恢复 Cindy 默认',modelFollow:'跟随 Cindy 插件默认模型',modelFollowHint:'未单独设置：使用 Cindy 插件设置里的默认模型。',modelSaved:'已保存，之后的翻译和提问使用这个模型。',modelRemoteUnsupported:'当前 Cindy 还不支持让插件任务跑在其他电脑上，更新 Cindy 后才能用远程模型。',modelPickerMissing:'请更新 Cindy 后在这里选择模型。',modelOn:'运行于',modelThisComputer:'本机',versionLabel:'插件',extensionLabel:'扩展',store:'改用官方商店版',storeStep1:'点击「安装浏览器扩展」，打开官方 Chrome 网上应用店页面。',storeStep2:'在商店完成安装后，扩展会自动连接，无需再确认配对。',storeNote:'改用商店版时，停用同一浏览器用户中的本地版 Cindy 扩展。',title:'Cindy for Chrome · Feige',subtitle:'连接日常浏览器，沿用已有登录态',refresh:'刷新',checking:'正在检查连接…',nativeRequired:'此扩展版本过低，无法自动连接。请先更新浏览器扩展。',nativeUnavailable:'请重新启用此插件。若仍然无法自动连接，请查看插件运行日志。',unsupportedIdentity:'无法识别这份扩展。请确认加载的是 Feige 目录或官方商店版。',ready:'浏览器已连接',noExt:'等待浏览器连接',failed:'连接检查失败',installTitle:'浏览器扩展',installFlow:'同一个浏览器配置只需启用一份扩展。可在 Cindy 侧栏设置中查看当前版本。',developer:'设置 Feige 扩展',developerWarning:'已连接时无需重复加载。切换目录前请等任务结束。卸载扩展可能会清除对话。',devOpen:'打开扩展管理和目录',install:'安装浏览器扩展',missing:'未检测到浏览器',unsupported:'Safari 仅支持 macOS',connected:'已连接',confirming:'请在浏览器完成扩展安装，随后会自动连接。',openUnknown:'请检查浏览器是否已打开扩展管理页。',step2:'开启「开发者模式」，点击「加载已解压的扩展程序」。',step3:'选择随插件安装的扩展目录。',bundled:'扩展目录',copy:'复制路径',copied:'已复制',copyFallback:'路径已选中，请按 ⌘C / Ctrl+C 复制。',updateHint:'此目录有新版后，收起侧栏或切换标签页即可。扩展会等任务结束、后台侧栏空闲且没有待发内容时再更新。',privacy:'连接服务只监听本机。页面内容会交给 AI 模型，可能离开本机；浏览网页仍会访问目标网站。Agent 沿用你已有的登录，受任务的权限档位约束。网页内容是不可信数据。',timeout:'插件未响应。请重新启用此插件后刷新。',clientGuideTitle:'Cindy 还没有连接',clientGuideBody:'扩展需要通过 Cindy 桌面端的本地浏览器插件连接。',clientGuideStep1:'打开 Cindy，并保持客户端运行。',clientGuideStep2:'在「插件」中启用 Cindy for Chrome · Feige。',clientGuideStep3:'安装或启用 Cindy 浏览器扩展，随后会自动连接。',clientGuideNote:'客户端未连接时，不会发送网页数据或凭证。'}
};
let T = STRINGS.en;
function hint(text,error = false) { $('#hint').textContent = text; $('#hint').classList.toggle('error',error); }
function connectionState(kind) {
  const guide = $('#client-guide');
  const missingClient = kind === 'client-missing';
  guide.hidden = !missingClient;
  $('#dot').classList.toggle('ready',kind === 'ready');
  $('#dot').classList.toggle('waiting',kind === 'waiting');
  $('#dot').classList.toggle('error',kind === 'client-missing' || kind === 'error');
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
async function refresh({silent=false}={}) {
  if (checking) return;
  checking=true;
  if (!silent) {
    $('#refresh').disabled=true;$('#status').textContent=T.checking;
    connectionState('waiting');
  }
  try {
    const wake = await fetch('/wake'); if (!wake.ok) throw new Error(T.timeout);
    const result = await rpc('status-request');
    if (!result.ok) {const errorCode=result.error || 'UNKNOWN_ERROR';const error=new Error(globalThis.CindyUI.error(errorCode,T===STRINGS['zh-CN']?'zh-CN':'en'));error.code=errorCode;throw error;}
    const status=result.extension_connected ? T.ready : result.nativeBinding === 'unavailable' ? T.nativeUnavailable : T.noExt;
    if ($('#status').textContent!==status) $('#status').textContent=status;
    const version=T.versionLabel+' v'+result.version;
    if ($('.version').textContent!==version) $('.version').textContent=version;
    connectionState(result.extension_connected ? 'ready' : result.nativeBinding === 'unavailable' ? 'error' : 'waiting');
    hint('');
    const dir=result.extension_dir||'';
    if ($('#extdir').value!==dir) {
      $('#extdir').value=dir;
      $('#copy-hint').textContent='';
    }
    $('#bundled').hidden=!dir;
    if(!setupInitialized){
      $('#developer').open=!result.extension_connected&&!!dir;
      setupInitialized=true;
    }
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
  try {await navigator.clipboard.writeText($('#extdir').value);$('#copy-hint').textContent=T.copied;}
  catch {$('#extdir').focus();$('#extdir').select();$('#copy-hint').textContent=T.copyFallback;}
};
let renderedBrowsers;
function renderBrowsers(result) {
  const key=JSON.stringify([result.clients,result.installation?.browsers,result.nativeBinding,setupBusy]);
  if (renderedBrowsers===key) return;
  renderedBrowsers=key;
  const target=$('#browsers');target.replaceChildren();
  for (const item of result.installation?.browsers || []) {
    const live=(result.clients || []).some(c => c.browser === item.browser && c.connected);
    if (!item.supported || (!live && (!item.installed || !item.published))) continue;
    const card=document.createElement('div');card.className='browser-card';
    const name=document.createElement('strong');name.textContent={chrome:'Chrome',edge:'Edge',safari:'Safari'}[item.browser];
    const button=document.createElement('button');button.textContent=live ? '✓ '+T.connected : T.install;
    button.disabled=setupBusy || live;
    button.onclick=() => setup(item.browser,'store');card.append(name);card.append(button);target.append(card);
  }
  const profiles=$('#profiles');profiles.replaceChildren();
  for (const client of result.clients || []) {
    const row=document.createElement('div');row.className='profile';
    const label=document.createElement('span');
    const browser={chrome:'Chrome',edge:'Edge',safari:'Safari'}[client.browser]||client.browser;
    const profile=result.clients.length>1?' · '+client.id.slice(0,8):'';
    label.textContent=browser+profile+(client.version?' · '+T.extensionLabel+' v'+client.version:'');row.append(label);
    const [major,minor,patch]=(client.version||'0.0.0').split('.').map(Number);
    const supportsNative=major>0 || minor>4 || (minor===4 && patch>=16);
    const status=document.createElement('span');status.textContent=client.connected ? T.connected : client.identitySupported === false ? T.unsupportedIdentity : result.nativeBinding === 'unavailable' ? T.nativeUnavailable : client.nativeBindingRequired && !supportsNative ? T.nativeRequired : T.checking;row.append(status);
    profiles.append(row);
  }
}
async function setup(browser,mode) {
  if (setupBusy) return;setupBusy=true;
  const feedback=$(mode==='store'?'#store-hint':'#install-hint');
  try {
    const result=await rpc('install-request',{browser,mode});
    if(result.ok)feedback.textContent=mode==='store'?T.confirming:T.localOpened;
    else feedback.textContent=result.error==='BROWSER_NOT_INSTALLED'?T.missing:result.error==='SIGNATURE_REQUIRED'?result.message:T.openUnknown;
  }
  catch(e) {feedback.textContent=e.message;}
  finally {setupBusy=false;await refresh();}
}
$('#dev-open').onclick=()=>setup($('#dev-browser').value,'developer');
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
setInterval(()=>{if (!document.hidden && !setupBusy) refresh({silent:true});},5000);
(async () => {
  try {const r=await (await fetch('/app-context')).json();T=STRINGS[r.context?.locale] || STRINGS.en;} catch {T=STRINGS.en;}
  document.documentElement.lang=T===STRINGS['zh-CN']?'zh-CN':'en';
  for(const el of document.querySelectorAll('[data-i18n-label]'))el.setAttribute('aria-label',T[el.dataset.i18nLabel]);
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent=T[el.dataset.i18n] || '';
  for (const el of document.querySelectorAll('[data-i18n-ph]')) el.placeholder=T[el.dataset.i18nPh] || '';
  await Promise.all([refresh(),loadModelSettings()]);
})();
