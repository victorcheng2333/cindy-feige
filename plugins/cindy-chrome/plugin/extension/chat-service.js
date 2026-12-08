'use strict';
// Side panel chats live in the extension's background, not in the panel page: a question keeps
// running when the panel closes or another tab comes forward, and a reopened panel picks up the
// answer where it is. Panels connect over a port named "cindy-chat" and only render what they get.
(()=>{
  const MAX_CHATS=50,MAX_MESSAGES=40,MAX_TEXT=40000,CONTEXT_MAX=4000,QUOTE_MAX=1500,QUESTION_MAX=4000;
  // Cindy accepts 20000 characters of page text per question: one page gets most of it, added tabs share it.
  const PAGE_BUDGET=18000,MAIN_WITH_TABS=10000,TABS_BUDGET=8400,MAX_TABS=3,MAX_QUEUE=5;

  // Runs inside the page, only after Send. Keeps the page's structure as light Markdown: headings,
  // list items, code blocks, table rows and links, so the model reads more than a flat run of words.
  function readChatPage(budget){
    const LIMIT=Number.isInteger(budget)&&budget>0?Math.min(budget,18000):18000,ELEMENTS=25000,LINKS=60;
    const skip='script,style,noscript,template,svg,canvas,iframe,object,input,textarea,select,button,dialog:not([open]),[hidden],[aria-hidden="true"],[data-cindy],[contenteditable]';
    let out=[],length=0,truncated=false,seen=0,links=0,buffer='';
    const push=text=>{if(truncated||!text)return;if(length+text.length>LIMIT){out.push(text.slice(0,Math.max(0,LIMIT-length)));length=LIMIT;truncated=true;return;}out.push(text);length+=text.length+1;};
    const flush=()=>{const text=buffer.replace(/[ \t\r\f\v ]+/g,' ').replace(/ *\n */g,'\n').trim();buffer='';push(text);};
    const clean=text=>String(text||'').replace(/\s+/g,' ').trim();
    const blockish=new Set(['block','flex','grid','list-item','table','table-row','flow-root','table-caption']);
    function walk(root){
      for(const node of root.childNodes){
        if(truncated)return;
        if(node.nodeType===3){buffer+=node.textContent;continue;}
        if(node.nodeType!==1)continue;
        if(++seen>ELEMENTS){truncated=true;return;}
        if(node.matches(skip))continue;
        const style=getComputedStyle(node);
        if(style.display==='none'||style.visibility==='hidden')continue;
        if(style.display!=='contents'&&!node.getClientRects().length)continue;
        const tag=node.tagName;
        if(/^H[1-6]$/.test(tag)){flush();const text=clean(node.innerText);if(text)push('#'.repeat(Number(tag[1]))+' '+text);continue;}
        if(tag==='PRE'){flush();const text=node.innerText.replace(/\n+$/,'');if(text.trim())push('```\n'+text.slice(0,4000)+'\n```');continue;}
        if(tag==='TABLE'){
          flush();const rows=[...node.rows].slice(0,60).map(r=>'| '+[...r.cells].slice(0,12).map(c=>clean(c.innerText).replace(/\|/g,'/').slice(0,200)).join(' | ')+' |');
          if(rows.length){if(rows.length>1)rows.splice(1,0,'|'+' --- |'.repeat(Math.max(1,node.rows[0]?.cells.length||1)));push(rows.join('\n'));}continue;
        }
        if(tag==='BR'){buffer+='\n';continue;}
        if(tag==='IMG'){const alt=clean(node.alt);if(alt)buffer+=' ['+alt+'] ';continue;}
        if(tag==='A'&&node.href&&/^https?:/.test(node.href)){
          const text=clean(node.innerText);
          if(text&&links<LINKS&&text.length<120&&text!==node.href){buffer+=' ['+text+']('+node.href.slice(0,300)+') ';links++;}
          else if(text)buffer+=' '+text+' ';
          continue;
        }
        if(tag==='LI'){flush();buffer='- ';walk(node);flush();continue;}
        if(blockish.has(style.display)||tag==='P'||tag==='BLOCKQUOTE'){flush();walk(node);flush();continue;}
        walk(node);
      }
    }
    const read=root=>{out=[];length=0;truncated=false;seen=0;links=0;buffer='';if(root){walk(root);flush();}return {text:out.join('\n'),truncated};};
    const primary=document.querySelector('main,article,[role="main"]');
    let res=primary?read(primary):{text:'',truncated:false};
    if(res.text.length<200&&document.body&&primary!==document.body){const whole=read(document.body);if(whole.text.length>res.text.length)res=whole;}
    return {text:res.text,source:{url:location.href,title:document.title.slice(0,500)},truncated:res.truncated};
  }

  const str=(v,max=2000)=>typeof v==='string'?v.slice(0,max):'';
  const num=v=>Number.isFinite(v)?v:0;
  const pageable=url=>/^https?:/i.test(url||'');
  const hostOf=url=>{try{const u=new URL(url);return /^https?:$/.test(u.protocol)?u.hostname.replace(/^www\./,''):'';}catch{return '';}};
  const favicon=tab=>{const f=str(tab?.favIconUrl,4000);return /^(https?:|data:image\/)/.test(f)&&f.length<4000?f:'';};

  function create({chrome,request,cancel,config,openTask,now=Date.now,uuid=()=>crypto.randomUUID()}){
    const chats=new Map(),tabChats=new Map(),clients=new Set();
    const local=chrome.storage.local,session=chrome.storage.session;
    let loaded=null,saveTimer=null;

    function revive(c){
      if(!c||typeof c.id!=='string'||!Array.isArray(c.messages))return null;
      const messages=c.messages.filter(m=>m&&typeof m.text==='string'&&(m.role==='user'||m.role==='assistant')).slice(-MAX_MESSAGES);
      let draft=str(c.draft,QUESTION_MAX);
      // The extension restarted before this question was answered: put it back in the box.
      if(messages.at(-1)?.role==='user'){const q=messages.pop();if(!draft)draft=q.text;}
      return {id:c.id,tabId:null,url:str(c.url,8192),title:str(c.title,500),site:str(c.site,200),favicon:str(c.favicon,4000),messages,draft,detached:c.detached===true,quote:null,tabs:[],queue:[],notice:null,pending:null,created:num(c.created),updated:num(c.updated)};
    }
    function load(){
      return loaded||=(async()=>{
        try{const saved=(await local.get('cindyChats')).cindyChats;for(const c of Array.isArray(saved)?saved:[]){const chat=revive(c);if(chat&&!chats.has(chat.id))chats.set(chat.id,chat);}}catch{}
        try{
          const bound=(await session?.get('cindyChatTabs'))?.cindyChatTabs;
          for(const [tabId,chatId] of Array.isArray(bound)?bound:[]){const chat=chats.get(chatId);if(Number.isInteger(tabId)&&chat){chat.tabId=tabId;tabChats.set(tabId,chatId);}}
        }catch{}
      })();
    }
    const kept=chat=>chat.messages.length>0||!!chat.draft.trim();
    function persist(){
      const list=[...chats.values()].filter(kept).sort((a,b)=>b.updated-a.updated).slice(0,MAX_CHATS);
      const keep=new Set(list.map(c=>c.id));
      for(const [id,chat] of chats)if(!keep.has(id)&&!chat.pending&&!kept(chat)&&![...tabChats.values()].includes(id))chats.delete(id);
      for(const [id,chat] of chats)if(!keep.has(id)&&kept(chat)&&!chat.pending&&chat.tabId==null)chats.delete(id);
      const saved=list.map(c=>({id:c.id,url:c.url,title:c.title,site:c.site,favicon:c.favicon,draft:c.draft,detached:c.detached,created:c.created,updated:c.updated,
        messages:c.messages.slice(-MAX_MESSAGES).map(m=>({role:m.role,text:m.text.slice(0,MAX_TEXT),...(m.model?{model:m.model}:{}),...(m.quote?{quote:m.quote}:{}),...(m.tabs?{tabs:m.tabs}:{}),...(m.source?{source:m.source}:{}),...(m.stopped?{stopped:true}:{}),...(m.at?{at:m.at}:{})}))}));
      local.set({cindyChats:saved}).catch(()=>{});
      session?.set({cindyChatTabs:[...tabChats]}).catch(()=>{});
    }
    function save(){clearTimeout(saveTimer);saveTimer=setTimeout(persist,250);}

    const view=chat=>chat&&{id:chat.id,url:chat.url,title:chat.title,site:chat.site,messages:chat.messages,draft:chat.draft,quote:chat.quote,tabs:chat.tabs,queue:chat.queue.map(q=>({question:q.question,...(q.quote?{quote:q.quote}:{})})),detached:chat.detached,notice:chat.notice,
      pending:chat.pending&&{id:chat.pending.id,text:chat.pending.text,stage:chat.pending.stage,model:chat.pending.model,question:chat.pending.question,regenerate:chat.pending.regenerate,started:chat.pending.started},
      canContinue:chat.messages.some(m=>m.role==='assistant')};
    const post=(client,message)=>{try{client.port.postMessage(message);}catch{}};
    function history(){
      return [...chats.values()].filter(c=>c.messages.length).sort((a,b)=>b.updated-a.updated).slice(0,MAX_CHATS)
        .map(c=>({id:c.id,title:c.title||c.site||c.url,site:c.site,updated:c.updated,count:c.messages.length,preview:str(c.messages.find(m=>m.role==='user')?.text,120),running:!!c.pending}));
    }
    function historyChanged(){for(const c of clients)if(c.history)post(c,{type:'history',items:history()});}
    function publish(chat,{except}={}){for(const c of clients)if(c.chatId===chat.id&&c!==except)post(c,{type:'chat',chat:view(chat)});historyChanged();}
    function stream(chat){for(const c of clients)if(c.chatId===chat.id)post(c,{type:'stream',chatId:chat.id,text:chat.pending?.text||'',stage:chat.pending?.stage||''});}

    function fresh(tab){
      const url=str(tab?.url,8192);
      const chat={id:uuid(),tabId:tab?.id??null,url,title:str(tab?.title,500),site:hostOf(url),favicon:favicon(tab),messages:[],draft:'',detached:false,quote:null,tabs:[],queue:[],notice:null,pending:null,created:now(),updated:now()};
      chats.set(chat.id,chat);return chat;
    }
    function bind(tab,chat){
      const previous=chats.get(tabChats.get(tab.id));
      if(previous&&previous!==chat){if(previous.tabId===tab.id)previous.tabId=null;if(!kept(previous)&&!previous.pending)chats.delete(previous.id);}
      chat.tabId=tab.id;tabChats.set(tab.id,chat.id);save();
    }
    // One chat per tab and page: a tab that moves to another page starts a new chat; the old one stays in history.
    function chatFor(tab){
      let chat=chats.get(tabChats.get(tab.id));
      if(chat&&chat.url!==tab.url){
        if(!chat.messages.length&&!chat.pending){chat.url=str(tab.url,8192);chat.title=str(tab.title,500);chat.site=hostOf(chat.url);}
        else chat=null;
      }
      if(!chat)chat=fresh(tab);
      else if(!chat.messages.length&&tab.title)chat.title=str(tab.title,500);
      chat.favicon=favicon(tab)||chat.favicon;
      bind(tab,chat);return chat;
    }

    function contextFor(chat,quote,{page,regenerate,revised,tabs}){
      const ctx={v:2,...(page?{}:{page:false}),...(regenerate?{regenerate:true}:{}),...(revised?{revised:true}:{}),...(tabs?{tabs}:{}),...(quote?{quote:quote.slice(0,QUOTE_MAX)}:{})};
      let earlier='';
      for(const m of chat.messages.slice(0,-1).reverse()){
        const text=m.text.length>1500?m.text.slice(0,1500)+'…':m.text,line=m.role+': '+text+'\n';
        if(JSON.stringify({...ctx,earlier:line+earlier}).length>CONTEXT_MAX)break;
        earlier=line+earlier;
      }
      return JSON.stringify(earlier?{...ctx,earlier}:ctx);
    }

    // Reads the tabs added to a question, sharing one budget; a tab that is gone or unreadable is skipped.
    async function readTabs(list){
      const out=[],each=Math.floor(TABS_BUDGET/Math.max(1,list.length));
      for(const item of list){
        const tab=await chrome.tabs.get(item.id).catch(()=>null);
        if(!tab||!pageable(tab.url))continue;
        try{
          const results=await chrome.scripting.executeScript({target:{tabId:tab.id},func:readChatPage,args:[each]});
          const read=results.find(r=>r.frameId===0)?.result;
          if(read?.text?.trim())out.push({title:str(read.source.title||tab.title,200),url:str(read.source.url,2000),text:read.text,truncated:read.truncated});
        }catch{}
      }
      return out;
    }
    async function ask(m){
      const chat=chats.get(m.chatId);if(!chat)return;
      // Sent while an answer is being written: it waits its turn, like the app's queue.
      if(chat.pending){
        const question=str(m.question,QUESTION_MAX).trim();
        if(!question||m.regenerate===true||chat.queue.length>=MAX_QUEUE)return;
        chat.queue.push({question,quote:chat.quote,tabs:chat.tabs,route:m.route,modelName:m.modelName});
        chat.quote=null;chat.quotePinned=false;chat.tabs=[];chat.draft='';publish(chat);return;
      }
      const last=chat.messages.at(-1),regenerate=m.regenerate===true&&last?.role==='assistant'&&chat.messages.at(-2)?.role==='user';
      let question=str(m.question,QUESTION_MAX).trim(),quote=m.queued?m.queued.quote:chat.quote,extra=(m.queued?m.queued.tabs:chat.tabs)||[],replaced=null;
      if(regenerate){replaced=chat.messages.pop();const asked=chat.messages.at(-1);question=asked.text;quote=asked.quote||null;extra=[];}
      else{if(!question)return;chat.messages.push({role:'user',text:question,...(quote?{quote}:{}),...(extra.length?{tabs:extra.map(t=>({title:t.title,url:t.url}))}:{}),at:now()});if(chat.messages.length===1&&!chat.title)chat.title=question.slice(0,80);}
      const id=uuid(),modelName=str(m.modelName,200),revised=chat.revised===true;
      chat.pending={id,text:'',stage:'',model:modelName,question,regenerate,started:now()};chat.draft='';chat.notice=null;chat.updated=now();chat.revised=false;
      if(!m.queued){chat.quote=null;chat.quotePinned=false;chat.tabs=[];}
      publish(chat);save();
      const live=()=>chat.pending?.id===id;
      try{
        const cfg=await config();
        if(!live())return;
        if(!cfg?.features?.includes('webpage-chat-v1'))throw Error('UPDATE_CINDY_CHROME');
        const tab=chat.tabId!=null?await chrome.tabs.get(chat.tabId).catch(()=>null):null;
        let page=null,notice=null;
        if(!chat.detached&&pageable(chat.url)){
          if(!tab||tab.url!==chat.url)throw Error('PAGE_CHANGED');
          const results=await chrome.scripting.executeScript({target:{tabId:tab.id},func:readChatPage,args:[extra.length?MAIN_WITH_TABS:PAGE_BUDGET]});
          if(!live())return;
          const top=results.find(r=>r.frameId===0),read=top?.result;
          if(read?.source?.url!==chat.url)throw Error('PAGE_CHANGED');
          if(read.text.trim())page={...read,documentId:top.documentId};else notice={key:'noText'};
        }
        // Other tabs the user added ride along in the page text, each under its own heading.
        const others=extra.length?await readTabs(extra.filter(t=>t.id!==tab?.id)):[];
        if(!live())return;
        if(others.length){
          const joined=others.map(t=>'\n\n---\n## Other tab: '+t.title+' ('+t.url+')\n'+t.text).join('');
          if(page)page={...page,text:(page.text+joined).slice(0,19900),truncated:page.truncated||others.some(t=>t.truncated)};
        }
        const route=m.route&&typeof m.route==='object'?m.route:undefined;
        const result=await request({
          request:{op:'conversation',scenario:'webpage-chat',instruction:question,text:page?page.text:'-',context:contextFor(chat,quote,{page:!!page,regenerate,revised,tabs:page?others.length:0}),source:page?page.source:{url:'',title:''},...(route?{route}:{})},
          tabId:tab?.id,documentId:page?.documentId,chatId:chat.id,pageless:!page,
          onProgress:p=>{if(!live())return;if(typeof p?.text==='string')chat.pending.text=p.text;if(typeof p?.stage==='string')chat.pending.stage=p.stage;stream(chat);},
        },id);
        if(!live())return;
        if(!result?.ok)throw Object.assign(Error(result?.error||'MODEL_UNAVAILABLE'),{detail:typeof result?.detail==='string'?result.detail.slice(0,300):undefined});
        chat.messages.push({role:'assistant',text:str(result.text,MAX_TEXT),model:modelName||str(result.model,200),...(page?{source:{url:page.source.url,title:page.source.title}}:{}),at:now()});
        chat.notice=page?.truncated?{key:'partial'}:notice;
      }catch(error){
        if(!live())return;
        chat.notice={error:error?.message||'MODEL_UNAVAILABLE',...(error?.detail?{detail:error.detail}:{})};
        if(regenerate){if(replaced)chat.messages.push(replaced);}
        else if(chat.messages.at(-1)?.role==='user'){chat.messages.pop();chat.quote=quote;chat.quotePinned=!!quote;chat.tabs=extra;unqueue(chat,question);}
      }finally{
        if(live()){
          chat.pending=null;chat.updated=now();
          const next=chat.notice?.error?null:chat.queue.shift();
          publish(chat);save();
          if(next)ask({chatId:chat.id,question:next.question,route:next.route,modelName:next.modelName,queued:next}).catch(()=>{});
        }
      }
    }
    // Questions still waiting go back into the box, after the one given first.
    function unqueue(chat,first=''){
      chat.draft=[first,...chat.queue.map(q=>q.question),chat.draft].filter(Boolean).join('\n').slice(0,QUESTION_MAX);chat.queue=[];
    }
    // Stop keeps what was already written, like the app.
    function stop(chat,{notice=true}={}){
      const p=chat?.pending;if(!p)return;
      cancel(p.id);chat.pending=null;
      if(p.text.trim())chat.messages.push({role:'assistant',text:p.text,model:p.model,stopped:true,at:now()});
      if(chat.queue.length)unqueue(chat);
      if(notice)chat.notice={key:'stopped'};
      chat.updated=now();publish(chat);save();
    }
    async function continueInCindy(chat){
      if(!chat?.messages.some(m=>m.role==='assistant'))throw Error('NO_TASK');
      const r=await request({request:{op:'task',id:uuid(),text:'continue',source:{url:'',title:''}},chatId:chat.id,reveal:true},uuid());
      if(!r?.ok||typeof r.taskId!=='string')throw Error(r?.error||'OPEN_TASK_FAILED');
      await openTask(r.taskId);
    }

    async function handle(client,m){
      await load();
      const chat=typeof m?.chatId==='string'?chats.get(m.chatId):null;
      switch(m?.type){
        case 'watch':{
          if(!m.tab||!Number.isInteger(m.tab.id)){client.chatId=null;post(client,{type:'chat',chat:null});return;}
          const c=chatFor(m.tab);client.chatId=c.id;post(client,{type:'chat',chat:view(c)});return;
        }
        case 'config':{
          try{const r=await config();post(client,{type:'config',ok:true,locale:r?.locale||'en',features:r?.features||[]});}
          catch(error){post(client,{type:'config',ok:false,error:error?.message||'CINDY_DISCONNECTED'});}
          return;
        }
        case 'ask':return ask(m);
        case 'stop':return stop(chat);
        case 'new':{
          if(!m.tab||!Number.isInteger(m.tab.id))return;
          const c=fresh(m.tab);bind(m.tab,c);client.chatId=c.id;post(client,{type:'chat',chat:view(c)});return;
        }
        case 'draft':if(chat&&!chat.pending){chat.draft=str(m.draft,QUESTION_MAX);if(chat.draft)chat.updated=Math.max(chat.updated,now());save();}return;
        case 'quote':if(chat){
          // Removing a quote keeps the same selection from coming straight back.
          if(!m.quote)chat.dismissedQuote=chat.quote;
          chat.quote=typeof m.quote==='string'&&m.quote.trim()?m.quote.trim().slice(0,QUOTE_MAX):null;chat.quotePinned=!!chat.quote;publish(chat);}return;
        case 'tabs':if(chat){
          const list=(Array.isArray(m.tabs)?m.tabs:[]).filter(t=>t&&Number.isInteger(t.id)&&pageable(t.url)&&t.id!==chat.tabId).slice(0,MAX_TABS)
            .map(t=>({id:t.id,title:str(t.title,200)||str(t.url,200),url:str(t.url,2000),favicon:favicon(t)}));
          chat.tabs=list.filter((t,i)=>list.findIndex(x=>x.id===t.id)===i);publish(chat);}return;
        case 'selection':if(Number.isInteger(m.tabId))await selection(m.tabId,m.text);return;
        case 'unqueue':if(chat&&Number.isInteger(m.index)&&chat.queue[m.index]){chat.queue.splice(m.index,1);publish(chat);}return;
        case 'edit':{
          // Take the last question back to change it; its answer goes with it.
          if(!chat||chat.pending)return;
          const last=chat.messages.at(-1),asked=last?.role==='assistant'?chat.messages.at(-2):last;
          if(asked?.role!=='user')return;
          chat.messages.splice(chat.messages.indexOf(asked));
          chat.draft=asked.text;chat.quote=asked.quote||null;chat.quotePinned=!!chat.quote;chat.revised=true;chat.notice=null;publish(chat);save();return;
        }
        case 'detach':if(chat){chat.detached=m.detached===true;publish(chat);save();}return;
        case 'dismiss':if(chat){chat.notice=null;}return;
        case 'history':client.history=m.open===true;if(client.history)post(client,{type:'history',items:history()});return;
        case 'open':{
          if(!chat||!m.tab||!Number.isInteger(m.tab.id))return;
          chat.url=str(m.tab.url,8192);chat.favicon=favicon(m.tab)||chat.favicon;
          for(const [tabId,id] of tabChats)if(id===chat.id&&tabId!==m.tab.id)tabChats.delete(tabId);
          bind(m.tab,chat);client.chatId=chat.id;post(client,{type:'chat',chat:view(chat)});historyChanged();return;
        }
        case 'delete':{
          if(!chat)return;
          stop(chat,{notice:false});chats.delete(chat.id);
          for(const [tabId,id] of tabChats)if(id===chat.id)tabChats.delete(tabId);
          for(const c of clients)if(c.chatId===chat.id){c.chatId=null;post(c,{type:'chat',chat:null,reset:true});}
          persist();historyChanged();return;
        }
        case 'continue':{
          try{await continueInCindy(chat);post(client,{type:'continued',chatId:m.chatId,ok:true});}
          catch(error){post(client,{type:'continued',chatId:m.chatId,ok:false,error:error?.message||'OPEN_TASK_FAILED'});}
          return;
        }
      }
    }
    function connect(port){
      if(port?.name!=='cindy-chat')return;
      const client={port,chatId:null,history:false};clients.add(client);
      port.onDisconnect.addListener(()=>clients.delete(client));
      port.onMessage.addListener(m=>{handle(client,m).catch(()=>{});});
    }
    // A closed tab stops its unanswered question; its chat stays in history.
    async function tabClosed(tabId){
      await load();
      const chat=chats.get(tabChats.get(tabId));tabChats.delete(tabId);
      for(const c of chats.values())if(c.tabId===tabId){c.tabId=null;stop(c,{notice:false});if(!kept(c))chats.delete(c.id);}
      if(chat)save();
    }
    // Text picked on the page with "Ask Cindy": quoted in that tab's chat, the panel opens on it.
    async function quote(tab,text){
      await load();
      const chat=chatFor(tab);chat.quote=str(text,QUOTE_MAX).trim()||null;chat.quotePinned=!!chat.quote;chat.dismissedQuote=null;publish(chat);return chat.id;
    }
    // The page's current selection, while the panel shows that tab: it becomes the quote and leaves
    // with the selection. A quote added with "Ask Cindy" stays until it is sent or removed.
    async function selection(tabId,text){
      await load();
      const chat=chats.get(tabChats.get(tabId));
      if(!chat||![...clients].some(c=>c.chatId===chat.id))return;
      const picked=str(text,QUOTE_MAX).trim();
      if(picked){
        if(picked===chat.dismissedQuote||picked===chat.quote)return;
        chat.quote=picked;chat.quotePinned=false;chat.dismissedQuote=null;
      }else{
        chat.dismissedQuote=null;
        if(!chat.quote||chat.quotePinned)return;
        chat.quote=null;
      }
      publish(chat);
    }
    return {connect,tabClosed,quote,selection,load,history,_chats:chats};
  }
  globalThis.CindyChatService={create,readChatPage};
})();
