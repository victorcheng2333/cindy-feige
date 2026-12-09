'use strict';
// Side panel chats live in the extension's background, not in the panel page: a question keeps
// running when the panel closes or another tab comes forward, and a reopened panel picks up the
// answer where it is. Panels connect over a port named "cindy-chat" and only render what they get.
(()=>{
  const MAX_CHATS=50,MAX_MESSAGES=40,MAX_TEXT=40000,CONTEXT_MAX=4000,QUOTE_MAX=1500,QUESTION_MAX=4000,IMAGE_MAX=380000,UNDO_MS=8000,ALLOWANCE_MS=120000,APPROVAL_MAX_MS=600000,FOLLOW_MS=1800000;
  const APPROVABLE=new Set(['submit','action','edit','choose']);
  // Cindy accepts 20000 characters of page text per question: one page gets most of it, added tabs share it.
  const PAGE_BUDGET=18000,MAIN_WITH_TABS=10000,TABS_BUDGET=8400,MAX_TABS=3,MAX_QUEUE=5,REQUEST_MAX=480000,MAX_SHOTS=4,MAX_IMAGES=3;
  // The tool calls behind an answer, as Cindy reports them: a kind and what it was used on.
  const STEP_KINDS=new Set(['search','fetch','run','read','find','edit','browse','agent','tool']),MAX_STEPS=40,MAX_TIMELINE=80,KEEP_TIMELINES=8;

  // Runs inside the page, only after Send. Keeps the page's structure as light Markdown: headings,
  // list items, code blocks, table rows and links, so the model reads more than a flat run of words.
  function readChatPage(budget){
    const LIMIT=Number.isInteger(budget)&&budget>0?Math.min(budget,18000):18000,ELEMENTS=25000,LINKS=60;
    const skip='script,style,noscript,template,svg,canvas,iframe,object,input,textarea,select,button,dialog:not([open]),[hidden],[aria-hidden="true"],[data-cindy],[contenteditable]';
    let out=[],length=0,truncated=false,seen=0,links=0,buffer='';
    const push=text=>{if(truncated||!text)return;if(length+text.length>LIMIT){out.push(text.slice(0,Math.max(0,LIMIT-length)));length=LIMIT;truncated=true;return;}out.push(text);length+=text.length+1;};
    const flush=()=>{const text=buffer.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').replace(/[ \t\r\f\v ]+/g,' ').replace(/ *\n */g,'\n').trim();buffer='';push(text);};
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
    return {text:res.text,source:{url:location.href,title:document.title.slice(0,500)},truncated:res.truncated,...(document.contentType==='application/pdf'?{pdf:true}:{})};
  }

  const str=(v,max=2000)=>typeof v==='string'?v.slice(0,max):'';
  const num=v=>Number.isFinite(v)?v:0;
  const pageable=url=>/^https?:/i.test(url||'');
  const hostOf=url=>{try{const u=new URL(url);return /^https?:$/.test(u.protocol)?u.hostname.replace(/^www\./,''):'';}catch{return '';}};
  const siteOf=url=>{const host=hostOf(url).toLowerCase(),labels=host.split('.');return labels.length>2&&['m','mobile'].includes(labels[0])?labels.slice(1).join('.'):host;};
  const favicon=tab=>{const f=str(tab?.favIconUrl,4000);return /^(https?:|data:image\/)/.test(f)&&f.length<4000?f:'';};
  // The small preview of a page screenshot or of a picture the user added, kept with the question it
  // was sent with.
  const shotOf=v=>v&&typeof v==='object'&&typeof v.thumb==='string'&&/^[A-Za-z0-9+/]+={0,2}$/.test(v.thumb)&&v.thumb.length<=24000?{thumb:v.thumb,...(v.kind==='upload'?{kind:'upload'}:{})}:null;
  // A picture the side panel made into a JPEG; it belongs to no page, so it stays when the tab moves on.
  const uploadOf=v=>v&&typeof v==='object'&&typeof v.base64==='string'&&v.base64.length<=IMAGE_MAX&&v.base64.length%4===0&&/^\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(v.base64)&&shotOf(v)?{base64:v.base64,thumb:v.thumb,kind:'upload'}:null;
  const uploaded=shot=>shot?.kind==='upload';
  // A question's pictures in the order they were added; questions saved before several were allowed
  // kept one.
  const shotsOf=m=>(Array.isArray(m?.shots)?m.shots:m?.shot?[m.shot]:[]).map(shotOf).filter(Boolean).slice(0,MAX_IMAGES);
  // A link to a #section of the same page stays in the same chat: a plain anchor (#History, #cite_note-1)
  // is not part of the page. Anything else after # (#/inbox, #inbox/FMfcg…, #@user) is an app's own page.
  const pageOf=url=>{const s=String(url||''),i=s.indexOf('#');return i<0||!/^#([A-Za-z_%][\w\-.:%()~]*)?$/.test(s.slice(i))?s:s.slice(0,i);};
  const samePage=(a,b)=>pageOf(a)===pageOf(b);
  const shotView=shot=>({thumb:shot.thumb,...(uploaded(shot)?{kind:'upload'}:{})});
  const sameShots=(a,b)=>a?.length>0&&a.length===b?.length&&a.every((x,i)=>x.thumb===b[i].thumb);
  // Shares room among pictures: each small one keeps its size, the rest split what is left evenly.
  const shareRoom=(lengths,total)=>{const out=[];let left=total;[...lengths.keys()].sort((a,b)=>lengths[a]-lengths[b]).forEach((i,k,order)=>{out[i]=Math.min(lengths[i],Math.floor(left/(order.length-k)));left-=out[i];});return out;};
  // What a run waits for, as Cindy summarised it; rendered as text only.
  const interactionOf=v=>v&&typeof v==='object'&&typeof v.ref==='string'&&/^[0-9a-f]{32}$/.test(v.ref)&&['permission','question','plan','other'].includes(v.kind)?v:null;
  const stepsOf=list=>Array.isArray(list)?list.filter(s=>s&&STEP_KINDS.has(s.kind)).slice(0,MAX_STEPS).map(s=>({kind:s.kind,detail:str(s.detail,240)})):[];
  // The run as Cindy reports it, in order: what the agent said, each step with its outcome, thinking.
  const TIMELINE_KINDS=new Set(['page','click','type','key','choose','hover','drag','scroll','open','tabs','shot','wait','close','upload',...STEP_KINDS]),STEP_STATES=new Set(['running','done','failed','skipped','waiting']);
  const timelineOf=list=>{
    if(!Array.isArray(list))return [];
    const out=[];
    for(const item of list.slice(0,MAX_TIMELINE+1)){
      if(item?.type==='text'&&typeof item.text==='string'&&item.text.trim())out.push({type:'text',text:str(item.text,600)});
      else if(item?.type==='step'&&TIMELINE_KINDS.has(item.kind)&&STEP_STATES.has(item.status))out.push({type:'step',kind:item.kind,detail:str(item.detail,240),status:item.status,
        ...(Number.isFinite(item.ms)&&item.ms>=0?{ms:Math.round(Math.min(item.ms,36e5))}:{}),...(item.status==='failed'&&typeof item.error==='string'&&item.error.trim()?{error:str(item.error,160)}:{})});
      else if(item?.type==='think'&&Number.isFinite(item.ms)&&item.ms>=1000)out.push({type:'think',ms:Math.round(Math.min(item.ms,36e5))});
      else if(item?.type==='more'&&Number.isInteger(item.count)&&item.count>0)out.push({type:'more',count:Math.min(item.count,9999)});
    }
    return out;
  };
  // An answer whose run is no longer kept in full keeps its plain list of steps.
  const plainSteps=m=>m.steps?.length?m.steps:(m.timeline||[]).filter(item=>item.type==='step').slice(0,MAX_STEPS).map(item=>({kind:STEP_KINDS.has(item.kind)?item.kind:'browse',detail:item.detail}));
  // A stopped or finished run leaves nothing spinning.
  const settled=list=>list.map(item=>item.type==='step'&&item.status==='running'?{...item,status:'done'}:item);

  function create({chrome,request,cancel,config,openTask,capture,transcript=null,pdfText=null,shrink=null,now=Date.now,uuid=()=>crypto.randomUUID()}){
    const chats=new Map(),tabChats=new Map(),clients=new Set();
    const local=chrome.storage.local,session=chrome.storage.session;
    let loaded=null,saveTimer=null;

    function revive(c){
      if(!c||typeof c.id!=='string'||!Array.isArray(c.messages))return null;
      const messages=c.messages.filter(m=>m&&typeof m.text==='string'&&(m.role==='user'||m.role==='assistant')).slice(-MAX_MESSAGES)
        .map(m=>{const steps=stepsOf(m.steps),timeline=timelineOf(m.timeline);const {steps:_,timeline:_____,shot:__,shots:____,page:___,...rest}=m;const shots=shotsOf(m);const page=m.page&&typeof m.page.url==='string'?{url:str(m.page.url,8192),title:str(m.page.title,500)}:null;return {...rest,...(steps.length?{steps}:{}),...(timeline.length?{timeline:settled(timeline)}:{}),...(shots.length?{shots}:{}),...(page?{page}:{})};});
      let draft=str(c.draft,QUESTION_MAX);
      // The extension restarted before this question was answered: put it back in the box.
      let restore=null;
      if(messages.at(-1)?.role==='user'){const q=messages.pop();draft=[q.text,draft].filter(Boolean).join('\n').slice(0,QUESTION_MAX);restore=uuid();}
      return {id:c.id,tabId:null,url:str(c.url,8192),title:str(c.title,500),site:str(c.site,200),favicon:str(c.favicon,4000),messages,draft,detached:c.detached===true,quote:null,tabs:[],queue:[],shots:[],notice:null,pending:null,restore,created:num(c.created),updated:num(c.updated)};
    }
    function load(){
      return loaded||=(async()=>{
        try{const saved=(await local.get('cindyChats')).cindyChats;for(const c of Array.isArray(saved)?saved:[]){const chat=revive(c);if(chat&&!chats.has(chat.id))chats.set(chat.id,chat);}}catch{}
        // The background was restarted (Chrome stops idle extension workers): the quote and tabs come
        // back, a chat that had only those is made again, and questions that were waiting in the
        // queue go back into the box after the one being asked.
        try{
          const kept=(await session?.get('cindyChatComposer'))?.cindyChatComposer;
          for(const [chatId,c] of Array.isArray(kept)?kept:[]){
            if(typeof chatId!=='string'||!c||typeof c!=='object')continue;
            let chat=chats.get(chatId);
            if(!chat){const url=str(c.url,8192);chat={id:chatId,tabId:null,url,title:str(c.title,500),site:hostOf(url),favicon:favicon({favIconUrl:c.favicon}),messages:[],draft:'',detached:false,quote:null,tabs:[],queue:[],shots:[],notice:null,pending:null,restore:null,created:num(c.created),updated:num(c.created)};chats.set(chatId,chat);}
            const quote=str(c.quote,QUOTE_MAX).trim();if(quote){chat.quote=quote;chat.quotePinned=c.quotePinned===true;}
            chat.tabs=tabList(c.tabs);
            const queued=(Array.isArray(c.queue)?c.queue:[]).map(q=>str(q,QUESTION_MAX).trim()).filter(Boolean);
            if(queued.length){chat.draft=[chat.draft,...queued].filter(Boolean).join('\n').slice(0,QUESTION_MAX);chat.restore=uuid();}
          }
        }catch{}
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
      // Previews of the last few pictures in a chat are kept, at most MAX_SHOTS in all; older ones go,
      // so history stays small.
      const keepShots=c=>{const keep=new Set();let n=0;for(const m of [...c.messages].reverse()){if(!m.shots?.length)continue;if(n+m.shots.length>MAX_SHOTS)break;n+=m.shots.length;keep.add(m);}return keep;};
      const saved=list.map(c=>({id:c.id,url:c.url,title:c.title,site:c.site,favicon:c.favicon,draft:c.draft,detached:c.detached,created:c.created,updated:c.updated,
        messages:((shots,timed)=>c.messages.slice(-MAX_MESSAGES).map(m=>({role:m.role,text:m.text.slice(0,MAX_TEXT),...(m.model?{model:m.model}:{}),...(m.quote?{quote:m.quote}:{}),...(m.tabs?{tabs:m.tabs}:{}),...(m.source?{source:m.source}:{}),...(m.page?{page:m.page}:{}),...(m.transcript?{transcript:true}:{}),...(m.stopped?{stopped:true}:{}),...(m.at?{at:m.at}:{}),...(m.timeline?.length&&timed.has(m)?{timeline:m.timeline}:plainSteps(m).length?{steps:plainSteps(m)}:{}),...(m.worked?{worked:m.worked}:{}),...(m.shots?.length&&shots.has(m)?{shots:m.shots}:{})})))(keepShots(c),new Set(c.messages.filter(m=>m.timeline?.length).slice(-KEEP_TIMELINES)))}));
      local.set({cindyChats:saved}).catch(()=>{});
      const composer=[...chats.values()].filter(c=>keep.has(c.id)||c.tabId!=null).filter(c=>c.quote||c.tabs.length||c.queue.length)
        .map(c=>[c.id,{quote:c.quote,quotePinned:!!c.quotePinned,tabs:c.tabs,queue:c.queue.map(q=>q.question),url:c.url,title:c.title,favicon:c.favicon,created:c.created}]);
      session?.set({cindyChatTabs:[...tabChats],cindyChatComposer:composer}).catch(()=>{});
    }
    function save(){clearTimeout(saveTimer);saveTimer=setTimeout(persist,250);}

    const view=chat=>chat&&{id:chat.id,url:chat.url,title:chat.title,site:chat.site,messages:chat.messages,draft:chat.draft,quote:chat.quote,tabs:chat.tabs,queue:chat.queue.map(q=>({id:q.id,question:q.question,...(q.quote?{quote:q.quote}:{}),...(q.shots?.length?{shot:true}:{})})),restore:chat.restore,shots:chat.shots.map(s=>({id:s.id,...shotView(s)})),detached:chat.detached,notice:chat.notice,
      pending:chat.pending&&{id:chat.pending.id,text:chat.pending.text,stage:chat.pending.stage,model:chat.pending.model,question:chat.pending.question,regenerate:chat.pending.regenerate,started:chat.pending.started,steps:chat.pending.steps,timeline:chat.pending.timeline,waiting:chat.pending.waiting,interaction:chat.pending.interaction,answering:chat.pending.answering,answered:chat.pending.answered},
      canContinue:chat.messages.some(m=>m.role==='assistant'),...(chat.approval?{approval:{id:chat.approval.id,kind:chat.approval.kind,label:chat.approval.label,site:chat.approval.site}}:{})};
    const post=(client,message)=>{try{client.port.postMessage(message);}catch{}};
    const trashed=new Map();
    const allowances=new Map();
    function history(){
      return [...chats.values()].filter(c=>c.messages.length).sort((a,b)=>b.updated-a.updated).slice(0,MAX_CHATS)
        .map(c=>({id:c.id,title:c.title||c.site||c.url,site:c.site,updated:c.updated,count:c.messages.length,preview:str(c.messages.find(m=>m.role==='user')?.text,120),asked:c.messages.filter(m=>m.role==='user').slice(-12).map(m=>str(m.text,160)),running:!!c.pending}));
    }
    function historyChanged(){for(const c of clients)if(c.history)post(c,{type:'history',items:history()});}
    function publish(chat,{except}={}){for(const c of clients)if(c.chatId===chat.id&&c!==except)post(c,{type:'chat',chat:view(chat)});historyChanged();}
    function stream(chat){const p=chat.pending;for(const c of clients)if(c.chatId===chat.id)post(c,{type:'stream',chatId:chat.id,text:p?.text||'',stage:p?.stage||'',steps:p?.steps||[],timeline:p?.timeline||[],waiting:!!p?.waiting,interaction:p?.interaction||null,answering:p?.answering||null,answered:p?.answered||null});}

    function fresh(tab){
      const url=str(tab?.url,8192);
      const chat={id:uuid(),tabId:tab?.id??null,url,title:str(tab?.title,500),site:hostOf(url),favicon:favicon(tab),messages:[],draft:'',detached:false,quote:null,tabs:[],queue:[],shots:[],notice:null,pending:null,restore:null,created:now(),updated:now()};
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
      if(chat&&!samePage(chat.url,tab.url)){
        if(!chat.messages.length&&!chat.pending){chat.url=str(tab.url,8192);chat.title=str(tab.title,500);chat.site=hostOf(chat.url);chat.shots=chat.shots.filter(uploaded);}
        // A chat whose answer is still being written follows its tab, as when its agent opens a link.
        else if(chat.pending){chat.url=str(tab.url,8192);chat.title=str(tab.title,500)||chat.title;chat.site=hostOf(chat.url);chat.shots=chat.shots.filter(uploaded);}
        // Like the app's side panels, a conversation goes on when its tab moves to another page of the same
        // site, as long as it was used in the last half hour; the next question carries the new page. Another
        // site starts a new chat, so its page never shares an agent task with what was read before. A quote
        // or a screenshot of the old page stays behind.
        else if(now()-chat.updated<=FOLLOW_MS&&siteOf(chat.url)&&siteOf(chat.url)===siteOf(tab.url)){chat.url=str(tab.url,8192);chat.title=str(tab.title,500)||chat.title;chat.site=hostOf(chat.url);chat.shots=chat.shots.filter(uploaded);chat.quote=null;chat.quotePinned=false;chat.approval=null;}
        else chat=null;
      }
      if(!chat)chat=fresh(tab);
      else if(!chat.messages.length&&tab.title)chat.title=str(tab.title,500);
      chat.favicon=favicon(tab)||chat.favicon;
      bind(tab,chat);return chat;
    }

    function contextFor(chat,quote,{page,regenerate,revised,tabs,mark,pictures=[],tabId}){
      const ctx={v:2,...(page?{}:{page:false}),...(Number.isInteger(tabId)?{tab:{id:tabId}}:{}),...(pictures.length===1&&uploaded(pictures[0])?{image:'upload'}:{}),...(pictures.length>1?{images:pictures.map(s=>uploaded(s)?'upload':'shot')}:{}),...(regenerate?{regenerate:true}:{}),...(revised?{revised:true}:{}),...(tabs?{tabs,tabMark:mark}:{}),...(quote?{quote:quote.slice(0,QUOTE_MAX)}:{})};
      let earlier='';
      for(const m of chat.messages.slice(0,-1).reverse()){
        const text=m.text.length>1500?m.text.slice(0,1500)+'…':m.text,line=m.role+': '+text+'\n';
        if(JSON.stringify({...ctx,earlier:line+earlier}).length>CONTEXT_MAX)break;
        earlier=line+earlier;
      }
      return JSON.stringify(earlier?{...ctx,earlier}:ctx);
    }

    // Reads the tabs added to a question, sharing one budget; a tab that is gone or unreadable is skipped.
    // A tab that has since moved to another page is left out: only the page the user picked is sent.
    async function readTabs(list){
      const out=[],each=Math.floor(TABS_BUDGET/Math.max(1,list.length));let moved=0;
      for(const item of list){
        const tab=await chrome.tabs.get(item.id).catch(()=>null);
        if(!tab||!pageable(tab.url))continue;
        if(!samePage(tab.url,item.url)){moved++;continue;}
        try{
          const results=await chrome.scripting.executeScript({target:{tabId:tab.id},func:readChatPage,args:[each]});
          const read=results.find(r=>r.frameId===0)?.result;
          if(!samePage(read?.source?.url,item.url)){moved++;continue;}
          if(read?.text?.trim())out.push({title:str(read.source.title||tab.title,200),url:str(read.source.url,2000),text:read.text,truncated:read.truncated});
        }catch{}
      }
      return {tabs:out,moved};
    }
    const tabList=list=>{const picked=(Array.isArray(list)?list:[]).filter(t=>t&&Number.isInteger(t.id)&&pageable(t.url)).slice(0,MAX_TABS)
      .map(t=>({id:t.id,title:str(t.title,200)||str(t.url,200),url:str(t.url,2000),favicon:favicon(t)||favicon({favIconUrl:t.favicon})}));return picked.filter((t,i)=>picked.findIndex(x=>x.id===t.id)===i);};
    async function ask(m){
      const chat=chats.get(m.chatId);if(!chat)return;
      // Asking something else sets aside a step that was waiting for the user's OK.
      if(chat.approval&&m.approved!==true)chat.approval=null;
      // A screenshot still being taken goes with this question, not the next one.
      if(chat.capturing)await chat.capturing;
      // Sent while an answer is being written: it waits its turn, like the app's queue.
      if(chat.pending){
        const question=str(m.question,QUESTION_MAX).trim();
        if(!question||m.regenerate===true||chat.queue.length>=MAX_QUEUE)return;
        chat.queue.push({id:uuid(),question,quote:chat.quote,tabs:chat.tabs,shots:chat.shots,route:m.route,modelName:m.modelName});
        chat.quote=null;chat.quotePinned=false;chat.tabs=[];chat.shots=[];chat.draft='';publish(chat);save();return;
      }
      const last=chat.messages.at(-1),regenerate=m.regenerate===true&&last?.role==='assistant'&&chat.messages.at(-2)?.role==='user';
      // An answer is regenerated only on the page its question was asked on.
      if(regenerate&&chat.messages.at(-2).page?.url&&!samePage(chat.messages.at(-2).page.url,chat.url))return;
      let question=str(m.question,QUESTION_MAX).trim(),quote=m.queued?m.queued.quote:chat.quote,extra=(m.queued?m.queued.tabs:chat.tabs)||[],shots=(m.queued?m.queued.shots:chat.shots)||[],replaced=null;
      if(regenerate){replaced=chat.messages.pop();const asked=chat.messages.at(-1);question=asked.text;quote=asked.quote||null;extra=[];shots=sameShots(asked.shots,chat.lastShots)?chat.lastShots:[];}
      else{if(!question)return;chat.messages.push({role:'user',text:question,...(chat.url?{page:{url:chat.url,title:chat.title}}:{}),...(quote?{quote}:{}),...(extra.length?{tabs:extra.map(t=>({title:t.title,url:t.url}))}:{}),...(shots.length?{shots:shots.map(shotView)}:{}),at:now()});if(chat.messages.length===1&&!chat.title)chat.title=question.slice(0,80);}
      const id=uuid(),modelName=str(m.modelName,200),revised=chat.revised===true;
      chat.pending={id,text:'',stage:'',model:modelName,question,regenerate,started:now(),steps:[],timeline:[],waiting:false};chat.draft='';chat.notice=null;chat.updated=now();chat.revised=false;
      if(!m.queued&&!regenerate){chat.quote=null;chat.quotePinned=false;chat.tabs=[];chat.shots=[];}
      if(shots.length)chat.lastShots=shots;
      publish(chat);save();
      const live=()=>chat.pending?.id===id;
      try{
        const cfg=await config();
        if(!live())return;
        if(!cfg?.features?.includes('webpage-chat-v1'))throw Error('UPDATE_CINDY_CHROME');
        const tab=chat.tabId!=null?await chrome.tabs.get(chat.tabId).catch(()=>null):null;
        let page=null,notice=null;
        if(!chat.detached&&pageable(chat.url)){
          if(!tab||!samePage(tab.url,chat.url))throw Error('PAGE_CHANGED');
          const results=await chrome.scripting.executeScript({target:{tabId:tab.id},func:readChatPage,args:[extra.length?MAIN_WITH_TABS:PAGE_BUDGET]});
          if(!live())return;
          const top=results.find(r=>r.frameId===0),read=top?.result;
          if(!read?.source?.url||!samePage(read.source.url,chat.url))throw Error('PAGE_CHANGED');
          // On a video page the captions say what it is about: they go first under their own heading,
          // marked for this question, ahead of the rest of the page (mostly other videos and comments).
          const captions=transcript?await transcript(tab.id,read.source.url).catch(()=>null):null;
          // Tabs the user added need room too: the main page's captions or PDF take less then.
          const room=extra.length?8000:15000;
          if(!live())return;
          if(captions?.text){
            const mark=uuid().replace(/-/g,'').slice(0,8);
            const head='## Video transcript '+mark+(captions.language?' ('+captions.language+')':'')+'\n';
            const body=(head+captions.text).slice(0,room),cut=captions.truncated||head.length+captions.text.length>room;
            const whole=body+(read.text.trim()?'\n\n---\n## Page '+mark+'\n'+read.text:''),text=whole.slice(0,extra.length?12000:19900);
            page={...read,text,truncated:read.truncated||cut||whole.length>text.length,documentId:top.documentId,transcript:true};
          }
          // Chrome shows a PDF in its own viewer, out of reach of page scripts: the agent is given the
          // document's address to read it with its own tools, under a heading marked for this question.
          else if(read.pdf){
            const mark=uuid().replace(/-/g,'').slice(0,8);
            // The extension reads the PDF's text itself when it can, as it reads any page.
            const doc=pdfText?await pdfText(read.source.url,extra.length?9000:18000).catch(()=>null):null;
            const title=read.source.title.replace(/\s+/g,' ').trim().slice(0,200);
            if(!live())return;
            if(doc?.text)page={...read,text:('## PDF document '+mark+(title?': '+title:'')+' ('+doc.pages+' pages'+(doc.truncated?', first '+doc.read+' read':'')+')\n'+doc.text).slice(0,19900),truncated:!!doc.truncated,documentId:top.documentId,pdf:true};
            else page={...read,text:'## PDF document '+mark+'\nThis tab shows a PDF: '+read.source.url+(title?'\nTitle: '+title:'')+'\nIts text is not part of the page. Before answering anything about what it says, download the PDF from that address with your tools and read it; do not answer from memory or from the title alone.',documentId:top.documentId,pdf:true};
          }
          else if(read.text.trim())page={...read,documentId:top.documentId};else notice={key:'noText'};
        }
        // The question keeps the title its page really had; a single-page site may not have updated the
        // tab's title when the chat moved.
        if(page?.source?.title&&samePage(page.source.url,chat.url)){const title=str(page.source.title,500),asked=chat.messages.findLast(x=>x.role==='user');if(asked?.page&&samePage(asked.page.url,page.source.url))asked.page.title=title;chat.title=title;}
        // Other tabs the user added ride along in the page text, each under its own heading.
        const {tabs:others,moved}=extra.length?await readTabs(extra.filter(t=>t.id!==tab?.id)):{tabs:[],moved:0};
        if(!live())return;
        if(moved&&!notice)notice={key:'tabMoved'};
        // Each added tab gets a heading with a mark made for this question, so text on a page cannot
        // pass itself off as another tab the user added.
        const mark=others.length?uuid().replace(/-/g,'').slice(0,8):'';
        if(others.length){
          const joined=others.map(t=>'\n\n---\n## Other tab '+mark+': '+t.title+' ('+t.url+')\n'+t.text).join('');
          const truncated=others.some(t=>t.truncated);
          page=page?{...page,text:(page.text+joined).slice(0,19900),truncated:page.truncated||truncated||page.text.length+joined.length>19900}:{text:joined.trimStart().slice(0,19900),source:{url:'',title:''},truncated};
        }
        const route=m.route&&typeof m.route==='object'?m.route:undefined;
        // A screenshot goes only with a question about the page it shows; a picture the user added goes
        // with any question. Both need a Cindy that carries pictures, and several need a newer one.
        let pictures=shots.filter(s=>uploaded(s)||samePage(s.url,chat.url));
        if(pictures.length<shots.length)notice=notice||{key:'shotDropped'};
        if(pictures.length&&!cfg.features.includes('learning-image-v1')){notice=notice||{key:pictures.some(uploaded)?'imageDropped':'shotDropped'};pictures=[];}
        if(pictures.some(uploaded)&&!cfg.features.includes('webpage-chat-upload-v1')){pictures=pictures.filter(s=>!uploaded(s));notice=notice||{key:'imageDropped'};}
        if(pictures.length>1&&!(cfg.features.includes('webpage-chat-images-v1')&&cfg.features.includes('learning-images-v1'))){pictures=pictures.slice(0,1);notice=notice||{key:'imagesOne'};}
        // The question shows only the pictures that really went with it.
        if(pictures.length<shots.length){const asked=chat.messages.findLast(x=>x.role==='user');if(asked){if(pictures.length)asked.shots=pictures.map(shotView);else delete asked.shots;}chat.lastShots=pictures;}
        const images=pictures.map(s=>s.base64);
        const payload=()=>({op:'conversation',scenario:'webpage-chat',instruction:question,text:page?page.text:'-',
          context:contextFor(chat,quote,{page:!!page,regenerate,revised,tabs:others.length,mark,pictures,tabId:page?.documentId?tab?.id:undefined}),source:page?page.source:{url:'',title:''},...(route?{route}:{}),
          ...(images.length===1?{image:images[0]}:images.length>1?{images}:{})});
        // Cindy takes at most REQUEST_MAX bytes per question. Several pictures are made smaller to fit
        // beside the page text; a single one keeps its size and the page text gives way.
        const size=()=>new TextEncoder().encode(JSON.stringify({id,request:payload()})).length;
        let over=size()-REQUEST_MAX;
        if(over>0&&images.length>1){
          const lengths=images.map(x=>x.length),room=shareRoom(lengths,lengths.reduce((a,b)=>a+b,0)-over-2000);
          for(const [i,max] of room.entries()){
            if(max>=lengths[i])continue;
            const smaller=shrink&&max>=40000?await shrink(images[i],max).catch(()=>null):null;
            if(!live())return;
            if(!smaller||smaller.length>max)throw Error('REQUEST_TOO_LARGE');
            images[i]=smaller;
          }
          over=size()-REQUEST_MAX;
        }
        if(over>0&&page){page={...page,text:page.text.slice(0,Math.max(0,page.text.length-Math.ceil(over/2)-200)),truncated:true};over=size()-REQUEST_MAX;}
        if(over>0)throw Error('REQUEST_TOO_LARGE');
        const result=await request({
          request:payload(),
          tabId:tab?.id,documentId:page?.documentId,chatId:chat.id,pageless:!page?.documentId,
          // Words in flight are only what Cindy reports now: once a step starts they are narration in the timeline.
          onProgress:p=>{if(!live())return;chat.pending.text=typeof p?.text==='string'?p.text:'';if(typeof p?.stage==='string')chat.pending.stage=p.stage;
            if(Array.isArray(p?.steps))chat.pending.steps=stepsOf(p.steps);if(Array.isArray(p?.timeline))chat.pending.timeline=timelineOf(p.timeline);chat.pending.waiting=p?.waiting===true;
            chat.pending.interaction=chat.pending.waiting?interactionOf(p?.interaction):null;stream(chat);},
        },id);
        if(!live())return;
        if(!result?.ok)throw Object.assign(Error(result?.error||'MODEL_UNAVAILABLE'),{detail:typeof result?.detail==='string'?result.detail.slice(0,300):undefined});
        const steps=stepsOf(result.steps).length?stepsOf(result.steps):chat.pending.steps;
        // What the agent said last is the answer itself; a live timeline may still hold it as narration.
        const sofar=chat.pending.timeline.slice();while(sofar.at(-1)?.type==='text')sofar.pop();
        const timeline=settled(timelineOf(result.timeline).length?timelineOf(result.timeline):sofar);
        chat.messages.push({role:'assistant',text:str(result.text,MAX_TEXT),model:modelName||str(result.model,200),...(page?.source.url?{source:{url:page.source.url,title:page.source.title}}:{}),...(page?.transcript?{transcript:true}:{}),...(steps.length||timeline.length?{worked:now()-chat.pending.started}:{}),...(steps.length?{steps}:{}),...(timeline.length?{timeline}:{}),at:now()});
        chat.notice=page?.truncated?{key:'partial'}:notice;
      }catch(error){
        if(!live())return;
        chat.notice={error:error?.message||'MODEL_UNAVAILABLE',...(error?.detail?{detail:error.detail}:{})};
        if(regenerate){if(replaced)chat.messages.push(replaced);}
        else if(chat.messages.at(-1)?.role==='user'){chat.messages.pop();if(quote&&!chat.quote){chat.quote=quote;chat.quotePinned=true;}if(extra.length&&!chat.tabs.length)chat.tabs=extra;if(shots.length&&!chat.shots.length)chat.shots=shots;unqueue(chat,question);}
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
    // The first waiting question's quote and tabs come back too, unless something else is being composed.
    function unqueue(chat,first=''){
      const head=chat.queue[0];
      if(head&&!first){if(head.quote&&!chat.quote){chat.quote=head.quote;chat.quotePinned=true;}if(head.tabs?.length&&!chat.tabs.length)chat.tabs=head.tabs;if(head.shots?.length&&!chat.shots.length)chat.shots=head.shots;}
      chat.draft=[first,...chat.queue.map(q=>q.question),chat.draft].filter(Boolean).join('\n').slice(0,QUESTION_MAX);chat.queue=[];chat.restore=uuid();
    }
    // Stop keeps what was already written, like the app.
    function stop(chat,{notice=true}={}){
      const p=chat?.pending;if(!p)return;
      cancel(p.id);chat.pending=null;
      // A step cut off by Stop did not finish; words already shown as the answer are not narration too.
      const cut=(p.timeline||[]).map(item=>item.type==='step'&&item.status==='running'?{...item,status:'skipped'}:item);
      if(p.text.trim())while(cut.at(-1)?.type==='text')cut.pop();
      if(p.text.trim()||p.steps?.length||cut.length)chat.messages.push({role:'assistant',text:p.text,model:p.model,stopped:true,...(p.steps?.length||cut.length?{worked:now()-p.started}:{}),...(p.steps?.length?{steps:p.steps}:{}),...(cut.length?{timeline:cut}:{}),at:now()});
      if(chat.queue.length)unqueue(chat);
      if(notice)chat.notice={key:'stopped'};
      chat.updated=now();publish(chat);save();
    }
    async function continueInCindy(chat){
      if(!chat?.messages.some(m=>m.role==='assistant')&&!chat?.pending)throw Error('NO_TASK');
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
          chat.quote=typeof m.quote==='string'&&m.quote.trim()?m.quote.trim().slice(0,QUOTE_MAX):null;chat.quotePinned=!!chat.quote;publish(chat);save();}return;
        case 'tabs':if(chat){chat.tabs=tabList((Array.isArray(m.tabs)?m.tabs:[]).filter(t=>t?.id!==chat.tabId));publish(chat);save();}return;
        case 'selection':if(Number.isInteger(m.tabId))await selection(m.tabId,m.text);return;
        case 'capture':{
          if(!chat||!capture||chat.capturing)return;
          if(chat.shots.length>=MAX_IMAGES){chat.notice={key:'imagesMax'};publish(chat);return;}
          let done;chat.capturing=new Promise(r=>{done=r;});
          try{
            if(chat.tabId==null)throw Error('SCREENSHOT_UNAVAILABLE');
            const shot=await capture(chat.tabId);
            if(!samePage(shot.url,chat.url))throw Error('PAGE_CHANGED');
            if(chat.shots.length>=MAX_IMAGES)throw Error('IMAGES_FULL');
            chat.shots=[...chat.shots,{id:uuid(),base64:shot.base64,thumb:shot.thumb,url:chat.url}];if(chat.notice?.key==='shotFailed')chat.notice=null;
          }catch(error){chat.notice={key:error?.message==='IMAGES_FULL'?'imagesMax':'shotFailed'};}
          finally{chat.capturing=null;done();}
          publish(chat);return;
        }
        case 'unshot':if(chat){chat.shots=typeof m.id==='string'?chat.shots.filter(s=>s.id!==m.id):[];publish(chat);}return;
        case 'image':{
          if(!chat)return;
          const image=uploadOf(m.image);
          if(!image)chat.notice={key:'imageFailed'};
          else if(chat.shots.length>=MAX_IMAGES)chat.notice={key:'imagesMax'};
          else{chat.shots=[...chat.shots,{id:uuid(),...image}];if(chat.notice&&!chat.notice.error)chat.notice=null;}
          publish(chat);return;
        }
        case 'approval':return decide(chat,m);
        case 'answer':{
          // The user's answer to what the run waits for. Allowing also asks in Cindy's own dialog.
          const p=chat?.pending;
          if(!p?.interaction||p.interaction.ref!==m.ref||p.answering)return;
          p.answering=m.ref;stream(chat);
          const r=await request({request:{op:'answer',ref:m.ref,answer:m.answer,source:{url:'',title:''}},chatId:chat.id},uuid()).catch(e=>({ok:false,error:e?.message}));
          if(chat.pending!==p)return;
          p.answering=null;
          if(r?.ok&&r.answered)p.answered=m.ref;
          else if(r?.ok)chat.notice={key:'allowCancelled'};
          else if(r?.error!=='TARGET_UNAVAILABLE')chat.notice=r?.error==='ALLOW_IN_CINDY'||r?.error==='ANSWER_IN_CINDY'?{key:'allowElsewhere'}:r?.error==='TASK_BUSY'?{key:'allowBusy'}:{error:r?.error||'ANSWER_FAILED'};
          if(chat.notice)publish(chat);stream(chat);return;
        }
        case 'unqueue':{
          const at=chat?(typeof m.id==='string'?chat.queue.findIndex(q=>q.id===m.id):-1):-1;
          if(at>=0){chat.queue.splice(at,1);publish(chat);save();}return;
        }
        case 'edit':{
          // Take the last question back to change it; its answer goes with it.
          if(!chat||chat.pending)return;
          const last=chat.messages.at(-1),asked=last?.role==='assistant'?chat.messages.at(-2):last;
          if(asked?.role!=='user')return;
          chat.messages.splice(chat.messages.indexOf(asked));
          chat.draft=asked.text;chat.quote=asked.quote||null;chat.quotePinned=!!chat.quote;chat.revised=true;chat.notice=null;chat.restore=uuid();
          // The question's pictures come back first; pictures already in the box stay after them.
          const back=sameShots(asked.shots,chat.lastShots)?chat.lastShots.filter(s=>uploaded(s)||samePage(s.url,chat.url)):[];
          if(back.length){const merged=[...back,...chat.shots.filter(s=>!back.includes(s))];chat.shots=merged.slice(0,MAX_IMAGES);if(merged.length>MAX_IMAGES)chat.notice={key:'imagesMax'};}
          publish(chat);save();return;
        }
        case 'undelete':{
          const kept=trashed.get(m.chatId);if(!kept)return;
          clearTimeout(kept.timer);trashed.delete(m.chatId);kept.chat.updated=kept.updated;chats.set(kept.chat.id,kept.chat);persist();historyChanged();return;
        }
        case 'detach':if(chat){chat.detached=m.detached===true;publish(chat);save();}return;
        case 'dismiss':if(chat){chat.notice=null;}return;
        case 'history':client.history=m.open===true;if(client.history)post(client,{type:'history',items:history()});return;
        case 'open':{
          if(!chat||!m.tab||!Number.isInteger(m.tab.id))return;
          if(!samePage(chat.url,str(m.tab.url,8192)))chat.shots=chat.shots.filter(uploaded);
          chat.url=str(m.tab.url,8192);chat.favicon=favicon(m.tab)||chat.favicon;
          for(const [tabId,id] of tabChats)if(id===chat.id&&tabId!==m.tab.id)tabChats.delete(tabId);
          bind(m.tab,chat);client.chatId=chat.id;post(client,{type:'chat',chat:view(chat)});historyChanged();return;
        }
        case 'delete':{
          if(!chat)return;
          // A deleted chat can come back for a few seconds, like the app's reversible archive.
          const updated=chat.updated;stop(chat,{notice:false});chats.delete(chat.id);chat.tabId=null;
          clearTimeout(trashed.get(chat.id)?.timer);trashed.set(chat.id,{chat,updated,timer:setTimeout(()=>trashed.delete(chat.id),UNDO_MS)});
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
        if(chat.quotePinned||picked===chat.dismissedQuote||picked===chat.quote)return;
        chat.quote=picked;chat.quotePinned=false;chat.dismissedQuote=null;
      }else{
        chat.dismissedQuote=null;
        if(!chat.quote||chat.quotePinned)return;
        chat.quote=null;
      }
      publish(chat);save();
    }
    // The agent working on a tab is the side panel's own while that tab's chat waits for its answer;
    // the page's working badge then offers Stop instead of opening a task the user never sees.
    const waitingOn=tabId=>{const id=tabChats.get(tabId);return id?chats.get(id):null;};
    const busyOn=tabId=>!!waitingOn(tabId)?.pending;
    async function stopOn(tabId){await load();const chat=waitingOn(tabId);if(!chat?.pending)return false;stop(chat);return true;}
    // A page step the agent was refused can be allowed once by the user from the panel. The allowance is
    // kept here, outside the page and out of the agent's reach, for that tab, step and site only, and for
    // two minutes; the page's check spends it on the matching step.
    function needsApproval(tabId,step){
      const chat=waitingOn(tabId);
      if(!chat||!APPROVABLE.has(step?.kind)||typeof step.token!=='string'||!step.token)return false;
      chat.approval={id:uuid(),kind:step.kind,label:str(step.label,80),site:str(step.site,200),tabId,token:step.token,at:now()};
      publish(chat);
      return true;
    }
    // An allowance holds for the chat that asked, on its tab and site, until it is spent or two minutes
    // have passed since the agent was told.
    function allowanceFor(tabId,site){
      const granted=allowances.get(tabId);
      if(granted&&(granted.until<now()||tabChats.get(tabId)!==granted.chatId))allowances.delete(tabId);
      const live=allowances.get(tabId);
      if(!live||live.site!==site)return null;
      return {token:live.token,kind:live.kind,label:live.label,site:live.site};
    }
    const allowanceUsed=tabId=>{allowances.delete(tabId);};
    // Allowing waits for the answer to end, so the agent is told at once and the time starts then; a card
    // from another chat on the tab, or older than ten minutes, only goes away.
    function decide(chat,m){
      const a=chat?.approval;
      if(!a||a.id!==m.id||chat.pending)return;
      chat.approval=null;
      const current=tabChats.get(a.tabId)===chat.id&&now()-a.at<=APPROVAL_MAX_MS;
      if(m.decision!=='allow'||!current){publish(chat);return;}
      allowances.set(a.tabId,{token:a.token,kind:a.kind,label:a.label,site:a.site,chatId:chat.id,until:now()+ALLOWANCE_MS});
      publish(chat);
      return ask({chatId:chat.id,question:m.question,...(m.route?{route:m.route}:{}),modelName:m.modelName,approved:true});
    }
    return {connect,tabClosed,quote,selection,load,history,busyOn,stopOn,needsApproval,allowanceFor,allowanceUsed,_chats:chats};
  }
  globalThis.CindyChatService={create,readChatPage,samePage};
})();
