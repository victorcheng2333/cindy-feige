'use strict';
// The side panel only shows chats: they run in the extension's background (chat-service.js), so a
// question keeps going when the panel closes or another tab comes forward. Page text is read only
// after Send, never on tab selection or panel open.
(async()=>{
  const $=id=>document.getElementById(id),U=globalThis.CindyUI;
  // Lucide outlines, the icon set of the Cindy app.
  const paths={
    pen:['M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7','M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z'],
    languages:['m5 8 6 6','m4 14 6-6 2-3','M2 5h12','M7 2h1','m22 22-5-10-5 10','M14 18h6'],
    globe:['M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20','M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20','M2 12h20'],
    up:['m5 12 7-7 7 7','M12 19V5'],down:['m6 9 6 6 6-6'],check:['M20 6 9 17l-5-5'],
    copy:['M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2','M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2'],
    external:['M15 3h6v6','M10 14 21 3','M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
    list:['M3 12h.01','M3 18h.01','M3 6h.01','M8 12h13','M8 18h13','M8 6h13'],
    gear:['M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z','M12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6'],back:['m15 18-6-6 6-6'],loader:['M21 12a9 9 0 1 1-6.219-8.56'],
    sparkle:['M9.94 15.5A2 2 0 0 0 8.5 14.06l-6.13-1.58a.5.5 0 0 1 0-.96L8.5 9.94A2 2 0 0 0 9.94 8.5l1.58-6.13a.5.5 0 0 1 .96 0L14.06 8.5A2 2 0 0 0 15.5 9.94l6.13 1.58a.5.5 0 0 1 0 .96L15.5 14.06a2 2 0 0 0-1.44 1.44l-1.58 6.13a.5.5 0 0 1-.96 0z'],
    help:['M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20','M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3','M12 17h.01'],
    history:['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8','M3 3v5h5','M12 7v5l4 2'],
    x:['M18 6 6 18','m6 6 12 12'],plus:['M5 12h14','M12 5v14'],
    trash:['M3 6h18','M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6','M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2'],
    refresh:['M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8','M21 3v5h-5','M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16','M8 16H3v5'],
    quote:['M17 6H3','M21 12H8','M21 18H8','M3 12v6'],
    arrowDown:['M12 5v14','m19 12-7 7-7-7'],
    window:['M2 6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2z','M2 10h20'],
    zap:['M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z'],
    clock:['M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20','M12 6v6l4 2'],
  };
  function icon(name,size=16,stroke=1.75){
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
    for(const [k,v] of Object.entries({viewBox:'0 0 24 24',width:size,height:size,fill:'none',stroke:'currentColor','stroke-width':stroke,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(k,v);
    for(const d of paths[name]){const p=document.createElementNS(ns,'path');p.setAttribute('d',d);svg.append(p);}
    return svg;
  }
  const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  const iconButton=(cls,name,label,size=16)=>{const b=el('button',cls);b.type='button';b.title=label;b.setAttribute('aria-label',label);b.append(icon(name,size));return b;};
  const en={defaultModel:'Default model',chooseModel:'Choose model',newChat:'New chat',history:'Chats',continueInCindy:'Continue in Cindy',opening:'Opening in Cindy…',translatePage:'Translate',showOriginal:'Original',reloadPage:'Refresh this page, then try again.',translateHint:'Translate this page into your language',originalHint:'Remove the translations',settings:'Settings',back:'Back',target:'Translate to',webMode:'Display',bilingual:'Bilingual',translationOnly:'Translation only',autoSite:'Translate this site automatically',autoSiteHint:'Applies to {{site}}',selectionButton:'Show Cindy button when selecting text',autoVideo:'Turn on subtitles automatically for videos',translationModel:'Model for translation and subtitles',translationModelHint:'Used for page translation and video subtitles',translationDefault:'Follow Cindy',translationSaved:'Saved. New translations use this model.',stagePreparing:'Preparing…',stageQueued:'Waiting for the model…',stageSending:'Sending to {{model}}…',stageThinking:'{{model}} is thinking…',changeInCindy:'Change in Cindy',tabGroups:'Group the tabs Cindy opens',tabGroupsHint:'When Cindy operates your browser, the tabs it opens go into a red "Cindy automation" group. Your own tabs are never moved.',
    ask:'Ask about this page…',askAny:'Ask Cindy anything…',emptyTitle:'Ask about this page',emptyTitleAny:'What can I help with?',emptyBody:'Cindy reads the page you are viewing when you send.',emptyBodyAny:'No webpage is attached. Ask anything.',
    suggest:{article:['Summarize this page','List the key points','Explain the hard parts in simple words'],video:['Summarize this video','List the main points in order','What are the key takeaways?'],code:['Summarize this page','Explain the key concepts and how to use them','Show an example']},
    privacy:'Page text is sent to your AI when you send.',partial:'Only part of this page was read.',noText:'This page has no readable text, so Cindy answered without it.',upgrade:'Update Cindy Chrome in Cindy to use webpage chat.',stopped:'Stopped',send:'Send',stop:'Stop',thinking:'Reading the page…',copy:'Copy',copied:'Copied',regenerate:'Regenerate',removeQuote:'Remove quote',historyEmpty:'No chats yet.',deleteChat:'Delete chat',answering:'Answering…',noTask:'Ask something first, then continue in Cindy.',openFailed:'Could not open this chat in Cindy. Check that Cindy is running.',justNow:'just now',chatFailed:'Cindy ran into a problem answering this question. Try again or pick another model.',
    queueSend:'Send after this answer',askMore:'Ask a follow-up…',attach:'Add',addTabs:'Add tabs',addTabsHint:'Use other open pages in this question',prompts:'Quick prompts',promptsHint:'Type / in the box to open these',noTabs:'No other webpages are open in this window.',tabsLimit:'Up to 3 tabs',removeTab:'Remove tab',queued:'Queued',removeQueued:'Remove from queue',edit:'Edit and resend',toBottom:'Jump to latest',today:'Today',yesterday:'Yesterday',earlier:'Earlier',withTabs:'{{n}} more tabs',
    myPrompts:'My prompts',builtinPrompts:'Built-in',noPromptMatch:'No matching prompt. Keep typing to ask it as is.',promptsSetting:'Quick prompts',promptsSettingHint:'Type / in the box to use them',promptName:'Name',promptText:'What Cindy should do',addPrompt:'Add',deletePrompt:'Delete prompt',
    builtins:[['Summarize','Summarize this page in a few short paragraphs.'],['Key points','List the key points of this page as bullets.'],['Explain simply','Explain the hard parts of this page in simple words.'],['Translate','Translate the main content of this page into Chinese, keeping its structure.'],['Action items','List the action items and decisions on this page, with who and when if stated.'],['Extract data','Extract the main data on this page into a table.']]};
  const zh={defaultModel:'默认模型',chooseModel:'选择模型',newChat:'新聊天',history:'历史对话',continueInCindy:'在 Cindy 中继续',opening:'正在 Cindy 中打开…',translatePage:'翻译',showOriginal:'原文',reloadPage:'请刷新这个网页后再试。',translateHint:'把这个网页翻译成你的语言',originalHint:'去掉译文',settings:'设置',back:'返回',target:'翻译为',webMode:'显示方式',bilingual:'双语',translationOnly:'仅译文',autoSite:'此网站自动翻译',autoSiteHint:'适用于 {{site}}',selectionButton:'选中文字时显示 Cindy 按钮',autoVideo:'打开视频时自动开启字幕',translationModel:'翻译和字幕使用的模型',translationModelHint:'网页翻译和视频字幕都用它',translationDefault:'跟随 Cindy',translationSaved:'已保存，之后的翻译使用这个模型。',stagePreparing:'正在准备…',stageQueued:'正在等待模型…',stageSending:'正在发送给 {{model}}…',stageThinking:'{{model}} 正在思考…',changeInCindy:'在 Cindy 中更改',tabGroups:'把 Cindy 打开的标签页放进分组',tabGroupsHint:'Cindy 自动操作浏览器时，它打开的标签页会归入红色的「Cindy 自动操作」分组。你自己的标签页不会被移动。',
    ask:'问问当前网页…',askAny:'问 Cindy 任何问题…',emptyTitle:'问问这个网页',emptyTitleAny:'有什么可以帮你？',emptyBody:'发送时，Cindy 会读取你正在看的网页。',emptyBodyAny:'这次没有附带网页，直接提问即可。',
    suggest:{article:['总结这个网页','列出关键要点','用简单的话解释难懂的部分'],video:['总结这个视频','按顺序列出主要内容','有哪些关键结论？'],code:['总结这个页面','解释关键概念和用法','给一个示例']},
    privacy:'发送时会把网页文字交给你配置的 AI。',partial:'本次只读取了部分网页内容。',noText:'当前网页没有可读取的文字，这次没有附带网页回答。',upgrade:'请在 Cindy 中更新 Cindy Chrome 插件后使用网页聊天。',stopped:'已停止',send:'发送',stop:'停止',thinking:'正在阅读网页…',copy:'复制',copied:'已复制',regenerate:'重新生成',removeQuote:'去掉引用',historyEmpty:'还没有历史对话。',deleteChat:'删除对话',answering:'回答中…',noTask:'先问一个问题，再到 Cindy 中继续。',openFailed:'没能在 Cindy 中打开这个对话，请确认 Cindy 正在运行。',justNow:'刚刚',chatFailed:'Cindy 回答这个问题时出错了，请重试或换一个模型。',
    queueSend:'这条回答完成后发送',askMore:'继续聊一聊…',attach:'添加',addTabs:'添加标签页',addTabsHint:'把其他打开的网页一起带进这次提问',prompts:'快捷指令',promptsHint:'在输入框里输入 / 也能打开',noTabs:'这个窗口里没有其他可添加的网页。',tabsLimit:'最多添加 3 个',removeTab:'移除标签页',queued:'排队中',removeQueued:'取消排队',edit:'修改后重发',toBottom:'回到最新',today:'今天',yesterday:'昨天',earlier:'更早',withTabs:'另附 {{n}} 个标签页',
    myPrompts:'我的指令',builtinPrompts:'内置',noPromptMatch:'没有匹配的指令，继续输入会按原文提问。',promptsSetting:'快捷指令',promptsSettingHint:'在输入框里输入 / 使用',promptName:'名称',promptText:'让 Cindy 做什么',addPrompt:'添加',deletePrompt:'删除指令',
    builtins:[['总结','用几段话总结这个网页。'],['要点','用列表列出这个网页的关键要点。'],['通俗解释','用简单的话解释这个网页里难懂的部分。'],['翻译','把这个网页的主要内容翻译成中文，保留原有结构。'],['行动项','列出这个网页里的待办事项和决定，写明负责人和时间（如果有）。'],['提取数据','把这个网页里的主要数据整理成表格。']]};
  let locale='en',copy=en,tab=null,windowId,lookup=0,ready=false,configured=false,features=[],chat=null,shownChatId=null;
  const pageable=t=>!!t&&/^https?:/.test(t.url||'');
  const attached=()=>!!chat&&pageable(tab)&&!chat.detached;
  function pageKind(url){
    let u;try{u=new URL(url);}catch{return 'article';}
    const host=u.hostname.replace(/^www\./,''),path=u.pathname;
    if(/(^|\.)youtube\.com$/.test(host)&&(path==='/watch'||path.startsWith('/shorts/'))||host==='youtu.be'||/(^|\.)bilibili\.com$/.test(host)&&path.startsWith('/video/')||host==='vimeo.com'&&/^\/\d+/.test(path)||/(^|\.)tiktok\.com$/.test(host)&&path.includes('/video/'))return 'video';
    if(/^(github\.com|gitlab\.com|stackoverflow\.com|npmjs\.com|pypi\.org|developer\.mozilla\.org|crates\.io|pkg\.go\.dev)$/.test(host)||/^(docs|developer|developers|api)\./.test(host)||/(^|\.)readthedocs\.io$/.test(host)||/\/(docs?|api|reference|guide)(\/|$)/.test(path))return 'code';
    return 'article';
  }

  // ---- Connection to the background ----
  let port=null,configWaiters=[];
  function connect(){
    port=chrome.runtime.connect({name:'cindy-chat'});
    port.onMessage.addListener(onPortMessage);
    // The background restarted (an update or Chrome's idle timer): reconnect and show the same chat.
    port.onDisconnect.addListener(()=>{port=null;setTimeout(()=>{connect();watch();if(!$('history-view').hidden)send({type:'history',open:true});},200);});
  }
  const send=m=>{try{port?.postMessage(m);}catch{}};
  const tabInfo=t=>t&&{id:t.id,url:t.url||'',title:t.title||'',favIconUrl:t.favIconUrl||''};
  const watch=()=>send({type:'watch',tab:tabInfo(tab)});
  function configure(){
    return new Promise((resolve,reject)=>{configWaiters.push({resolve,reject});send({type:'config'});});
  }
  function onPortMessage(m){
    if(m?.type==='config'){
      const waiters=configWaiters;configWaiters=[];
      if(m.ok){configured=true;locale=m.locale||'en';features=m.features||[];labels();ready=features.includes('webpage-chat-v1');if(!ready)setStatus(copy.upgrade);render();controls();for(const w of waiters)w.resolve(m);}
      else for(const w of waiters)w.reject(Error(m.error||'CINDY_DISCONNECTED'));
      return;
    }
    if(m?.type==='chat'){if(m.reset||(!m.chat&&tab)){watch();return;}applyChat(m.chat);return;}
    if(m?.type==='stream'){if(chat?.pending&&chat.id===m.chatId){chat.pending.text=m.text;chat.pending.stage=m.stage;paintStream();}return;}
    if(m?.type==='history'){paintHistory(m.items||[]);return;}
    if(m?.type==='continued'){if(m.chatId!==chat?.id)return;$('continue').disabled=false;
      if(m.ok)setStatus('');else setStatus(m.error==='NO_TASK'?copy.noTask:copy.openFailed,true);}
  }
  function applyChat(next){
    const switched=next?.id!==shownChatId;chat=next;shownChatId=next?.id??null;
    const box=$('question');
    if(switched){box.value=chat?.draft||'';grow();}
    // A question that failed comes back in the box, unless something new was typed meanwhile.
    else if(chat?.draft&&!chat.pending&&!box.value.trim()){box.value=chat.draft;grow();}
    const n=chat?.notice;
    // A catch-all error says what actually happened underneath, so it can be acted on.
    if(n?.error)setStatus((n.error==='TASK_TRANSLATION_ERROR'?copy.chatFailed:U.error(n.error,locale))+(n.detail?(locale==='zh-CN'?'（详情：':' (Details: ')+n.detail+(locale==='zh-CN'?'）':')'):''),true);
    else if(n?.key)setStatus(copy[n.key]||'',false);
    else if(switched||chat?.pending)setStatus(configured&&!ready?copy.upgrade:'');
    paintContext();render();controls();
  }

  // ---- Header tools ----
  let pageState='idle';
  function paintTools(){$('tools-label').textContent=pageState==='on'?copy.showOriginal:copy.translatePage;$('tools-icon').replaceChildren(icon(pageState==='busy'?'loader':'languages',15));$('tools').classList.toggle('busy',pageState==='busy');$('tools').classList.toggle('on',pageState==='on');$('tools').title=pageState==='on'?copy.originalHint:copy.translateHint;$('tools').disabled=!pageable(tab)||pageState==='busy';$('tools').hidden=!pageable(tab);}
  async function readPageState(){const asked=tab;pageState='idle';paintTools();if(!pageable(asked))return;try{const r=await chrome.tabs.sendMessage(asked.id,{type:'cindy-page',action:'state'});if(tab===asked&&pageState==='idle'&&r?.translated){pageState='on';paintTools();}}catch{}}
  $('new-chat').append(icon('pen',17));$('history').append(icon('history',17));$('continue').append(icon('external',16));$('send').append(icon('up',15,2.25));

  function setStatus(text,error=false){$('status').textContent=text||'';$('status').classList.toggle('error',!!text&&error);}
  function labels(){copy=locale==='zh-CN'?zh:en;document.documentElement.lang=locale;
    for(const [id,label] of [['new-chat',copy.newChat],['history',copy.history],['continue',copy.continueInCindy],['settings',copy.settings],['send',copy.send],['stop',copy.stop]]){$(id).setAttribute('aria-label',label);$(id).title=label;}
    paintTools();paintContext();$('model').title=copy.chooseModel;picker?.paintTrigger();}
  // An empty box keeps its resting height: while the panel is still sliding open it is a few pixels
  // wide, and measuring then counts the placeholder wrapped one character per line.
  function grow(){const q=$('question');q.style.height='auto';if(q.value)q.style.height=Math.min(Math.max(q.scrollHeight,48),220)+'px';paintCount();}
  // A draft is measured again once the panel has its real width.
  if(typeof ResizeObserver==='function'){let width=0;new ResizeObserver(entries=>{const w=Math.round(entries[0].contentRect.width);if(w!==width){width=w;grow();}}).observe($('question'));}
  function paintCount(){const n=$('question').value.length,max=Number($('question').maxLength)||4000,c=$('count');c.hidden=n<max*.8;c.textContent=n.toLocaleString()+' / '+max.toLocaleString();c.classList.toggle('full',n>=max);}

  // ---- Composer context: the page (removable) and a quoted passage ----
  function paintContext(){
    const row=$('context');row.replaceChildren();
    if(chat?.quote){
      const q=el('div','chip quote');q.title=chat.quote;q.append(el('span','chip-icon'),el('span','chip-text',chat.quote));q.firstChild.append(icon('quote',13));
      const x=iconButton('chip-close','x',copy.removeQuote,12);x.onclick=()=>{send({type:'quote',chatId:chat.id,quote:null});};q.append(x);row.append(q);
    }
    for(const t of chat?.tabs||[]){
      const c=el('div','chip tab');c.title=t.url;const mark=el('span','chip-icon');
      if(/^(https?:|data:image\/)/.test(t.favicon||'')){const img=el('img','favicon');img.alt='';img.src=t.favicon;img.onerror=()=>mark.replaceChildren(icon('window',13));mark.append(img);}else mark.append(icon('window',13));
      c.append(mark,el('span','chip-text',t.title));
      const x=iconButton('chip-close','x',copy.removeTab,12);x.onclick=()=>send({type:'tabs',chatId:chat.id,tabs:chat.tabs.filter(o=>o.id!==t.id)});c.append(x);row.append(c);
    }
    // The page always goes with a question asked on a webpage, so it is not shown; a chat left
    // without it by an earlier version gets it back.
    if(chat?.detached)send({type:'detach',chatId:chat.id,detached:false});
    row.hidden=!row.childElementCount;
    $('question').placeholder=chat?.messages.length||chat?.pending?copy.askMore:attached()?copy.ask:copy.askAny;$('question').setAttribute('aria-label',$('question').placeholder);
    paintQueue();
  }
  // Questions sent while an answer is being written wait here, in order.
  function paintQueue(){
    const box=$('queue');box.replaceChildren();
    (chat?.queue||[]).forEach((item,index)=>{
      const row=el('div','queued');row.append(el('span','queued-label',copy.queued),el('span','queued-text',item.question));
      const x=iconButton('chip-close','x',copy.removeQueued,12);x.onclick=()=>send({type:'unqueue',chatId:chat.id,index});row.append(x);box.append(row);
    });
    box.hidden=!box.childElementCount;
  }

  // ---- Messages ----
  const markdownOptions=()=>({copyLabel:copy.copy,copiedLabel:copy.copied,icon:name=>icon(name,14)});
  const markdown=text=>globalThis.CindyMarkdown.render(text,markdownOptions());
  let streamNode=null;
  function copyButton(text){
    const c=iconButton('icon-button','copy',copy.copy,14);
    c.onclick=async()=>{try{await navigator.clipboard.writeText(text);c.replaceChildren(icon('check',14));c.title=copy.copied;c.classList.add('done');setTimeout(()=>{c.replaceChildren(icon('copy',14));c.title=copy.copy;c.classList.remove('done');},1500);}catch{}};
    return c;
  }
  function render(){
    const list=$('messages'),atEnd=list.scrollHeight-list.scrollTop-list.clientHeight<48||!list.childElementCount;list.replaceChildren();streamNode=null;
    if(!chat?.messages.length&&!chat?.pending){
      shownCount=0;shownFor=chat?.id??null;$('to-bottom').hidden=true;
      const withPage=attached(),box=el('div','empty');
      box.append(el('h1',undefined,withPage?copy.emptyTitle:copy.emptyTitleAny),el('p',undefined,withPage?copy.emptyBody:copy.emptyBodyAny));
      if(withPage){
        const suggestions=el('div','suggestions');
        copy.suggest[pageKind(tab.url)].forEach((text,i)=>{const b=el('button','suggestion');b.type='button';b.disabled=!ready;b.append(icon(['sparkle','list','help'][i],15),el('span',undefined,text));b.onclick=()=>{$('question').value=text;grow();$('composer').requestSubmit();};suggestions.append(b);});
        box.append(suggestions,el('p','privacy',copy.privacy));
      }
      list.append(box);return;
    }
    const messages=chat.messages,lastAnswer=chat.pending?-1:messages.findLastIndex(m=>m.role==='assistant'),lastQuestion=messages.findLastIndex(m=>m.role==='user');
    messages.forEach((item,index)=>{
      if(item.role==='user'){
        const row=el('div','turn user'+(index>=shownCount&&shownFor===chat.id?' fresh':'')),p=el('div','message user');
        if(item.quote){const q=el('div','user-quote',item.quote);p.append(q);}
        const body=el('div','user-text',item.text);p.append(body);
        // A long question shows its first ten lines; the rest opens in place.
        if(item.text.length>600||item.text.split('\n').length>10){
          body.classList.add('clamped');const more=el('button','show-more');more.type='button';more.append(icon('down',12));
          more.onclick=()=>{body.classList.remove('clamped');more.remove();};p.append(more);
        }
        if(item.tabs?.length){const t=el('div','user-tabs');t.title=item.tabs.map(x=>x.title).join('\n');t.append(icon('window',12),el('span',undefined,copy.withTabs.replace('{{n}}',item.tabs.length)));p.append(t);}
        const actions=el('div','turn-actions');actions.append(copyButton(item.text));
        if(index===lastQuestion&&!chat.pending){const e=iconButton('icon-button','pen',copy.edit,14);e.onclick=()=>{send({type:'edit',chatId:chat.id});$('question').focus();};actions.append(e);}
        row.append(p,actions);list.append(row);return;
      }
      const p=el('div','message assistant');p.append(markdown(item.text));
      const meta=el('div','meta');meta.append(copyButton(item.text));
      if(index===lastAnswer&&messages[index-1]?.role==='user'){const r=iconButton('icon-button','refresh',copy.regenerate,14);r.disabled=!ready;r.onclick=()=>ask({regenerate:true});meta.append(r);}
      if(item.stopped)meta.append(el('span','tag',copy.stopped));
      if(item.at){const t=el('span','time',relative(item.at));t.title=new Date(item.at).toLocaleString(locale);meta.append(t);}
      const label=[item.model,item.source?.title||item.source?.url].filter(Boolean).join(' · ');if(label)meta.append(el('span','source',label));
      p.append(meta);list.append(p);
    });
    if(chat.pending){streamNode=el('div','message assistant-live');list.append(streamNode);paintStream(true);}
    if(atEnd||chat.pending)list.scrollTop=list.scrollHeight;
    shownCount=messages.length;shownFor=chat.id;
    paintToBottom();
  }
  let shownCount=0,shownFor=null;
  // While scrolled up, a button brings the latest message back; new text does not pull the view down.
  function paintToBottom(){const list=$('messages');$('to-bottom').hidden=list.hidden||list.scrollHeight-list.scrollTop-list.clientHeight<160;}
  $('to-bottom').append(icon('arrowDown',15));
  $('to-bottom').onclick=()=>{const list=$('messages');list.scrollTo({top:list.scrollHeight,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});};
  $('messages').addEventListener('scroll',paintToBottom,{passive:true});
  // Seconds since the question was sent, next to the stage, until the answer starts.
  let elapsedTimer=null;
  const elapsed=p=>{const s=Math.max(0,Math.floor((Date.now()-(p.started||Date.now()))/1000));return s<60?s+'s':Math.floor(s/60)+'m '+String(s%60).padStart(2,'0')+'s';};
  function stageLabel(p){
    const model=p.model||defaultModelName||copy.defaultModel,fill=t=>t.replace('{{model}}',model);
    if(p.stage==='opening-task')return copy.stagePreparing;
    if(p.stage==='queued')return copy.stageQueued;
    if(p.stage==='submitting-task')return fill(copy.stageSending);
    if(['model','accepted','generating'].includes(p.stage))return fill(copy.stageThinking);
    return attached()?copy.thinking:copy.stagePreparing;
  }
  function paintStream(force=false){
    const p=chat?.pending;if(!streamNode||!p)return;const list=$('messages'),atEnd=force||list.scrollHeight-list.scrollTop-list.clientHeight<48;
    if(p.text){if(!streamNode.classList.contains('md-live'))streamNode.replaceChildren();globalThis.CindyMarkdown.update(streamNode,p.text,markdownOptions());}
    else{
      streamNode.classList.remove('md','md-live');const time=el('span','elapsed',elapsed(p));
      streamNode.replaceChildren(el('span','thinking',stageLabel(p)),time);
      clearInterval(elapsedTimer);elapsedTimer=setInterval(()=>{if(!time.isConnected||chat?.pending!==p){clearInterval(elapsedTimer);return;}time.textContent=elapsed(p);},1000);
    }
    if(atEnd)list.scrollTop=list.scrollHeight;
    paintToBottom();
  }
  function controls(){
    const busy=!!chat?.pending,text=$('question').value.trim();
    $('stop').hidden=!busy;$('send').hidden=busy&&!text;$('send').disabled=!chat||!ready||!text;
    if($('send').dataset.glyph!==(busy?'clock':'up')){$('send').dataset.glyph=busy?'clock':'up';$('send').replaceChildren(busy?icon('clock',15,2):icon('up',15,2.25));$('send').title=busy?copy.queueSend:copy.send;$('send').setAttribute('aria-label',$('send').title);}
    $('attach').disabled=!chat||!ready;
    $('new-chat').hidden=!chat?.messages.length&&!busy;$('continue').hidden=!chat?.canContinue;
    $('tools').disabled=!pageable(tab)||pageState==='busy';$('question').disabled=!chat;
  }

  // ---- Asking ----
  function ask({question,regenerate=false}={}){
    if(!chat||!ready||(chat.pending&&regenerate))return;
    const model=routeFor(selection),modelName=(selection&&picker.resolveName(selection))||defaultModelName||'';
    send({type:'ask',chatId:chat.id,question,regenerate,...(model?{route:model}:{}),modelName});
  }
  $('composer').addEventListener('submit',event=>{
    event.preventDefault();const question=$('question').value.trim();
    if(!question||!chat||!ready)return;
    picker.close();menu.close();ask({question});$('question').value='';grow();controls();
  });
  let draftTimer=null;
  $('question').addEventListener('input',()=>{grow();controls();slashMenu();clearTimeout(draftTimer);const id=chat?.id;draftTimer=setTimeout(()=>{if(id&&chat?.id===id&&!chat.pending)send({type:'draft',chatId:id,draft:$('question').value});},250);});
  // Enter sends; while an answer is being written it queues the next question. Esc stops.
  $('question').addEventListener('keydown',event=>{
    if(menu.isOpen&&menu.key(event)){event.preventDefault();event.stopPropagation();return;}
    if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229){event.preventDefault();$('composer').requestSubmit();}
    // An empty box and the up arrow recall earlier questions, like the app; down walks back to the empty box.
    else if((event.key==='ArrowUp'||event.key==='ArrowDown')&&chat&&(recall>=0||!$('question').value)){
      const asked=chat.messages.filter(m=>m.role==='user').map(m=>m.text).reverse();
      if(event.key==='ArrowUp'&&recall+1>=asked.length||event.key==='ArrowDown'&&recall<0)return;
      event.preventDefault();recall+=event.key==='ArrowUp'?1:-1;recalling=true;
      const box=$('question');box.value=recall<0?'':asked[recall];grow();controls();box.setSelectionRange(box.value.length,box.value.length);recalling=false;
    }
  });
  let recall=-1,recalling=false;
  $('question').addEventListener('input',()=>{if(!recalling)recall=-1;});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&chat?.pending&&!picker.isOpen&&!menu.isOpen&&!event.defaultPrevented){event.preventDefault();stop();}});

  // ---- The list above the box: quick prompts ("/" or the + button) and tabs to add ----
  const menu=globalThis.CindyComposerMenu.create({host:$('menu'),anchor:$('attach')});
  $('attach').append(icon('plus',17));
  let customPrompts=[];
  const promptStore=chrome.storage?.local;
  async function loadPrompts(){try{const saved=(await promptStore?.get('cindyPrompts'))?.cindyPrompts;customPrompts=(Array.isArray(saved)?saved:[]).filter(p=>p&&typeof p.name==='string'&&typeof p.text==='string').slice(0,30);}catch{}}
  const savePrompts=()=>promptStore?.set({cindyPrompts:customPrompts}).catch(()=>{});
  function promptItems(filter=''){
    const q=filter.trim().toLowerCase(),match=(name,text)=>!q||name.toLowerCase().includes(q)||text.toLowerCase().includes(q);
    const use=text=>()=>{const box=$('question');box.value=text;menu.close();grow();controls();box.focus();box.setSelectionRange(text.length,text.length);box.dispatchEvent(new Event('input'));};
    const mine=customPrompts.filter(p=>match(p.name,p.text)).map(p=>({label:p.name,hint:p.text,icon:()=>icon('zap',14),run:use(p.text)}));
    const built=copy.builtins.filter(([name,text])=>match(name,text)).map(([name,text])=>({label:name,hint:text,icon:()=>icon('sparkle',14),run:use(text)}));
    return [...(mine.length?[{heading:copy.myPrompts},...mine]:[]),...(built.length?[{heading:mine.length?copy.builtinPrompts:copy.prompts},...built]:[])];
  }
  let slashOpen=false;
  function slashMenu(){
    const value=$('question').value;
    if(value.startsWith('/')&&!value.includes('\n')&&!/\s/.test(value)){slashOpen=true;menu.show({items:promptItems(value.slice(1)),empty:copy.noPromptMatch});}
    else if(slashOpen){slashOpen=false;menu.close();}
  }
  async function tabsMenu(){
    const all=await chrome.tabs.query({windowId}).catch(()=>[]),picked=new Set((chat?.tabs||[]).map(t=>t.id));
    const others=all.filter(t=>t.id!==tab?.id&&pageable(t));
    const toggle=t=>()=>{
      const now=chat.tabs||[],next=picked.has(t.id)?now.filter(o=>o.id!==t.id):[...now,tabInfo(t)].slice(0,3);
      send({type:'tabs',chatId:chat.id,tabs:next.map(o=>({id:o.id,url:o.url,title:o.title,favIconUrl:o.favIconUrl||o.favicon||''}))});menu.close();$('question').focus();
    };
    menu.show({title:copy.addTabs+' · '+copy.tabsLimit,empty:copy.noTabs,items:others.map(t=>({label:t.title||t.url,hint:(()=>{try{return new URL(t.url).hostname;}catch{return '';}})(),checked:picked.has(t.id),disabled:!picked.has(t.id)&&picked.size>=3,
      icon:()=>{if(/^(https?:|data:image\/)/.test(t.favIconUrl||'')){const img=el('img','favicon');img.alt='';img.src=t.favIconUrl;return img;}return icon('window',14);},
      trailing:()=>picked.has(t.id)?icon('check',14):el('span'),run:toggle(t)}))});
  }
  $('attach').addEventListener('mousedown',e=>e.preventDefault());
  $('attach').onclick=()=>{
    if(menu.isOpen){menu.close();return;}
    if(!chat||!ready)return;slashOpen=false;
    menu.show({items:[
      {label:copy.addTabs,hint:copy.addTabsHint,icon:()=>icon('window',14),run:()=>{tabsMenu();}},
      {label:copy.prompts,hint:copy.promptsHint,icon:()=>icon('zap',14),run:()=>{menu.show({items:promptItems()});}},
    ]});
    $('question').focus();
  };
  function stop(){if(chat?.pending)send({type:'stop',chatId:chat.id});}
  $('stop').onclick=stop;
  $('new-chat').onclick=()=>{if(!tab)return;hideHistory();send({type:'new',tab:tabInfo(tab)});setStatus('');$('question').focus();};
  $('continue').onclick=()=>{if(!chat?.canContinue)return;$('continue').disabled=true;setStatus(copy.opening);send({type:'continue',chatId:chat.id});};

  // ---- History ----
  const relative=at=>{const diff=Date.now()-at;if(!at||diff<60000)return copy.justNow;const f=new Intl.RelativeTimeFormat(locale,{numeric:'auto'});
    for(const [unit,ms] of [['day',864e5],['hour',36e5],['minute',6e4]])if(diff>=ms)return f.format(-Math.floor(diff/ms),unit);return copy.justNow;};
  function paintHistory(items){
    const view=$('history-view');if(view.hidden)return;view.replaceChildren();
    const head=el('div','settings-head'),back=iconButton('icon-button','back',copy.back,17);back.onclick=hideHistory;head.append(back,el('h2',undefined,copy.history));view.append(head);
    if(!items.length){view.append(el('p','history-empty',copy.historyEmpty));return;}
    const list=el('div','history-list');
    const startOfToday=new Date().setHours(0,0,0,0),dayOf=at=>at>=startOfToday?copy.today:at>=startOfToday-864e5?copy.yesterday:copy.earlier;
    let group='';
    for(const item of items){
      const day=dayOf(item.updated);if(day!==group){group=day;list.append(el('div','history-day',day));}
      const row=el('div','history-row'+(item.id===chat?.id?' current':''));
      const open=el('button','history-open');open.type='button';
      const meta=[item.site,relative(item.updated)].filter(Boolean).join(' · ');
      open.append(el('span','history-title',item.title||item.preview),el('span','history-meta',item.running?meta+' · '+copy.answering:meta));
      open.onclick=()=>{if(tab)send({type:'open',chatId:item.id,tab:tabInfo(tab)});hideHistory();};
      const del=iconButton('icon-button history-delete','trash',copy.deleteChat,15);del.onclick=()=>send({type:'delete',chatId:item.id});
      row.append(open,del);list.append(row);
    }
    view.append(list);
  }
  function showHistory(){hideSettings();$('history-view').hidden=false;$('messages').hidden=true;document.querySelector('footer').hidden=true;$('history').setAttribute('aria-pressed','true');send({type:'history',open:true});}
  function hideHistory(){if($('history-view').hidden)return;$('history-view').hidden=true;send({type:'history',open:false});$('messages').hidden=false;document.querySelector('footer').hidden=false;$('history').setAttribute('aria-pressed','false');}
  $('history').onclick=()=>$('history-view').hidden?showHistory():hideHistory();

  // ---- Tabs ----
  async function refresh(forcePageState=false){const generation=++lookup;const [next]=await chrome.tabs.query({active:true,windowId});if(generation!==lookup)return;
    const changed=tab?.id!==next?.id||tab?.url!==next?.url,retitled=!changed&&(tab?.title!==next?.title||tab?.favIconUrl!==next?.favIconUrl);
    tab=next||null;
    if(changed||forcePageState)readPageState();else paintTools();
    if(changed||retitled)watch();
    // Text already selected on the page when the panel turns to it is offered as the quote.
    if(changed&&pageable(tab)){const asked=tab;chrome.tabs.sendMessage(asked.id,{type:'cindy-page',action:'selection'}).then(r=>{if(tab===asked&&typeof r?.text==='string'&&r.text)send({type:'selection',tabId:asked.id,text:r.text});}).catch(()=>{});}
    if(changed)menu.close();
    if(changed&&!$('settings-view').hidden)showSettings().catch(()=>{});
    paintContext();controls();
  }

  // ---- Model picker ----
  let selection=null,modelData={state:'idle',models:[],favorites:[],recents:[],preferences:'unsupported'},memory={},picker=null;
  let translationSel=null,translationPicker=null,defaultModelName='',followDefault=false,autoPicked=false;
  const store=chrome.storage?.local;
  let modelsPromise=null;
  async function loadModels(){
    if(modelsPromise)return modelsPromise;
    const run=(async()=>{
      if(!configured){
        try{await configure();}
        catch(error){modelData={...modelData,state:'failed',error:error?.message};picker?.refresh();translationPicker?.refresh();return;}
      }
      if(!features.includes('webpage-chat-models-v1')){modelData={...modelData,state:'ready'};picker?.refresh();translationPicker?.refresh();return;}
      if(modelData.state!=='ready')modelData={...modelData,state:'loading'};picker?.refresh();translationPicker?.refresh();
      try{const r=await chrome.runtime.sendMessage({type:'cindy-learning',id:crypto.randomUUID(),request:{op:'models'}});if(!r?.ok)throw Error(r?.error);
        modelData={state:'ready',models:Array.isArray(r.models)?r.models:[],favorites:Array.isArray(r.favorites)?r.favorites:[],recents:Array.isArray(r.recents)?r.recents:[],preferences:r.preferences||'unsupported'};}
      // An older Cindy does not relay the model list yet: say so instead of showing an empty list.
      catch(error){if(modelData.state!=='ready'||error?.message==='INVALID_OPERATION')modelData={...modelData,state:'failed',error:error?.message};}
      picker?.refresh();translationPicker?.refresh();
      if(selection&&modelData.state==='ready'&&!picker.resolveName(selection))setSelection(null,{remember:false});
      if(modelData.state==='ready')pickLastUsed();
      if(modelData.state==='ready'&&features.includes('translation-model-v1'))refreshDefaultModelName();
      if(selection?.favoriteUid&&modelData.preferences==='ok'&&!modelData.favorites.some(f=>f.uid===selection.favoriteUid)){const {favoriteUid,...rest}=selection;setSelection(rest);}
    })().finally(()=>{if(modelsPromise===run)modelsPromise=null;});
    modelsPromise=run;return run;
  }
  // remember:false changes only this panel's choice; a pick by the user is saved ('follow' = the user picked Default).
  function setSelection(next,{remember=true}={}){
    const label=next&&(picker?.resolveName(next)||next.label);
    selection=next?{...next,...(label?{label}:{})}:null;autoPicked=false;
    if(remember){followDefault=!selection;if(store)store.set({sidepanelModel:selection||'follow'}).catch(()=>{});}
    picker?.paintTrigger();
  }
  // Like a new task in the app: without a pick of its own, the panel starts on the model you used last in Cindy.
  function pickLastUsed(){
    if(followDefault||(selection&&!autoPicked))return;
    const recent=(modelData.recents||[]).map(r=>({providerId:r.providerId,modelId:r.modelId,agent:r.agent,...(r.effort?{effort:r.effort}:{}),...(r.fast?{fast:r.fast}:{})})).find(c=>picker.resolveName(c));
    if(!recent)return;setSelection(recent,{remember:false});autoPicked=true;
  }
  // The exact route Cindy runs: the picked engine, effort (or the model's recommended one) and Fast.
  function routeFor(cfg){
    const m=cfg&&modelData.models.find(m=>m.route.providerId===cfg.providerId&&m.route.model===cfg.modelId&&m.route.agentKind===cfg.agent);
    return m?{agentKind:cfg.agent,providerId:cfg.providerId,model:cfg.modelId,effort:cfg.effort||m.defaultEffort||m.route.effort||'',fastMode:cfg.fast||false}:null;
  }
  const favorite=async mutation=>{const r=await chrome.runtime.sendMessage({type:'cindy-learning',id:crypto.randomUUID(),request:{op:'model-favorite',mutation}});if(!r?.ok)throw Error(r?.error||'FAVORITE_FAILED');modelData={...modelData,favorites:r.favorites||[]};};
  const memoryStore={get:k=>memory[k],set:(k,v)=>{memory[k]=v;store?.set({sidepanelModelMemory:memory}).catch(()=>{});},delete:k=>{delete memory[k];store?.set({sidepanelModelMemory:memory}).catch(()=>{});}};
  const configureModels=()=>{chrome.tabs.create({url:'cindy://settings/providers'}).catch(()=>{});};
  picker=globalThis.CindyModelPicker.create({
    trigger:$('model'),locale:()=>locale,data:()=>modelData,selected:()=>selection,
    select:cfg=>setSelection(cfg),favorite,memory:memoryStore,configure:configureModels,
    status:{defaultLabel:()=>defaultModelName||copy.defaultModel,reload:()=>loadModels(),error:text=>setStatus(text,true),done:()=>$('question').focus()},
  });
  // The app refreshes its catalog every time the picker opens; so does the side panel.
  $('model').addEventListener('pointerdown',()=>{if(!picker.isOpen&&modelData.state!=='loading')loadModels();});

  $('tools').onclick=async()=>{
    const asked=tab;if(!pageable(asked)||pageState==='busy')return;const was=pageState;pageState='busy';paintTools();setStatus('');
    try{const r=await chrome.tabs.sendMessage(asked.id,{type:'cindy-page',action:'translate'});if(tab!==asked)return;
      // No answer: the page still runs a script from before the extension updated.
      if(!r){pageState=was;setStatus(copy.reloadPage,true);}
      else{pageState=r.translated?'on':'idle';if(!r.ok)setStatus(U.error(r.error,locale),true);}}
    catch{if(tab===asked){pageState=was;setStatus(copy.reloadPage,true);}}
    paintTools();
  };
  // ---- Settings: the same preferences the page panel used, so pages pick them up as before ----
  $('settings').append(icon('gear',17));
  const L=globalThis.CindyLearning;
  async function readPrefs(){try{return (await chrome.storage.local.get('cindyReadingPreferences')).cindyReadingPreferences||{};}catch{return {};}}
  // One read-merge-write at a time, so two quick changes cannot overwrite each other.
  let saving=Promise.resolve();
  function savePrefs(changes){const run=saving.then(()=>writePrefs(changes));saving=run.catch(()=>{});return run;}
  async function writePrefs(changes){const stored=await readPrefs();const merged={...stored,...changes};
    if(changes.autoSites){const sites={...(stored.autoSites&&typeof stored.autoSites==='object'?stored.autoSites:{})};for(const [o,v] of Object.entries(changes.autoSites)){if(v===undefined)delete sites[o];else sites[o]=v;}merged.autoSites=sites;}
    await chrome.storage.local.set({cindyReadingPreferences:merged});}
  function toggleRow(label,hint,checked,onChange){const row=el('label','setting-row'),text=el('span','setting-text');text.append(el('span',undefined,label));if(hint)text.append(el('small',undefined,hint));
    const input=el('input','switch');input.type='checkbox';input.setAttribute('role','switch');input.checked=checked;input.onchange=()=>onChange(input.checked).catch(()=>{input.checked=!input.checked;});row.append(text,input);return row;}
  let settingsGen=0;
  async function showSettings(){
    hideHistory();
    // Local reads only, then one synchronous build; a newer open supersedes an older one.
    const gen=++settingsGen,tabAccess={permissions:['tabGroups']},prefs=await readPrefs();
    const granted=chrome.permissions?await chrome.permissions.contains(tabAccess).catch(()=>false):false;
    if(gen!==settingsGen)return;
    const view=$('settings-view');view.replaceChildren();
    const head=el('div','settings-head'),back=iconButton('icon-button','back',copy.back,17);back.onclick=hideSettings;head.append(back,el('h2',undefined,copy.settings));view.append(head);
    // Same rule pages use to pick the language: saved setting, then the plugin's older saved target,
    // then Chinese. Showing anything else would not match what Translate actually produces. The
    // older target comes from Cindy, so only this select waits for it; the rest opens at once.
    const langRow=el('label','setting-row'),select=el('select','setting-select');langRow.append(el('span','setting-text',copy.target),select);
    const fill=target=>{select.replaceChildren();for(const code of new Set([target,...L.commonLanguages])){const o=el('option',undefined,L.languageName(code));o.value=code;o.selected=code===target;select.append(o);}};
    select.onchange=()=>savePrefs({webTarget:select.value}).catch(()=>{});
    if(L.validTarget(prefs.webTarget))fill(prefs.webTarget);
    else{fill('zh-CN');select.disabled=true;
      chrome.runtime.sendMessage({type:'cindy-learning',id:crypto.randomUUID(),request:{op:'preferences'}}).catch(()=>null)
        .then(r=>{if(gen!==settingsGen||!select.isConnected)return;if(r?.ok&&L.validTarget(r.target))fill(r.target);select.disabled=false;});}
    // Bilingual or translation only; open pages switch what is already translated without new model calls.
    const modeRow=el('div','setting-row'),seg=el('div','segmented');seg.setAttribute('role','radiogroup');seg.setAttribute('aria-label',copy.webMode);modeRow.append(el('span','setting-text',copy.webMode),seg);
    for(const [value,label] of [['both',copy.bilingual],['translation',copy.translationOnly]]){const b=el('button',undefined,label);b.type='button';b.setAttribute('role','radio');b.setAttribute('aria-checked',String((prefs.webMode==='translation'?'translation':'both')===value));
      b.onclick=()=>{for(const x of seg.children)x.setAttribute('aria-checked',String(x===b));savePrefs({webMode:value}).catch(()=>{});};seg.append(b);}
    const group=el('div','setting-group');group.append(langRow,modeRow);
    let origin='';try{origin=pageable(tab)?new URL(tab.url).origin:'';}catch{}
    if(origin)group.append(toggleRow(copy.autoSite,copy.autoSiteHint.replace('{{site}}',new URL(origin).hostname),prefs.autoSites?.[origin]===true,v=>savePrefs({autoSites:{[origin]:v?true:undefined}})));
    const group2=el('div','setting-group');
    group2.append(toggleRow(copy.selectionButton,'',prefs.selectionButton===true,v=>savePrefs({selectionButton:v})),toggleRow(copy.autoVideo,'',prefs.autoVideo!==false,v=>savePrefs({autoVideo:v})));
    // Tab groups need Chrome's optional tabGroups permission: the switch shows whether it is granted,
    // and asks Chrome only when turned on (the click is the user gesture Chrome requires).
    const group3=el('div','setting-group');
    if(chrome.permissions){
      const art=el('div','setting-art');art.append(globalThis.CindyTabGroupArt(locale==='zh-CN'||locale==='zh-TW',{compact:true}));
      group3.append(toggleRow(copy.tabGroups,copy.tabGroupsHint,granted,async v=>{const ok=v?await chrome.permissions.request(tabAccess):await chrome.permissions.remove(tabAccess);if(!ok)throw Error('PERMISSION');}),art);
    }
    // Translation and subtitles use the plugin's model setting; it is picked right here with the same picker.
    if(features.includes('translation-model-v1'))group2.append(translationModelRow());
    else{
      const model=el('button','setting-row link');model.type='button';const mt=el('span','setting-text');mt.append(el('span',undefined,copy.translationModel),el('small',undefined,copy.translationModelHint));
      const go=el('span','setting-action');go.append(el('span',undefined,copy.changeInCindy),icon('external',14));model.append(mt,go);
      model.onclick=()=>chrome.tabs.create({url:'cindy://plugins/my-browser'}).catch(()=>{});group2.append(model);
    }
    view.append(group,group2);if(group3.childElementCount)view.append(group3);
    view.append(promptSettings());
    view.hidden=false;$('messages').hidden=true;document.querySelector('footer').hidden=true;$('settings').setAttribute('aria-pressed','true');
  }
  // Quick prompts of the user's own, used from the "/" list. Kept in this browser.
  function promptSettings(){
    const group=el('div','setting-group'),head=el('div','setting-row'),text=el('span','setting-text');
    text.append(el('span',undefined,copy.promptsSetting),el('small',undefined,copy.promptsSettingHint));head.append(text);head.style.cursor='default';
    const list=el('div','prompt-list'),form=el('form','prompt-form'),name=el('input'),body=el('textarea'),add=el('button',undefined,copy.addPrompt);
    name.placeholder=copy.promptName;name.maxLength=40;name.setAttribute('aria-label',copy.promptName);
    body.placeholder=copy.promptText;body.maxLength=2000;body.setAttribute('aria-label',copy.promptText);add.type='submit';add.disabled=true;
    const paint=()=>{list.replaceChildren();for(const p of customPrompts){
      const row=el('div','prompt-row'),t=el('span','setting-text');t.append(el('span',undefined,p.name),el('small',undefined,p.text));
      const del=iconButton('icon-button','trash',copy.deletePrompt,15);del.onclick=()=>{customPrompts=customPrompts.filter(x=>x!==p);savePrompts();paint();};
      row.append(t,del);list.append(row);}};
    const check=()=>{add.disabled=!name.value.trim()||!body.value.trim()||customPrompts.length>=30;};
    name.oninput=body.oninput=check;
    form.onsubmit=event=>{event.preventDefault();if(add.disabled)return;customPrompts=[...customPrompts,{id:crypto.randomUUID(),name:name.value.trim(),text:body.value.trim()}];savePrompts();name.value='';body.value='';check();paint();};
    form.append(name,body,add);paint();group.append(head,list,form);return group;
  }
  const configOfRoute=r=>r&&{providerId:r.providerId,modelId:r.model,agent:r.agentKind,...(r.effort?{effort:r.effort}:{}),...(r.fastMode?{fast:r.fastMode}:{})};
  async function translationModelRequest(extra={}){
    const r=await chrome.runtime.sendMessage({type:'cindy-learning',id:crypto.randomUUID(),request:{op:'models',context:JSON.stringify({translationModel:extra})}});
    if(!r?.ok)throw Error(r?.error||'MODEL_UNAVAILABLE');return r;
  }
  // Without a pick, questions use the plugin's model setting: show its name instead of a bare "Default".
  async function refreshDefaultModelName(){
    try{const r=await translationModelRequest();const cfg=configOfRoute(r.route);defaultModelName=cfg?(picker.resolveName(cfg)||r.route.model):'';}
    catch{defaultModelName='';}
    picker.paintTrigger();
  }
  function translationModelRow(){
    const row=el('div','setting-row'),text=el('span','setting-text'),hint=el('small',undefined,copy.translationModelHint);
    text.append(el('span',undefined,copy.translationModel),hint);
    const trigger=el('button','model-trigger setting-model');trigger.type='button';trigger.title=copy.chooseModel;
    row.append(text,trigger);
    translationPicker?.close();
    translationPicker=globalThis.CindyModelPicker.create({
      trigger,locale:()=>locale,data:()=>modelData,selected:()=>translationSel,
      select:async cfg=>{
        const previous=translationSel;translationSel=cfg?{...cfg,label:translationPicker.resolveName(cfg)||cfg.label}:null;translationPicker.paintTrigger();
        try{
          if(cfg){const route=routeFor(cfg);if(!route)throw Error('ROUTE_UNAVAILABLE');await translationModelRequest({route});}
          else await translationModelRequest({clear:true});
          hint.textContent=copy.translationSaved;hint.classList.remove('error');refreshDefaultModelName();
        }catch(error){translationSel=previous;translationPicker.paintTrigger();hint.textContent=U.error(error.message,locale);hint.classList.add('error');}
      },
      favorite,memory:memoryStore,configure:configureModels,
      status:{defaultLabel:()=>copy.translationDefault,reload:()=>loadModels(),error:text=>{hint.textContent=text;hint.classList.add('error');},done:()=>{}},
    });
    translationPicker.refresh();
    trigger.addEventListener('pointerdown',()=>{if(!translationPicker.isOpen&&modelData.state!=='loading')loadModels();});
    translationModelRequest().then(r=>{
      const cfg=configOfRoute(r.route);
      translationSel=cfg?{...cfg,label:translationPicker.resolveName(cfg)||r.route.model}:null;translationPicker.paintTrigger();
      if(modelData.state!=='ready')loadModels().then(()=>{if(translationSel){translationSel={...translationSel,label:translationPicker.resolveName(translationSel)||translationSel.label};translationPicker.paintTrigger();}});
    }).catch(error=>{hint.textContent=U.error(error.message,locale);hint.classList.add('error');});
    translationPicker.paintTrigger();
    return row;
  }
  function hideSettings(){if($('settings-view').hidden)return;translationPicker?.close();$('settings-view').hidden=true;$('messages').hidden=false;document.querySelector('footer').hidden=false;$('settings').setAttribute('aria-pressed','false');}
  $('settings').onclick=()=>$('settings-view').hidden?showSettings():hideSettings();
  // The page panel's settings button opens the side panel here.
  chrome.runtime.onMessage?.addListener(m=>{if(m?.type==='cindy-sidepanel-view'&&m.view==='settings'){chrome.storage.session?.remove('sidepanelView').catch(()=>{});showSettings();}});
  chrome.tabs.onActivated.addListener(info=>{if(info.windowId===windowId)refresh().catch(()=>{});});
  chrome.tabs.onUpdated.addListener((id,change)=>{if(id!==tab?.id)return;if(change.url||change.title||change.favIconUrl||change.status==='complete')refresh(change.status==='complete').catch(()=>{});});
  windowId=(await chrome.windows.getCurrent()).id;
  try{const saved=await store?.get(['sidepanelModel','sidepanelModelMemory']);const c=saved?.sidepanelModel;if(c==='follow')followDefault=true;else if(c&&typeof c==='object'&&typeof c.modelId==='string')selection=c;if(saved?.sidepanelModelMemory&&typeof saved.sidepanelModelMemory==='object')memory=saved.sidepanelModelMemory;}catch{}
  await loadPrompts();connect();labels();await refresh();
  try{await configure();}catch(error){setStatus(U.error(error.message,locale),true);ready=true;controls();render();}
  if(features.includes('webpage-chat-models-v1'))loadModels();
  $('question').focus();
  // Opened from the page panel's settings button: go straight to settings, in the right language.
  try{const r=await chrome.storage.session?.get('sidepanelView');if(r?.sidepanelView==='settings'){chrome.storage.session.remove('sidepanelView').catch(()=>{});showSettings();}}catch{}
})();
