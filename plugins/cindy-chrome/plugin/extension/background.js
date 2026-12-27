'use strict';
if (typeof importScripts === 'function') importScripts('policy.js','network-guard.js','learning-core.js','vendor/chat-quotes.js','youtube-transcript.js','site-captions.js','page-reader.js','chat-service.js','agent-tabs.js','extension-update.js','bridge-connection.js');
// A lexical `const chrome` masks Chromium's lazy API initialization; use a var alias.
var chrome = globalThis.browser || globalThis.chrome;
const P = globalThis.MyBrowserPolicy;
const network = globalThis.MyBrowserNetwork.create(chrome);
const VERSION = chrome.runtime.getManifest().version;
// Content/UI releases retain the signed 0.4.13 wire contract.
const WIRE_VERSION = '0.4.13';
let bridge = null;
let discovery;
let wireVersion=WIRE_VERSION;
let running = false;
let pageJobActive = false;
const b64url = bytes => {
  let binary=''; for(const byte of new Uint8Array(bytes)) binary+=String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
};
// Resume markers must never retain a page URL: OAuth, signed playback and reset
// credentials may be carried in its query or fragment. A one-way marker still
// lets the same document resume after a service-worker restart without exposing
// the raw URL to extension storage or other extension code.
const videoIdentity = async url => {
  if(typeof url!=='string'||!globalThis.crypto?.subtle||typeof TextEncoder!=='function')return null;
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(url));
  return 'sha256:'+b64url(digest);
};
const openAuthDb = () => new Promise((resolve,reject) => {
  const request=indexedDB.open('cindy-browser-auth',1);
  request.onupgradeneeded=()=>request.result.createObjectStore('keys');
  request.onsuccess=()=>resolve(request.result); request.onerror=()=>reject(request.error || Error('AUTH_STORAGE_FAILED'));
});
let authPromise;
const authReady = () => authPromise ||= (async () => {
  if(!globalThis.crypto?.subtle||!globalThis.indexedDB)throw Error('AUTH_UNAVAILABLE');
  const db=await openAuthDb();
  const read=await new Promise((resolve,reject)=>{const r=db.transaction('keys','readonly').objectStore('keys').get('browser');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  let pair=read;
  if(!pair){
    pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
    await new Promise((resolve,reject)=>{const tx=db.transaction('keys','readwrite');tx.objectStore('keys').put(pair,'browser');tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error || Error('AUTH_STORAGE_FAILED'));});
  }
  const publicJwk=await crypto.subtle.exportKey('jwk',pair.publicKey);
  const publicKey=btoa(JSON.stringify({kty:publicJwk.kty,crv:publicJwk.crv,x:publicJwk.x,y:publicJwk.y,ext:false})).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  return {pair,publicKey,sign:async challenge=>b64url(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,new TextEncoder().encode(challenge)))};
})();
// Requested-URL aliases survive redirects, failed loads and user focus. Only created tabs consume the opening budget.
const owned = new Map();
const TAB_GROUP_HINT='cindyTabGroupHint';
async function askForGroupLabel(){
  const {[TAB_GROUP_HINT]:hint}=await chrome.storage.local.get(TAB_GROUP_HINT);
  if(!hint)await chrome.storage.local.set({[TAB_GROUP_HINT]:'pending'});
}
const panelWork=globalThis.CindyAgentTabs.create({chrome,owned,calls:()=>learningCalls.values(),unlabeled:askForGroupLabel});
const canonical = url => new URL(url).href;
// Safari versions without session storage keep the ledger in memory; never persist tab ids across restarts.
const memory = {};
const sessionStore = chrome.storage.session || {async get(key) {return {[key]:memory[key]};},async set(values) {Object.assign(memory,values);}};
let clientId;
const family = /Edg\//.test(navigator.userAgent) ? 'edge' : /Safari\//.test(navigator.userAgent) && !/Chrom(?:e|ium)\//.test(navigator.userAgent) ? 'safari' : 'chrome';
const connectionState = globalThis.CindyBridgeConnection.create({
  chrome,
  sessionStore,
  meta: () => ({version:VERSION,browser:family,clientId}),
});
const restore = Promise.all([
  sessionStore.get('ownedTabs').then(({ownedTabs}) => {for (const [url,rec] of ownedTabs || []) owned.set(canonical(url),{created:true,...rec});}),
  sessionStore.get('connection').then(({connection:saved}) => {connectionState.hydrate(saved);}).catch(() => {}),
  chrome.storage.local.get('clientId').then(async value => {clientId=value.clientId || crypto.randomUUID(); if (!value.clientId) await chrome.storage.local.set({clientId});})
]);
const sleep = ms => new Promise(r => setTimeout(r,ms));
const fail = (error,message,execution = 'not_executed') => ({ok:false,error,message,execution});
async function remember() { await sessionStore.set({ownedTabs:[...owned]}); }
let agentWindowId = null;
let agentWindowOut, agentWindowOutAt = 0, agentWindowRestTimer, agentWindowMove = Promise.resolve(), agentWindowLeft = null;
let keepAliveTabId = null;
// Cindy's window must survive an extension reload or update (session storage does not), but window and
// group ids are reused after the browser restarts, so they are forgotten when the browser starts.
const agentStore = chrome.storage.local;
chrome.runtime.onStartup?.addListener(() => { agentWindowId = null; agentGroupId = null; agentTabs = null; keepAliveTabId = null; agentWindowOut = null; quietlyForget(); });
function quietlyForget() { agentStore.remove?.(['agentWindow','agentGroup','agentTabs','agentKeepAliveTab','agentWindowOut'])?.catch?.(() => {}); }
async function loadKeepAliveTab() {
  if (keepAliveTabId == null) keepAliveTabId = (await agentStore.get?.('agentKeepAliveTab'))?.agentKeepAliveTab ?? null;
  return keepAliveTabId;
}
async function setKeepAliveTab(id) {
  keepAliveTabId = id ?? null;
  if (id == null) await agentStore.remove?.('agentKeepAliveTab')?.catch?.(() => {});
  else await agentStore.set?.({agentKeepAliveTab:id})?.catch?.(() => {});
}
const isUntouchedKeepAliveTab = tab => tab?.url === 'about:blank' && (!tab.pendingUrl || tab.pendingUrl === 'about:blank');
async function removeTabSafely(tab, stillSafeToClose = () => true) {
  const allTabs = await chrome.tabs.query({windowType:'normal'}).catch(() => chrome.tabs.query({}));
  const others = (allTabs || []).filter(t => t.id !== tab.id);
  let placeholderId = null;
  if (others.length === 0) {
    // Closing the last browser tab on macOS drops Chrome to 0 windows and lets
    // DestroyProfileOnBrowserClose unload the Profile, killing the extension and wiping
    // session cookies; on Windows/Linux it exits the browser. Keep a blank placeholder tab
    // in the same window so the window and session survive, and retire it on the next open.
    const createOpts = {url:'about:blank',active:false,...(tab.windowId != null ? {windowId:tab.windowId} : {})};
    const placeholder = await chrome.tabs.create(createOpts);
    if (placeholder?.id != null) {
      placeholderId = placeholder.id;
      if (placeholder.groupId != null && placeholder.groupId !== -1) await chrome.tabs.ungroup?.(placeholder.id).catch(() => {});
      await setKeepAliveTab(placeholderId);
    }
  }
  // Cleanup may have waited for query/create/storage while the page became active again.
  // Read the current tab, then check the caller's live record immediately before removal.
  const current = await chrome.tabs.get(tab.id).catch(() => null);
  if (!current || !(await stillSafeToClose(current))) {
    if (placeholderId != null) {
      const placeholder = await chrome.tabs.get(placeholderId).catch(() => null);
      if (isUntouchedKeepAliveTab(placeholder)) await chrome.tabs.remove(placeholderId).catch(() => {});
      await setKeepAliveTab(null);
    }
    return false;
  }
  await chrome.tabs.remove(tab.id);
  return true;
}
async function adoptRestoredAgentWindow() {
  if (typeof chrome.tabGroups?.query !== 'function') return null;
  const groups = (await chrome.tabGroups.query({}).catch(() => []) || []).filter(isAgentGroup);
  if (!groups.length) return null;
  const byWindow = new Map();
  for (const g of groups) {
    if (!byWindow.has(g.windowId)) byWindow.set(g.windowId, new Set());
    byWindow.get(g.windowId).add(g.id);
  }
  for (const [winId, groupIds] of byWindow) {
    const winTabs = await chrome.tabs.query({windowId: winId}).catch(() => []);
    if (!winTabs?.length) continue;
    if (!winTabs.every(t => groupIds.has(t.groupId) || isUntouchedKeepAliveTab(t))) continue;
    const [groupId] = groupIds;
    agentWindowId = winId;
    agentGroupId = groupId;
    await agentStore.set({agentWindow:winId,agentGroup:groupId}).catch(() => {});
    return winId;
  }
  return null;
}
async function isCindyOnlyWindow(windowId) {
  if (windowId == null) return false;
  const cindyWinId = await agentWindow();
  if (windowId === cindyWinId) return true;
  if (typeof chrome.tabGroups?.query !== 'function') return false;
  const groups = (await chrome.tabGroups.query({windowId}).catch(() => []) || []).filter(isAgentGroup);
  if (!groups.length) return false;
  const groupIds = new Set(groups.map(g => g.id));
  const winTabs = await chrome.tabs.query({windowId}).catch(() => []);
  return !!(winTabs?.length && winTabs.every(t => groupIds.has(t.groupId) || isUntouchedKeepAliveTab(t)));
}
async function agentWindow() {
  // While the pages move to another window the answer is about to change: wait for the new one.
  await agentWindowMove;
  if (agentWindowId == null) agentWindowId = (await agentStore.get('agentWindow')).agentWindow ?? null;
  if (agentWindowId != null) {
    try { await chrome.windows.get(agentWindowId); return agentWindowId; } catch { agentWindowId = null; await agentStore.set({agentWindow:null}); }
  }
  return adoptRestoredAgentWindow();
}
async function openInAgentWindow(url) {
  let windowId = await agentWindow();
  if (windowId != null && await agentWindowStaysOut()) windowId = await keepAgentWindowOnDesk(windowId);
  let tab;
  // If the user has Cindy's window open (to watch or to sign in), a new page must not jump in front of
  // what they are doing there: it opens behind. In the minimized window it simply becomes the shown tab.
  if (windowId != null) tab = await chrome.tabs.create({windowId,url,active:windowId === await loadAgentWindowOut() || (await chrome.windows.get(windowId)).state === 'minimized'});
  else if (await agentWindowStaysOut()) {
    // The user keeps Cindy's window on the desktop: it opens without the focus, where they last put it.
    const before = await lastFocusedWindow();
    const bounds = windowBounds((await agentStore.get('agentWindowBounds')).agentWindowBounds);
    const created = await chrome.windows.create({url,focused:false,type:'normal',...bounds})
      .catch(() => chrome.windows.create({url,focused:false,type:'normal'}));
    agentWindowId = created.id; await agentStore.set({agentWindow:created.id});
    await settleAgentWindow(created.id,bounds,before);
    tab = created.tabs?.[0] || (await chrome.tabs.query({windowId:created.id}))[0];
  } else {
    // Minimized: the window never appears over what the user is doing; it waits in the Dock / taskbar.
    const lastFocused = lastFocusedWindow;
    const before = await lastFocused();
    const created = await chrome.windows.create({url,state:'minimized',focused:false,type:'normal'});
    agentWindowId = created.id; await agentStore.set({agentWindow:created.id});
    // Some window managers (and headless Chrome) ignore minimized or focused:false: minimize again and give
    // the focus straight back to the window the user was in.
    await sleep(200);
    const now = await chrome.windows.get(created.id).catch(() => null);
    if (now && now.state !== 'minimized') await chrome.windows.update(created.id,{state:'minimized'}).catch(() => {});
    if (before && before.id !== created.id && (await lastFocused())?.id === created.id) await chrome.windows.update(before.id,{focused:true}).catch(() => {});
    tab = created.tabs?.[0] || (await chrome.tabs.query({windowId:created.id}))[0];
  }
  await groupAgentTab(tab);
  // Retire our untouched blank keep-alive placeholder once a real tab exists in the same window.
  const placeholderId = await loadKeepAliveTab();
  if (placeholderId != null && placeholderId !== tab?.id) {
    const placeholder = await chrome.tabs.get(placeholderId).catch(() => null);
    await setKeepAliveTab(null);
    if (placeholder && placeholder.windowId === tab?.windowId && isUntouchedKeepAliveTab(placeholder)) {
      await chrome.tabs.remove(placeholderId).catch(() => {});
    }
  }
  return tab;
}
// ── Cindy's window while a task works ────────────────────────────────────────────────────────
// Cindy's window waits in the Dock, and Chrome only draws a window that is out of it. A window leaving
// the Dock lands in front of whatever the user is doing, in any app. A new window opened unfocused goes
// behind every other window instead and is captured there (macOS, measured 2026-12-16), so the pages
// move into one. It stays out while the task works and returns to the Dock when the task stops: the
// window moves once per stretch of work, not once per picture. A window the user has gone to is theirs
// from then on and is left where they put it.
const AGENT_WINDOW_REST_MS = 90000, AGENT_WINDOW_SETTLE_MS = 1500;
const opensBehind = () => /Mac/.test(navigator.platform);
const lastFocusedWindow = () => Promise.resolve().then(() => chrome.windows.getLastFocused({windowTypes:['normal']})).catch(() => null);
const windowBounds = from => Object.fromEntries(['left','top','width','height'].filter(key => Number.isFinite(from?.[key])).map(key => [key,from[key]]));
// The user's choice in the side panel settings: Cindy's window waits in the Dock, or stays on the desktop.
async function agentWindowStaysOut() {
  const stored = await chrome.storage.local.get('cindyReadingPreferences').catch(() => ({}));
  const mode = stored.cindyReadingPreferences?.agentWindowMode;
  return mode === 'desk' || (mode !== 'dock' && opensBehind());
}
async function keepAgentWindowOnDesk(windowId) {
  if ((await chrome.windows.get(windowId).catch(() => null))?.state !== 'minimized') return windowId;
  if (opensBehind() && await surfaceAgentWindow(windowId).catch(() => false)) return agentWindow();
  await chrome.windows.update(windowId,{state:'normal',focused:false}).catch(() => {});
  return windowId;
}
// Chrome may open a window at its usual size instead of the one asked for, and a window manager may
// put it in front anyway: correct the size and hand the focus straight back.
async function settleAgentWindow(windowId,bounds,before) {
  const now = await chrome.windows.get(windowId).catch(() => null);
  if (now && Object.keys(bounds).some(key => now[key] !== bounds[key])) await chrome.windows.update(windowId,bounds).catch(() => {});
  const after = await lastFocusedWindow();
  if (before?.focused && before.id !== windowId && after?.id === windowId && after.focused) await chrome.windows.update(before.id,{focused:true}).catch(() => {});
}
// Where the user put the window that stays on the desktop is where its next one opens. A size the agent
// asked for is not the user's choice.
let agentWindowBoundsTimer, agentWindowResizedAt = 0;
chrome.windows.onBoundsChanged?.addListener(win => {
  clearTimeout(agentWindowBoundsTimer);
  agentWindowBoundsTimer = setTimeout(async () => {
    if (win?.state !== 'normal' || Date.now()-agentWindowResizedAt < 1500 || win.id !== await agentWindow().catch(() => null)) return;
    if (await agentWindowStaysOut()) await agentStore.set({agentWindowBounds:windowBounds(win)}).catch(() => {});
  },400);
});
const restAgentWindowLater = () => {
  clearTimeout(agentWindowRestTimer);
  // A long wait on a page is still work: the window does not leave in the middle of a step.
  agentWindowRestTimer = setTimeout(() => { if (pageJobActive) restAgentWindowLater(); else restAgentWindow().catch(() => {}); },AGENT_WINDOW_REST_MS);
};
async function loadAgentWindowOut() {
  if (agentWindowOut === undefined) {
    agentWindowOut = (await agentStore.get('agentWindowOut')).agentWindowOut ?? null;
    if (agentWindowOut != null) restAgentWindowLater();
  }
  return agentWindowOut;
}
async function setAgentWindowOut(windowId) {
  agentWindowOut = windowId ?? null;
  clearTimeout(agentWindowRestTimer);
  if (windowId == null) { await agentStore.remove?.('agentWindowOut')?.catch?.(() => {}); return; }
  agentWindowOutAt = Date.now();
  await agentStore.set({agentWindowOut:windowId}).catch(() => {});
  restAgentWindowLater();
}
// Every step on a page in the window shows the task is still at work there.
function agentWindowAtWork(windowId) {
  if (windowId != null && windowId === agentWindowOut) restAgentWindowLater();
}
async function restAgentWindow() {
  const windowId = await loadAgentWindowOut();
  if (windowId == null) return;
  await setAgentWindowOut(null);
  if (await agentWindowStaysOut()) return;
  const win = await chrome.windows.get(windowId).catch(() => null);
  if (win?.state === 'normal' && !win.focused) await chrome.windows.update(windowId,{state:'minimized'}).catch(() => {});
}
// The task that worked on this tab stopped. Other tasks may still be working in the window.
async function agentTaskStopped(tabId) {
  const windowId = await loadAgentWindowOut();
  if (windowId == null) return;
  const tabs = await chrome.tabs.query({windowId}).catch(() => []);
  if (!tabs.some(t => t.id === tabId) || tabs.some(t => agentMarkTasks.has(t.id))) return;
  await restAgentWindow();
}
chrome.windows.onFocusChanged?.addListener(windowId => {
  if (!Number.isInteger(windowId) || windowId < 0) return;
  loadAgentWindowOut().then(out => {
    if (out === windowId && Date.now()-agentWindowOutAt > AGENT_WINDOW_SETTLE_MS) return setAgentWindowOut(null);
  }).catch(() => {});
});
void loadAgentWindowOut().catch(() => {});
// Moves every page of Cindy's minimized window into a new window behind the others. False when there
// was nothing to move; the caller then shows the window the old way.
async function surfaceAgentWindow(windowId) {
  const earlier = agentWindowMove;
  let done;
  agentWindowMove = new Promise(resolve => { done = resolve; });
  await earlier;
  try {
    const old = await chrome.windows.get(windowId,{populate:true}).catch(() => null);
    const tabs = [...old?.tabs || []].sort((x,y) => x.index-y.index);
    if (old?.state !== 'minimized' || !tabs.length) return false;
    const groups = typeof chrome.tabGroups?.query === 'function' ? (await chrome.tabGroups.query({windowId}).catch(() => []) || []).filter(isAgentGroup) : [];
    const grouped = new Set(groups.map(g => g.id));
    const before = await lastFocusedWindow();
    const bounds = windowBounds(old);
    // As the pages leave, Chrome shows the next one in the emptying window: that is not the user choosing it.
    agentWindowLeft = windowId;
    const created = await chrome.windows.create({tabId:tabs[0].id,focused:false,type:'normal',...bounds});
    agentWindowId = created.id; await agentStore.set({agentWindow:created.id}).catch(() => {});
    for (const t of tabs.slice(1)) await chrome.tabs.move(t.id,{windowId:created.id,index:-1}).catch(() => {});
    const shown = tabs.find(t => t.active);
    if (shown && shown.id !== tabs[0].id) await chrome.tabs.update(shown.id,{active:true}).catch(() => {});
    // Moving to another window drops a tab's group and pin.
    for (const t of tabs) {
      if (t.pinned) await chrome.tabs.update(t.id,{pinned:true}).catch(() => {});
      if (grouped.has(t.groupId)) await groupAgentTab({id:t.id,windowId:created.id});
    }
    if (groups.some(g => g.collapsed) && agentGroupId != null) await chrome.tabGroups.update(agentGroupId,{collapsed:true}).catch(() => {});
    // A capture must show the page at the size the agent last saw.
    await settleAgentWindow(created.id,bounds,before);
    await setAgentWindowOut(created.id);
    return true;
  } finally { done(); }
}
// Chrome draws nothing for a minimized window, so a capture needs Cindy's window out of the Dock.
// Returns the tab where it is now, and whether the caller must minimize the window again itself.
async function showAgentWindowForCapture(tab) {
  if ((await chrome.windows.get(tab.windowId)).state !== 'minimized') return {tab,reminimize:false};
  if (opensBehind() && await surfaceAgentWindow(tab.windowId).catch(() => false)) {
    await sleep(300);
    return {tab:await chrome.tabs.get(tab.id),reminimize:false};
  }
  await chrome.windows.update(tab.windowId,{state:'normal',focused:false}); await sleep(300);
  return {tab,reminimize:true};
}
const PAGE_ACCESS = {allowLocal:true};

// ── Showing the user what the agent works on ─────────────────────────────────────────────────
let agentGroupId = null;
const AGENT_GROUP_STYLE = {title:'Cindy',color:'green'};
const LEGACY_AGENT_GROUP_TITLES = new Set(['Cindy automation', 'Cindy 自动操作', 'Cindy 自動操作']);
const isLegacyAgentGroup = g => g?.color === 'red' && LEGACY_AGENT_GROUP_TITLES.has(g.title);
const isAgentGroup = g => isLegacyAgentGroup(g) || (g?.color === AGENT_GROUP_STYLE.color && g?.title === AGENT_GROUP_STYLE.title);
async function restyleLegacyAgentGroups() {
  if (typeof chrome.tabGroups?.query !== 'function') return;
  for (const g of await chrome.tabGroups.query({color:'red'}).catch(() => []) || []) {
    if (isLegacyAgentGroup(g) && !g.shared) await chrome.tabGroups.update(g.id,AGENT_GROUP_STYLE).catch(() => {});
  }
}
// Turning tab groups on from the options page groups the pages already in Cindy's window too.
chrome.permissions?.onAdded?.addListener(async added => {
  if (!added.permissions?.includes('tabGroups')) return;
  if((await chrome.storage.local.get(TAB_GROUP_HINT).catch(()=>({})))[TAB_GROUP_HINT]==='pending')await chrome.storage.local.remove(TAB_GROUP_HINT).catch(()=>{});
  await restore;
  await panelWork.styleExisting();
  const windowId = await agentWindow();
  const marked=await loadAgentTabs();
  if (windowId != null) for (const tab of await chrome.tabs.query({windowId})) if(marked.has(tab.id))await groupAgentTab(tab);
});
async function groupAgentTab(tab) {
  if (!chrome.tabGroups || !chrome.tabs.group || !tab?.id) return;
  try {
    if (agentGroupId == null) agentGroupId = (await agentStore.get('agentGroup')).agentGroup ?? null;
    let groupId = agentGroupId;
    if (groupId != null) { try { if ((await chrome.tabGroups.get(groupId)).windowId !== tab.windowId) groupId = null; } catch { groupId = null; } }
    if (groupId == null && typeof chrome.tabGroups.query === 'function') {
      const existing = await chrome.tabGroups.query({windowId:tab.windowId}).catch(() => []);
      const match = (existing || []).find(isAgentGroup);
      if (match) groupId = match.id;
    }
    groupId = await chrome.tabs.group({tabIds:[tab.id],...(groupId != null ? {groupId} : {createProperties:{windowId:tab.windowId}})});
    const current = await chrome.tabGroups.get(groupId).catch(() => null);
    if (groupId !== agentGroupId || isLegacyAgentGroup(current)) {
      agentGroupId = groupId; await agentStore.set({agentGroup:groupId});
      if (!current?.shared) await chrome.tabGroups.update(groupId,AGENT_GROUP_STYLE);
    }
  } catch {}
}
const agentMarkTimers = new Map();
// Pages Browser Use opened carry "Opened by Cindy" (in the page and as a toolbar badge) until the user
// acts on them with real input; then they are the user's tab and no longer reclaimed as idle.
let agentTabs = null;
async function loadAgentTabs() {
  if (!agentTabs) agentTabs = new Set((await agentStore.get('agentTabs')).agentTabs || []);
  return agentTabs;
}
const saveAgentTabs = () => agentStore.set({agentTabs:[...agentTabs]});
async function markAgentOpened(tabId) {
  (await loadAgentTabs()).add(tabId); await saveAgentTabs();
  quietly(() => chrome.action.setBadgeText({tabId,text:'AI'}));
  sendMarkMessage(tabId,() => agentTabs.has(tabId) && {type:'cindy-agent-mark',opened:true});
}
async function userTookOver(tabId,fromPage=false) {
  const claimed=panelWork.claim(tabId);
  if (!(await loadAgentTabs()).delete(tabId)&&!claimed) return;
  if(claimed&&!fromPage)quietly(()=>chrome.tabs.sendMessage(tabId,{type:'cindy-tab-kept'},TOP_FRAME));
  await saveAgentTabs();
  for (const rec of owned.values()) if (rec.id === tabId) rec.claimed = true;
  await remember();
  quietly(() => chrome.action.setBadgeText({tabId,text:null}));
}
const restingBadge = tabId => agentTabs?.has(tabId) ? 'AI' : null;
function applyRestingBadge(tabId) {
  const text = restingBadge(tabId);
  quietly(() => chrome.action.setBadgeText({tabId,text}));
  if (text === null && agentTabs === null) {
    quietly(async () => {
      if ((await loadAgentTabs()).has(tabId) && !agentMarkUntil.has(tabId)) {
        await chrome.action.setBadgeText({tabId,text:'AI'});
      }
    });
  }
}
// Marks are a courtesy: a page without the content script, or a browser without these APIs, just goes unmarked.
const quietly = fn => Promise.resolve().then(fn).catch(() => {});
// Never wait forever on the browser: a stuck call would hold up every later job (the bridge then sees
// the extension as disconnected). The underlying call may still finish; its result is then dropped.
function withDeadline(promise,ms,error) {
  let timer;
  return Promise.race([promise,new Promise((_,reject) => { timer = setTimeout(() => reject(error),ms); })]).finally(() => clearTimeout(timer));
}
// A page that is still loading has no content script yet and misses the message. Marks are re-sent
// for a few seconds until one lands; message() returns null once the mark is no longer wanted.
// Only the top page draws marks: an embedded player frame answering first would stop the retries.
const MARK_RETRY_MS = 700, MARK_RETRIES = 6, TOP_FRAME = {frameId:0};
function sendMarkMessage(tabId,message,attempt = 0) {
  const m = message();
  if (!m) return Promise.resolve();
  let sent;
  try { sent = chrome.tabs.sendMessage(tabId,m,TOP_FRAME); } catch (e) { sent = Promise.reject(e); }
  return withDeadline(Promise.resolve(sent),1500,Error('MARK_TIMEOUT')).catch(() => {
    if (attempt < MARK_RETRIES) setTimeout(() => sendMarkMessage(tabId,message,attempt+1),MARK_RETRY_MS);
  });
}
// Tab id → when its activity mark ends. A page that loads while the mark is on (the agent navigated or
// clicked a link) gets it again for the time that is left, and a capture in progress is never re-marked.
// Task ids stay in the worker only; the page mark receives a boolean so the webpage never sees a task id.
const AGENT_MARK_MS = 20000, agentMarkUntil = new Map(), agentMarkHidden = new Set(), agentMarkTasks = new Map();
function normalizeJobTaskId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= 256 && !/[\x00-\x1f\x7f]/.test(trimmed) ? trimmed : null;
}
function agentMarkMessage(tabId,until) {
  const ms = until - Date.now();
  return agentMarkUntil.get(tabId) === until && !agentMarkHidden.has(tabId) && ms > 0 && {type:'cindy-agent-mark',ms,...(agentMarkTasks.has(tabId) ? {task:true} : {}),...(chatService.busyOn(tabId) ? {panel:true} : {})};
}
// mode: undefined shows (or extends) the mark, 'hidden' hides it for a capture, 'clear' ends it now.
// taskId: string sets the owning task, null clears any previous task, undefined keeps the existing task (e.g. screenshot restore).
function markAgentTab(tabId,mode,taskId) {
  if (mode === 'hidden') {
    agentMarkHidden.add(tabId);
    return quietly(() => withDeadline(chrome.tabs.sendMessage(tabId,{type:'cindy-agent-mark',hidden:true},TOP_FRAME),1500,Error('MARK_TIMEOUT')));
  }
  agentMarkHidden.delete(tabId);
  if (mode === 'clear') {
    const cleanTask = normalizeJobTaskId(taskId);
    if (cleanTask && agentMarkTasks.has(tabId) && agentMarkTasks.get(tabId) !== cleanTask) return Promise.resolve();
    clearTimeout(agentMarkTimers.get(tabId));
    agentMarkTimers.delete(tabId); agentMarkUntil.delete(tabId); agentMarkTasks.delete(tabId);
    applyRestingBadge(tabId);
    return quietly(() => withDeadline(chrome.tabs.sendMessage(tabId,{type:'cindy-agent-mark',clear:true},TOP_FRAME),1500,Error('MARK_TIMEOUT')));
  }
  clearTimeout(agentMarkTimers.get(tabId));
  if (taskId === null) agentMarkTasks.delete(tabId);
  else if (taskId !== undefined) {
    const cleanTask = normalizeJobTaskId(taskId);
    if (cleanTask) agentMarkTasks.set(tabId,cleanTask);
    else agentMarkTasks.delete(tabId);
  }
  const until = Date.now()+AGENT_MARK_MS;
  agentMarkUntil.set(tabId,until);
  const sent = quietly(() => sendMarkMessage(tabId,() => agentMarkMessage(tabId,until)));
  quietly(() => chrome.action.setBadgeText({tabId,text:'AI'}));
  agentMarkTimers.set(tabId,setTimeout(() => {
    agentMarkTimers.delete(tabId); agentMarkUntil.delete(tabId); agentMarkTasks.delete(tabId);
    applyRestingBadge(tabId);
  },AGENT_MARK_MS));
  return sent;
}
async function openAgentTask(tabId) {
  const taskId = agentMarkTasks.get(tabId);
  if (!taskId) return {ok:false,error:'NO_ACTIVE_TASK'};
  const target = bridge || await discover().catch(() => null);
  if (target?.openTask) {
    try {
      const r = await fetchJSON(target.base,'/open-task',target.session,{taskId},5000);
      if (r?.ok) return {ok:true};
    } catch (e) {
      if (['FORBIDDEN','INVALID_TASK'].includes(e?.message)) return {ok:false,error:e.message};
      if (['SESSION_CHANGED','BRIDGE_REQUEST_FAILED'].includes(e?.message) && bridge === target) {
        bridge = null; closeBridgeSocket(); await connectionState.markTransientLoss({error:e?.message});
      }
    }
  }
  try {
    await chrome.tabs.create({url:'cindy://session/'+encodeURIComponent(taskId)});
    return {ok:true,fallback:true};
  } catch {
    return {ok:false,error:'OPEN_TASK_FAILED'};
  }
}
// A loaded page starts without marks: give it back the ones its tab still carries.
function remarkLoadedTab(tabId) {
  const until = agentMarkUntil.get(tabId);
  if (until) sendMarkMessage(tabId,() => agentMarkMessage(tabId,until));
  quietly(async () => { if ((await loadAgentTabs()).has(tabId)) await sendMarkMessage(tabId,() => agentTabs.has(tabId) && {type:'cindy-agent-mark',opened:true}); });
}

// ── Chrome's debugger ──────────────────────────────────────────────────────────────────────
// Chrome does not allow `debugger` as an optional permission and the extension does not require it, so
// the published extension has no debugger: these paths run only in a build that declares it (the
// real-browser tests do). While attached, Chrome shows a notice bar in every window, so it is attached
// only for the action that needs it and detached right after; a recipe session that goes quiet is
// detached by an idle timer.
const DEBUGGER_ACCESS = {permissions:['debugger']};
const DEBUGGER_IDLE_MS = 120000, DEBUGGER_EVENT_MAX = 5000;
const debugged = new Map();
let debuggerHooked = false;
async function debuggerAllowed() {
  try { return await chrome.permissions.contains(DEBUGGER_ACCESS); } catch { return false; }
}
function debuggerDenied() {
  return fail('DEBUGGER_UNAVAILABLE',"This needs Chrome's debugger, which an extension cannot request when needed: Chrome does not allow it as an optional permission. Tell the user, and offer Cindy's dedicated browser; do not retry or switch by yourself.");
}
// ── Iframes ────────────────────────────────────────────────────────────────────────────────
// Refs are unique across a page, so nothing about frames reaches Cindy or the agent: a snapshot lists
// what every frame shows, and an action finds the frame that holds its ref. Evaluate, extract and
// selector-addressed actions stay on the top document.
const FRAME_MAX = 15, SNAPSHOT_LIMIT_DEFAULT = 80;
// A frame is read under one deadline, and waits for a scoped region only briefly: the top document has
// already waited for it, and a frame that lacks the region must answer "not here" before the deadline, not
// after it. Not constants only so the real-browser tests can shrink them to line up a late read.
let FRAME_DEADLINE_MS = 5000, FRAME_WAIT_MS = 1500;
// An about:blank or about:srcdoc frame holds what its parent wrote, so it counts as the nearest ancestor
// with an address of its own: a blank frame inside an ad from another site is on that site, not this page.
async function frameAddresses(tabId,results) {
  const parents = new Map(), urls = new Map(results.map(f => [f.frameId,f.result?.url]));
  try { for (const f of await chrome.webNavigation.getAllFrames({tabId}) || []) { parents.set(f.frameId,f.parentFrameId); if (!urls.has(f.frameId)) urls.set(f.frameId,f.url); } } catch {}
  return frameId => {
    let id = frameId, url = urls.get(id);
    for (let hops = 0; typeof url === 'string' && url.startsWith('about:') && hops < 32; hops++) {
      id = parents.get(id);
      if (id === undefined || id < 0) return null;
      url = urls.get(id);
    }
    return typeof url === 'string' && !url.startsWith('about:') ? url : null;
  };
}
async function runPageOperation(job,tabId,documentId,url,tabUrl,target,address) {
  // The re-check on arrival compares this document's own address; an about: frame has the address of the
  // frame that made it (see frameAddresses). One entry per document: frames of one snapshot are read side
  // by side under the same job id.
  const key = job.id+'|'+documentId;
  targets.set(key,{url,authorizeUrl:url.startsWith('about:') ? address || tabUrl : url,target,tabId,documentId});
  try {
    if (job.payload?.guard === true) {
      await chrome.scripting.executeScript({target:{tabId,documentIds:[documentId]},world:'ISOLATED',files:['page-risk.js']});
      // A step the user allowed from the side panel, or none: a stale allowance never stays in the page.
      const granted = chatService.allowanceFor(tabId,siteOfUrl(tabUrl));
      await chrome.scripting.executeScript({target:{tabId,documentIds:[documentId]},world:'ISOLATED',func:allowed => { globalThis.__cindyAllowed = allowed; },args:[granted]});
    }
    const out = await chrome.scripting.executeScript({target:{tabId,documentIds:[documentId]},world:'ISOLATED',func:pageOperation,args:[job]});
    return out?.[0]?.documentId === documentId ? out[0].result : null;
  } finally { targets.delete(key); }
}
// Every frame that shows something, except the top document. A frame Chrome will not enter is left out.
// Visibility belongs to the iframe element that holds the frame, so it is matched by identity, not by
// address: the parent finds which of its frames each hidden element holds (`el.contentWindow` against its
// own `window.frames`), and each frame finds its own place in its parent the same way. Both comparisons
// are allowed across sites. A hidden frame hides everything inside it, nested frames included.
async function childFrames(tabId,documentId) {
  const out = await chrome.scripting.executeScript({target:{tabId,allFrames:true},world:'ISOLATED',func:() => {
    let index = -1;
    try { for (let i = 0; i < parent.frames.length; i++) if (parent.frames[i] === window) { index = i; break; } } catch {}
    const hidden = [];
    for (const el of document.querySelectorAll('iframe,frame')) {
      let off = el.getClientRects().length === 0 || getComputedStyle(el).visibility !== 'visible';
      for (let node = el; node && !off; node = node.parentElement) if (getComputedStyle(node).opacity === '0') off = true;
      const r = el.getBoundingClientRect();
      if (!off && !(r.width > 0 && r.height > 0)) off = true;
      if (!off) continue;
      for (let i = 0; i < frames.length; i++) if (frames[i] === el.contentWindow) { hidden.push(i); break; }
    }
    return {url:location.href,index,shown:innerWidth > 0 && innerHeight > 0,hidden};
  }}).catch(() => []);
  const byFrame = new Map(out.map(f => [f.frameId,f.result]));
  const addressOf = await frameAddresses(tabId,out);
  const parents = new Map();
  try { for (const f of await chrome.webNavigation.getAllFrames({tabId}) || []) parents.set(f.frameId,f.parentFrameId); } catch {}
  const off = new Set(out.filter(f => f.documentId !== documentId && f.result?.index >= 0 && byFrame.get(parents.get(f.frameId))?.hidden?.includes(f.result.index)).map(f => f.frameId));
  for (let grew = true; grew;) {
    grew = false;
    for (const [frameId,parentId] of parents) if (!off.has(frameId) && off.has(parentId)) { off.add(frameId); grew = true; }
  }
  return out.filter(f => f.documentId !== documentId && f.result?.shown && !off.has(f.frameId)).map(f => ({documentId:f.documentId,url:f.result.url,address:addressOf(f.frameId)}));
}
// The document an action belongs to: the one whose ref table holds its ref(s), or whose upload transfer or
// selector match it. A drag has two ends; both must live in the same document, because one synthetic gesture
// cannot span two documents. A selector end belongs to the top document, as selectors always do.
// Two addresses are on one site when their hosts match after a leading www, m or mobile, as on the desktop.
function siteOfUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/\.$/,''), labels = host.split('.');
    return labels.length > 2 && ['www','m','mobile'].includes(labels[0]) ? labels.slice(1).join('.') : host;
  } catch { return null; }
}
// The side panel's "act without asking" choice is made per site and kept with the extension's settings;
// the user takes it back from the panel's switch or its settings.

function guardedRefusal(url,kind,label) {
  return {ok:false,error:'CONFIRMATION_REQUIRED',execution:'not_executed',kind,label,site:siteOfUrl(url) || '',message:'This step has consequences ('+kind+': '+label+') and was not taken. Ask the user to do it themselves; do not retry it or work around it.'};
}
async function frameForAction(job,tabId,documentId) {
  const a = job.payload;
  const upload = job.action === 'upload';
  const refs = [a.ref,a.startRef,a.endRef].filter(Boolean);
  if (!refs.length && !upload) return null;
  const transfer = a.op && a.op !== 'begin' ? a.transfer : null;
  const out = await chrome.scripting.executeScript({target:{tabId,allFrames:true},world:'ISOLATED',func:(refs,selector,transfer) => ({url:location.href,here:transfer
    ? [!!globalThis.__cindyUploads?.has(transfer)]
    : refs.length ? refs.map(ref => !!globalThis.__myBrowserSnapshot?.refs?.has(ref)) : [!!(selector && document.querySelector(selector))]}),args:[refs,a.selector || null,transfer]}).catch(() => []);
  const owners = new Set();
  if (job.action === 'drag' && (a.startSelector || a.endSelector)) owners.add(documentId);
  for (let i = 0; i < (transfer ? 1 : refs.length || 1); i++) {
    const holders = out.filter(f => f.result?.here?.[i]);
    if (holders.length) owners.add(holders.some(f => f.documentId === documentId) ? documentId : holders[0].documentId);
  }
  if (owners.size > 1) return {conflict:true};
  const [owner] = owners;
  if (!owner || owner === documentId) return null;
  const hit = out.find(f => f.documentId === owner);
  return {documentId:hit.documentId,url:hit.result.url,address:(await frameAddresses(tabId,out))(hit.frameId)};
}
// Snapshot generations: a page keeps one ref table per frame, and only the newest snapshot may write it. The
// counter is the single judge: a snapshot that started earlier is refused when it reaches the page, however
// late it gets there (a frame read that outlived its deadline, for instance).
let snapshotGeneration = 0;
async function snapshotWithFrames(job,tabId,documentId,tabUrl,policy,target) {
  const gen = ++snapshotGeneration;
  job = {...job,payload:{...job.payload,gen}};
  // A new snapshot retires every older ref on the page, including those of frames this one will not read
  // (hidden since, past the frame limit, or refused by policy).
  await chrome.scripting.executeScript({target:{tabId,allFrames:true},world:'ISOLATED',func:g => { globalThis.__myBrowserSnapshot = null; globalThis.__cindySnapGen = g; },args:[gen]}).catch(() => {});
  const top = sanitizeResult(await runPageOperation(job,tabId,documentId,tabUrl,tabUrl,target));
  if (!top) return fail('NO_PAGE_RESULT','Chrome returned no result. Check the page before repeating an interaction.');
  const frames = await childFrames(tabId,documentId);
  const max = job.payload.maxChars || 6000;
  const limit = Math.min(job.payload.limit || SNAPSHOT_LIMIT_DEFAULT,500);
  let cut = frames.length > FRAME_MAX;
  // Frames are read side by side under one deadline: serial reads would add their waits up.
  const reads = await Promise.all(frames.slice(0,FRAME_MAX).map(async frame => {
    if (!P.check(policy,'snapshot',frame.address || tabUrl).ok) return null;
    try { if (!frame.url.startsWith('about:')) network.assertSupported?.(frame.url,PAGE_ACCESS); } catch { return null; }
    const frameJob = {...job,payload:{...job.payload,waitMs:Math.min(job.payload.waitMs ?? 10000,FRAME_WAIT_MS)}};
    const done = await withDeadline(runPageOperation(frameJob,tabId,frame.documentId,frame.url,tabUrl,target,frame.address),FRAME_DEADLINE_MS,Error('FRAME_DEADLINE')).catch(() => null);
    // A frame that does not hold the scoped region is no failure; one that could not be read is.
    if (!done?.ok && done?.error !== 'CONTENT_NOT_READY') cut = true;
    return done?.ok ? {frame,done} : null;
  }));
  const shown = [],frameLines = [];
  let budget = Math.floor(max/2);
  for (const read of reads) {
    if (!read) continue;
    const {frame,done} = read;
    const text = String(done.text || '').trim();
    const lines = String(done.elements || '').split('\n').filter(Boolean);
    if (!text && !lines.length) continue;
    if (done.truncated) cut = true;
    frameLines.push(...lines);
    if (text && budget > 0) {
      // The heading counts against the budget too, so the whole of maxChars holds.
      const heading = '\n\n[iframe '+frame.url.slice(0,200)+']\n';
      const room = budget - heading.length;
      if (room <= 0) { cut = true; continue; }
      if (text.length > room) cut = true;
      const block = heading+text.slice(0,room);
      budget -= block.length;
      shown.push(block);
    }
  }
  if (!top.ok && !frameLines.length && !shown.length) return top;
  const topLines = String(top.elements || '').split('\n').filter(Boolean);
  // One limit for the whole page. Embedded forms are often the point of a page whose own controls are
  // navigation, so frames go first, but never past half of it unless the page itself needs less.
  const fromFrames = Math.min(frameLines.length,Math.max(limit-topLines.length,Math.floor(limit/2)));
  const fromTop = Math.min(topLines.length,limit-fromFrames);
  if (fromFrames < frameLines.length || fromTop < topLines.length) cut = true;
  const list = [...frameLines.slice(0,fromFrames),...topLines.slice(0,fromTop)];
  const frameText = shown.join('');
  const topText = String(top.text || '');
  const room = Math.max(0,max-frameText.length);
  return {...(top.ok ? top : {ok:true,url:tabUrl,untrusted_content:true}),elements:list.join('\n'),text:topText.slice(0,room)+frameText,truncated:!!top.truncated || cut || topText.length > room};
}
// A file too large for one job arrives from Cindy in pieces. They wait in the page's isolated world, where
// the File has to be built anyway; leaving the page drops them, and the document check refuses the rest.
async function chunkedUpload(tabId,documentId,a,authorize) {
  // The last await before the page is touched: a closed connection or a finished task refuses every piece.
  if (a.op !== 'abort') await authorize();
  const out = await chrome.scripting.executeScript({target:{tabId,documentIds:[documentId]},world:'ISOLATED',func:a => {
    const uploads = globalThis.__cindyUploads ||= new Map();
    // A transfer nobody finishes is dropped after five quiet minutes, so a failed upload frees its memory.
    const touch = (id,state) => { clearTimeout(state.timer); state.timer = setTimeout(() => uploads.delete(id),300000); };
    if (a.op === 'abort') { clearTimeout(uploads.get(a.transfer)?.timer); uploads.delete(a.transfer); return {ok:true}; }
    if (a.op === 'begin') {
      const snapshot = globalThis.__myBrowserSnapshot;
      const el = a.ref ? (snapshot?.url === location.href ? snapshot.refs.get(a.ref) : null) : a.selector ? document.querySelector(a.selector) : null;
      if (a.ref && (!el || !el.isConnected)) return {error:'STALE_REF'};
      const only = document.querySelectorAll('input[type=file]');
      const input = el && el.matches('input[type=file]') ? el : el?.querySelector('input[type=file]') || el?.closest('form')?.querySelector('input[type=file]') || (only.length === 1 ? only[0] : null);
      if (!input) return {error:'INVALID_ELEMENT'};
      if (!input.multiple && a.chunkFiles.length > 1) return {error:'SINGLE_FILE_INPUT'};
      clearTimeout(uploads.get(a.transfer)?.timer);
      const created = {input,files:a.chunkFiles.map(f => ({...f,parts:[]}))};
      uploads.set(a.transfer,created); touch(a.transfer,created);
      return {ok:true};
    }
    const state = uploads.get(a.transfer);
    if (!state) return {error:'UPLOAD_EXPIRED'};
    if (a.op === 'chunk') {
      const binary = atob(a.data), bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      state.files[a.file].parts.push(bytes);
      touch(a.transfer,state);
      return {ok:true};
    }
    clearTimeout(state.timer); uploads.delete(a.transfer);
    if (!state.input.isConnected) return {error:'INVALID_ELEMENT'};
    const transfer = new DataTransfer();
    for (const f of state.files) transfer.items.add(new File(f.parts,f.name,{type:f.mimeType || ''}));
    state.input.files = transfer.files;
    state.input.dispatchEvent(new Event('input',{bubbles:true})); state.input.dispatchEvent(new Event('change',{bubbles:true}));
    return {ok:true,finished:true,url:location.href,files:[...state.input.files].map(f => ({name:f.name,size:f.size}))};
  },args:[a]});
  const done = out?.[0]?.documentId === documentId ? out[0].result : null;
  const messages = {STALE_REF:'This ref is stale. Take a new snapshot; do not reuse old refs.',INVALID_ELEMENT:'Choose the file input or a control that contains it.',SINGLE_FILE_INPUT:'This file input accepts one file.',UPLOAD_EXPIRED:'The page changed during the upload. Check it and start the upload again.'};
  if (!done?.ok) return done?.error ? fail(done.error,messages[done.error]) : fail('NO_PAGE_RESULT','Chrome returned no result. Check the page before repeating it.');
  return done.finished ? {ok:true,execution:'executed',kind:'upload',url:done.url,files:done.files} : {ok:true,execution:'not_executed'};
}
// Large request bodies are cut so one upload cannot fill the event buffer.
function boundedEvent(params) {
  if (!params || typeof params !== 'object' || !(params.request?.postData?.length > 256000)) return params;
  return {...params,request:{...params.request,postData:params.request.postData.slice(0,256000)}};
}
function hookDebugger() {
  if (debuggerHooked || !chrome.debugger) return;
  debuggerHooked = true;
  chrome.debugger.onEvent.addListener((source,method,params) => {
    const state = debugged.get(source.tabId);
    if (!state?.recording || !method.startsWith('Network.')) return;
    if (state.events.length >= DEBUGGER_EVENT_MAX) { state.dropped++; return; }
    state.events.push([method,boundedEvent(params)]);
  });
  // The user can end a session from Chrome's notice bar; the next command then reports it.
  chrome.debugger.onDetach.addListener(source => { const state = debugged.get(source.tabId); if (state) { clearTimeout(state.timer); debugged.delete(source.tabId); } });
}
async function debuggerAttach(tabId) {
  if (!chrome.debugger) throw Object.assign(new Error('DEBUGGER_UNAVAILABLE'),{detail:'This build of the Cindy extension does not include the debugger.'});
  hookDebugger();
  let state = debugged.get(tabId);
  if (!state) {
    try { await chrome.debugger.attach({tabId},'1.3'); }
    // Chrome words our own leftover attachment (the worker restarted) as "Debugger is already attached";
    // DevTools or another extension holding the tab is "Another debugger is already attached" and fails.
    catch (e) { if (!/^debugger is already attached/i.test(String(e.message).trim())) throw Object.assign(new Error('DEBUGGER_ATTACH_FAILED'),{detail:e.message}); }
    state = {holds:0,events:[],dropped:0,recording:false,timer:null};
    debugged.set(tabId,state);
  }
  state.holds++; clearTimeout(state.timer);
  return state;
}
async function debuggerDetach(tabId,all = false) {
  const state = debugged.get(tabId);
  if (!state) return;
  state.holds = all ? 0 : Math.max(0,state.holds-1);
  if (state.holds) return;
  clearTimeout(state.timer); debugged.delete(tabId);
  try { await chrome.debugger.detach({tabId}); } catch {}
}
async function withDebugger(tabId,fn,effects = false) {
  await debuggerAttach(tabId);
  try { return await fn((method,params = {}) => withDeadline(chrome.debugger.sendCommand({tabId},method,params),20000,Error('The browser did not answer '+method+' within 20 s (the page may not be rendering).'))); }
  catch (e) { throw Object.assign(new Error('DEBUGGER_COMMAND_FAILED'),{detail:e.message,execution:effects ? 'unknown' : 'not_executed'}); }
  finally { await debuggerDetach(tabId); }
}
function debuggerFailure(e) {
  if (e.message === 'DEBUGGER_ATTACH_FAILED') return fail('DEBUGGER_ATTACH_FAILED','Chrome refused to attach the debugger to this tab (DevTools or another debugger may be attached): '+String(e.detail || '').slice(0,300));
  if (e.message === 'DEBUGGER_UNAVAILABLE') return fail('DEBUGGER_UNAVAILABLE',e.detail);
  if (e.message === 'DEBUGGER_COMMAND_FAILED') return e.execution === 'unknown' ? fail('DEBUGGER_COMMAND_FAILED','Chrome could not confirm this through the debugger, so it may have run. Check the page before repeating it: '+String(e.detail || '').slice(0,300),'unknown') : fail('DEBUGGER_COMMAND_FAILED','Chrome could not complete this through the debugger: '+String(e.detail || '').slice(0,300));
  return null;
}
// evaluate on a page whose Content Security Policy blocks Cindy's scripts: the debugger is not subject to it.
async function debuggerEvaluate(tabId,a) {
  const expression = '(async () => { let value = ('+a.fn+'); if (typeof value === "function") value = await value('+JSON.stringify(a.arg ?? null)+'); else if (value && typeof value.then === "function") value = await value; return value; })()';
  const out = await withDebugger(tabId,send => send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true}),true);
  if (out.exceptionDetails) return fail('EVAL_FAILED',String(out.exceptionDetails.exception?.description || out.exceptionDetails.text || 'Script failed').slice(0,2000),'unknown');
  let result = out.result?.value ?? null, json;
  try { json = JSON.stringify(result); } catch { json = null; }
  if (json && json.length > 200000) result = {truncated:true,json:json.slice(0,200000)};
  return {ok:true,execution:'executed',tabId,result,viaDebugger:true};
}
// Upload by path through Chrome's debugger: Chrome reads the files from disk itself, as in Cindy's own
// browser, so the size is not bounded by what a message can carry. Cindy checked the paths against the
// task's folders before sending them. The input is found the same way as the plain upload.
async function debuggerUpload(tab,a) {
  const documentId = await network.document(tab.id,PAGE_ACCESS);
  const marker = crypto.randomUUID();
  const out = await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[documentId]},world:'ISOLATED',func:(ref,selector,marker,count) => {
    const snapshot = globalThis.__myBrowserSnapshot;
    const el = ref ? (snapshot?.url === location.href ? snapshot.refs.get(ref) : null) : selector ? document.querySelector(selector) : null;
    if (ref && (!el || !el.isConnected)) return {error:'STALE_REF'};
    const only = document.querySelectorAll('input[type=file]');
    const input = el && el.matches('input[type=file]') ? el : el?.querySelector('input[type=file]') || el?.closest('form')?.querySelector('input[type=file]') || (only.length === 1 ? only[0] : null);
    if (!input) return {error:'INVALID_ELEMENT'};
    if (!input.multiple && count > 1) return {error:'SINGLE_FILE_INPUT'};
    input.setAttribute('data-cindy-upload',marker);
    return {ok:true};
  },args:[a.ref || null,a.selector || null,marker,a.paths.length]});
  const found = out?.[0]?.documentId === documentId ? out[0].result : null;
  const messages = {STALE_REF:'This ref is stale. Take a new snapshot; do not reuse old refs.',INVALID_ELEMENT:'Choose the file input or a control that contains it.',SINGLE_FILE_INPUT:'This file input accepts one file.'};
  if (!found?.ok) return found?.error ? fail(found.error,messages[found.error]) : fail('NO_PAGE_RESULT','Chrome returned no result. Check the page before repeating it.');
  const read = () => chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[documentId]},world:'ISOLATED',func:marker => {
    const input = document.querySelector('[data-cindy-upload="'+marker+'"]');
    input?.removeAttribute('data-cindy-upload');
    return input ? {url:location.href,files:[...input.files].map(f => ({name:f.name,size:f.size}))} : null;
  },args:[marker]}).then(r => r?.[0]?.result ?? null,() => null);
  try {
    await withDebugger(tab.id,async send => {
      const found = await send('Runtime.evaluate',{expression:'document.querySelector('+JSON.stringify('[data-cindy-upload="'+marker+'"]')+')',returnByValue:false});
      if (!found?.result?.objectId) throw new Error('The file input is gone.');
      await send('DOM.setFileInputFiles',{objectId:found.result.objectId,files:a.paths});
    },true);
  } catch (e) {
    await read();
    throw e;
  }
  const done = await read();
  return {ok:true,execution:'executed',kind:'upload',viaDebugger:true,...(done ? {url:done.url,files:done.files} : {})};
}
// Recipe protocol sessions: one attachment per tab, events buffered between commands. Commands are not
// limited to a list or to the tab's site (2026-10-30: no site restrictions of our own; safety is the
// task's permission mode and review).
async function cdpAction(tab,a) {
  const tabId = tab.id;
  if (a.op === 'begin') {
    const state = await debuggerAttach(tabId);
    state.recording = true;
    state.timer = setTimeout(() => debuggerDetach(tabId,true),DEBUGGER_IDLE_MS);
    return {ok:true,execution:'executed',tabId};
  }
  const state = debugged.get(tabId);
  if (a.op === 'end') { await debuggerDetach(tabId,true); return {ok:true,execution:'executed',tabId}; }
  if (!state) return fail('DEBUGGER_DETACHED','The debugging session ended (idle, closed tab, or the user stopped it from Chrome\'s notice bar). Start the recipe again.');
  clearTimeout(state.timer);
  state.timer = setTimeout(() => debuggerDetach(tabId,true),DEBUGGER_IDLE_MS);
  let result;
  if (a.op === 'command') {
    const params = a.params || {};
    try { result = await withDeadline(chrome.debugger.sendCommand({tabId},a.method,params),30000,Error('The browser did not answer '+a.method+' within 30 s.')); }
    catch (e) { return {...fail('CDP_COMMAND_FAILED',String(e.message || e).slice(0,500),'unknown'),events:state.events.splice(0)}; }
  }
  const events = state.events.splice(0), dropped = state.dropped; state.dropped = 0;
  return {ok:true,execution:'executed',tabId,...(a.op === 'command' ? {result: result ?? {}} : {}),events,...(dropped ? {droppedEvents:dropped} : {})};
}
async function debuggerAccess() {
  return {ok:true,execution:'not_executed',granted:await debuggerAllowed(),attachedTabs:debugged.size};
}
// Element or full-page screenshot, or a tab that is not visible: rendered by the debugger.
async function debuggerScreenshot(tab,a,taskId) {
  let clip;
  if (a.ref || a.selector) {
    const documentId = await network.document(tab.id,PAGE_ACCESS);
    const out = await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[documentId]},world:'ISOLATED',func:(ref,selector) => {
      const snapshot = globalThis.__myBrowserSnapshot;
      const el = ref ? (snapshot?.url === location.href ? snapshot.refs.get(ref) : null) : document.querySelector(selector);
      if (!el || !el.isConnected) return null;
      const r = el.getBoundingClientRect();
      return {x:r.left+scrollX,y:r.top+scrollY,width:r.width,height:r.height};
    },args:[a.ref || null,a.selector || null]});
    const rect = out?.[0]?.documentId === documentId ? out[0].result : null;
    if (!rect) return fail('STALE_REF','The element is gone. Take a new snapshot.');
    if (rect.width < 1 || rect.height < 1) return fail('ELEMENT_NOT_VISIBLE','The element has no visible size.');
    clip = {x:rect.x,y:rect.y,width:Math.min(rect.width,16384),height:Math.min(rect.height,16384),scale:1};
  }
  const format = a.type === 'jpeg' ? 'jpeg' : 'png';
  // A minimized window renders nothing, so even the debugger cannot capture it.
  let reminimize = false;
  if (tab.windowId === await agentWindow()) ({tab,reminimize} = await showAgentWindowForCapture(tab));
  // Cindy's mark is hidden for the capture only and comes back however the capture ends.
  await markAgentTab(tab.id,'hidden');
  const shot = await withDebugger(tab.id,async send => {
    if (a.fullPage && !clip) {
      const metrics = await send('Page.getLayoutMetrics');
      const size = metrics.cssContentSize || metrics.contentSize;
      clip = {x:0,y:0,width:Math.min(Math.ceil(size.width),16384),height:Math.min(Math.ceil(size.height),16384),scale:1};
    }
    return send('Page.captureScreenshot',{format,...(format === 'jpeg' ? {quality:85} : {}),...(clip ? {clip,captureBeyondViewport:true} : {}),fromSurface:true});
  }).finally(async () => {
    // Wait for the window to go back to minimized, so the next capture does not start while it is still moving.
    if (reminimize) await chrome.windows.update(tab.windowId,{state:'minimized'}).catch(() => {});
    markAgentTab(tab.id,undefined,taskId);
  });
  const view = clip ? null : await viewportOf(tab);
  return {ok:true,execution:'executed',tabId:tab.id,mimeType:'image/'+format,data:shot.data,bytes:Math.floor(shot.data.length*3/4),viaDebugger:true,...(view ? {viewport:view} : {})};
}
// The visible area of a tab in the page's CSS pixels, or null when the page cannot be asked.
async function viewportOf(tab) {
  try {
    const out = await withDeadline(chrome.scripting.executeScript({target:{tabId:tab.id},world:'ISOLATED',func:() => ({width:innerWidth,height:innerHeight})}),2000,Error('VIEWPORT_TIMEOUT'));
    const size = out?.[0]?.result;
    return Number.isFinite(size?.width) && Number.isFinite(size?.height) && size.width > 0 ? {width:Math.round(size.width),height:Math.round(size.height)} : null;
  } catch { return null; }
}
// One id per browser launch: storage.session survives the worker restarting but is cleared when the
// browser restarts. Cindy drops the tab handles it remembered for this browser when the id changes,
// because tab ids start over after a restart and an old handle could reach a restored tab.
let browserBoot;
function bootId() {
  try {
    return browserBoot ??= chrome.storage.session.get('cindyBrowserBoot').then(r => {
      if (typeof r?.cindyBrowserBoot === 'string') return r.cindyBrowserBoot;
      const id = crypto.randomUUID();
      return chrome.storage.session.set({cindyBrowserBoot:id}).then(() => id,() => id);
    }).catch(() => '');
  } catch { return Promise.resolve(''); } // No session storage: connect without a launch id.
}
async function fetchJSON(base,path,session,body,timeout = 5000,version = wireVersion,auth = {}) {
  const controller = new AbortController();
  try { return await withDeadline((async () => {
    const boot = await bootId();
    const response = await fetch(base+path,{method:body === undefined ? 'GET' : 'POST',
      headers:{...(boot ? {'X-My-Browser-Boot':boot} : {}),'X-My-Browser-Extension':chrome.runtime.id,'X-My-Browser-Origin':chrome.runtime.getURL('').replace(/\/$/,''),'X-My-Browser-Client':clientId,'X-My-Browser-Capabilities':'page-guard-v1','X-My-Browser-Family':family,'X-My-Browser-Version':version,'X-My-Browser-Installed-Version':VERSION,...(auth.publicKey ? {'X-My-Browser-Key':auth.publicKey} : {}),...(auth.learningChallenge ? {'X-My-Browser-Learning-Challenge':auth.learningChallenge} : {}),...(auth.proof ? {'X-My-Browser-Proof':auth.proof} : {}),...(session ? {'X-My-Browser-Session':session} : {}),...(body === undefined ? {} : {'Content-Type':'application/json'})},
      ...(body === undefined ? {} : {body:JSON.stringify(body)}),signal:controller.signal}).catch(()=>{throw Error('BRIDGE_REQUEST_FAILED');});
    const data = await response.json().catch(()=>{throw Error('BRIDGE_REQUEST_FAILED');});
    if (!response.ok) throw new Error(data.error || 'BRIDGE_REQUEST_FAILED');
    return data;
  })(),timeout,Error('BRIDGE_REQUEST_FAILED'));
  } finally { controller.abort(); }
}
const wsCapable = new Set();
function newerPlugin(a,b){
  const parts=v=>String(v||'').split('.').map(n=>Number.parseInt(n,10)||0);
  const x=parts(a),y=parts(b);
  for(let i=0;i<Math.max(x.length,y.length);i++){if((x[i]||0)!==(y[i]||0))return (x[i]||0)>(y[i]||0);}
  return false;
}
function discover() {
  if(discovery)return discovery;
  discovery=discoverBridge().finally(()=>{discovery=null;});
  return discovery;
}
async function discoverBridge() {
  await withDeadline(restore,3000,Error('STORAGE_TIMEOUT'));
  if (bridge) return bridge;
  await withDeadline(bootId(),1500,Error('STORAGE_TIMEOUT')).catch(() => '');
  wsCapable.clear();
  let auth=null;
  let diagnostic;
  const handshakeTimeout = connectionState.handshakeTimeoutMs;
  for (const {ports,probeTimeoutMs} of connectionState.portBatches()) {
    const candidates=await Promise.all(ports.map(async port=>{
      const base='http://127.0.0.1:'+port;
      try{
        let r=await fetchJSON(base,'/health',null,undefined,probeTimeoutMs,WIRE_VERSION);
        if(r.auth_required){auth=auth||await withDeadline(authReady(),3000,Error('AUTH_TIMEOUT')).catch(()=>null);if(!auth)return null;r=await fetchJSON(base,'/health',null,undefined,handshakeTimeout,WIRE_VERSION,{publicKey:auth.publicKey});}
        if(r.challenge){auth=auth||await withDeadline(authReady(),3000,Error('AUTH_TIMEOUT')).catch(()=>null);if(!auth)return null;const proof=await withDeadline(auth.sign(r.challenge),2000,Error('AUTH_TIMEOUT'));r=await fetchJSON(base,'/health',null,undefined,handshakeTimeout,WIRE_VERSION,{publicKey:auth.publicKey,proof});}
        if(r.plugin!=='my-browser'||r.protocol!==3||r.extensionId!==chrome.runtime.id)return null;
        if(r.version!==WIRE_VERSION&&!['0.4.0','0.4.1','0.4.2','0.4.3','0.4.4','0.4.5','0.4.6','0.4.7','0.4.8','0.4.9','0.4.10','0.4.11','0.4.12'].includes(r.version)&&!/^0\.3\.\d+$/.test(r.version)){diagnostic='UPDATE_CINDY_CHROME';return null;}
        const version=r.version;
        if(version!==WIRE_VERSION){r=await fetchJSON(base,'/health',null,undefined,handshakeTimeout,version);if(r.auth_required){auth=auth||await withDeadline(authReady(),3000,Error('AUTH_TIMEOUT')).catch(()=>null);if(!auth)return null;r=await fetchJSON(base,'/health',null,undefined,handshakeTimeout,version,{publicKey:auth.publicKey});}if(r.challenge){auth=auth||await withDeadline(authReady(),3000,Error('AUTH_TIMEOUT')).catch(()=>null);if(!auth)return null;const proof=await withDeadline(auth.sign(r.challenge),2000,Error('AUTH_TIMEOUT'));if(!proof)return null;r=await fetchJSON(base,'/health',null,undefined,handshakeTimeout,version,{publicKey:auth.publicKey,proof});}if(r.plugin!=='my-browser'||r.protocol!==3||r.extensionId!==chrome.runtime.id||r.version!==version)return null;}
        if(r.native_binding_required){
          try {
            const registered=await Promise.race([chrome.runtime.sendNativeMessage('com.makecindy.browser',{port,clientId,publicKey:auth.publicKey}),sleep(10000).then(()=>{throw Error('NATIVE_BINDING_UNAVAILABLE');})]);
            if(!registered?.ok)throw Error('NATIVE_BINDING_UNAVAILABLE');
            const proof=await withDeadline(auth.sign(r.challenge),2000,Error('AUTH_TIMEOUT'));
            r=await fetchJSON(base,'/health',null,undefined,handshakeTimeout,version,{publicKey:auth.publicKey,proof});
          }catch{diagnostic='NATIVE_BINDING_UNAVAILABLE';return null;}
        }
        if(r.pairing_required){diagnostic='PAIRING_REQUIRED';return null;}
        if(typeof r.session!=='string'||!r.session)return null;
        const learning=r.capabilities?.includes('learning-v1')===true&&r.capabilities?.includes('learning-auth-v2')===true;
        if(r.capabilities?.includes('ws-v1')===true)wsCapable.add(base+'|'+r.session);
        const openTask=r.capabilities?.includes('open-task-v1')===true;
        const learningPush=r.capabilities?.includes('learning-push-v1')===true;
        const learningImage=r.capabilities?.includes('learning-image-v1')===true;
        const learningImages=r.capabilities?.includes('learning-images-v1')===true;
        const learningAnswer=r.capabilities?.includes('learning-answer-v1')===true;
        return {base,port,version,session:r.session,learning,openTask,learningPush,learningImage,learningImages,learningAnswer,auth,plugin:typeof r.installedVersion==='string'?r.installedVersion:''};
      }catch{return null;}
    }));
    const found=candidates.filter(Boolean).reduce((best,c)=>!best||newerPlugin(c.plugin,best.plugin)?c:best,null);

    if(found){wireVersion=found.version;const ws=wsCapable.has(found.base+'|'+found.session);wsCapable.clear();bridge={base:found.base,port:found.port,session:found.session,learning:found.learning,ws,openTask:found.openTask,learningPush:found.learningPush,learningImage:found.learningImage,learningImages:found.learningImages,learningAnswer:found.learningAnswer};await connectionState.markConnected({port:found.port});
      void extensionUpdate.check();
      return bridge;}
  }
  wsCapable.clear();
  await connectionState.markDiscoveryFailed({error:diagnostic||'CINDY_DISCONNECTED'});
  return null;
}
async function release(tabId) {
  for (const [url,rec] of owned) if (rec.id === tabId) owned.delete(url);
  await remember();
}
async function getTab(id) {
  try {return await chrome.tabs.get(id);} catch {
    // API failure is not proof of closure. Never discard a live tab's alias on an access error.
    if ((await chrome.tabs.query({})).some(tab => tab.id === id)) throw new Error('TAB_ACCESS_FAILED');
    return null;
  }
}
async function canCloseIdleTab(tab) {
  if (tab.pinned||panelWork.protectedTab(tab)) return false;
  if (!tab.active) return true;
  // In Cindy's minimized background window, the newest/last tab is always active even when
  // nobody is viewing it. Keep active tabs protected in any visible or user-owned window.
  if (!(await isCindyOnlyWindow(tab.windowId))) return false;
  const win = await chrome.windows.get(tab.windowId).catch(() => null);
  return win?.state === 'minimized';
}
async function releaseTemporaryRead(record){
  if(!record?.temporaryRead||record.claimed||!record.created)return;
  const tab=await getTab(record.id);
  if(!tab||panelWork.defer(tab)||panelWork.protectedTab(tab))return;
  if(await removeTabSafely(tab,current=>panelWork.canRelease(current,record)))await release(record.id);
}
async function finishPanelReads(call){
  for(const record of panelWork.remaining(call))await quietly(()=>releaseTemporaryRead(record));
}
async function closeOwned(url) {
  if (pageJobActive) return false;
  const rec = owned.get(url); if (!rec) return true;
  const tab = await getTab(rec.id);
  // Cleanup may have waited on Chrome while a job renewed/replaced this record
  // or the user claimed the tab. Check before closing OR forgetting the record.
  if (pageJobActive || owned.get(url) !== rec || Date.now()-rec.used <= 600000) return false;
  if (tab) {
    // Keep protected tabs counted. Deleting only the ledger entry made the old three-tab limit illusory.
    if (!rec.created || rec.claimed || tab.url !== rec.actualUrl || !(await canCloseIdleTab(tab))) return false;
    try {
      const removed = await removeTabSafely(tab, async current =>
        !pageJobActive && owned.get(url) === rec && Date.now()-rec.used > 600000 &&
        rec.created && !rec.claimed && current.url === rec.actualUrl && await canCloseIdleTab(current) && await panelWork.canRelease(current));
      if (!removed) return false;
    } catch {return false;}
  }
  owned.delete(url); await remember(); return true;
}
async function cleanup() {
  await restore;
  for (const [url,rec] of [...owned]) if (Date.now()-rec.used > 600000) {
    if (!rec.created) {owned.delete(url); await remember();}
    else await closeOwned(url);
  }
}
chrome.tabs.onRemoved.addListener((id,info) => {
  panelWork.removed(id,info);
  restore.then(() => release(id));
  loadKeepAliveTab().then(keepId => { if (id === keepId) return setKeepAliveTab(null); }).catch(() => {});
  loadAgentTabs().then(set => { if (set.delete(id)) return saveAgentTabs(); }).catch(() => {});
});
chrome.tabs.onDetached?.addListener((id,info)=>{
  panelWork.detached(id,info?.oldWindowId);
  restore.then(()=>{if(panelWork.claim(id))return userTookOver(id);}).catch(()=>{});
});
chrome.tabs.onActivated.addListener(({tabId,windowId}) => {
  const {skipClaim,preview,left}=panelWork.activate(tabId,windowId);
  if(left?.claimed)quietly(()=>userTookOver(left.id));
  else if(left?.closeWhenHidden)quietly(()=>releaseTemporaryRead(left));
  if(preview||left)quietly(remember);
  if(skipClaim)return;
  restore.then(async () => {
    if(panelWork.claim(tabId)){await userTookOver(tabId);return;}
    const records=[...owned.values()].filter(rec=>rec.id===tabId&&!rec.claimed);
    if(!records.length||windowId!=null&&(windowId===agentWindowLeft||windowId===await agentWindow()))return;
    for(const rec of records)rec.claimed=true;
    await remember();
  }).catch(()=>{});
});
async function waitForLoad(id) {
  const end = Date.now()+25000;
  while (Date.now()<end) {
    const tab = await chrome.tabs.get(id);
    // Images, ads and media can keep the tab loading after its main document is
    // usable. Only accept DOM readiness bound to the current browser document.
    if (tab.status === 'complete' || await network.isReady?.(id)) { await sleep(250); return chrome.tabs.get(id); }
    await sleep(150);
  }
  const latest=await chrome.tabs.get(id);
  if(latest.status==='complete' || await network.isReady?.(id))return latest;
  throw Object.assign(new Error('PAGE_LOAD_TIMEOUT'),{tabId:id,tabStatus:latest.status});
}
async function ensureTab(url,policy,action,onNavigate = () => {}) {
  await restore;
  url = canonical(url);
  let rec = owned.get(url), tab;
  if (rec) {
    tab = await getTab(rec.id);
    if (!tab) {owned.delete(url); await remember(); rec = null;}
    else if ((!rec.loading || rec.claimed) && tab.url !== rec.actualUrl) throw new Error('PAGE_CHANGED');
  }
  if (!rec) {
    const tabs = await chrome.tabs.query({});
    tab = tabs.filter(t => t.url === url || t.pendingUrl === url).sort((a,b) => Number(b.active)-Number(a.active))[0];
    const existing = !!tab;
    if (!existing) {
      if (P.INTERACT.includes(action)) throw new Error('PAGE_NOT_OPEN');
      onNavigate(); // Even a rejected browser response cannot prove the request never started.
      tab = await openInAgentWindow(url);
      // Same registration as open: the tab joins the agent set, so a user who takes it over claims it
      // and it is not reclaimed as idle while they work in it.
      await markAgentOpened(tab.id);
    }
    rec = {id:tab.id,actualUrl:tab.url || url,created:!existing,claimed:existing,loading:!existing || tab.status !== 'complete',used:Date.now()};
    owned.set(url,rec); await remember();
  }
  rec.used = Date.now(); await remember();
  // A timeout retains this same tab and pending request alias; the next read cannot create another.
  const loaded = rec.loading || tab.status !== 'complete' ? await waitForLoad(tab.id) : tab;
  rec.actualUrl = loaded.url; rec.loading = false; await remember();
  const gate = P.check(policy,action,loaded.url);
  if (!gate.ok) throw new Error('REDIRECT_BLOCKED');
  return loaded;
}

// Runs in the extension's ISOLATED world. All data is passed explicitly; refs are a Map
// of real Elements, not attributes a hostile page could overwrite or forge.
async function pageOperation(job) {
  const fail = (error,message,execution = 'not_executed') => ({ok:false,error,message,execution});
  // The exact target URL comes from the worker rather than an executeScript argument: a very long URL
  // passed that way never settles, while comparing a capped prefix would accept a same-document
  // navigation to a neighbouring route. Full identity is required here.
  const expectedUrl = await new Promise(resolve => {
    try { chrome.runtime.sendMessage({type:'my-browser-target',id:job.id}, value => resolve(typeof value === 'string' ? value : null)); }
    catch { resolve(null); }
  });
  if (typeof expectedUrl !== 'string' || location.href !== expectedUrl) return fail('PAGE_CHANGED','The page navigated. Read it again before acting.');
  const a = job.payload;
  const action = job.action;
  const TITLE_MAX = 300, LINK_URL_HARD_MAX = 8192, PAGE_LINKS_BUDGET = 200000;
  // Cindy's pointer (drawn by the page script in this extension world, never seen by the page) glides
  // to where a step lands before the step happens, as a person's mouse would. A page nobody sees gets no
  // glide. Resolves false when the user pressed Stop on the page meanwhile.
  const glide = async (where,kind) => {
    const cursor = globalThis.CindyAgentCursor;
    if (!cursor || !where || document.hidden) return true;
    let p = where;
    if (where instanceof Element) {
      let r = where.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) { where.scrollIntoView?.({block:'center',inline:'nearest',behavior:'instant'}); r = where.getBoundingClientRect(); }
      p = {x:r.left+Math.min(r.width/2,Math.max(10,r.width*.2)),y:r.top+r.height/2};
    }
    try { return (await cursor.go(p.x,p.y,kind)) !== false; } catch { return true; }
  };
  const visible = el => {
    const style = getComputedStyle(el); const r = el.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && !!(r.width || r.height);
  };
  // Password, payment and one-time-code fields are usable like any field, as in Cindy's own browser
  // (2026-10-30: no capability limits of our own; safety is the task's permission mode and review).
  // Only hidden inputs stay out of refs, extract and text: they are not part of the page a user sees.
  const sensitive = el => el.matches('input[type=hidden]');
  // What a control currently holds, so the agent can check its own steps: whether a text field is
  // empty, whether a box is ticked, which option is chosen. A field's or editor's own text is not
  // listed here or used as its name (the page text read still shows what is on screen).
  const controlState = el => {
    const aria = el.getAttribute('aria-checked');
    if (el instanceof HTMLInputElement && ['checkbox','radio'].includes(el.type)) return el.checked ? ' (checked)' : ' (not checked)';
    if (aria === 'true' || aria === 'false') return aria === 'true' ? ' (checked)' : ' (not checked)';
    if (el instanceof HTMLSelectElement) {
      const chosen = [...el.selectedOptions].map(o => (o.label || o.textContent || '').replace(/\s+/g,' ').trim().slice(0,60)).filter(Boolean);
      return chosen.length ? ' (selected: '+chosen.join(', ')+')' : ' (nothing selected)';
    }
    const typed = el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['button','submit','reset','image','file','checkbox','radio','range','color','hidden'].includes(el.type));
    if (typed) return (el.type === 'password' ? ' [password]' : '')+(el.value ? ' (filled)' : ' (empty)');
    if (el.isContentEditable) return el.textContent.trim() ? ' (filled)' : ' (empty)';
    return '';
  };
  // A form control is named by the text it is labelled by, as a screen reader names it: its
  // aria-labelledby text or its <label>, without the text inside other controls in that label (a
  // list's options, a text area's contents). Inputs are listed by what they are (radio, checkbox,
  // textbox, button), so "Medium" and "Bacon" are told apart from each other and from a text field.
  const labelText = el => {
    const parts = [];
    const add = node => {
      const walker = document.createTreeWalker(node,NodeFilter.SHOW_TEXT,{acceptNode:t => { const host = t.parentElement; return !host || host.closest('select,textarea,option,script,style,[hidden]') || notRendered(host) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT; }});
      for (let t = walker.nextNode(); t; t = walker.nextNode()) parts.push(t.nodeValue);
    };
    const root = el.getRootNode();
    for (const id of (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean)) { const node = root.getElementById?.(id) || document.getElementById(id); if (node) add(node); }
    if (!parts.length && (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) && el.labels) for (const label of el.labels) add(label);
    return parts.join(' ').replace(/\s+/g,' ').trim().replace(/\s*[:：]$/,'').slice(0,120);
  };
  const pressable = el => el instanceof HTMLInputElement && ['button','submit','reset','image'].includes(el.type);
  const roleOf = el => (el.getAttribute('role') || '').trim().split(/\s+/)[0] || (el instanceof HTMLInputElement
    ? (['checkbox','radio'].includes(el.type) ? el.type : pressable(el) ? 'button' : el.type === 'range' ? 'slider' : ['text','search','email','url','tel','number','password'].includes(el.type) ? 'textbox' : 'input')
    : el.tagName.toLowerCase());
  // Rendered-text extraction that never touches the live DOM: removing and re-inserting nodes fires
  // custom element lifecycle callbacks and MutationObserver, which would make a plain read mutate the
  // page. Rendering is approximated by skipping non-rendered and sensitive subtrees.
  const NON_RENDERED = new Set(['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','HEAD','TITLE','META','LINK']);
  const BLOCK_TAGS = new Set(['ADDRESS','ARTICLE','ASIDE','BLOCKQUOTE','DD','DIV','DL','DT','FIELDSET','FIGCAPTION','FIGURE','FOOTER','FORM','H1','H2','H3','H4','H5','H6','HEADER','HR','LI','MAIN','NAV','OL','P','PRE','SECTION','TABLE','TBODY','TFOOT','THEAD','TR','UL']);
  // One conservative notion of "not rendered", instead of chasing properties one at a time: a subtree
  // is not rendered when the element or an ancestor has display:none, or content-visibility hides or
  // skips its contents. display:contents is deliberately not treated as hidden, because such a
  // wrapper has no box of its own while its children still render.
  const ownSuppressed = node => {
    const style = getComputedStyle(node);
    if (style.display === 'none') return true;
    if (style.contentVisibility === 'hidden') return true;
    // content-visibility:auto skips layout for off-screen content. innerText is the browser's own
    // rendering-aware oracle: content that has text but renders none of it is skipped. Reading it
    // only for auto/hidden elements keeps the cost bounded, and no newer API is involved.
    if (style.contentVisibility === 'auto' && !node.innerText && node.textContent) return true;
    return false;
  };
  const notRendered = el => {
    for (let node = el; node && node.nodeType === Node.ELEMENT_NODE; node = node.parentElement) if (ownSuppressed(node)) return true;
    return false;
  };
  function readableText(root,limit) {
    if (!root.querySelector) return root.innerText || '';
    // Sensitivity is inherited through the ancestor chain, so the guard must not also require the root
    // itself to look like a field: a plain span inside a sensitive editing host is sensitive too.
    if (sensitive(root)) return '';
    // The walker never runs its filter on the root itself, and innerText on a non-rendered node
    // degrades to textContent, so a hidden root is rejected here instead of leaking hidden data.
    if (root.nodeType === Node.ELEMENT_NODE && notRendered(root)) return '';
    // Without a hidden input descendant, innerText is exact and avoids a full TreeWalker scan.
    if (!root.querySelector('input[type=hidden]')) return root.innerText || '';
    const parts = []; let length = 0, lastBlock = null, lastBreak = false, pendingSpace = false;
    const walker = document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,{acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        // Only the element's own state is needed here: a suppressed ancestor was already rejected, so
        // its descendants are never visited.
        if (NON_RENDERED.has(node.tagName) || node.hidden || sensitive(node) || ownSuppressed(node)) return NodeFilter.FILTER_REJECT;
        // visibility is judged per text node instead of rejecting the subtree, because a hidden
        // ancestor may contain a descendant that explicitly restores visibility:visible.
        return NodeFilter.FILTER_ACCEPT;
      }
      return NodeFilter.FILTER_ACCEPT;
    }});
    for (let node = walker.nextNode(); node && length < limit; node = walker.nextNode()) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.tagName === 'BR') { parts.push('\n'); lastBreak = true; lastBlock = null; pendingSpace = false; }
        continue;
      }
      const parent = node.parentElement || root;
      const style = getComputedStyle(parent);
      if (style.visibility === 'hidden') continue;
      const pre = (style.whiteSpace || '').startsWith('pre');
      const raw = node.nodeValue;
      // A whitespace-only run is a real separator between inline content; at a block boundary it is
      // dropped by the cleanup below instead of inventing a space or gluing words together.
      if (!pre && !raw.trim()) { if (!lastBreak && parts.length) pendingSpace = true; continue; }
      const value = pre ? raw : raw.replace(/\s+/g,' ');
      let block = parent;
      while (block && block !== root && !BLOCK_TAGS.has(block.tagName)) block = block.parentElement;
      if (parts.length && !lastBreak && block !== lastBlock) parts.push('\n');
      else if (pendingSpace) parts.push(' ');
      pendingSpace = false; lastBreak = false; lastBlock = block;
      parts.push(value); length += value.length;
    }
    return parts.join('').replace(/[ \t]+/g,' ').replace(/ ?\n ?/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
  }
  let started = false;
  // A guarded job (the side panel's agent on the user's own tab) takes low-risk steps only. A step with
  // consequences, such as sending, buying, deleting, signing in or typing a secret, is not taken: the
  // result says what it was, and the user does that step.
  const guarded = job.payload?.guard === true;
  // With full access the user lets the agent act without asking, as a task with full access in Cindy,
  // except what page-risk leaves to the user (passwords, codes, uploads, leaving the site). The job stays
  // guarded: no uploads, nothing in a frame from another site, and the lease keeps it on the chat's sites.
  const asks = guarded && job.payload?.auto !== true;
  // With full access, a tab the agent opened itself may follow a link to another site; the user's own
  // tab stays on its site.
  const hard = (R,risk) => !!R.alwaysAsks?.(risk) && !(!asks && job.payload?.own === true && risk.kind === 'leave');
  // With auto-review (the default), a step with consequences is first refused with a one-time challenge
  // (see page-risk); the agent repeats it with that challenge, Cindy has the repeated call reviewed
  // against the user's request (asking the user when the review wants to), and the page runs it only for
  // the same element, arguments and document, once.
  const confirmed = typeof a.confirm === 'string' ? a.confirm : null;
  // page-risk.js is injected before a guarded job; without it, nothing is taken.
  // The risk is judged before the pointer's glide and again after it, where an allowance (the user's OK
  // from the side panel, or a reviewed challenge) is only looked at, and once more right before the step
  // takes effect, after the pointer came over the element or the field took focus, against what the
  // element is then: only there is an allowance spent (see commit). Nothing skips that last judgement.
  let allowedByUser = false, approval = null, review = null, spent = null;
  const riskOf = (node,kind,spend = false) => {
    if (!guarded) return null;
    const R = globalThis.CindyPageRisk;
    if (!R) return {kind:'unchecked',label:'the safety check is missing'};
    const risk = R.classify(node,kind,a);
    if (!risk) return null;
    if (!asks && !hard(R,risk)) return null;
    if (R.allowOnce?.(risk,node,kind,a,spend)) { if (spend) { allowedByUser = true; spent = risk; } return null; }
    if (asks && R.reviewable?.(risk)) {
      if (confirmed !== null && R.redeem?.(risk,node,kind,a,spend)) { if (spend) { allowedByUser = true; spent = risk; } return null; }
      review = R.challenge?.(risk,node,kind,a) || null;
      return risk;
    }
    approval = R.remember?.(risk,node,kind,a) || null;
    return risk;
  };
  const refused = risk => ({ok:false,error:'CONFIRMATION_REQUIRED',execution:'not_executed',kind:risk.kind,label:risk.label,site:location.hostname,...(approval ? {approval} : {}),...(review ? {review:true,confirm:review} : {}),message:'This step has consequences ('+risk.kind+': '+risk.label+') and was not taken. '+(review
    ? 'If it is what the user asked for, take the same step once more with request.confirm set to '+JSON.stringify(review)+': Cindy reviews it against the user\'s request and asks the user when needed. Otherwise do not take it or work around it.'
    : approval ? 'The side panel now asks the user whether to allow it. Do not retry it or work around it: say in one sentence what it would do. If the user allows it, you will get a message saying so, and may then take this same step once.' : 'Ask the user to do it themselves; do not retry it or work around it.')});
  // The glide takes a moment, so everything checked before it is checked again after it: the user may
  // have pressed Stop, the page may have moved on, or the element may have changed into something else
  // (2026-12-09: a reviewed "Delete" that became "Pay" during the glide).
  const present = node => {
    if (location.href !== expectedUrl) return fail('PAGE_CHANGED','The page navigated. Read it again before acting.');
    if (!node) return null;
    if (!node.isConnected || !visible(node)) return fail('ELEMENT_NOT_FOUND','The element went away. Read the page again and choose a visible element.');
    if (node.disabled) return fail('ELEMENT_DISABLED','This element is disabled.');
    return null;
  };
  const settle = async (where,kind,node,step) => {
    if (!(await glide(where,kind))) return fail('STOPPED','The user stopped Cindy on this page. This step was not taken.');
    const gone = present(node);
    if (gone || !node) return gone;
    const late = riskOf(node,step);
    return late ? refused(late) : null;
  };
  // A step is prepared before it takes effect: the pointer comes over the element, or the field takes
  // focus. The page hears of that and may change the element in answer (2026-12-09: a reviewed "Delete"
  // that became "Pay" on pointerover, a plain field that became a password field on focus), so what the
  // element is now is judged once more, hard limits included, and an allowance is spent, right before
  // the press, the written text or the key. Nothing has taken effect when this refuses.
  const commit = (node,kind) => {
    const gone = present(node);
    if (gone) return gone;
    const late = riskOf(node,kind,true);
    return late ? refused(late) : null;
  };
  // Once the step has begun (the button is down, the text is in), the page may still change the element
  // before the click or the submission that completes it. It completes only while the element is what
  // was allowed, or something that needs no allowance; otherwise it stops there, with a fresh refusal.
  // Before a submission only the hard limits are looked at: the text just written is what it should be.
  const still = (node,kind,hardOnly = false) => {
    if (!guarded) return null;
    const R = globalThis.CindyPageRisk;
    if (!R) return {kind:'unchecked',label:'the safety check is missing'};
    const risk = R.classify(node,kind,a);
    if (!risk || (!asks && !hard(R,risk)) || (hardOnly && !hard(R,risk))) return null;
    return spent && spent.kind === risk.kind && spent.label === risk.label ? null : risk;
  };
  // The press itself went to the page (pointerdown, mousedown, mouseup), and a page may act on those, so
  // the step's outcome is unknown, not "not executed": only the click was held back.
  const halted = risk => ({ok:false,error:'CONFIRMATION_REQUIRED',execution:'unknown',kind:risk.kind,label:risk.label,site:location.hostname,halted:true,...(allowedByUser ? {allowedByUser:true} : {}),message:'This step was begun but not completed: the press and release went to the page, then, before the click, the element changed into something with consequences ('+risk.kind+': '+risk.label+'), so the click was not sent. The page may already have reacted to the press: read it again to check. Ask the user to do this step themselves; do not retry it or work around it.'});
  // Chrome tells a page about focus only while the page itself has focus. While the user types in the side
  // panel or works in another app, focus() moves silently, so widgets that follow focus never hear of it: a
  // date range stays on its start date, a field never commits what was typed into it (2026-12-09: TapTap's
  // range picker set the start date twice and queried the wrong days). While the page is not focused, the
  // blur and focus events Chrome would have sent are sent here, for the agent's own steps and for the focus
  // moves the page makes in answer to them shortly after. Once the page really gains or loses focus, Chrome
  // speaks for itself again and what was said here is forgotten. A page that lost focus was told its field
  // lost it too, even though that field stays the active element: a step that clicks, types or presses a
  // key there (explicit) tells the page again, while a field the page merely left active is not announced.
  const FOCUS_WATCH_MS = 1500;
  const deepActive = () => {
    let node = document.activeElement;
    while (node?.shadowRoot?.activeElement) node = node.shadowRoot.activeElement;
    return node && node !== document.body && node !== document.documentElement ? node : null;
  };
  const tellFocus = (explicit = false) => {
    if (document.hasFocus()) { globalThis.__cindyFocus = null; return; }
    if (!globalThis.__cindyFocusReset) {
      globalThis.__cindyFocusReset = true;
      for (const type of ['focus','blur']) addEventListener(type,e => { if (e.isTrusted && e.target === window) globalThis.__cindyFocus = null; },true);
    }
    const now = deepActive(), known = globalThis.__cindyFocus || {told:null,silent:now};
    globalThis.__cindyFocus = known;
    if (explicit ? now === (known.told?.isConnected ? known.told : null) : now === known.silent) return;
    const before = known.told?.isConnected ? known.told : null;
    globalThis.__cindyFocus = {told:now,silent:now};
    if (before) {
      before.dispatchEvent(new FocusEvent('blur',{relatedTarget:now}));
      before.dispatchEvent(new FocusEvent('focusout',{bubbles:true,composed:true,relatedTarget:now}));
    }
    if (now) {
      now.dispatchEvent(new FocusEvent('focus',{relatedTarget:before}));
      now.dispatchEvent(new FocusEvent('focusin',{bubbles:true,composed:true,relatedTarget:before}));
    }
  };
  const watchFocus = () => {
    if (document.hasFocus()) return;
    globalThis.__cindyFocusUntil = Date.now()+FOCUS_WATCH_MS;
    if (globalThis.__cindyFocusTimer) return;
    globalThis.__cindyFocusTimer = setInterval(() => {
      try { tellFocus(); } catch {}
      if (Date.now() > globalThis.__cindyFocusUntil) { clearInterval(globalThis.__cindyFocusTimer); globalThis.__cindyFocusTimer = null; }
    },30);
  };
  // A press on the page focuses the nearest control around the point, or clears focus when there is none,
  // as Chrome does for a person's mouse button; a page that cancels the press keeps focus where it was.
  const FOCUSABLE = 'a[href],button,input,select,textarea,summary,iframe,[tabindex],[contenteditable=""],[contenteditable=true]';
  const pressFocus = node => {
    let control = null;
    for (let n = node; n && !control; n = n.parentElement || n.getRootNode?.().host) if (n.matches?.(FOCUSABLE)) control = n;
    if (control && !control.disabled) control.focus?.({preventScroll:true});
    else deepActive()?.blur?.();
    tellFocus(true);
  };
  // Tab moves focus to the next control in the page's tab order (Shift+Tab to the one before), as the key
  // does for a person, through open shadow roots too (a component's own fields follow its host). A page
  // that handles Tab itself cancels the key and keeps its own order, and when the focused control is not
  // one this order can place, focus is left where it is rather than sent somewhere unrelated.
  const tabOrder = () => {
    const found = [];
    const walk = scope => {
      for (const el of scope.querySelectorAll('*')) {
        if (el.matches(FOCUSABLE)) found.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document);
    return found.filter(n => n.tabIndex >= 0 && !n.disabled && !(n instanceof HTMLInputElement && n.type === 'hidden') && visible(n) && !notRendered(n));
  };
  const tabTo = back => {
    const order = tabOrder();
    const ranked = [...order.filter(n => n.tabIndex > 0).sort((x,y) => x.tabIndex-y.tabIndex),...order.filter(n => n.tabIndex === 0)];
    if (!ranked.length) return;
    const active = deepActive(), at = ranked.indexOf(active);
    if (active && at < 0) return;
    const next = ranked[at < 0 ? (back ? ranked.length-1 : 0) : (at+(back ? -1 : 1)+ranked.length) % ranked.length];
    next.focus?.({preventScroll:true});
    tellFocus(true);
  };
  try {
    if (['snapshot','text','extract','content'].includes(action)) {
      const begin = performance.now();
      const waitSelector = a.waitFor || (action === 'extract' && a.multiple ? a.from : a.selector);
      // A derived `from` readiness check must look inside the selected region. A global match
      // elsewhere would report ready, then extract zero rows from an empty target.
      const waitScope = () => {
        if (action === 'extract' && a.multiple && a.from && !a.waitFor && a.selector) return document.querySelector(a.selector);
        return document;
      };
      const ready = () => {
        if (!waitSelector) return false;
        const scope = waitScope();
        if (!scope) return false;
        const nodes = scope === document ? document.querySelectorAll(waitSelector) : [...(scope.matches?.(waitSelector) ? [scope] : []), ...scope.querySelectorAll(waitSelector)];
        return [...nodes].some(visible);
      };
      if (waitSelector && !ready()) {
        const empty = () => a.emptySelector && [...document.querySelectorAll(a.emptySelector)].some(visible);
        if (!empty()) await new Promise(resolve => {
          let timer;
          const done = () => {observer.disconnect(); clearTimeout(timer); resolve();};
          const observer = new MutationObserver(() => {if (ready() || empty()) done();});
          observer.observe(document.documentElement,{childList:true,subtree:true,attributes:true});
          timer = setTimeout(done,a.waitMs ?? 10000);
          if (ready() || empty()) done();
        });
        if (location.href !== expectedUrl) return fail('PAGE_CHANGED','The page navigated while waiting. No content returned.');
        if (!ready()) {
          if (empty()) return {ok:true,url:location.href,records:[],count:0,empty:true,truncated:false};
          return fail('CONTENT_NOT_READY','Expected content did not appear before the deadline. Check sign-in, site access or the page; do not interpret this as no results.');
        }
      }
      const timing = {waitMs:Math.round(performance.now()-begin)};
      const root = a.selector ? document.querySelector(a.selector) : action === 'content' ? document.querySelector('main,[role=main],article') || document.body : document.body;
      if (!root) return fail('ELEMENT_NOT_FOUND','The CSS selector matched no page region.');
      if (action === 'text' || action === 'content') {
        const max = a.maxChars || 6000;
        const text = readableText(root,max + 1);
        // Untrusted pages control the title and every href. This stage never cuts a URL: the result
        // exit redacts the whole string first and applies the transfer cap afterwards, so a credential
        // can never straddle a cut. Over-long links are dropped whole, which also bounds the payload.
        let linksTruncated = false;
        let links;
        if (action === 'content') {
          links = [];
          let budget = PAGE_LINKS_BUDGET;
          // Consecutive checks, cheapest first: an untrusted page can hold a huge number of links, and
          // measuring visibility for all of them before applying the limit is a full layout scan.
          for (const el of root.querySelectorAll('a[href]')) {
            const url = String(el.href);
            // Eligibility comes first: a trailing mailto:/tel: link is not something the caller could
            // have received, so it must not be reported as a cut.
            if (!/^https?:/.test(url)) continue;
            if (!visible(el)) continue;
            if (sensitive(el)) continue;
            if (links.length >= (a.limit || 10)) { linksTruncated = true; break; }
            if (url.length > LINK_URL_HARD_MAX || url.length > budget) { linksTruncated = true; continue; }
            budget -= url.length;
            // Link text is a text projection: innerText would copy a named credential child.
            links.push({text:(readableText(el,100) || el.getAttribute('aria-label') || '').trim().slice(0,100),url});
          }
        }
        // Title truncation is reported too, so a caller can tell that page metadata was cut.
        const titleTruncated = document.title.length > TITLE_MAX;
        return {ok:true,url:location.href,title:document.title.slice(0,TITLE_MAX),text:text.slice(0,max),...(links ? {links} : {}),truncated:text.length>max || linksTruncated || titleTruncated,timing};
      }
      if (action === 'extract') {
        let remaining = a.maxChars || 6000;
        let truncated = false;
        const read = scope => {
          const rec = {};
          for (const [name,spec] of Object.entries(a.fields)) {
            const selector = typeof spec === 'string' ? spec : spec.selector;
            const attr = typeof spec === 'object' ? spec.attr : null;
            const el = selector === ':self' ? scope : scope.querySelector(selector);
            let value = null;
            const isUrlAttr = !!attr && ['href','src'].includes(attr);
            if (el && !sensitive(el) && visible(el)) {
              // Same rendered-text rule as content/text: innerText falling back to textContent would
              // return display:none or script content for a visible wrapper with hidden children.
              value = attr ? el.getAttribute(attr) : readableText(el,4000).trim();
              if (value && isUrlAttr) { try { value = new URL(value,document.baseURI).href; } catch { value = null; } }
            }
            if (value != null) {
              if (isUrlAttr) {
                // A URL is never cut: it either fits whole or is dropped whole, so redaction always sees
                // the complete string and the declared per-value limit (4000) still holds.
                if (value.length > 4000 || value.length > remaining) { value = null; truncated = true; }
              } else {
                // Clamp: a URL may have consumed the whole budget, and slice(0, negative) would return
                // text from the end of the string instead of nothing.
                const max = Math.max(0, Math.min(remaining, 4000));
                if (value.length > max) truncated = true;
                value = value.slice(0, max);
              }
              if (value != null) remaining -= value.length;
            }
            Object.defineProperty(rec,name,{value,enumerable:true});
          }
          return rec;
        };
        if (!a.multiple) return {ok:true,url:location.href,record:read(root),truncated,timing};
        const records = []; const rows = a.from ? [...(root.matches(a.from) ? [root] : []),...root.querySelectorAll(a.from)] : [root];
        let cursorFound = !a.after;
        for (const row of rows) {
          if (!visible(row)) continue;
          if (a.after && [...row.querySelectorAll('a[href]')].some(el => el.href === a.after)) {cursorFound=true; break;}
          if (records.length >= (a.limit || 10) || remaining<=0) {truncated=true; break;}
          records.push(read(row));
        }
        return {ok:true,url:location.href,count:records.length,records,truncated,timing,...(a.after ? {cursorFound} : {})};
      }
      if (a.gen != null) {
        if ((globalThis.__cindySnapGen || 0) > a.gen) return fail('SNAPSHOT_SUPERSEDED','A newer snapshot started on this page. Read it again.');
        globalThis.__cindySnapGen = a.gen;
      }
      const refs = new Map();
      globalThis.__myBrowserSnapshot = {url:location.href,refs};
      // The days of an open date picker are table cells, not controls, yet they are what a person clicks
      // there: they are listed too, by their date (2026-12-09: with no ref for a day, the agent clicked by
      // position from a scaled-down picture and missed). Days of a neighbouring month and days that cannot
      // be chosen are left out.
      const DAY = '[class*=picker] td[title],[class*=calendar] td[title],[class*=picker] [role=gridcell],[class*=calendar] [role=gridcell],.flatpickr-day';
      const isDay = el => el.matches(DAY);
      const choosable = el => {
        const cls = typeof el.className === 'string' ? el.className : '';
        return !/disabled|prevMonthDay|nextMonthDay/i.test(cls) && el.getAttribute('aria-disabled') !== 'true' && !(/picker-cell/.test(cls) && !/in-view/.test(cls));
      };
      const sel = 'a,button,input,textarea,select,summary,[role=button],[role=link],[role=textbox],[role=searchbox],[role=tab],[role=combobox],[role=checkbox],[role=radio],[role=switch],[role=menuitem],[role=option],[contenteditable],'+DAY;
      // Open shadow roots hold real controls on component-built sites (2026-11-01: Google Cloud console).
      const collect = (scope,found = []) => {
        if (scope.matches?.(sel)) found.push(scope);
        for (const el of scope.querySelectorAll('*')) {
          if (el.matches(sel)) found.push(el);
          if (el.shadowRoot) collect(el.shadowRoot,found);
        }
        if (scope.shadowRoot) collect(scope.shadowRoot,found);
        return found;
      };
      // A console's navigation can outnumber the whole budget, so what the page is about is listed first.
      const FOCUS = 'dialog,[role=dialog],main,[role=main]';
      const focused = el => {
        for (let node = el; node;) {
          if (node.matches?.(FOCUS)) return true;
          node = node.parentElement || node.getRootNode?.().host;
        }
        return false;
      };
      // What is open on top of the page (a date picker, a list of choices, a menu) is what the user is in
      // the middle of, so its controls come first.
      const POPUP = '[class*=picker-dropdown],[class*=picker-panel],[class*=calendar],[class*=select-dropdown],[role=listbox],[role=menu]';
      const all = collect(root).filter(el => !isDay(el) || choosable(el)), popped = [], primary = [], secondary = [];
      for (const el of all) (el.closest?.(POPUP) ? popped : focused(el) ? primary : secondary).push(el);
      const nodes = [...popped, ...primary, ...secondary];
      const elementMax = Math.min(a.limit || 80,500), lengthMax = Math.max(14000,Math.min(a.maxChars || 0,60000));
      const elements = []; let length = 0; let truncated = false;
      for (const el of nodes) {
        if (!visible(el) || sensitive(el)) continue;
        const ref = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2,'0')).join(''); refs.set(ref,el);
        const editable = el.isContentEditable || el instanceof HTMLTextAreaElement;
        const day = isDay(el) && !el.matches('button,[role=button],[role=option]');
        const name = String((day && (el.getAttribute('aria-label') || el.getAttribute('title'))) || el.getAttribute('aria-label') || (pressable(el) ? el.value || el.alt : '') || labelText(el) || el.getAttribute('placeholder') || (editable ? '' : readableText(el,120)) || el.getAttribute('title') || '').replace(/\s+/g,' ').slice(0,120);
        const line = '['+ref+'] '+(day ? 'day' : roleOf(el))+' '+name.replace(/"/g,"'")+controlState(el);
        if (length+line.length > lengthMax || elements.length >= elementMax) { truncated = true; refs.delete(ref); break; }
        elements.push(line); length += line.length;
      }
      // The snapshot text has its own cap; a cut there must be reported like any other.
      const max = a.maxChars || 6000;
      // Text inside open shadow roots is invisible to the light-DOM read above, so each root is read too.
      // Everything the user can see inside an open shadow root: its elements and its own text nodes, the
      // selected root included when it is itself a host, nested roots too.
      const shadowTexts = [];
      const shadowText = (shadow,host) => {
        const parts = [];
        for (const node of shadow.childNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) { const text = readableText(node,max + 1); if (text) parts.push(text); }
          else if (node.nodeType === Node.TEXT_NODE && getComputedStyle(host).visibility !== 'hidden') { const text = node.nodeValue.replace(/\s+/g,' ').trim(); if (text) parts.push(text); }
        }
        return parts.join('\n');
      };
      const readHost = host => {
        if (!host.shadowRoot || sensitive(host) || notRendered(host)) return;
        const text = shadowText(host.shadowRoot,host);
        if (text) shadowTexts.push(text);
        visitShadow(host.shadowRoot);
      };
      const visitShadow = scope => { for (const host of scope.querySelectorAll('*')) readHost(host); };
      if (root.nodeType === Node.ELEMENT_NODE) readHost(root);
      visitShadow(root);
      const fullText = [readableText(root,max + 1),...shadowTexts].filter(Boolean).join('\n');
      return {ok:true,url:location.href,title:document.title.slice(0,TITLE_MAX),elements:elements.join('\n'),text:fullText.slice(0,max),truncated:truncated || fullText.length > max || document.title.length > TITLE_MAX,untrusted_content:true};
    }
    tellFocus();
    const snapshot = globalThis.__myBrowserSnapshot;
    let el = a.ref ? (snapshot?.url === location.href ? snapshot.refs.get(a.ref) : null) : a.selector ? document.querySelector(a.selector) : null;
    let readback = {};
    if (a.ref && (!el || !el.isConnected)) return fail('STALE_REF','This ref is stale. Take a new snapshot; do not reuse old refs.');
    if (action === 'upload') {
      if (guarded) return refused({kind:'upload',label:'file upload'});
      // File inputs are often hidden behind a styled button: accept the input, a control containing it,
      // or the page's only file input.
      const only = document.querySelectorAll('input[type=file]');
      const input = el && el.matches('input[type=file]') ? el : el?.querySelector('input[type=file]') || el?.closest('form')?.querySelector('input[type=file]') || (only.length === 1 ? only[0] : null);
      if (!input) return fail('INVALID_ELEMENT','Choose the file input or a control that contains it.');
      if (!input.multiple && a.files.length > 1) return fail('SINGLE_FILE_INPUT','This file input accepts one file.');
      const transfer = new DataTransfer();
      for (const f of a.files) {
        const binary = atob(f.data), bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        transfer.items.add(new File([bytes],f.name,{type:f.mimeType || ''}));
      }
      started = true; input.files = transfer.files;
      input.dispatchEvent(new Event('input',{bubbles:true})); input.dispatchEvent(new Event('change',{bubbles:true}));
      return {ok:true,execution:'executed',url:location.href,kind:'upload',files:[...input.files].map(f => ({name:f.name,size:f.size}))};
    }
    if (action === 'clickCoords' || action === 'drag') {
      if (action === 'drag') { const risk = riskOf(null,'drag'); if (risk) return refused(risk); }
      const button = a.button === 'right' ? 2 : a.button === 'middle' ? 1 : 0;
      const mods = new Set(a.modifiers || []), mac = /Mac/.test(navigator.platform);
      const keys = {altKey:mods.has('Alt'),shiftKey:mods.has('Shift'),ctrlKey:mods.has('Control') || (!mac && mods.has('ControlOrMeta')),metaKey:mods.has('Meta') || (mac && mods.has('ControlOrMeta'))};
      const fire = (type,p,target,extra = {}) => {
        const Ctor = type.startsWith('pointer') ? PointerEvent : type.startsWith('drag') || type === 'drop' ? DragEvent : MouseEvent;
        target.dispatchEvent(new Ctor(type,{bubbles:true,cancelable:true,composed:true,clientX:p.x,clientY:p.y,button,buttons:type.endsWith('up') ? 0 : 1,view:window,...keys,...extra}));
      };
      // What a pointer at (x, y) reaches, shadow roots included: elementFromPoint stops at the host,
      // and Cindy's own viewport mark sits above the page so skip it when hit-testing coordinates.
      const hit = p => {
        const stack = typeof document.elementsFromPoint === 'function' ? document.elementsFromPoint(p.x,p.y) : [document.elementFromPoint(p.x,p.y)];
        let target = stack.find(node => node && !node.hasAttribute?.('data-cindy-agent-mark') && !node.hasAttribute?.('data-cindy-agent-tab')) || null;
        while (target?.shadowRoot) {
          const inner = target.shadowRoot.elementFromPoint(p.x,p.y);
          if (!inner || inner === target) break;
          target = inner;
        }
        return target;
      };
      const point = (ref,selector,x,y) => {
        const node = ref ? (snapshot?.url === location.href ? snapshot.refs.get(ref) : null) : selector ? document.querySelector(selector) : null;
        if ((ref || selector) && (!node || !node.isConnected)) return null;
        if (!node) return {x,y};
        node.scrollIntoView?.({block:'center',inline:'center'});
        const r = node.getBoundingClientRect(); return {x:r.left+r.width/2,y:r.top+r.height/2};
      };
      if (action === 'clickCoords') {
        // A ref or selector clicks the element's centre (double, right and modified clicks on elements).
        const p = el ? point(a.ref,a.selector) : {x:a.x,y:a.y}, target = hit(p);
        if (!target) return fail('ELEMENT_NOT_FOUND','Nothing is at those coordinates in the visible viewport.');
        if (asks && (a.doubleClick || button !== 0 || mods.size)) return refused({kind:'action',label:'a double, right, middle or modified click'});
        const risk = riskOf(target,'clickCoords');
        if (risk) return refused(risk);
        const moved = await settle(p,'click',null,'clickCoords');
        if (moved) return moved;
        if (hit(p) !== target) return fail('ELEMENT_NOT_FOUND','The page changed under that point. Read it again before acting.');
        const late = commit(target,'clickCoords');
        if (late) return late;
        started = true;
        fire('pointerdown',p,target);
        if (target.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true,composed:true,clientX:p.x,clientY:p.y,button,buttons:1,view:window,...keys}))) pressFocus(target);
        for (const type of ['pointerup','mouseup']) fire(type,p,target);
        const changed = still(target,'clickCoords');
        if (changed) return halted(changed);
        if (button === 2) fire('contextmenu',p,target);
        else { fire('click',p,target); if (a.doubleClick) { fire('click',p,target); fire('dblclick',p,target); } }
        tellFocus(); watchFocus();
        return {ok:true,execution:'executed',url:location.href,kind:'clickCoords',target:(target.tagName || '').toLowerCase(),note:'Synthetic pointer events; sites that require trusted input may ignore them.',...(allowedByUser ? {allowedByUser:true} : {})};
      }
      const from = point(a.startRef,a.startSelector,a.startX,a.startY), to = point(a.endRef,a.endSelector,a.endX,a.endY);
      if (!from || !to) return fail('STALE_REF','A drag endpoint is stale. Take a new snapshot.');
      const source = hit(from), dest = hit(to);
      if (!source || !dest) return fail('ELEMENT_NOT_FOUND','A drag endpoint is outside the visible viewport.');
      const pressed = await settle(from,'press',null,'drag') || await settle(to,'drop',null,'drag');
      if (pressed) return pressed;
      started = true;
      const data = new DataTransfer();
      fire('pointerdown',from,source); fire('mousedown',from,source); fire('dragstart',from,source,{dataTransfer:data});
      for (let i = 1; i <= 8; i++) {
        const p = {x:from.x+(to.x-from.x)*i/8,y:from.y+(to.y-from.y)*i/8}, over = hit(p) || dest;
        fire('pointermove',p,over); fire('mousemove',p,over); fire('dragover',p,over,{dataTransfer:data});
      }
      fire('drop',to,dest,{dataTransfer:data}); fire('dragend',to,source,{dataTransfer:data}); fire('pointerup',to,dest); fire('mouseup',to,dest);
      return {ok:true,execution:'executed',url:location.href,kind:'drag',note:'Synthetic pointer and drag events; sites that require trusted input may ignore them.'};
    }
    if (action === 'scroll') {
      const moved = await settle(el || {x:innerWidth/2,y:innerHeight/2},'scroll',null,'scroll');
      if (moved) return moved;
      started = true; (el || window).scrollBy(0,600);
    } else {
      if (action === 'press' && !el) el = deepActive() || document.activeElement;
      if (!el || !el.isConnected || !visible(el)) return fail('ELEMENT_NOT_FOUND','Read the page again and choose a visible element.');
      if (el.disabled) return fail('ELEMENT_DISABLED','This element is disabled.');
      const risk = riskOf(el,action);
      if (risk) return refused(risk);
      const moved = await settle(el,action,el,action);
      if (moved) return moved;
      // A user's click is a sequence, not one event: menus and other widgets often open on pointerdown or
      // mousedown and ignore a lone click() (2026-11-03: ChatGPT's profile menu stayed shut). The order
      // follows Chrome's, so widgets that handle both pointer and click events see what a user sends.
      const pointer = (type,init = {}) => {
        const r = el.getBoundingClientRect(), bubbles = !type.endsWith('enter');
        const Ctor = type.startsWith('pointer') ? PointerEvent : MouseEvent;
        return el.dispatchEvent(new Ctor(type,{bubbles,cancelable:bubbles,composed:true,view:window,clientX:r.left+r.width/2,clientY:r.top+r.height/2,button:0,buttons:0,pointerId:1,pointerType:'mouse',isPrimary:true,...init}));
      };
      const approach = () => { for (const type of ['pointerover','pointerenter','mouseover','mouseenter','pointermove','mousemove']) pointer(type); };
      if (action === 'click') {
        started = true;
        approach();
        const late = commit(el,'click');
        if (late) return late;
        // As in Chrome, a cancelled pointerdown suppresses the mouse events and the focus change; click follows.
        const down = pointer('pointerdown',{buttons:1,detail:1});
        if (down && pointer('mousedown',{buttons:1,detail:1})) pressFocus(el);
        pointer('pointerup',{detail:1});
        if (down) pointer('mouseup',{detail:1});
        const changed = el.isConnected && still(el,'click');
        if (changed) return halted(changed);
        // No automatic Enter afterwards: a page may update its state later than we can tell, and a second
        // toggle would close what the click just opened. The caller reads the page and chooses the keyboard.
        if (el.isConnected) el.click();
        // A followed link loads after this reply, which still carries the old address: say so, or the agent
        // reads the unchanged URL as a click that did nothing and works around it.
        const link = el.closest?.('a[href]');
        if (link && /^https?:$/.test(link.protocol) && !link.hasAttribute('download') && !['_blank','_new'].includes((link.target || '').toLowerCase()) && link.href.split('#')[0] !== location.href.split('#')[0])
          readback = {followsLink:link.href.slice(0,2048),note:'The link is loading in this tab; this reply was sent before it arrived. Read the page again to see it.'};
      }
      else if (action === 'hover') { started = true; approach(); }
      else if (action === 'select') {
        if (!(el instanceof HTMLSelectElement)) return fail('INVALID_ELEMENT','Select requires a native select element.');
        if (a.values.some(v => ![...el.options].some(o => o.value === v))) return fail('OPTION_NOT_FOUND','One of the requested option values does not exist.');
        const late = commit(el,'select');
        if (late) return late;
        started = true;
        for (const opt of el.options) opt.selected = a.values.includes(opt.value);
        el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true}));
      } else if (action === 'type') {
        const editable = () => !el.readOnly && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.isContentEditable);
        if (!editable()) return fail('INVALID_ELEMENT','Choose an editable text field.');
        started = true; el.focus(); tellFocus(true);
        const late = commit(el,'type');
        if (late) return late;
        if (!editable()) return fail('INVALID_ELEMENT','The field stopped taking text when it was focused. Read the page again.');
        if (el.isContentEditable) el.textContent = a.text;
        else Object.getOwnPropertyDescriptor(el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,'value').set.call(el,a.text);
        el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true}));
        const now = el.isContentEditable ? el.textContent : el.value;
        readback = now === a.text ? {fieldHolds:'exactly the typed text'} : {fieldHolds:'different text',fieldLength:String(now || '').length,note:'The page changed what was typed (formatting, a length limit or a script). Read the page again before relying on it.'};
        if (a.submit) {
          const changed = still(el,'type',true);
          if (changed) { tellFocus(); watchFocus(); return {ok:true,execution:'executed',url:location.href,kind:action,...readback,submitted:false,...(allowedByUser ? {allowedByUser:true} : {}),note:'The text was written but not submitted: when it went in, the field turned into something with consequences ('+changed.kind+': '+changed.label+'). Ask the user to check it and submit it themselves; do not submit it another way.'}; }
          // One submission mechanism, never both synthetic Enter and requestSubmit (double-send).
          if (el.form) el.form.requestSubmit();
          else for (const type of ['keydown','keyup']) el.dispatchEvent(new KeyboardEvent(type,{key:'Enter',code:'Enter',keyCode:13,which:13,bubbles:true,cancelable:true,composed:true}));
        }
      } else if (action === 'press') {
        started = true;
        el.focus?.({preventScroll:true}); tellFocus(true);
        const late = commit(el,'press');
        if (late) return late;
        const named = {
          Enter:['Enter','Enter',13], ' ':[' ','Space',32], Space:[' ','Space',32],
          Tab:['Tab','Tab',9], Escape:['Escape','Escape',27], Esc:['Escape','Escape',27],
          Backspace:['Backspace','Backspace',8], Delete:['Delete','Delete',46],
          ArrowUp:['ArrowUp','ArrowUp',38], ArrowDown:['ArrowDown','ArrowDown',40],
          ArrowLeft:['ArrowLeft','ArrowLeft',37], ArrowRight:['ArrowRight','ArrowRight',39],
          Home:['Home','Home',36], End:['End','End',35], PageUp:['PageUp','PageUp',33], PageDown:['PageDown','PageDown',34],
        };
        const [key,code,keyCode] = Object.hasOwn(named,a.key) ? named[a.key]
          : (/^[a-zA-Z]$/.test(a.key) ? [a.key,'Key'+a.key.toUpperCase(),a.key.toUpperCase().charCodeAt(0)]
          : /^[0-9]$/.test(a.key) ? [a.key,'Digit'+a.key,a.key.charCodeAt(0)]
          : [a.key,a.key,0]);
        const mods = new Set(a.modifiers || []), mac = /Mac/.test(navigator.platform);
        const modKeys = {altKey:mods.has('Alt'),shiftKey:mods.has('Shift'),ctrlKey:mods.has('Control') || (!mac && mods.has('ControlOrMeta')),metaKey:mods.has('Meta') || (mac && mods.has('ControlOrMeta'))};
        const stroke = (type,node) => node.dispatchEvent(new KeyboardEvent(type,{key,code,keyCode,which:keyCode,bubbles:true,cancelable:true,composed:true,...modKeys}));
        if (key === 'Enter' && el.form && !mods.size) el.form.requestSubmit();
        else if (key === 'Tab' && [...mods].every(m => m === 'Shift')) { if (stroke('keydown',el)) tabTo(mods.has('Shift')); stroke('keyup',deepActive() || el); }
        else for (const type of ['keydown','keyup']) stroke(type,el);
      } else return fail('INVALID_ACTION','Unsupported page action.');
    }
    tellFocus(); watchFocus();
    return {ok:true,execution:'executed',url:location.href,kind:action,note:'DOM action dispatched, not proof of business success. Read the page to verify. Synthetic keyboard/hover events may be ignored by sites requiring trusted input.',...readback,...(allowedByUser ? {allowedByUser:true} : {})};
  } catch {
    return fail('PAGE_OPERATION_FAILED',started ? 'The page operation was interrupted. Check the actual page before repeating it.' : 'Check the CSS selector and page state, then read again.',started ? 'unknown' : 'not_executed');
  }
}
const LINK_URL_MAX = 2048, LINKS_BUDGET = 20000, PAGE_URL_MAX = 8192;
// Page-supplied URLs arrive whole from the injected function. Redaction runs on the entire string and
// the transfer cap only on the redacted result, so a credential can never be cut in half and slip past
// the sanitizer. A redirect can also stretch the page URL itself far past the request limit, which
// would make the bridge reject the whole result and time the caller out.
function sanitizeResult(result) {
  if (!result || typeof result !== 'object') return result;
  let truncated = !!result.truncated;
  const out = {...result};
  if (typeof out.url === 'string') {
    const redacted = out.url;
    out.url = redacted.length > PAGE_URL_MAX ? redacted.slice(0,PAGE_URL_MAX) : redacted;
    if (redacted.length > PAGE_URL_MAX) truncated = true;
  }
  if (!Array.isArray(out.links)) { out.truncated = truncated; return out; }
  let budget = LINKS_BUDGET;
  const links = [];
  for (const link of out.links) {
    // Links come back whole (2026-10-30: as in Cindy's own browser, so magic and signed links work);
    // only the transfer cap applies, and a cap that shortens a URL is reported.
    const redacted = String(link?.url);
    const url = redacted.slice(0,LINK_URL_MAX);
    if (url.length < redacted.length) truncated = true;
    if (url.length > budget) { truncated = true; continue; }
    budget -= url.length;
    links.push({...link,url});
  }
  return {...out,links,truncated};
}
// Tab-level actions: no page script. Returns null for actions that run inside the page.
const MAIN_WORLD_ACTIONS = new Set(['evaluate','console','requests','responseBody','dialog']);
async function tabAction(job,tab,policy) {
  const a = job.payload;
  if (job.action === 'focus') {
    // Nothing the agent does may change what the user is looking at: no tab switch in the user's
    // windows and no window brought to the front. In Cindy's own window, focus shows the page there and
    // asks for attention (the browser icon flashes) so the user can find it for a sign-in.
    if (tab.windowId !== await agentWindow()) return fail('USER_WINDOW',"This tab is in a window the user is using; switching to it would change what they see. Ask the user to look at it, or open the page with open (it goes to Cindy's own window).");
    await chrome.tabs.update(tab.id,{active:true});
    await chrome.windows.update(tab.windowId,{drawAttention:true}).catch(() => {});
    return {ok:true,execution:'executed',tabId:tab.id,handoff:true};
  }
  if (job.action === 'close') {
    const removed=!panelWork.protectedTab(tab)&&await removeTabSafely(tab,current=>panelWork.canRelease(current));
    if(!removed){
      if(panelWork.defer(tab))return fail('USER_WINDOW','The page is visible. It can close automatically after a brief preview. Do not retry.');
      return fail('USER_WINDOW','The tab could not be safely closed. It may have been used, moved, pinned, regrouped or changed. Do not retry.');
    }
    await release(tab.id);
    return {ok:true,execution:'executed',tabId:tab.id};
  }
  if (job.action === 'resize') {
    if (tab.windowId !== await agentWindow()) return fail('USER_WINDOW',"Resizing would change a window the user is using. Open the page with open; it goes to Cindy's own window, which can be resized.");
    // From the Dock the window comes out behind the others, like for a capture, not in front of the user.
    if (opensBehind() && await surfaceAgentWindow(tab.windowId).catch(() => false)) tab = await chrome.tabs.get(tab.id);
    const resting = (await chrome.windows.get(tab.windowId)).state !== 'normal';
    agentWindowResizedAt = Date.now();
    await chrome.windows.update(tab.windowId,{width:Math.round(a.width),height:Math.round(a.height),...(resting ? {state:'normal'} : {})});
    return {ok:true,execution:'executed',tabId:tab.id,width:Math.round(a.width),height:Math.round(a.height)};
  }
  if (job.action === 'pdf') {
    if (!await debuggerAllowed()) return debuggerDenied();
    const printed = await withDebugger(tab.id,send => send('Page.printToPDF',{printBackground:true}));
    return {ok:true,execution:'executed',tabId:tab.id,mimeType:'application/pdf',data:printed.data,bytes:Math.floor(printed.data.length*3/4)};
  }
  if (job.action === 'cdp') {
    if (!await debuggerAllowed()) return debuggerDenied();
    return cdpAction(tab,a);
  }
  if (job.action === 'screenshot') {
    const inCindyWindow = tab.windowId === await agentWindow();
    const userWindowBackground = !tab.active && !inCindyWindow;
    const hiddenInCindyWindow = inCindyWindow && (!tab.active || (await chrome.windows.get(tab.windowId)).state === 'minimized');
    const jobTaskId = normalizeJobTaskId(job.taskId) ?? undefined;
    const allowed = (a.fullPage || a.ref || a.selector || userWindowBackground || hiddenInCindyWindow) && await debuggerAllowed();
    if (allowed) return debuggerScreenshot(tab,a,jobTaskId);
    // Chrome captures the visible tab of a window. Tabs in Cindy's own window are brought to the front
    // there; a background tab in one of the user's windows is not, because that would change their view.
    if (!tab.active) {
      if (userWindowBackground) return fail('TAB_NOT_VISIBLE',"This tab is behind another tab in a window the user is using. Capturing it would switch the user's view. Open the page with open (it goes to Cindy's own window).");
      await chrome.tabs.update(tab.id,{active:true}); await sleep(300);
    }
    // Without the debugger, Chrome can only capture a window that is out of the Dock.
    let reminimize = false;
    if ((await chrome.windows.get(tab.windowId)).state === 'minimized') {
      if (!inCindyWindow) return fail('TAB_NOT_VISIBLE','The window is minimized. Restore it first if the user agrees.');
      ({tab,reminimize} = await showAgentWindowForCapture(tab));
    }
    const format = a.type === 'jpeg' ? 'jpeg' : 'png';
    // Chrome allows two captures per second; a quick follow-up waits for the next slot instead of failing.
    // Cindy's own activity mark is hidden for the capture so the agent sees the page as it is.
    await markAgentTab(tab.id,'hidden');
    let dataUrl;
    try {
      // Chrome captures whichever tab its window shows: if the user switched tabs meanwhile (a retry waits),
      // the picture would be of another page, so it is checked before and after.
      const stillShown = async () => { const now = await chrome.tabs.get(tab.id).catch(() => null); return !!now?.active && now.windowId === tab.windowId; };
      const switched = () => fail('TAB_NOT_VISIBLE','The user switched to another tab before the capture finished. Nothing was captured; ask again or read the page as text.');
      for (let attempt = 0; ; attempt++) {
        if (!await stillShown()) return switched();
        try { dataUrl = await withDeadline(chrome.tabs.captureVisibleTab(tab.windowId,{format,...(format === 'jpeg' ? {quality:85} : {})}),12000,Error('SCREENSHOT_TIMEOUT')); break; }
        catch (e) {
          // Chrome also refuses a capture now and then while the window is being drawn or brought forward
          // (2026-12-10: an Amazon tab in Cindy's window failed once and was captured on the next try).
          if (e.message === 'SCREENSHOT_TIMEOUT') throw e;
          if (attempt >= 3) {
            if (await debuggerAllowed()) return debuggerScreenshot(tab,a,jobTaskId);
            throw Error('SCREENSHOT_FAILED');
          }
          await sleep(/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND/.test(e.message) ? 550 : 350);
        }
      }
      if (!await stillShown()) return switched();
    } finally {
      if (reminimize) await chrome.windows.update(tab.windowId,{state:'minimized'}).catch(() => {});
      markAgentTab(tab.id,undefined,jobTaskId);
    }
    const data = dataUrl.slice(dataUrl.indexOf(',')+1);
    const partial = a.fullPage || a.ref || a.selector;
    // The picture has the screen's pixels and is scaled down on its way to the agent, while clickCoords
    // takes the page's CSS pixels (2026-12-09: a click aimed from a picture landed on the calendar instead
    // of a day). The page's own size travels with it, and Cindy tells the agent how the two map.
    const view = await viewportOf(tab);
    return {ok:true,execution:'executed',tabId:tab.id,mimeType:'image/'+format,data,bytes:Math.floor(data.length*3/4),...(view ? {viewport:view} : {}),
      ...(partial ? {note:"Only the visible area was captured. Full-page and element screenshots need Chrome's debugger, which this extension does not have; scroll and capture again, or use Cindy's dedicated browser if the user agrees."} : {})};
  }
  if (job.action === 'wait') {
    const deadline = Date.now()+Math.min(a.timeoutMs ?? 30000,120000);
    if (a.timeMs) await sleep(Math.min(a.timeMs,120000));
    const probe = {selector:a.selector,text:a.text,textGone:a.textGone,loadState:a.loadState};
    const needsPage = probe.selector || probe.text || probe.textGone || probe.loadState;
    for (;;) {
      const current = await chrome.tabs.get(tab.id);
      let met = !a.urlIncludes || (current.url || '').includes(a.urlIncludes);
      if (met && needsPage) {
        try {
          const documentId = await network.document(current.id,PAGE_ACCESS);
          const out = await chrome.scripting.executeScript({target:{tabId:current.id,documentIds:[documentId]},world:'ISOLATED',func:waitProbe,args:[probe]});
          met = out?.[0]?.documentId === documentId && out[0].result === true;
        } catch { met = false; }
      }
      if (met) return {ok:true,execution:'executed',tabId:current.id,url:current.url};
      if (Date.now() >= deadline) return fail('WAIT_TIMEOUT','The condition was not met before the timeout.','executed');
      await sleep(250);
    }
  }
  return null;
}
// Runs in the page (ISOLATED world) for each wait poll; serialized by executeScript.
function waitProbe(c) {
  if (c.loadState === 'domcontentloaded' && document.readyState === 'loading') return false;
  if (c.loadState === 'load' && document.readyState !== 'complete') return false;
  if (c.loadState === 'networkidle') {
    if (document.readyState !== 'complete') return false;
    const ends = performance.getEntriesByType('resource').map(e => e.responseEnd || e.startTime);
    if (ends.length && performance.now()-Math.max(...ends) < 500) return false;
  }
  if (c.selector) {
    const el = document.querySelector(c.selector); if (!el) return false;
    const style = getComputedStyle(el), r = el.getBoundingClientRect();
    if (style.display === 'none' || style.visibility === 'hidden' || !(r.width || r.height)) return false;
  }
  const text = document.body ? document.body.innerText : '';
  if (c.text && !text.includes(c.text)) return false;
  if (c.textGone && text.includes(c.textGone)) return false;
  return true;
}
async function mainWorldAction(job,tabId,documentId) {
  const out = await chrome.scripting.executeScript({target:{tabId,documentIds:[documentId]},world:'MAIN',func:mainWorldOperation,args:[job.action,job.payload]});
  const result = out?.[0]?.documentId === documentId ? out[0].result : null;
  if (!result) return fail('NO_PAGE_RESULT','Chrome returned no result. Check the page before repeating it.','unknown');
  if (Array.isArray(result.requests)) result.requests = result.requests.map(r => ({...r,url:String(r.url).slice(0,LINK_URL_MAX)}));
  if (result.response?.url) result.response.url = String(result.response.url);
  return {...result,tabId};
}
// Runs in the page's own JavaScript context (MAIN world). Page tools are kept on a symbol so a second
// call finds the hooks the first one installed. Everything returned must be JSON-serializable.
async function mainWorldOperation(action,a) {
  const KEY = Symbol.for('cindy.pageTools');
  const tools = window[KEY] || (window[KEY] = {console:[],dialogs:[],dialogMode:null,consoleHooked:false,dialogHooked:false});
  const plain = (value,max) => {
    let json; try { json = JSON.stringify(value === undefined ? null : value); } catch { return {unserializable:true,text:String(value).slice(0,max)}; }
    if (json === undefined) return null;
    return json.length > max ? {truncated:true,json:json.slice(0,max)} : JSON.parse(json);
  };
  if (action === 'evaluate') {
    let value;
    // Only a refusal while the expression is being compiled means nothing ran (the page's Content Security
    // Policy rejects eval before executing anything). Once the function runs, any failure may follow side effects.
    try { value = (0,eval)('('+a.fn+')'); }
    catch (e) {
      const blocked = e instanceof EvalError || /Content Security Policy|unsafe-eval/i.test(String(e && e.message));
      return blocked
        ? {ok:false,error:'EVAL_BLOCKED_BY_PAGE',message:"This page's Content Security Policy blocks scripts from Cindy. Use snapshot, extract and the other actions on this page.",execution:'not_executed'}
        : {ok:false,error:'EVAL_FAILED',message:String(e && e.message || e).slice(0,2000),execution:'unknown'};
    }
    try {
      if (typeof value === 'function') value = await value(a.arg);
      else if (value && typeof value.then === 'function') value = await value;
      return {ok:true,execution:'executed',result:plain(value,200000)};
    } catch (e) {
      return {ok:false,error:'EVAL_FAILED',message:String(e && e.message || e).slice(0,2000),execution:'unknown'};
    }
  }
  if (action === 'console') {
    if (!tools.consoleHooked) {
      tools.consoleHooked = true;
      const push = (type,text) => { tools.console.push({type,text:String(text).slice(0,2000),time:Date.now()}); if (tools.console.length > 500) tools.console.shift(); };
      for (const level of ['log','info','warn','error','debug']) {
        const original = console[level];
        console[level] = function(...args) {
          try { push(level,args.map(x => { try { return typeof x === 'string' ? x : JSON.stringify(x); } catch { return String(x); } }).join(' ')); } catch {}
          return original.apply(this,args);
        };
      }
      addEventListener('error',e => push('pageerror',e.message || e.error));
      addEventListener('unhandledrejection',e => push('pageerror','Unhandled rejection: '+(e.reason && e.reason.message || e.reason)));
      return {ok:true,execution:'executed',messages:[],note:'Console capture started now; messages logged before this call are not available. Call console again to read new messages.'};
    }
    return {ok:true,execution:'executed',messages:tools.console.splice(0)};
  }
  if (action === 'requests') {
    const entries = [...performance.getEntriesByType('navigation'),...performance.getEntriesByType('resource')];
    let rows = entries.map(e => ({url:e.name,type:e.initiatorType || 'navigation',...(e.responseStatus ? {status:e.responseStatus} : {}),durationMs:Math.round(e.duration),...(e.transferSize ? {bytes:e.transferSize} : {}),startMs:Math.round(e.startTime)}));
    if (a.filter) rows = rows.filter(r => r.url.includes(a.filter));
    if (a.clear) performance.clearResourceTimings();
    const limited = rows.slice(-300);
    return {ok:true,execution:'executed',requests:limited,truncated:rows.length > limited.length,note:"From the page's resource timing; methods and headers are not available in the user's browser."};
  }
  if (action === 'responseBody') {
    try {
      const response = await fetch(a.requestUrl,{credentials:'include'});
      const text = await response.text(), max = a.maxChars || 30000;
      return {ok:true,execution:'executed',response:{url:a.requestUrl,status:response.status,mimeType:response.headers.get('content-type') || '',body:text.slice(0,max),truncated:text.length > max,refetched:true}};
    } catch (e) {
      return {ok:false,error:'FETCH_FAILED',message:String(e && e.message || e).slice(0,500),execution:'unknown'};
    }
  }
  if (action === 'dialog') {
    if (!tools.dialogHooked) {
      tools.dialogHooked = true;
      const native = {alert:window.alert,confirm:window.confirm,prompt:window.prompt};
      const answer = (type,message,fallback) => {
        const mode = tools.dialogMode;
        tools.dialogs.push({type,message:String(message ?? '').slice(0,4000),time:Date.now(),answered:!!mode});
        if (tools.dialogs.length > 50) tools.dialogs.shift();
        if (!mode) return native[type].call(window,message,fallback);
        tools.dialogMode = null;
        if (type === 'alert') return undefined;
        if (type === 'confirm') return !!mode.accept;
        return mode.accept ? (mode.promptText ?? fallback ?? '') : null;
      };
      window.alert = message => answer('alert',message);
      window.confirm = message => answer('confirm',message);
      window.prompt = (message,fallback) => answer('prompt',message,fallback);
    }
    if (typeof a.accept === 'boolean') tools.dialogMode = {accept:a.accept,promptText:a.promptText};
    return {ok:true,execution:'executed',armed:typeof a.accept === 'boolean',recent:tools.dialogs.slice(-10),note:'The next alert, confirm or prompt from this page is answered as requested. A dialog that is already open must be answered by the user.'};
  }
  return {ok:false,error:'INVALID_ACTION',message:'Unsupported page action.',execution:'not_executed'};
}
async function handle(job,policy,target) {
  // Validation messages are fixed policy text; say which rule refused the job.
  try { P.validate(job.action,job.payload); } catch (e) { return fail('INVALID_JOB',String(e.message || 'The browser job was invalid.').slice(0,300)+' No action was executed.'); }
  const gate = P.check(policy,job.action,job.payload.url);
  if (!gate.ok) return gate;
  if (job.action === 'debuggerAccess') return debuggerAccess();
  const jobTaskId = normalizeJobTaskId(job.taskId);
  panelWork.observe(job.payload,jobTaskId);
  // The agent's task stopped: end its mark on this tab now instead of waiting for it to fade.
  if (job.action === 'unmark') {
    await markAgentTab(job.payload.tabId,'clear',jobTaskId);
    await agentTaskStopped(job.payload.tabId).catch(() => {});
    return {ok:true,execution:'executed',tabId:job.payload.tabId};
  }
  if (job.action === 'tabs') {
    const cindyWindowId = await agentWindow();
    const hostPattern = job.payload.host ? P.normalizeHost(job.payload.host) : null;
    const candidates = Number.isInteger(job.payload.tabId) ? [await getTab(job.payload.tabId)] : await chrome.tabs.query({});
    const tabs = candidates.filter(t => /^https?:/.test(t?.url || '') && (!hostPattern || (P.check(policy,'text',t.url).ok && P.matches(new URL(t.url).hostname,hostPattern))));
    const TAB_PROBE_DEADLINE_MS = 2500, TAB_PROBE_BATCH = 8;
    const probeTab = async t => {
      let metadata, diagnostic;
      if (!P.check(policy,'text',t.url).ok) return {t, metadata, diagnostic};
      // Sleeping/discarded tabs cannot run scripts without waking or hanging; report them immediately.
      if (t.discarded || t.status === 'unloaded') return {t, metadata, diagnostic:{error:'TAB_ACCESS_FAILED'}};
      try {
        const res = await withDeadline((async () => {
          const documentId = await network.document(t.id,PAGE_ACCESS);
          const out = await chrome.scripting.executeScript({target:{tabId:t.id,documentIds:[documentId]},world:'ISOLATED',func:()=>({url:location.href,title:document.title.slice(0,160)})});
          return out?.[0]?.documentId === documentId && P.check(policy,'text',out[0].result?.url).ok ? out[0].result : null;
        })(), TAB_PROBE_DEADLINE_MS, Error('TAB_ACCESS_FAILED'));
        if (res) metadata = res;
      } catch (e) {
        diagnostic = {error:e.message === 'ADDRESS_UNVERIFIED' ? 'ADDRESS_UNVERIFIED' : 'TAB_ACCESS_FAILED', ...(e.message === 'ADDRESS_UNVERIFIED' ? {reason:e.reason} : {})};
      }
      return {t, metadata, diagnostic};
    };
    const records = []; let remaining = 30000, truncated = false;
    for (let i = 0; i < tabs.length && !truncated; i += TAB_PROBE_BATCH) {
      const probed = await Promise.all(tabs.slice(i, i + TAB_PROBE_BATCH).map(probeTab));
      for (const {t, metadata, diagnostic} of probed) {
        if (hostPattern && diagnostic?.reason === 'LOCAL_ADDRESS') continue;
        if (hostPattern && metadata && !P.matches(new URL(metadata.url).hostname,hostPattern)) continue;
        if (records.length >= (job.payload.limit || 20)) { truncated = true; break; }
        // Keep denied/unobserved tabs visible as bounded diagnostics. Never read
        // their title or expose their URL merely to make the list look complete.
        const row = metadata ? {id:t.id,window:t.windowId,...(t.windowId === cindyWindowId ? {cindyWindow:true} : {}),title:metadata.title,...(metadata.url.length <= 8192 ? {url:metadata.url} : {url_omitted:true}),active:t.active,status:t.status} : {id:t.id,redacted:true,status:t.status,...diagnostic};
        const size = JSON.stringify(row).length;
        if (size > remaining) { truncated = true; break; }
        records.push(row); remaining -= size;
      }
    }
    return {ok:true,tabs:records,truncated};
  }
  let injecting = false, navigating = false;
  const failureState = () => navigating || (injecting && P.INTERACT.includes(job.action)) ? 'unknown' : 'not_executed';
  try {
    if (job.action === 'open') {
      navigating = true;
      await restore;
      const created = await panelWork.open(job.payload,jobTaskId) || await openInAgentWindow(job.payload.url);
      agentWindowAtWork(created.windowId);
      let loaded = created;
      try { loaded = await waitForLoad(created.id); } catch { loaded = await chrome.tabs.get(created.id).catch(() => null); }
      // The tab can be closed while it loads, by the user or the site; say so instead of a generic failure.
      const discarded=loaded&&job.payload.temporaryRead===true&&await panelWork.discardLoadError(loaded,removeTabSafely);
      const placement=panelWork.take(created.id);
      if(discarded)return {...fail('PAGE_LOAD_FAILED','Chrome could not load the page. Its temporary tab was closed.','executed'),retryable:false};
      if (!loaded) return fail('TAB_CLOSED','The new tab was closed before it finished loading, by the user or the site. Ask the user before opening it again.','executed');
      // The ledger is keyed by URL: opening an address again must not drop the record of the earlier tab,
      // or that tab could never be reclaimed when idle.
      const ownedKey = canonical(job.payload.url), earlier = owned.get(ownedKey);
      if (earlier && earlier.id !== created.id) { owned.delete(ownedKey); owned.set(ownedKey+'#cindy-tab-'+earlier.id,earlier); }
      const record={id:created.id,actualUrl:loaded.url || job.payload.url,created:true,claimed:false,loading:false,used:Date.now(),...placement};
      owned.set(ownedKey,record); await remember();
      if (loaded.url && !P.check(policy,'open',loaded.url).ok) return fail('REDIRECT_BLOCKED','The page moved to a blocked site.','executed');
      markAgentTab(created.id,undefined,jobTaskId);
      if(!record.claimed)await markAgentOpened(created.id);
      return {ok:true,execution:'executed',tabId:created.id,window:created.windowId,url:loaded.url || undefined,title:(loaded.title || '').slice(0,300),status:loaded.status};
    }
    let tab;
    if (Number.isInteger(job.payload.tabId)) {
      // Addressed by tab id (tabs/open): any tab of the user's browser, including local pages.
      tab = await getTab(job.payload.tabId);
      if (!tab) return fail('TAB_CLOSED','The tab is closed. List tabs again.');
      if (!P.check(policy,job.action,tab.url).ok) return P.check(policy,job.action,tab.url);
      if (job.action === 'navigate') {
        navigating = true;
        await chrome.tabs.update(tab.id,{url:job.payload.url});
        try { tab = await waitForLoad(tab.id); } catch { tab = await chrome.tabs.get(tab.id); }
        if (!P.check(policy,'navigate',tab.url).ok) return fail('REDIRECT_BLOCKED','The page moved to a blocked site.','executed');
        markAgentTab(tab.id,undefined,jobTaskId);
        return {ok:true,execution:'executed',tabId:tab.id,url:tab.url,title:(tab.title || '').slice(0,300)};
      }
    } else {
      network.assertSupported?.(job.payload.url,PAGE_ACCESS);
      tab = await ensureTab(job.payload.url,policy,job.action,() => { navigating = true; });
    }
    const actual = await chrome.tabs.get(tab.id);
    agentWindowAtWork(actual.windowId);
    if (!['close','screenshot','pdf'].includes(job.action)) markAgentTab(actual.id,undefined,jobTaskId);
    // Tab-level actions need no page script: answer them before injecting anything.
    const direct = await tabAction(job,actual,policy);
    if (direct) return direct;
    // The side panel's agent never uploads, whichever way the files would arrive.
    if (job.payload?.guard === true && job.action === 'upload') return guardedRefusal(actual.url,'upload','file upload');
    // Paths need the debugger; files that do not fit one job arrive in pieces (see chunkedUpload).
    if (job.action === 'upload' && job.payload.paths?.length) {
      if (await debuggerAllowed()) { injecting = true; return await debuggerUpload(actual,job.payload); }
      if (!job.payload.files?.length) return debuggerDenied();
    }
    // Prepare everything asynchronous first, so the authorization re-check below is the last await
    // before the page is touched: a revocation during preparation must not be bypassed.
    const documentId=await network.document(tab.id,PAGE_ACCESS);
    // A redirect can stretch the tab URL past the bridge's request limit; the authorize call only needs
    // the scheme and host for its policy check, so a bounded copy is sent instead of the whole string.
    const authorization = await fetchJSON(target.base,'/authorize',target.session,{id:job.id,url:actual.url.slice(0,PAGE_URL_MAX)});
    policy = P.normalizePolicy(authorization.policy);
    const currentGate = P.check(policy,job.action,actual.url);
    if (!currentGate.ok) return {...currentGate,execution:failureState()};
    if (job.action === 'navigate') return {ok:true,url:actual.url,tabId:tab.id};
    // Main-world reads and scripts run in the page's own JavaScript context.
    if (MAIN_WORLD_ACTIONS.has(job.action)) {
      injecting = true;
      const done = await mainWorldAction(job,tab.id,documentId);
      // A page that forbids scripts (CSP) cannot stop the debugger, in a build that has it.
      if (done.error === 'EVAL_BLOCKED_BY_PAGE') return await debuggerAllowed() ? debuggerEvaluate(tab.id,job.payload) : done;
      return done;
    }
    injecting = true;
    if (job.action === 'snapshot') return await snapshotWithFrames(job,tab.id,documentId,actual.url,policy,target);
    // A ref or an upload may belong to an iframe: the action goes to that frame's document.
    const frame = await frameForAction(job,tab.id,documentId);
    const frameAddress = frame && !frame.conflict ? (frame.url.startsWith('about:') ? frame.address || actual.url : frame.url) : null;
    if (frame?.conflict) return fail('CROSS_FRAME_DRAG','The two drag endpoints are in different frames. A drag has to start and end in one frame; use coordinates in that frame, or another way to do it.');
    if (frame && !P.check(policy,job.action,frameAddress).ok) return fail('REDIRECT_BLOCKED','This frame is on a blocked site. No action was taken.');
    // The side panel's agent works on this site only, not inside a frame from elsewhere.
    if (job.payload?.guard === true && frame && siteOfUrl(frameAddress) !== siteOfUrl(actual.url))
      return guardedRefusal(actual.url,'frame','a part of the page from another site');
    const inFrame = done => frame && done?.url ? {...done,url:actual.url,frameUrl:frame.url} : done;
    if (job.action === 'upload' && job.payload.op) return inFrame(await chunkedUpload(tab.id,frame?.documentId || documentId,job.payload,() => fetchJSON(target.base,'/authorize',target.session,{id:job.id,url:(frameAddress || actual.url).slice(0,PAGE_URL_MAX),dispatch:true})));
    // How the step may go is the task's own permission as Cindy runs it right now (full access or
    // auto-review), sent with each step; the side panel's switch only chooses it for the next question.
    const step = job.payload?.guard === true ? {...job,payload:{...job.payload,auto:job.payload.access === 'full'}} : job;
    const raw = inFrame(await runPageOperation(step,tab.id,frame?.documentId || documentId,frame?.url || actual.url,actual.url,target,frameAddress));
    const result = sanitizeResult(raw);
    // A refused step goes to the side panel for the user's OK; an allowed one has been spent.
    // A step left to Cindy's review goes back to the agent with its confirmation, not to the side panel.
    if (job.payload?.guard === true && result?.error === 'CONFIRMATION_REQUIRED' && result.review !== true) {
      const asked = !!result.approval && chatService.needsApproval(tab.id,{kind:result.kind,label:result.label,site:siteOfUrl(actual.url),token:result.approval});
      delete result.approval;
      // Cindy words its reply to the agent from this: the side panel is asking the user right now.
      if (asked) result.askedUser = true;
      else if (!result.halted) result.message = 'This step has consequences ('+result.kind+': '+result.label+') and was not taken. Ask the user to do it themselves; do not retry it or work around it.';
    }
    if (job.payload?.guard === true && result?.allowedByUser === true && typeof job.payload.confirm !== 'string') chatService.allowanceUsed(tab.id);
    if (!result) return fail('NO_PAGE_RESULT','Chrome returned no result. Check the page before repeating an interaction.',failureState());
    if (result.url && !P.check(policy,job.action,result.url).ok) return fail('REDIRECT_BLOCKED','The page moved to a blocked site. No content is returned; verify the action manually.',failureState());
    return result?.error && navigating ? {...result,execution:'unknown'} : result;
  } catch (e) {
    const debuggerError = debuggerFailure(e);
    if (debuggerError) return debuggerError;
    const messages = {SCREENSHOT_FAILED:'Chrome could not capture this tab after several tries (its window may be hidden, on another desktop space, or still drawing). Read the page as text instead, or try the screenshot again in a moment.',SCREENSHOT_TIMEOUT:'Chrome did not render a frame for this window in time (it may be occluded or on another desktop space). Retry or use a DOM read.',BROWSER_PAGE_RESTRICTED:'Chrome protects this Web Store domain from extension access, including the legacy developer console. Store-installed extensions have the same restriction. Refreshing or granting site access will not help; no page content was read or modified.',ADDRESS_UNVERIFIED:'The browser could not identify an accessible current document. See reason for the document or local-URL restriction. No page content was read. Inspect the retained tab; do not open replacements or retry in a loop.',PAGE_NOT_OPEN:'This action has no open target. Inspect browser_tabs once; do not repeatedly open the URL to repair a stale action.',PAGE_CHANGED:'The existing tab navigated. No new tab was opened. Inspect browser_tabs once and use the actual URL; do not retry the old URL or invent URL variants.',TAB_ACCESS_FAILED:'The existing tab is still present but inaccessible. No replacement was opened. Check browser permissions.',PAGE_LOAD_TIMEOUT:'Loading timed out; the same tab was retained. Inspect its state once. Do not loop retries, change query strings, or open duplicate URLs.',REDIRECT_BLOCKED:'The existing tab redirected to a site that is not allowed. No replacement will be opened. Review its permissions; do not bypass the denial.'};
    return {...fail(e.message in messages ? e.message : 'CHROME_OPERATION_FAILED',messages[e.message] || 'Browser access failed. Inspect the existing page and extension permissions; do not automatically open a replacement.',failureState()),...(e.message==='ADDRESS_UNVERIFIED' ? {reason:e.reason || 'UNKNOWN'} : {}),...(e.message==='PAGE_LOAD_TIMEOUT'?{tabId:e.tabId,status:e.tabStatus}:{}),retryable:false};
  }
}
// Persistent WebSocket keepalive + instant job wakeup (ws-v1 capability).
// Host-driven pings every 15s reset Chrome MV3's 30s service-worker idle timer even under
// background timer throttling; older hosts without ws-v1 continue using HTTP /poll + /health.
let bridgeSocket = null;
let bridgeSocketTarget = null;
let bridgeSocketReady = false;
let bridgeSocketConnecting = null;
let wsJobPending = false;
let wsWakeResolve = null;
let lastWsActivity = 0;

function wakeJobLoop() {
  wsJobPending = true;
  const resolve = wsWakeResolve;
  wsWakeResolve = null;
  resolve?.();
}

function closeBridgeSocket() {
  const sock = bridgeSocket;
  bridgeSocket = null;
  bridgeSocketTarget = null;
  bridgeSocketReady = false;
  wsJobPending = false;
  if (sock) {
    try { sock.onopen = sock.onmessage = sock.onerror = sock.onclose = null; sock.close(); } catch {}
  }
  const resolve = wsWakeResolve;
  wsWakeResolve = null;
  resolve?.();
}

function isBridgeSocketOpen(target) {
  return Boolean(
    bridgeSocketReady &&
    bridgeSocketTarget === target &&
    bridgeSocket &&
    bridgeSocket.readyState === WebSocket.OPEN,
  );
}

async function ensureBridgeSocket(target) {
  if (!target?.ws || typeof WebSocket !== 'function') return false;
  if (isBridgeSocketOpen(target)) return true;
  if (bridgeSocketConnecting && bridgeSocketTarget === target) return bridgeSocketConnecting;
  closeBridgeSocket();
  bridgeSocketTarget = target;
  const connect = (async () => {
    const ticketReply = await fetchJSON(target.base,'/ws/ticket',target.session,{},4000);
    if (bridge !== target || typeof ticketReply?.ticket !== 'string' || !ticketReply.ticket) return false;
    const wsUrl = target.base.replace(/^http:/,'ws:')+'/ws';
    let ws;
    try { ws = new WebSocket(wsUrl); } catch { return false; }
    bridgeSocket = ws;
    const authenticated = await withDeadline(new Promise(resolve => {
      let settled = false;
      const done = ok => { if (settled) return; settled = true; resolve(ok); };
      ws.onopen = () => {
        try { ws.send(JSON.stringify({type:'auth',clientId,session:target.session,ticket:ticketReply.ticket})); }
        catch { done(false); }
      };
      ws.onmessage = event => {
        let msg;
        try { msg = JSON.parse(typeof event?.data === 'string' ? event.data : String(event?.data ?? '')); }
        catch { return; }
        if (!msg || typeof msg !== 'object') return;
        lastWsActivity = Date.now();
        if (!settled) {
          if (msg.type === 'auth_ok') {
            bridgeSocketReady = true;
            done(true);
          } else {
            done(false);
          }
          return;
        }
        if (msg.type === 'ping') {
          try { ws.send(JSON.stringify({type:'pong',ts:msg.ts})); } catch {}
        } else if (msg.type === 'job_available') {
          wakeJobLoop();
        } else if (msg.type === 'learning_update' && typeof msg.id === 'string') {
          wakeLearning(msg.id);
        }
      };
      ws.onerror = () => { done(false); };
      ws.onclose = ev => {
        const wasCurrent = bridgeSocket === ws;
        const wasReady = wasCurrent && bridgeSocketReady;
        if (wasCurrent) {
          bridgeSocket = null;
          bridgeSocketTarget = null;
          bridgeSocketReady = false;
        }
        if ((wasReady || ev?.code === 4403 || ev?.code === 4409) && bridge === target) {
          bridge = null;
          void connectionState.markTransientLoss();
        }
        done(false);
        if (wasCurrent) {
          const wake = wsWakeResolve;
          wsWakeResolve = null;
          wake?.();
        }
      };
    }),4500,Error('WS_AUTH_TIMEOUT')).catch(() => false);
    if (!authenticated) {
      if (bridgeSocket === ws) closeBridgeSocket();
      else { try { ws.close(); } catch {} }
      return false;
    }
    return isBridgeSocketOpen(target);
  })().finally(() => {
    if (bridgeSocketConnecting === connect) bridgeSocketConnecting = null;
  });
  bridgeSocketConnecting = connect;
  return connect;
}

function waitForWsJob(target,timeoutMs = 20000) {
  if (wsJobPending) { wsJobPending = false; return Promise.resolve('job'); }
  if (!isBridgeSocketOpen(target)) return Promise.resolve('closed');
  return new Promise(resolve => {
    let done = false;
    const finish = reason => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (wsWakeResolve === onWake) wsWakeResolve = null;
      resolve(reason);
    };
    const onWake = () => {
      const hadJob = wsJobPending;
      wsJobPending = false;
      finish(hadJob ? 'job' : 'closed');
    };
    wsWakeResolve = onWake;
    const timer = setTimeout(() => finish('idle'),timeoutMs);
  });
}

// Separate liveness from page jobs: a valid 60s wait must not expire the host's
// 35s lease. /health is supported by older hosts too and never takes a page job.
let heartbeatTimer;
let heartbeatPending = false;
async function heartbeat() {
  if (heartbeatPending) return;
  heartbeatPending = true;
  clearTimeout(heartbeatTimer);
  const target = bridge;
  try {
    await withDeadline(sessionStore.get('cindyBrowserBoot'),2000,Error('STORAGE_TIMEOUT')).catch(() => {});
    if (target) {
      if (isBridgeSocketOpen(target) && Date.now() - lastWsActivity < 25000) {
        await connectionState.ensureBadgeSynced(target.port);
        return;
      }
      if (isBridgeSocketOpen(target)) {
        try { bridgeSocket.send(JSON.stringify({type:'ping',ts:Date.now()})); } catch {}
      }
      const status = await fetchJSON(target.base,'/health',target.session,undefined,5000);
      if (status.plugin !== 'my-browser' || status.extensionId !== chrome.runtime.id ||
          status.protocol !== 3 || status.session !== target.session) throw Error('SESSION_CHANGED');
      await connectionState.ensureBadgeSynced(target.port);
    }
  } catch {
    if (target && bridge === target) {
      bridge = null;
      closeBridgeSocket();
      void connectionState.markTransientLoss();
    }
  } finally {
    heartbeatPending = false;
    heartbeatTimer = setTimeout(heartbeat,10000);
  }
}
let cleanupPending;
function cleanupInBackground() {
  // One best-effort cleanup at a time. A stuck tabs/storage call cannot hold up
  // polling, and must not cause parallel close operations on the same tab.
  if (!cleanupPending) cleanupPending = cleanup().catch(() => {}).finally(() => { cleanupPending = null; });
}
async function chain() {
  if (running) return;
  running = true;
  void heartbeat();
  try {
    for (;;) {
      let target;
      try {
        target = await discover();
        if (!target) { closeBridgeSocket(); cleanupInBackground(); await sleep(connectionState.inGracePeriod() ? 1000 : 3000); continue; }
        let wsReady = false;
        if (target.ws) {
          try { wsReady = await ensureBridgeSocket(target); }
          catch (e) { if (e?.message === 'SESSION_CHANGED') throw e; wsReady = false; }
        }
        let job = null;
        if (wsReady) {
          wsJobPending = false;
          ({job} = await fetchJSON(target.base,'/poll?nowait=1',target.session,undefined,5000));
          if (!job) {
            cleanupInBackground();
            const signal = await waitForWsJob(target,20000);
            if (signal === 'job') ({job} = await fetchJSON(target.base,'/poll?nowait=1',target.session,undefined,5000));
            if (!job) continue;
          }
        } else {
          ({job} = await fetchJSON(target.base,'/poll',target.session,undefined,25000));
          if (!job) { cleanupInBackground(); continue; }
        }
        pageJobActive = true;
        for (const rec of owned.values()) {
          if (rec.id === job.payload?.tabId || rec.actualUrl === job.payload?.url) rec.used = Date.now();
        }
        // A failed/expired ack means DO NOT execute. Only use the exact bridge session that issued the job.
        const ack = await fetchJSON(target.base,'/ack',target.session,{id:job.id});
        if (!ack.ok) continue;
        let result;
        const deadline = job.action === 'wait' ? Math.min(Number(job.payload?.timeMs) || 0,120000)+Math.min(Number(job.payload?.timeoutMs) || 30000,120000)+10000 : job.action === 'cdp' ? 45000 : 40000;
        try { result = await withDeadline(handle(job,P.normalizePolicy(ack.policy),target),deadline,Object.assign(Error('JOB_DEADLINE'),{deadline:true})); }
        catch (e) { result = e?.deadline ? fail('EXTENSION_TIMEOUT','The browser did not finish this action in time; it may still complete. Check the page before repeating it.','unknown') : fail('INVALID_JOB','The browser job was invalid. No action was executed.'); }
        await fetchJSON(target.base,'/result',target.session,{id:job.id,result});
      } catch {
        bridge = null; closeBridgeSocket();
        await connectionState.markTransientLoss({message:'Connection interrupted. Check any in-progress action before retrying.'});
        await sleep(connectionState.inGracePeriod() ? 300 : 1500);
      } finally { pageJobActive = false; }
    }
  } finally { running = false; }
}
chrome.alarms.create('my-browser-watchdog',{periodInMinutes:0.5});
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'my-browser-watchdog') { void heartbeat(); void chain(); void extensionUpdate.check(); } });
chrome.runtime.onStartup.addListener(chain);
chrome.runtime.onInstalled.addListener(chain);
// An update or reload leaves the pages already open with the previous copy of the content
// script, which can no longer reach this worker. Inject the new copy into every open page; the
// copy announces itself and the previous one leaves, so nothing runs twice.
chrome.runtime.onInstalled.addListener(details => {
  if (!['install', 'update'].includes(details?.reason)) return;
  if(details.reason==='update')quietly(async()=>panelWork.upgradeGroups(details.previousVersion,await loadAgentTabs()));
  if(details.reason==='update')quietly(restyleLegacyAgentGroups);
  const files = chrome.runtime.getManifest().content_scripts?.[0]?.js || [];
  if (!files.length) return;
  chrome.tabs.query({url: ['http://*/*', 'https://*/*']}).then(tabs => {
    for (const tab of tabs) if (tab.id !== undefined) {
      chrome.scripting.executeScript({target: {tabId: tab.id}, files}).catch(() => {});
      // The manifest's player-frame rule only reaches frames loaded after the update: reach the open ones too.
      Promise.resolve(chrome.webNavigation?.getAllFrames({tabId: tab.id})).then(frames => {
        const ids = (frames || []).filter(f => f.frameId > 0 && !f.errorOccurred && globalThis.CindySiteCaptions?.embedded(f.url)).map(f => f.frameId);
        if (ids.length) chrome.scripting.executeScript({target: {tabId: tab.id, frameIds: ids}, files}).catch(() => {});
      }).catch(() => {});
    }
  }).catch(() => {});
});
// In-flight page targets, keyed by job id. Only the worker can read them, and only while injecting.
const targets = new Map();
chrome.runtime.onMessage.addListener((msg,_sender,sendResponse) => {
  if (msg?.type === 'my-browser-target') {
    const key = msg.id+'|'+_sender.documentId;
    const entry = targets.get(key);
    if (!entry || _sender.tab?.id !== entry.tabId || _sender.documentId !== entry.documentId) { sendResponse(null); return; }
    // Recheck after injection has reached the document, not only before executeScript.
    fetchJSON(entry.target.base,'/authorize',entry.target.session,{id:msg.id,url:entry.authorizeUrl.slice(0,PAGE_URL_MAX),dispatch:true})
      .then(r => sendResponse(r.ok && targets.get(key) === entry ? entry.url : null))
      .catch(() => sendResponse(null));
    return true;
  }
  if (msg.type !== 'connection-status') return;
  discover().then(target => target
    ? {connection:{connected:true,port:target.port,version:VERSION,browser:family,clientId}}
    : {connection:{connected:false,error:connectionState.lastError() || 'CINDY_DISCONNECTED',version:VERSION,browser:family,clientId}}
  ).then(sendResponse).catch(() => sendResponse({connection:{connected:false}}));
  return true;
});

// Only our extension pages and isolated top-frame content scripts can enter here.
const learningCalls=new Map();
// Cindy with learning-push-v1 says over the socket when a request moved on; the request then reads
// its result at once instead of waiting for the next poll. The note carries only the id.
const learningWakes=new Map(),learningWoken=new Set();
function wakeLearning(id){const wake=learningWakes.get(id);if(wake){learningWakes.delete(id);wake();}else if(learningCalls.has(id))learningWoken.add(id);}
function waitLearning(id,ms){
  if(learningWoken.delete(id))return Promise.resolve();
  return new Promise(resolve=>{const timer=setTimeout(()=>{learningWakes.delete(id);resolve();},ms);learningWakes.set(id,()=>{clearTimeout(timer);resolve();});});
}
// Only learning endpoints are retried, with the same id and authenticated session.
// Never replay browser actions or move an uncertain request to a new session.
async function learningFetch(target,path,body,active,deadline){
  // A request that failed in transit may have reached Cindy: the error says so, and the caller must not
  // send it again over another link.
  let uncertain=false;
  for(let attempt=0;;attempt++){
    await active();if(Date.now()>=deadline)throw Error('TIMEOUT');
    let sending=false;
    try {
      const challenge=await fetchJSON(target.base,'/learning/challenge',target.session);
      await active();if(Date.now()>=deadline)throw Error('TIMEOUT');
      const auth=target.auth||await authReady();
      const method=body===undefined?'GET':'POST';
      const serialized=body===undefined?'':JSON.stringify(body);
      const digest=b64url(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(serialized)));
      const proof=await auth.sign(challenge.challenge+'\\n'+method+'\\n'+path+'\\n'+digest);
      await active();if(Date.now()>=deadline)throw Error('TIMEOUT');
      sending=true;
      return await fetchJSON(target.base,path,target.session,body,5000,wireVersion,{publicKey:auth.publicKey,learningChallenge:challenge.challenge,proof});
    }
    catch(error){
      if(sending&&error.message==='BRIDGE_REQUEST_FAILED')uncertain=true;
      if(error.message!=='BRIDGE_REQUEST_FAILED'||attempt>=2){if(uncertain)error.uncertain=true;throw error;}
      await sleep(250*(attempt+1));
    }
  }
}
async function learningRequest(message,sender) {
  // Register ownership before the first await: cancellation during discovery
  // must not acknowledge a request that will subsequently still be submitted.
  const id=message.id,owner=sender.documentId||sender.url;
  if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))throw Error('INVALID_ID');
  if(!owner)throw Error('INVALID_SOURCE');
  if(learningCalls.has(id))throw Error('BUSY');
  const call={target:null,owner,cancelled:false};learningCalls.set(id,call);
  let target,page,boundDocument=sender.documentId,embeddedFrame=false;
  async function checkCurrent(){
    if(learningCalls.get(id)!==call||call.cancelled)throw Error('REQUEST_CANCELLED');
    if(page && (!globalThis.CindyChatService.samePage((await chrome.tabs.get(page.id)).url,page.url) || await network.document(page.id)!==boundDocument))throw Error('PAGE_CHANGED');
    // An embedded player can be removed or navigated while the top document stays put.
    if(embeddedFrame){const frame=await chrome.webNavigation.getFrame({tabId:page.id,frameId:sender.frameId}).catch(()=>null);if(!frame||frame.documentId!==sender.documentId||frame.errorOccurred)throw Error('PAGE_CHANGED');}
  }
  try {
    await restore;await checkCurrent();
    target=await discover();await checkCurrent();call.target=target;
    if(!target)throw Error(connectionState.lastError() || (await sessionStore.get('connection')).connection?.error || 'CINDY_DISCONNECTED');
    if(!target.learning)throw Error('UPDATE_CINDY_CHROME');
    const internal=sender.url?.startsWith(chrome.runtime.getURL(''));
    const request=globalThis.CindyLearning.validate(message.request);
    // Which tab asked: translation tasks follow the video per tab, not per browser.
    if(Number.isInteger(sender.tab?.id))request.view='tab:'+sender.tab.id+(Number.isSafeInteger(request.lane)?':lane'+request.lane:'');else delete request.view;
    delete request.lane;
    // The app's model favorites and recents are for the side panel's model menu only.
    if(['models','model-favorite'].includes(request.op)&&!fromSidePanel(sender.url))throw Error('INVALID_SOURCE');
    if(internal && request.op==='conversation' && request.scenario==='webpage-chat') {
      if(!fromSidePanel(sender.url) || !/^[a-f0-9-]{36}$/.test(message.chatId||''))throw Error('INVALID_SOURCE');
      // A chat without the page (the user took it off, or the tab has no webpage) is bound to nothing.
      if(message.pageless===true){request.source={url:'',title:''};}
      else{
        if(!Number.isInteger(message.tabId) || typeof message.documentId!=='string')throw Error('INVALID_SOURCE');
        page=await chrome.tabs.get(message.tabId);boundDocument=message.documentId;
        if(!globalThis.CindyChatService.samePage(page.url,request.source.url))throw Error('PAGE_CHANGED');
        await checkCurrent();
        request.source={url:page.url,title:(page.title||'').slice(0,500)};
      }
      // One Cindy task per side panel chat, whichever tab or page it continues on.
      call.panelTabId=page?.id??message.tabId??null;
      if(typeof message.onTabOpened==='function')call.onTabOpened=message.onTabOpened;
      request.view='page-chat:'+message.chatId;
    }
    // "Continue in Cindy" shows that chat's own task in the app.
    if(internal && request.op==='task' && (message.settings===true||message.reveal===true||message.sync===true||message.state===true||message.scope===true||message.media===true||message.warm===true||message.resume===true||message.app===true)) {
      if(!/^[a-f0-9-]{36}$/.test(message.chatId||''))throw Error('INVALID_SOURCE');
      request.view='page-chat:'+message.chatId;
      if(message.resume===true){call.panelTabId=Number.isInteger(message.tabId)?message.tabId:null;if(typeof message.onTabOpened==='function')call.onTabOpened=message.onTabOpened;}
    }
    // An answer from the side panel goes to that chat's own task, and only from the side panel.
    if(request.op==='answer'){
      if(!internal||!fromSidePanel(sender.url)||!/^[a-f0-9-]{36}$/.test(message.chatId||''))throw Error('INVALID_SOURCE');
      request.view='page-chat:'+message.chatId;
    }
    if(!internal) {
      // Besides the top document, only known video player frames may ask.
      const embedded=sender.frameId>0&&globalThis.CindySiteCaptions.embedded(sender.url);
      if(!sender.tab?.id || (sender.frameId!==0&&!embedded))throw Error('INVALID_SOURCE');
      page=await chrome.tabs.get(sender.tab.id);
      const documentId=await network.document(page.id);
      if(embedded){
        // The tab's top document is still verified; the frame answers for its own address.
        boundDocument=documentId;embeddedFrame=true;
        if(request.source.url&&new URL(request.source.url).origin!==new URL(sender.url).origin)throw Error('PAGE_CHANGED');
        request.source={...request.source,url:request.source.url||sender.url,title:(page.title||'').slice(0,500)};
      }else{
      // pushState keeps the initial sender URL; bind to document and live origin.
      if(sender.documentId!==documentId || new URL(page.url).origin!==new URL(sender.url).origin || (request.source.url&&request.source.url!==page.url))throw Error('PAGE_CHANGED');
      request.source={...request.source,url:page.url,title:(page.title||'').slice(0,500)};
      }
    }
    await checkCurrent();
    const started=Date.now();
    let deadline=started+globalThis.CindyLearning.learningRequestTimeout(request),lastProgress,tick=Date.now(),waited=0;
    // The browser's link to Cindy can be renewed under a request: the extension's worker restarted, or
    // Cindy or the plugin did. Cindy then refuses the request before reading it, so it is reconnected
    // and sent again; an answer already being written is read on over the new link.
    let renewals=0;
    const renew=async (error,starting)=>{
      if(error?.message!=='SESSION_CHANGED'||(starting&&error.uncertain)||renewals>=2)throw error;
      renewals++;
      if(bridge===target){bridge=null;closeBridgeSocket();}
      target=await discover();await checkCurrent();call.target=target;
      if(!target?.learning)throw error;
    };
    // A side panel chat that was answering when this worker stopped reads its run on by the same id;
    // nothing is sent again, so nothing is done twice.
    const attaching=message.attach===true&&internal&&request.op==='conversation'&&request.scenario==='webpage-chat';
    if(!attaching)for(;;){try{await learningFetch(target,'/learning/start',{id,request},()=>checkCurrent(),deadline);break;}catch(error){await renew(error,true);}}
    // A side panel answer is about the page as it was sent; the agent may then move the tab on.
    if(request.op==='conversation'&&request.scenario==='webpage-chat')page=null;
    while(Date.now()<deadline) {
      await checkCurrent();
      let result;
      try{result=await learningFetch(target,'/learning/result',{id},()=>checkCurrent(),deadline);}catch(error){await renew(error);continue;}
      if(result.done){
        if(call.readTabs?.size)quietly(()=>finishPanelReads(call));
        return result.result;
      }
      // While the run waits for the user's answer, this request waits too without using up its time,
      // for as long as the task itself allows (half an hour).
      {const at=Date.now();if(result.progress?.waiting===true&&waited<30*60*1000){deadline+=at-tick;waited+=at-tick;}tick=at;}
      // A side panel answer still at work keeps its request open, up to the limit for a running run.
      if(request.scenario==='webpage-chat'&&['model','generating'].includes(result.progress?.stage))
        deadline=Math.max(deadline,Math.min(Date.now()+globalThis.CindyLearning.learningTiming.transport*4,started+globalThis.CindyLearning.learningTiming.chatRunning));
      if(result.progress){const serialized=JSON.stringify(result.progress);if(serialized!==lastProgress){lastProgress=serialized;
        // The side panel follows its own requests (and streams the answer text); pages get theirs by document.
        if(typeof message.onProgress==='function')message.onProgress(result.progress);
        else if(internal)await chrome.runtime.sendMessage({type:'cindy-learning-progress',id,progress:result.progress}).catch(()=>{});
        else if(page)await chrome.tabs.sendMessage(page.id,{type:'cindy-learning-progress',id,progress:result.progress},{documentId:sender.documentId}).catch(()=>{});}}
      // Pushed updates wake this at once; the timed read is only a fallback then. Without push,
      // chat answers stream, so they are read more often than translations.
      const pushed=target.learningPush&&isBridgeSocketOpen(target);
      await waitLearning(id,pushed?1000:request.op==='conversation'&&request.scenario==='webpage-chat'?150:450);
    }
    throw Error('TIMEOUT');
  } catch(error) {
    if(['SESSION_CHANGED','BRIDGE_REQUEST_FAILED'].includes(error.message)&&bridge===target){bridge=null;closeBridgeSocket();await connectionState.markTransientLoss({error:error.message});}
    if(target)await learningFetch(target,'/learning/cancel',{id},()=>Promise.resolve(),Date.now()+5000).catch(()=>{});
    throw error;
  } finally {learningCalls.delete(id);learningWakes.delete(id);learningWoken.delete(id);}
}
// Side panel chats: run here so they outlive the panel. Requests carry the panel's identity.
const fromSidePanel=url=>typeof url==='string'&&url.replace(/\?tab=\d{1,12}$/,'')===chrome.runtime.getURL('sidepanel.html');
const chatSender=id=>({url:chrome.runtime.getURL('sidepanel.html'),documentId:'chat-'+id});
// The visible part of the tab a side panel chat is on, only when the user asks for it: a JPEG
// scaled down until it fits what Cindy accepts with a question.
async function captureForChat(tabId){
  const tab=await chrome.tabs.get(tabId);
  if(!tab?.active||!/^https?:/.test(tab.url||''))throw Error('SCREENSHOT_UNAVAILABLE');
  const win=await chrome.windows.get(tab.windowId);
  if(win.state==='minimized')throw Error('SCREENSHOT_UNAVAILABLE');
  const dataUrl=await chrome.tabs.captureVisibleTab(tab.windowId,{format:'png'});
  const bitmap=await createImageBitmap(await (await fetch(dataUrl)).blob());
  const max=globalThis.CindyLearning.imageMaxChars;
  const encode=async(width,quality)=>{
    const scale=Math.min(1,width/bitmap.width),w=Math.round(bitmap.width*scale),h=Math.round(bitmap.height*scale);
    const canvas=new OffscreenCanvas(w,h);canvas.getContext('2d').drawImage(bitmap,0,0,w,h);
    const bytes=new Uint8Array(await (await canvas.convertToBlob({type:'image/jpeg',quality})).arrayBuffer());
    let binary='';for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
    return {base64:btoa(binary),width:w,height:h};
  };
  try{
    let thumb='';
    for(const [edge,quality] of [[240,.6],[200,.5],[160,.45],[120,.4]]){thumb=(await encode(Math.round(edge*bitmap.width/Math.max(bitmap.width,bitmap.height)),quality)).base64;if(thumb.length<=24000)break;}
    for(const [width,quality] of [[1600,.75],[1400,.65],[1100,.6],[900,.5]]){
      const image=await encode(width,quality);
      if(image.base64.length<=max)return {...image,thumb,url:tab.url};
    }
  }finally{bitmap.close?.();}
  throw Error('SCREENSHOT_TOO_LARGE');
}
// A picture made smaller so several fit in one question: the same JPEG, narrower and lighter until
// it takes at most max characters of base64.
async function shrinkForChat(base64,max){
  const raw=atob(base64),bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
  const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}));
  try{
    const longest=Math.max(bitmap.width,bitmap.height);
    for(const [edge,quality] of [[1400,.7],[1200,.65],[1000,.6],[850,.55],[700,.5],[560,.45],[440,.4]]){
      const scale=Math.min(1,edge/longest),w=Math.max(1,Math.round(bitmap.width*scale)),h=Math.max(1,Math.round(bitmap.height*scale));
      const canvas=new OffscreenCanvas(w,h);canvas.getContext('2d').drawImage(bitmap,0,0,w,h);
      const out=new Uint8Array(await (await canvas.convertToBlob({type:'image/jpeg',quality})).arrayBuffer());
      let binary='';for(let i=0;i<out.length;i+=0x8000)binary+=String.fromCharCode(...out.subarray(i,i+0x8000));
      const smaller=btoa(binary);
      if(smaller.length<=max)return smaller;
    }
  }finally{bitmap.close?.();}
  throw Error('IMAGE_TOO_LARGE');
}
let chatConfigCache=null;
async function chatConfig(){
  if(chatConfigCache&&chatConfigCache.target===bridge&&bridge&&Date.now()-chatConfigCache.at<60000)return chatConfigCache.value;
  const answer=await learningRequest({id:crypto.randomUUID(),request:{op:'config'}},chatSender('config'));
  // A screenshot goes with a question only when this Cindy carries pictures to the plugin.
  const extra=[...(bridge?.learningImage?['learning-image-v1']:[]),...(bridge?.learningImages?['learning-images-v1']:[]),...(bridge?.learningAnswer?['learning-answer-v1']:[])];
  const value=answer&&typeof answer==='object'&&Array.isArray(answer.features)&&extra.length?{...answer,features:[...answer.features,...extra]}:answer;
  chatConfigCache={target:bridge,at:Date.now(),value};
  if(typeof value?.locale==='string')localizeMenus(value.locale);
  return value;
}
// Resolves with ok:true once Cindy took the cancel (or the request was not running), ok:false when it
// could not be told: the side panel says so instead of claiming the run stopped.
async function cancelLearning(id){
  const call=learningCalls.get(id);if(!call)return {ok:true};
  call.cancelled=true;if(!call.target)return {ok:true};
  try{const r=await learningFetch(call.target,'/learning/cancel',{id},()=>Promise.resolve(),Date.now()+5000);return {ok:r?.ok!==false||r?.error==='REQUEST_EXPIRED'};}
  catch(error){return {ok:error?.message==='REQUEST_EXPIRED'};}
}
const chatService=globalThis.CindyChatService.create({chrome,capture:captureForChat,transcript:videoTranscriptText,pdfText:pdfTabText,shrink:shrinkForChat,
  request:(message,id)=>learningRequest({...message,id},chatSender(id)).catch(e=>({ok:false,error:e.message||'MODEL_UNAVAILABLE'})),
  cancel:cancelLearning,config:chatConfig,connection:()=>bridge,restoreTabs:globalThis.CindyExtensionUpdate.restoreTabs,
  openTask:async(taskId,tabId,{device,message}={})=>{
    const source=Number.isInteger(tabId)?await chrome.tabs.get(tabId).catch(()=>null):null;
    const from=source?{openerTabId:source.id,windowId:source.windowId,index:source.index+1}:{};
    const at=[message&&'message='+encodeURIComponent(message),device&&'device='+encodeURIComponent(device)].filter(Boolean).join('&');
    return chrome.tabs.create({url:'cindy://session/'+encodeURIComponent(taskId)+(at&&'?'+at),...from});
  }});
const extensionUpdate=globalThis.CindyExtensionUpdate.create({
  chrome,load:chatService.load,notify:chatService.notifyUpdate,tabs:chatService.updateTabs,idlePanelTabs:chatService.idlePanelTabs,
  blocked:()=>pageJobActive||wsJobPending||targets.size>0||agentMarkUntil.size>0||learningCalls.size>0||chatService.updateBlocked(),
});
chrome.runtime.onConnect?.addListener(port=>{
  if(port.sender?.id!==chrome.runtime.id||!fromSidePanel(port.sender.url)||port.name!=='cindy-chat')return;
  chatService.connect(port);
  port.onDisconnect.addListener(()=>{
    if(extensionUpdate.pending)setTimeout(extensionUpdate.check,750);
  });
});
chrome.tabs.onRemoved?.addListener(id=>{
  chatService.tabClosed(id).catch(()=>{});
  chrome.storage.session?.remove('cindyReadingPosition:'+id).catch(()=>{});
});
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(sender.id!==chrome.runtime.id)return;
  if(message?.type==='cindy-selection'&&sender.tab?.id!=null&&sender.frameId===0) {
    // Only a tab whose side panel is open has its selection passed on.
    if(panelTabs.has(sender.tab.id))chatService.selection(sender.tab.id,typeof message.text==='string'?message.text:'').catch(()=>{});
    reply({ok:true});return;
  }
  if(message?.type==='cindy-ask-selection'&&sender.tab?.id!=null&&chrome.sidePanel) {
    // Open first, while the click still counts as the user gesture Chrome requires.
    const opened=openPanel(sender.tab.id);
    chatService.quote(sender.tab,typeof message.text==='string'?message.text:'').catch(()=>{});
    opened.then(()=>reply({ok:true}),()=>reply({ok:false}));return true;
  }
  if(message?.type==='cindy-open-sidepanel'&&sender.tab?.id!=null&&chrome.sidePanel) {
    // Open first, while the page click still counts as the user gesture Chrome requires.
    const view=message.view==='settings'?'settings':null;
    // A panel that is about to load reads the requested view; one already open gets the message.
    chrome.storage.session?.set({sidepanelView:view}).catch(()=>{});
    openPanel(sender.tab.id).then(()=>{
      chrome.runtime.sendMessage({type:'cindy-sidepanel-view',view}).catch(()=>{});reply({ok:true});
    },()=>reply({ok:false}));return true;
  }
  if(message?.type==='cindy-open-options') {
    chrome.runtime.openOptionsPage().then(()=>reply({ok:true}),()=>reply({ok:false}));return true;
  }
  if(message?.type==='cindy-agent-tab'&&sender.tab?.id!=null) {
    loadAgentTabs().then(set=>reply({opened:set.has(sender.tab.id)}),()=>reply({opened:false}));return true;
  }
  if(message?.type==='cindy-observing-tab'&&sender.frameId===0&&sender.tab?.id!=null){
    panelWork.observing(sender.tab.id,sender.documentId,sender.url);
    reply({ok:true});return;
  }
  if(message?.type==='cindy-user-took-over'&&sender.tab?.id!=null) {
    userTookOver(sender.tab.id,true).then(()=>reply({ok:true}),()=>reply({ok:false}));return true;
  }
  if(message?.type==='cindy-open-agent-task'&&sender.frameId===0&&sender.tab?.id!=null) {
    openAgentTask(sender.tab.id).then(reply,()=>reply({ok:false,error:'OPEN_TASK_FAILED'}));return true;
  }
  if(message?.type==='cindy-stop-panel-agent'&&sender.frameId===0&&sender.tab?.id!=null) {
    const tabId=sender.tab.id;
    chatService.stopOn(tabId).then(stopped=>{if(stopped)markAgentTab(tabId,'clear',null);reply({ok:stopped});},()=>reply({ok:false}));return true;
  }
  if(message?.type==='cindy-ui-locale'&&typeof message.locale==='string') {
    reply({ok:true});return;
  }
  if(message?.type==='cindy-learning') {
    learningRequest(message,sender).then(reply).catch(e=>reply({ok:false,error:e.message,...(e.message==='ADDRESS_UNVERIFIED'?{reason:e.reason}: {})}));return true;
  }
  if(message?.type==='cindy-cancel') {
    const call=learningCalls.get(message.id);
    if(call && call.owner===(sender.documentId||sender.url)) {call.cancelled=true;if(call.target)learningFetch(call.target,'/learning/cancel',{id:message.id},()=>Promise.resolve(),Date.now()+5000).catch(()=>{});}
    reply({ok:true});return;
  }
});
async function openOnTab(tabId,action='open') {
  let failed=false,current=true;
  const navigated=(id,change)=>{
    if(id===tabId&&(change.status==='loading'||change.url))current=false;
  };
  chrome.tabs.onUpdated?.addListener(navigated);
  try {
    try {await chrome.tabs.sendMessage(tabId,{type:'cindy-ui',action});}
    catch {failed=true;}
    // Neither late success nor late failure may overwrite the new page's badge.
    if(!current)return;
    // Page failures belong to this tab, not the shared Cindy connection.
    // null removes the override so a real disconnection warning remains visible.
    await chrome.action.setBadgeText({tabId,text:failed?'!':null}).catch(()=>{});
  } finally {chrome.tabs.onUpdated?.removeListener(navigated);}
}
chrome.tabs.onUpdated?.addListener((tabId,change)=>{
  if(panelWork.rearranged(tabId,change))quietly(()=>userTookOver(tabId));
  if(change.status==='complete')remarkLoadedTab(tabId);
  if(change.status==='loading'||change.url) {
    // Navigation/refresh replaces the document that could not receive the click. Cindy's own badge stays.
    const text=agentMarkUntil.has(tabId)?'AI':restingBadge(tabId);
    chrome.action.setBadgeText({tabId,text}).catch(()=>{});
    if(text===null&&agentTabs===null){
      loadAgentTabs().then(set=>{if(set.has(tabId)&&!agentMarkUntil.has(tabId))chrome.action.setBadgeText({tabId,text:'AI'}).catch(()=>{});}).catch(()=>{});
    }
  }
});
// Right-click entries, grouped by Chrome under "Cindy": ask in the side panel (the selection comes
// along as a quote) or translate, in the browser's language.
// They speak Cindy's language, like the side panel; before Cindy has said which, Chrome's.
const menuTitles=zh=>({'cindy-ask-selection':zh?'问 Cindy：“%s”':'Ask Cindy about “%s”','cindy-ask-page':zh?'问问这个网页':'Ask Cindy about this page',
  'cindy-selection':zh?'翻译选中文字':'Translate the selection','cindy-page':zh?'翻译此网页':'Translate this page'});
let menuLocale=null;
function localizeMenus(locale){
  if(!chrome.contextMenus||typeof locale!=='string'||locale===menuLocale)return;
  menuLocale=locale;chrome.storage.local.set({cindyMenuLocale:locale}).catch(()=>{});
  for(const [id,title] of Object.entries(menuTitles(locale.startsWith('zh'))))chrome.contextMenus.update(id,{title}).catch?.(()=>{});
}
if(chrome.contextMenus) {
  chrome.runtime.onInstalled.addListener(async()=>{
    const saved=(await chrome.storage.local.get('cindyMenuLocale').catch(()=>({}))).cindyMenuLocale;
    const titles=menuTitles((typeof saved==='string'?saved:chrome.i18n?.getUILanguage?.()||'').toLowerCase().startsWith('zh'));
    chrome.contextMenus.removeAll(()=>{
      if(chrome.sidePanel){
        chrome.contextMenus.create({id:'cindy-ask-selection',title:titles['cindy-ask-selection'],contexts:['selection']});
        chrome.contextMenus.create({id:'cindy-ask-page',title:titles['cindy-ask-page'],contexts:['page']});
      }
      chrome.contextMenus.create({id:'cindy-selection',title:titles['cindy-selection'],contexts:['selection']});
      chrome.contextMenus.create({id:'cindy-page',title:titles['cindy-page'],contexts:['page']});
    });
  });
  chrome.contextMenus.onClicked.addListener((info,tab)=>{
    if(tab?.id==null)return;
    if(info.menuItemId==='cindy-ask-selection'||info.menuItemId==='cindy-ask-page'){
      // Open first, while the click still counts as the user gesture Chrome requires.
      openPanel(tab.id).catch(()=>{});
      if(info.menuItemId==='cindy-ask-selection'&&typeof info.selectionText==='string'&&info.selectionText.trim())chatService.quote(tab,info.selectionText).catch(()=>{});
      return;
    }
    openOnTab(tab.id,info.menuItemId==='cindy-selection'?'selection':'translate-page');
  });
}
// Native Chrome panel, opened per tab: it belongs to the tab it was opened on, so other tabs and new
// tabs start without it, and clicking the toolbar icon (or the shortcut) again closes it.
// Page tools remain available from the panel and context menu.
const panelTabs=new Set();
const savePanelTabs=()=>chrome.storage.session?.set({sidepanelTabs:[...panelTabs]}).catch(()=>{});
chrome.storage.session?.get('sidepanelTabs').then(r=>{for(const id of r?.sidepanelTabs||[])if(Number.isInteger(id))panelTabs.add(id);}).catch(()=>{});
if(chrome.sidePanel){
  chrome.sidePanel.setPanelBehavior?.({openPanelOnActionClick:false}).catch(()=>{});
  chrome.sidePanel.setOptions?.({enabled:false}).catch(()=>{});
  chrome.sidePanel.onOpened?.addListener(info=>{if(info?.tabId!=null){panelTabs.add(info.tabId);savePanelTabs();}});
  chrome.sidePanel.onClosed?.addListener(info=>{if(info?.tabId!=null&&panelTabs.delete(info.tabId))savePanelTabs();});
}
chrome.tabs.onRemoved?.addListener(id=>{if(panelTabs.delete(id))savePanelTabs();});
// Both calls start in the same turn, so the click still counts as the user gesture Chrome requires.
function openPanel(tabId){
  chrome.sidePanel.setOptions({tabId,path:'sidepanel.html?tab='+tabId,enabled:true}).catch(()=>{});
  return chrome.sidePanel.open({tabId}).then(()=>{panelTabs.add(tabId);savePanelTabs();});
}
function togglePanel(tab){
  if(tab?.id==null)return;
  if(!chrome.sidePanel){openOnTab(tab.id);return;}
  if(panelTabs.has(tab.id)&&chrome.sidePanel.close){
    panelTabs.delete(tab.id);savePanelTabs();
    chrome.sidePanel.close({tabId:tab.id}).catch(()=>chrome.sidePanel.setOptions({tabId:tab.id,enabled:false}).catch(()=>{}));
    return;
  }
  openPanel(tab.id).catch(()=>{});
}
chrome.action.onClicked?.addListener(togglePanel);
// Toolbar icon follows the browser's light or dark appearance, reported by open pages.
let actionScheme=null; // unknown after a worker restart: the first report always applies
chrome.runtime.onMessage.addListener((m,sender)=>{
  if(m?.type!=='cindy-color-scheme'||sender.id!==chrome.runtime.id||typeof m.dark!=='boolean')return;
  const scheme=m.dark?'dark':'light';if(scheme===actionScheme)return;actionScheme=scheme;
  chrome.action.setIcon?.({path:{16:`icons/action-${scheme}-16.png`,24:`icons/action-${scheme}-24.png`,32:`icons/action-${scheme}-32.png`}})?.catch?.(()=>{});
});
// One shortcut opens Cindy on the tab and closes it again (2026-12-10: ⌘D on a Mac, decision from the user,
// taking it over from Chrome's bookmark shortcut while Chrome is in front). The command has a new name so
// an existing install gets the new suggested key; the old name is still understood.
const PANEL_COMMANDS=new Set(['toggle-cindy','open-cindy']);
chrome.commands?.onCommand.addListener(async (command,given)=>{
  if(PANEL_COMMANDS.has(command)&&chrome.sidePanel&&given?.id!=null){togglePanel(given);return;}
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  if(PANEL_COMMANDS.has(command)&&chrome.sidePanel&&tab?.id!=null)togglePanel(tab);
  else if(tab?.id)openOnTab(tab.id,command==='translate-page'?'translate-page':'open');
});

// Captions some sites publish outside text tracks. Authorized like every other
// caption read, and the site comes from the asking document, never from the message.
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if(m?.type!=='cindy-site-captions'||sender.id!==chrome.runtime.id||!sender.tab?.id)return;
  (async()=>{
    await learningRequest({id:crypto.randomUUID(),request:{op:'config'}},sender);
    const helper=globalThis.CindySiteCaptions,tab=await chrome.tabs.get(sender.tab.id),site=helper.site(sender.url);
    if(!site||(sender.frameId!==0&&!helper.embedded(sender.url)))return {ok:true,tracks:[],cues:[]};
    const id=m.id||(site==='dailymotion'?(new URL(sender.url).searchParams.get('video')||tab.url.match(/\/video\/([a-z0-9]+)/i)?.[1]):undefined);
    const out=await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[sender.documentId]},world:'MAIN',func:helper.read,args:[site,{id,track:m.track,target:m.target}]});
    const result=out?.[0]?.result;
    if(!result?.ok)throw Error(result?.error||'SUBTITLE_UNAVAILABLE');
    let cues=[];try{cues=helper.cues(result,globalThis.CindyLearning.parseSubtitles);}catch(e){throw Error(e.message==='SUBTITLE_TOO_LARGE'?e.message:'SUBTITLE_RESPONSE_INVALID');}
    return {ok:true,cues,tracks:result.tracks||[],chosen:result.chosen,language:result.language,videoId:result.videoId};
  })().then(reply).catch(e=>reply({ok:false,error:e.message,...(e.message==='ADDRESS_UNVERIFIED'?{reason:e.reason}:{})}));return true;
});
chrome.runtime.onMessage.addListener((m,sender)=>{
  if(m?.type!=='cindy-frame-video'||sender.id!==chrome.runtime.id||!sender.tab?.id||sender.frameId!==0)return;
  // Exactly one player frame: the top document picked it, the address must match a direct child frame.
  (async()=>{
    let src;try{src=new URL(m.src).href;}catch{return;}
    if(!globalThis.CindySiteCaptions.embedded(src))return;
    const frames=(await chrome.webNavigation.getAllFrames({tabId:sender.tab.id}))||[];
    const target=frames.find(f=>f.parentFrameId===0&&f.url===src);
    if(target)await chrome.tabs.sendMessage(sender.tab.id,{type:'cindy-ui',action:'video',frame:true},{frameId:target.frameId});
  })().catch(()=>{});
});

// YouTube exposes timed caption metadata through its own player. Read only this
// fixed field; no arbitrary page JavaScript and no cookies leave the browser.
// The caption tracks of the YouTube video in this document, read from the player (no click, no request).
function readYoutubeTracks() {
  const p=document.querySelector('#movie_player');
  const u=new URL(location.href);
  const expectedId=u.searchParams.get('v')||u.pathname.match(/\/(?:embed|shorts)\/([\w-]{1,48})/)?.[1]||null;
  const matchesVideo=res=>res&&(!expectedId||!res.videoDetails?.videoId||res.videoDetails.videoId===expectedId);
  const playerRes=p?.getPlayerResponse?.();
  const response=matchesVideo(playerRes)?playerRes:matchesVideo(globalThis.ytInitialPlayerResponse)?globalThis.ytInitialPlayerResponse:null;
  if(!response)return {stale:!!(playerRes||globalThis.ytInitialPlayerResponse),tracks:[]};
  const renderer=response?.captions?.playerCaptionsTracklistRenderer;
  const audio=(renderer?.audioTracks||[])[renderer?.defaultAudioTrackIndex||0];
  // The original audio is marked audioIsDefault in the streaming formats (e.g. "en-US.4").
  const original=(response?.streamingData?.adaptiveFormats||[]).find(f=>f?.audioTrack?.audioIsDefault)?.audioTrack?.id;
  let current=null;try{const c=p?.getOption?.('captions','track');if(c?.languageCode&&!c.translationLanguage)current={language:c.languageCode,kind:c.kind||null};}catch{}
  return {tracks:(renderer?.captionTracks||[]).slice(0,60).map(t=>({url:new URL(t.baseUrl,location.href).href,language:t.languageCode,kind:t.kind})),defaultIndex:audio?.defaultCaptionTrackIndex,
    audioLanguage:typeof original==='string'?original.split('.')[0]:null,current};
}
// A question about a YouTube video in the side panel reads its captions: the track YouTube would pick
// for the spoken language, one timed line each. Nothing on the page is clicked or opened.
async function youtubeTranscriptText(tabId) {
  const tab=await chrome.tabs.get(tabId);let address;
  try{address=new URL(tab.url);}catch{return null;}
  if(!/(^|\.)youtube\.com$/.test(address.hostname)||!(address.pathname==='/watch'||address.pathname.startsWith('/shorts/')))return null;
  const documentId=await network.document(tab.id);
  const result=await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[documentId]},world:'MAIN',func:readYoutubeTracks});
  const read=result?.[0]?.documentId===documentId?result[0].result:null;
  if(!read||read.stale||!read.tracks?.length)return null;
  const track=globalThis.CindyLearning.youtubeCaptionTrack(read.tracks,undefined,read.defaultIndex,{audioLanguage:read.audioLanguage,current:read.current});
  if(!track)return null;
  const url=new URL(track.url);
  if(url.protocol!=='https:'||!/(^|\.)(youtube|youtube-nocookie)\.com$/.test(url.hostname)||url.pathname!=='/api/timedtext'||url.username||url.password)return null;
  url.searchParams.set('fmt','json3');
  let cues=[];
  try{cues=await fetchYoutubeCaptions(url.href);}catch{}
  if(!cues.length){
    const viaPlayer=await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[documentId]},world:'MAIN',func:readPlayerTimedtext,args:[track.language,null,track.kind||null]}).catch(()=>null);
    const text=viaPlayer?.[0]?.documentId===documentId&&viaPlayer[0].result?.ok===true?viaPlayer[0].result.text:null;
    if(typeof text==='string'){try{cues=parseYoutubeCaptions(text);}catch{}}
  }
  if(!cues.length||(await chrome.tabs.get(tab.id)).url!==tab.url)return null;
  return transcriptLines(cues,track.language);
}
// Timed caption lines for the side panel, up to 16,000 characters.
function transcriptLines(cues,language){
  const stamp=seconds=>{const s=Math.max(0,Math.floor(seconds)),h=Math.floor(s/3600),m=Math.floor(s%3600/60),r=String(s%60).padStart(2,'0');return h?h+':'+String(m).padStart(2,'0')+':'+r:m+':'+r;};
  let text='',truncated=false;
  for(const cue of cues){const line='['+stamp(cue.start)+'] '+String(cue.text||'').replace(/\s+/g,' ').trim()+'\n';if(text.length+line.length>16000){truncated=true;break;}text+=line;}
  return text?{text,language:language||null,truncated}:null;
}
// Bilibili, Dailymotion and TikTok captions for the side panel, read by the same page function the
// subtitle feature uses (the page's own login and CORS; caption addresses checked against each site).
async function siteTranscriptText(tabId){
  const helper=globalThis.CindySiteCaptions,tab=await chrome.tabs.get(tabId),site=helper.site(tab.url);
  if(!site)return null;
  let address;try{address=new URL(tab.url);}catch{return null;}
  const id=site==='dailymotion'?address.pathname.match(/\/video\/([a-z0-9]{1,24})/i)?.[1]:site==='tiktok'?address.pathname.match(/\/video\/(\d{1,24})/)?.[1]:undefined;
  if(site!=='bilibili'&&!id)return null;
  if(site==='bilibili'&&!/^\/(video|bangumi\/play)\//.test(address.pathname))return null;
  const documentId=await network.document(tab.id);
  const out=await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[documentId]},world:'MAIN',func:helper.read,args:[site,{id}]});
  const result=out?.[0]?.documentId===documentId?out[0].result:null;
  if(!result?.ok)return null;
  let cues=[];try{cues=helper.cues(result,globalThis.CindyLearning.parseSubtitles);}catch{return null;}
  if(!cues.length||(await chrome.tabs.get(tab.id)).url!==tab.url)return null;
  // A site can hand back another video's captions (Bilibili does for some videos): captions that run
  // well past the end of the video playing here are not its own.
  const playing=await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[documentId]},world:'MAIN',func:()=>{const durations=[...document.querySelectorAll('video')].map(v=>v.duration).filter(d=>Number.isFinite(d)&&d>0);return durations.length?Math.max(...durations):null;}}).catch(()=>null);
  const duration=playing?.[0]?.documentId===documentId?playing[0].result:null;
  if(Number.isFinite(duration)&&Math.max(...cues.map(c=>c.end||c.start||0))>duration*1.1+10)return null;
  return transcriptLines(cues,result.language);
}
// Captions go only with the video whose page was just read: autoplay may have moved the tab on.
async function videoTranscriptText(tabId,expectedUrl){
  if(expectedUrl&&(await chrome.tabs.get(tabId)).url!==expectedUrl)return null;
  const captions=await youtubeTranscriptText(tabId)||await siteTranscriptText(tabId);
  if(captions&&expectedUrl&&(await chrome.tabs.get(tabId)).url!==expectedUrl)return null;
  return captions;
}
// A PDF tab's text for a side panel question, read in an offscreen document with the bundled pdf.js.
// Two questions at once share one document: Chrome allows a single offscreen document, so a failed
// create is fine when another call made it meanwhile.
let pdfReaderReady=null;
async function pdfReader(){
  if(await chrome.offscreen.hasDocument?.())return;
  pdfReaderReady??=chrome.offscreen.createDocument({url:'pdf-reader.html',reasons:['WORKERS'],justification:'Read the text of a PDF the user asks about in the side panel'})
    .catch(async error=>{if(!(await chrome.offscreen.hasDocument?.()))throw error;})
    .finally(()=>{pdfReaderReady=null;});
  await pdfReaderReady;
}
async function pdfTabText(url,budget=18000){
  if(!chrome.offscreen)return null;
  await pdfReader();
  const result=await withDeadline(chrome.runtime.sendMessage({target:'cindy-pdf-reader',url,budget}),45000,Error('PDF_TIMEOUT'));
  return result?.ok&&result.text?result:null;
}
async function fetchYoutubeCaptions(url) {
  let response,data;
  try {
    response=await fetch(url,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw Error('SUBTITLE_UNAVAILABLE');
    if(!response.body)throw Error('SUBTITLE_EMPTY');
    const reader=response.body.getReader(),parts=[];let bytes=0;
    try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>2000000)throw Error('SUBTITLE_TOO_LARGE');parts.push(value);}}finally{await reader.cancel().catch(()=>{});}
    data=new Uint8Array(bytes);let at=0;for(const part of parts){data.set(part,at);at+=part.length;}
  } catch(e) {
    if(['SUBTITLE_UNAVAILABLE','SUBTITLE_EMPTY','SUBTITLE_TOO_LARGE'].includes(e.message))throw e;
    throw Error(['TimeoutError','AbortError'].includes(e.name)?'SUBTITLE_TIMEOUT':'SUBTITLE_FETCH_FAILED');
  }
  return parseYoutubeCaptions(new TextDecoder().decode(data));
}
function parseYoutubeCaptions(text) {
  if(!text.trim())throw Error('SUBTITLE_EMPTY');
  let parsed;
  try{parsed=JSON.parse(text);}catch{throw Error('SUBTITLE_RESPONSE_INVALID');}
  if(!parsed||!Array.isArray(parsed.events))throw Error('SUBTITLE_RESPONSE_INVALID');
  const cues=globalThis.CindyLearning.youtubeSubtitles(parsed);
  if(!cues.length)throw Error('SUBTITLE_EMPTY');
  return cues;
}
// YouTube's timedtext endpoint answers an extension's own request with an empty 200: it now
// requires the proof-of-origin token (`pot`) that only the page's player attaches. Runs in the
// verified video document: ask the player for the wanted track, read the URL of the request the
// player itself makes, fetch that same-origin URL with fmt=json3 and no cookies, then restore the
// player's caption state. Fixed function, no page code is evaluated.
function readPlayerTimedtext(languageCode,tlang,kind) {
  return (async()=>{
    const player=document.querySelector('#movie_player');
    if(!player||typeof player.setOption!=='function'||typeof player.getOption!=='function')return {ok:false,error:'PLAYER_API_UNAVAILABLE'};
    let before=null,loaded=true;
    try{before=player.getOption('captions','track');}catch{loaded=false;}
    if(!loaded){try{player.loadModule('captions');}catch{return {ok:false,error:'PLAYER_API_UNAVAILABLE'};}}
    let observer,timer;
    const request=new Promise(resolve=>{
      observer=new PerformanceObserver(list=>{
        // The player may also be fetching the track it shows on its own (YouTube remembers the last
        // caption language), so only the request for the track asked for counts.
        const wanted=name=>{try{const u=new URL(name);return u.pathname==='/api/timedtext'&&u.searchParams.has('pot')&&u.searchParams.get('lang')===languageCode&&(kind?u.searchParams.get('kind')===kind:!u.searchParams.get('kind'));}catch{return false;}};
        for(const entry of list.getEntries())if(wanted(entry.name)){if(typeof clearTimeout==='function')clearTimeout(timer);observer.disconnect();resolve(entry.name);return;}
      });
      observer.observe({type:'resource',buffered:false});
      timer=setTimeout(()=>{observer.disconnect();resolve(null);},6000);
    });
    let name=null;
    try{
      // The same track is served from cache without a new request: switch it off first.
      if(before?.languageCode===languageCode)player.setOption('captions','track',{});
      // kind distinguishes the manual track from the auto-generated one in the same language.
      player.setOption('captions','track',{languageCode,...(kind?{kind}:{})});
      name=await request;
    }catch{return {ok:false,error:'PLAYER_API_UNAVAILABLE'};}
    finally{
      if(typeof clearTimeout==='function')clearTimeout(timer);observer?.disconnect();
      try{
        if(before?.languageCode)player.setOption('captions','track',{languageCode:before.languageCode,...(before.kind?{kind:before.kind}:{})});
        else player.setOption('captions','track',{});
        if(!loaded)player.unloadModule?.('captions');
      }catch{}
    }
    if(!name)return {ok:false,error:'SUBTITLE_UNAVAILABLE'};
    let url;
    try{url=new URL(name);}catch{return {ok:false,error:'INVALID_SUBTITLE_SOURCE'};}
    if(url.protocol!=='https:'||!/(^|\.)(youtube|youtube-nocookie)\.com$/.test(url.hostname)||url.pathname!=='/api/timedtext'||url.username||url.password)return {ok:false,error:'INVALID_SUBTITLE_SOURCE'};
    url.searchParams.set('fmt','json3');
    url.searchParams.delete('tlang'); // the user's auto-translate setting must not replace the source language
    let text;
    try{
      const response=await fetch(url.href,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(15000)});
      if(!response.ok)return {ok:false,error:'SUBTITLE_UNAVAILABLE'};
      text=await response.text();
    }catch(e){return {ok:false,error:['TimeoutError','AbortError'].includes(e.name)?'SUBTITLE_TIMEOUT':'SUBTITLE_FETCH_FAILED'};}
    if(text.length>2000000)return {ok:false,error:'SUBTITLE_TOO_LARGE'};
    // YouTube's machine translation of the same track: shown instantly until Cindy's translation lands.
    let machineText=null;
    if(tlang&&/^[A-Za-z-]{2,12}$/.test(tlang)){try{url.searchParams.set('tlang',tlang);const r=await fetch(url.href,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(15000)});if(r.ok){const t=await r.text();if(t.length<=2000000)machineText=t;}}catch{}}
    return {ok:true,text,machineText};
  })();
}
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if(m?.type!=='cindy-captions'||sender.id!==chrome.runtime.id)return;
  (async()=>{
    await learningRequest({id:crypto.randomUUID(),request:{op:'config'}},sender);
    const tab=await chrome.tabs.get(sender.tab.id),topDocument=await network.document(tab.id),embedded=sender.frameId>0&&globalThis.CindySiteCaptions.embedded(sender.url),documentId=embedded?sender.documentId:topDocument;
    if(!/(^|\.)(youtube|youtube-nocookie)\.com$/.test(new URL(embedded?sender.url:tab.url).hostname))return {ok:true,cues:[]};
    const result=await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[documentId]},world:'MAIN',func:readYoutubeTracks});
    const read=result?.[0]?.documentId===documentId?result[0].result:null;
    // During YouTube SPA transitions, #movie_player can briefly return the previous video's
    // response. Report SUBTITLE_UNAVAILABLE so content.js retries instead of clicking DOM
    // transcript controls on stale markup (which returns PAGE_CHANGED and stops retries).
    if(read&&!Array.isArray(read)&&read.stale)throw Error('SUBTITLE_UNAVAILABLE');
    const tracks=Array.isArray(read)?read:read?.tracks||[];
    let track=globalThis.CindyLearning.youtubeCaptionTrack(tracks,m.language,Array.isArray(read)?undefined:read?.defaultIndex,Array.isArray(read)?{}:{audioLanguage:read?.audioLanguage,current:read?.current});
    // An embedded player omits the audio language: never settle for the target language while another track exists.
    if(embedded&&track&&globalThis.CindyLearning.sameLanguage(track.language,m.target))track=tracks[globalThis.CindyLearning.pickCaptionTrack(tracks,{target:m.target})]||track;
    let cues=[],sourceError,machine=[];
    const tlang=globalThis.CindyLearning.youtubeTranslationLanguage(m.target);
    if(track){
      const url=new URL(track.url);
      if(url.protocol!=='https:'||!/(^|\.)(youtube|youtube-nocookie)\.com$/.test(url.hostname)||url.pathname!=='/api/timedtext'||url.username||url.password)throw Error('INVALID_SUBTITLE_SOURCE');
      url.searchParams.set('fmt','json3');
      try{cues=await fetchYoutubeCaptions(url.href);if(cues.length&&!globalThis.CindyLearning.captionsMatchLanguage(cues,track.language)){cues=[];throw Error('SUBTITLE_LANGUAGE_MISMATCH');}if(tlang){try{const u=new URL(url.href);u.searchParams.set('tlang',tlang);machine=await fetchYoutubeCaptions(u.href);}catch{}}}catch(e){
        if(!['SUBTITLE_EMPTY','SUBTITLE_RESPONSE_INVALID','SUBTITLE_UNAVAILABLE','SUBTITLE_TIMEOUT','SUBTITLE_FETCH_FAILED','SUBTITLE_LANGUAGE_MISMATCH'].includes(e.message))throw e;
        sourceError=e;
      }
    }
    if(!cues.length&&track){
      const viaPlayer=await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[documentId]},world:'MAIN',func:readPlayerTimedtext,args:[track.language,tlang,track.kind||null]});
      if(viaPlayer?.[0]?.documentId!==documentId)throw Error('PAGE_CHANGED');
      const read=viaPlayer[0].result;
      if(read?.ok===true&&typeof read.text==='string'){
        if(typeof read.machineText==='string'){try{machine=parseYoutubeCaptions(read.machineText);}catch{machine=[];}}
        try{cues=parseYoutubeCaptions(read.text);if(cues.length&&!globalThis.CindyLearning.captionsMatchLanguage(cues,track.language)){cues=[];machine=[];sourceError=Error('SUBTITLE_LANGUAGE_MISMATCH');}}catch(e){
          if(!['SUBTITLE_EMPTY','SUBTITLE_RESPONSE_INVALID'].includes(e.message))throw e;
          sourceError=e;
        }
      }else if(read?.error==='SUBTITLE_TOO_LARGE')throw Error('SUBTITLE_TOO_LARGE');
    }
    if(!cues.length){
      const fallback=await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[documentId]},world:'MAIN',func:globalThis.CindyYoutubeTranscript.read,args:[tab.url,track?{languageCode:track.language,kind:track.kind||null}:null]});
      if(fallback?.[0]?.documentId!==documentId)throw Error('PAGE_CHANGED');
      const transcript=fallback[0].result;
      if(!transcript?.ok)throw Error(transcript?.error==='SUBTITLE_UNAVAILABLE'?sourceError?.message||'SUBTITLE_UNAVAILABLE':transcript?.error||'SUBTITLE_UNAVAILABLE');
      cues=transcript.cues;
      // Never translate a transcript in another language than the chosen track.
      if(track&&cues.length&&!globalThis.CindyLearning.captionsMatchLanguage(cues,track.language))throw Error('SUBTITLE_LANGUAGE_MISMATCH');
      if(!cues.length&&sourceError)throw sourceError;
    }
    await learningRequest({id:crypto.randomUUID(),request:{op:'config'}},sender);
    if((await chrome.tabs.get(tab.id)).url!==tab.url)throw Error('PAGE_CHANGED');
    return {ok:true,cues,language:track?.language,machine:cues.length?machine:[]};
  })().then(reply).catch(e=>reply({ok:false,error:e.message,...(e.message==='ADDRESS_UNVERIFIED'?{reason:e.reason}: {})}));return true;
});

// Resume only the user's subtitle panel on the same tab and exact URL after reload.
// No page storage, cross-tab inheritance or bypass of learningRequest authorization.
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if(!['cindy-video-state','cindy-video-resume'].includes(m?.type)||sender.id!==chrome.runtime.id||!sender.tab?.id||sender.frameId!==0)return;
  (async()=>{
    const tab=await chrome.tabs.get(sender.tab.id);
    if(new URL(tab.url).origin!==new URL(sender.url).origin||await network.document(tab.id)!==sender.documentId)return {enabled:false};
    const key='cindy-video-'+tab.id;
    if(m.type==='cindy-video-state'){
      if(typeof m.enabled!=='boolean')return {enabled:false};
      if(await network.document(tab.id)!==sender.documentId)return {enabled:false};
      const marker=m.enabled?await videoIdentity(tab.url):null;
      if(m.enabled&&!marker)return {enabled:false};
      await sessionStore.set({[key]:marker});return {enabled:m.enabled};
    }
    const saved=(await sessionStore.get(key))[key];
    const marker=await videoIdentity(tab.url);
    if(!marker||saved!==marker){if(saved)await sessionStore.set({[key]:null});return {enabled:false};}
    return {enabled:true};
  })().then(reply).catch(()=>reply({enabled:false}));return true;
});
chrome.tabs.onRemoved.addListener(id=>{clearTimeout(agentMarkTimers.get(id));agentMarkTimers.delete(id);agentMarkUntil.delete(id);agentMarkHidden.delete(id);agentMarkTasks.delete(id);const key='cindy-video-'+id;if(sessionStore.remove)sessionStore.remove(key).catch(()=>{});else delete memory[key];});

void extensionUpdate.check();
chain();
