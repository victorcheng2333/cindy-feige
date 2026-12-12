'use strict';
// The extension's options page: optional abilities the user turns on with a click, which is the only
// way Chrome lets an extension gain an optional permission. Copy follows Cindy's interface language
// (asked from Cindy like the extension's other pages), never the browser's; English until Cindy answers
// or when it cannot be reached.
const COPY = {
  'zh-CN': {
    groupTitle:'给 Cindy 的标签组命名并自动收起',
    groupIntro:'侧栏默认在来源窗口后台分组。开启后，新组会显示为绿色的「Cindy」并自动收起。普通后台任务继续在独立窗口中分组。可在侧栏设置里更改新标签页的打开方式。',
    on:'已开启。',off:'未开启。',allow:'开启',revoke:'关闭',failed:'Chrome 没有授予权限。'
  },
  'zh-TW': {
    groupTitle:'為 Cindy 的分頁群組命名並自動收合',
    groupIntro:'側欄預設在原視窗的背景將分頁分組。開啟後，新群組會顯示為綠色的「Cindy」並自動收合。一般背景工作仍在獨立視窗中分組。可在側欄設定裡變更新分頁的開啟方式。',
    on:'已開啟。',off:'未開啟。',allow:'開啟',revoke:'關閉',failed:'Chrome 沒有授予權限。'
  },
  en: {
    groupTitle:'Name and collapse Cindy tab groups',
    groupIntro:'By default, sidebar chats group new tabs in the background of the same window. Turn this on to create green “Cindy” groups that start collapsed. Other Cindy tasks still use a separate window. You can change tab placement in the sidebar settings.',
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
