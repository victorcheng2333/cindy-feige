'use strict';
// The extension's options page: optional abilities the user turns on with a click, which is the only
// way Chrome lets an extension gain an optional permission. Copy follows Cindy's interface language
// (asked from Cindy like the extension's other pages), never the browser's; English until Cindy answers
// or when it cannot be reached.
const COPY = {
  'zh-CN': {
    groupTitle:'用绿色标记「Cindy」标签组',
    groupIntro:'侧栏在当前窗口后台打开网页，新组默认展开。开启后，组名会显示为绿色的「Cindy」。点击组名即可收起，添加新页时会保持收起。其他后台任务仍使用独立窗口。',
    on:'已开启。',off:'未开启。',allow:'开启',revoke:'关闭',failed:'Chrome 没有授予权限。'
  },
  'zh-TW': {
    groupTitle:'用綠色標示「Cindy」分頁群組',
    groupIntro:'側欄會在目前視窗的背景開啟網頁，新群組預設展開。開啟後，群組名稱會顯示為綠色的「Cindy」。點選群組名稱即可收合，加入新分頁時會保持收合。其他背景工作仍使用獨立視窗。',
    on:'已開啟。',off:'未開啟。',allow:'開啟',revoke:'關閉',failed:'Chrome 沒有授予權限。'
  },
  en: {
    groupTitle:'Label tab groups in green as “Cindy”',
    groupIntro:'Sidebar chats open tabs in the background of this window. New groups start expanded. Turn this on to give them a green “Cindy” label. Click the label to collapse a group. It stays collapsed as tabs join. Other background tasks still use a separate window.',
    on:'On.',off:'Off.',allow:'Turn on',revoke:'Turn off',failed:'Chrome did not grant the permission.'
  }
};
const $ = id => document.getElementById(id);
let text = COPY.en;
const features = [
  {key:'group',access:{permissions:['tabGroups']},onText:() => text.on},
];
function paint(locale) {
  text = COPY[locale] || (/^zh/i.test(locale || '') ? COPY['zh-CN'] : COPY.en);
  document.documentElement.lang = text === COPY.en ? 'en' : locale;
  $('group-title').textContent = text.groupTitle; $('group-intro').textContent = text.groupIntro;
  $('group-art').replaceChildren(globalThis.CindyTabGroupArt(text !== COPY.en));
  for (const f of features) { $(f.key+'-allow').textContent = text.allow; $(f.key+'-revoke').textContent = text.revoke; }
}
async function render(f,note) {
  const granted = await chrome.permissions.contains(f.access);
  $(f.key+'-status').textContent = note || (granted ? f.onText() : text.off);
  $(f.key+'-allow').hidden = granted; $(f.key+'-revoke').hidden = !granted;
}
const renderAll = () => Promise.all(features.map(f => render(f)));
for (const f of features) {
  $(f.key+'-allow').addEventListener('click',async () => {
    const ok = await chrome.permissions.request(f.access).catch(() => false);
    if (!ok) return render(f,text.failed);
    render(f);
  });
  $(f.key+'-revoke').addEventListener('click',async () => { await chrome.permissions.remove(f.access).catch(() => false); render(f); });
}
chrome.permissions.onAdded.addListener(renderAll); chrome.permissions.onRemoved.addListener(renderAll);
paint('en'); renderAll();
chrome.runtime.sendMessage({type:'cindy-learning',id:crypto.randomUUID(),request:{op:'config'}})
  .then(r => { if (r?.ok && r.locale) { paint(r.locale); renderAll(); } },() => {});
