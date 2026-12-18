'use strict';
// Side panel chats live in the extension's background, not in the panel page: a question keeps
// running when the panel closes or another tab comes forward, and a reopened panel picks up the
// answer where it is. Panels connect over a port named "cindy-chat" and only render what they get.
(()=>{
  const WARM_EVERY_MS=120000,MAX_CHATS=50,MAX_MESSAGES=40,MAX_TEXT=120000,CONTEXT_MAX=4000,QUOTE_MAX=4001,MAX_QUOTES=8,QUOTES_SENT_MAX=8000,LEGACY_QUOTE_MAX=1500,QUESTION_MAX=4000,IMAGE_MAX=380000,UNDO_MS=8000,ALLOWANCE_MS=120000,APPROVAL_MAX_MS=600000,FOLLOW_MS=1800000,STOP_WAIT_MS=15000,STOP_POLL_MS=400;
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
    // Charts, drawings and embedded frames the text leaves out, counted when they are big enough to matter.
    let unseen=0;for(const node of document.querySelectorAll('canvas,iframe,svg,embed,object')){if(unseen>=50)break;const box=node.getBoundingClientRect();if(box.width>=120&&box.height>=80&&!node.closest('[aria-hidden="true"],[hidden]'))unseen++;}
    return {text:res.text,source:{url:location.href,title:document.title.slice(0,500)},truncated:res.truncated,...(unseen?{unseen}:{}),...(document.contentType==='application/pdf'?{pdf:true}:{})};
  }

  const str=(v,max=2000)=>typeof v==='string'?v.slice(0,max):'';
  const answerOf=v=>{const text=str(v,MAX_TEXT+1);if(text.length<=MAX_TEXT)return {text};const line=text.lastIndexOf('\n',MAX_TEXT);return {text:text.slice(0,line>MAX_TEXT/2?line:MAX_TEXT),truncated:true};};
  const num=v=>Number.isFinite(v)?v:0;
  // Passages quoted into a question, as the app keeps them: each up to 4000 characters and an ellipsis,
  // several per question in the order they were added. Chats saved before kept one, as quote.
  const quoteText=v=>str(v,QUOTE_MAX).trim();
  const clipQuote=v=>{const text=typeof v==='string'?v.trim():'';return text.length>=QUOTE_MAX?text.slice(0,QUOTE_MAX-1)+'…':text;};
  const quoteTexts=(list,legacy)=>{const out=[];for(const q of [...(Array.isArray(list)?list:[]),...(typeof legacy==='string'?[legacy]:[])]){const text=quoteText(typeof q==='string'?q:q?.text);if(text&&!out.includes(text))out.push(text);}return out.slice(0,MAX_QUOTES);};
  // A question asked in Cindy keeps its quotes the way the app writes them; they show as quotes here too.
  const splitQuotes=text=>{
    const core=globalThis.CindyQuotes;if(!core||!text.includes('<!-- cindy-composer-quote -->'))return {text,quotes:[]};
    const segments=core.parseChatQuoteSegments(text),quotes=quoteTexts(segments.filter(s=>s.kind==='quote').map(s=>s.quote.text));
    return quotes.length?{text:core.joinChatQuoteTextSegments(segments).trim(),quotes}:{text,quotes:[]};
  };
  // Sent quotes share one budget beside the page text: a small one keeps its words, long ones are shortened.
  const fitQuotes=list=>{
    const total=list.reduce((n,q)=>n+q.length,0);if(total<=QUOTES_SENT_MAX)return {quotes:list,cut:false};
    const room=shareRoom(list.map(q=>q.length),QUOTES_SENT_MAX-list.length);
    return {quotes:list.map((q,i)=>q.length<=room[i]?q:q.slice(0,Math.max(1,room[i])).trimEnd()+'…'),cut:true};
  };
  const pageable=url=>/^https?:/i.test(url||'');
  const hostOf=url=>{try{const u=new URL(url);return /^https?:$/.test(u.protocol)?u.hostname.replace(/^www\./,''):'';}catch{return '';}};
  const siteOf=url=>{const host=hostOf(url).toLowerCase(),labels=host.split('.');return labels.length>2&&['m','mobile'].includes(labels[0])?labels.slice(1).join('.'):host;};
  // Other sites the user let one chat work on, beyond the page's own; a plain site name each.
  const MAX_SITES=8,RUN_KEEP_MS=2*60*60*1000,RESUME_PAUSE_MS=2000;
  // How a long chat began and what the user asked along the way, kept apart from the messages (which
  // keep only the last MAX_MESSAGES): each request shortened to ASK_MAX, at most ASKS_MAX of them.
  const GOAL_MAX=1000,ASK_MAX=160,ASKS_MAX=100,ASKED_ROOM=1500;
  const asksOf=list=>(Array.isArray(list)?list:[]).filter(a=>a&&typeof a.text==='string'&&a.text.trim()).slice(-ASKS_MAX).map(a=>({text:a.text.slice(0,ASK_MAX),at:Number.isFinite(a.at)?a.at:0}));
  const siteName=v=>typeof v==='string'&&/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/.test(v)?v:null;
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
  const pageOf=globalThis.CindyLearning.chatPageKey;
  const samePage=(a,b)=>pageOf(a)===pageOf(b);
  const shotView=shot=>({thumb:shot.thumb,...(uploaded(shot)?{kind:'upload'}:{})});
  const sameShots=(a,b)=>a?.length>0&&a.length===b?.length&&a.every((x,i)=>x.thumb===b[i].thumb);
  // Shares room among pictures: each small one keeps its size, the rest split what is left evenly.
  const shareRoom=(lengths,total)=>{const out=[];let left=total;[...lengths.keys()].sort((a,b)=>lengths[a]-lengths[b]).forEach((i,k,order)=>{out[i]=Math.min(lengths[i],Math.floor(left/(order.length-k)));left-=out[i];});return out;};
  // What a run waits for, as Cindy summarised it; rendered as text only.
  const interactionOf=v=>v&&typeof v==='object'&&typeof v.ref==='string'&&/^[0-9a-f]{32}$/.test(v.ref)&&['permission','question','plan','other'].includes(v.kind)?v:null;
  const stepsOf=list=>Array.isArray(list)?list.filter(s=>s&&STEP_KINDS.has(s.kind)).slice(0,MAX_STEPS).map(s=>({kind:s.kind,detail:str(s.detail,240)})):[];
  // The run as Cindy reports it, in order: what the agent said, each step with its outcome, thinking.
  const TIMELINE_KINDS=new Set(['page','click','type','key','choose','hover','drag','scroll','open','tabs','shot','wait','close','upload',...STEP_KINDS]),STEP_STATES=new Set(['running','done','failed','skipped','waiting','unknown']);
  const timelineOf=list=>{
    if(!Array.isArray(list))return [];
    const out=[];
    for(const item of list.slice(0,MAX_TIMELINE+1)){
      if(item?.type==='text'&&typeof item.text==='string'&&item.text.trim())out.push({type:'text',text:str(item.text,600)});
      else if(item?.type==='step'&&TIMELINE_KINDS.has(item.kind)&&STEP_STATES.has(item.status))out.push({type:'step',kind:item.kind,detail:str(item.detail,240),...(typeof item.label==='string'&&item.label.trim()?{label:str(item.label.trim(),240)}:{}),status:item.status,
        ...(item.status==='done'&&item.empty===true?{empty:true}:{}),
        ...(Number.isFinite(item.ms)&&item.ms>=0?{ms:Math.round(Math.min(item.ms,36e5))}:{}),...((item.status==='failed'&&typeof item.error==='string'&&item.error.trim())||(item.status==='skipped'&&item.error==='REVIEW_REQUIRED')||(item.status==='unknown'&&item.error==='STEP_HALTED')?{error:str(item.error,160)}:{}),
        ...(item.status==='failed'&&item.error==='PAGE_OUT_OF_SCOPE'&&siteName(item.site)?{site:item.site}:{})});
      else if(item?.type==='think'){const ms=Number.isFinite(item.ms)&&item.ms>0?Math.round(Math.min(item.ms,36e5)):0,text=typeof item.text==='string'&&item.text.trim()?str(item.text.trim(),600):'';if(ms>=1000||text)out.push({type:'think',ms,...(text?{text}:{})});}
      else if(item?.type==='more'&&Number.isInteger(item.count)&&item.count>0)out.push({type:'more',count:Math.min(item.count,9999)});
    }
    return out;
  };
  // An answer whose run is no longer kept in full keeps its plain list of steps.
  const plainSteps=m=>m.steps?.length?m.steps:(m.timeline||[]).filter(item=>item.type==='step').slice(0,MAX_STEPS).map(item=>({kind:STEP_KINDS.has(item.kind)?item.kind:'browse',detail:item.detail}));
  // A stopped or finished run leaves nothing spinning.
  // A step whose outcome never came back is not reported as done: its result is unknown.
  const settled=list=>list.map(item=>item.type==='step'&&item.status==='running'?{...item,status:'unknown'}:item);

  function create({chrome,request,cancel,config,openTask,capture,transcript=null,pdfText=null,shrink=null,restoreTabs=null,now=Date.now,uuid=()=>crypto.randomUUID()}){
    const chats=new Map(),tabChats=new Map(),clients=new Set();
    const local=chrome.storage.local,session=chrome.storage.session;
    let loaded=null,saveTimer=null,writing=0,lastSaveFailed=false;

    const quoteItems=list=>quoteTexts(list).map(text=>({id:uuid(),text}));
    // What goes with the next question: the quotes added, then the page's selection.
    const boxQuotes=chat=>quoteTexts([...chat.quotes.map(q=>q.text),...(chat.live?[chat.live]:[])]);
    function addQuote(chat,value,id){
      const text=quoteText(value);
      if(!text||chat.quotes.some(q=>q.text===text)||chat.quotes.length>=MAX_QUOTES)return;
      chat.quotes=[...chat.quotes,{id:typeof id==='string'&&/^[\w-]{1,64}$/.test(id)&&!chat.quotes.some(q=>q.id===id)?id:uuid(),text}];
      if(chat.live===text)chat.live=null;
    }
    function revive(c,run){
      if(!c||typeof c.id!=='string'||!Array.isArray(c.messages))return null;
      const messages=c.messages.filter(m=>m&&typeof m.text==='string'&&(m.role==='user'||m.role==='assistant')).slice(-MAX_MESSAGES)
        .map(m=>{const steps=stepsOf(m.steps),timeline=timelineOf(m.timeline);const {steps:_,timeline:_____,shot:__,shots:____,page:___,quote:______,quotes:_______,...rest}=m;const shots=shotsOf(m),quotes=m.role==='user'?quoteTexts(m.quotes,m.quote):[];const page=m.page&&typeof m.page.url==='string'?{url:str(m.page.url,8192),title:str(m.page.title,500)}:null;return {...rest,...(quotes.length?{quotes}:{}),...(steps.length?{steps}:{}),...(timeline.length?{timeline:settled(timeline)}:{}),...(shots.length?{shots}:{}),...(page?{page}:{})};});
      let draft=str(c.draft,QUESTION_MAX);
      // The extension restarted before this question was answered. If its run had reached Cindy, the
      // chat reads that run on (see reattach); otherwise the question goes back in the box.
      let restore=null,pending=null,revivedRun=false,back=[];
      const reading=run&&typeof run.id==='string'&&/^[a-f0-9-]{36}$/.test(run.id)&&messages.at(-1)?.role==='user';
      if(reading)revivedRun=true;
      if(reading)pending={id:run.id,text:'',stage:'reconnecting',model:str(run.model,200),question:messages.at(-1).text,regenerate:false,started:num(run.started)||now(),steps:[],timeline:[],waiting:false,sent:true,reattach:true,...(typeof run.full==='boolean'?{full:run.full}:{})};
      else if(messages.at(-1)?.role==='user'){const q=messages.pop();draft=[q.text,draft].filter(Boolean).join('\n').slice(0,QUESTION_MAX);back=q.quotes||[];restore=uuid();}
      const sites=[...new Set((Array.isArray(c.sites)?c.sites:[]).map(siteName).filter(Boolean))].slice(0,MAX_SITES);
      for(const m of messages){
        if(m.widen!=='allowed'&&m.widen!=='declined')delete m.widen;
        if(m.limited===true)m.limited='review';if(m.limited!=='review'&&m.limited!=='ask')delete m.limited;if(!(m.unasked===true||m.unasked==='cindy')||m.limited!=='ask')delete m.unasked;
        if(!(typeof m.cindyId==='string'&&m.cindyId.length<=100)){delete m.cindyId;delete m.inCindy;delete m.running;}
      }
      const goal=str(c.goal,GOAL_MAX)||(messages[0]?.role==='user'?messages[0].text.slice(0,GOAL_MAX):''),asks=asksOf(c.asks);
      const inCindy=c.inCindy===true,syncCursor=typeof c.syncCursor==='string'&&c.syncCursor.length<=200?c.syncCursor:null,syncTask=typeof c.syncTask==='string'&&c.syncTask.length<=100?c.syncTask:null;
      return {id:c.id,tabId:null,url:str(c.url,8192),title:str(c.title,500),site:str(c.site,200),favicon:str(c.favicon,4000),messages,draft,sites,...(goal?{goal}:{}),asks,...(inCindy?{inCindy,syncCursor,...(syncTask?{syncTask}:{})}:{}),...(revivedRun?{revivedRun}:{}),detached:c.detached===true,quotes:quoteItems(back),live:null,tabs:[],queue:[],shots:[],notice:null,pending,restore,created:num(c.created),updated:num(c.updated)};
    }
    function load(){
      return loaded||=(async()=>{
        // Turns that were being answered when the extension's worker stopped, or the extension was reloaded
        // or updated (which clears its session storage): their runs go on in Cindy. Older ones are let go.
        const stored=async key=>{try{const v=(await local.get(key))?.[key];if(v!==undefined)return v;}catch{}try{return (await session?.get(key))?.[key];}catch{return undefined;}};
        let running={};{const kept=await stored('cindyChatRunning');if(kept&&typeof kept==='object')running=Object.fromEntries(Object.entries(kept).filter(([,r])=>now()-num(r?.started)<RUN_KEEP_MS));}
        try{const saved=(await local.get('cindyChats')).cindyChats;for(const c of Array.isArray(saved)?saved:[]){const chat=revive(c,running[c?.id]);if(chat&&!chats.has(chat.id))chats.set(chat.id,chat);}}catch{}
        // The background was restarted (Chrome stops idle extension workers): the quote and tabs come
        // back, a chat that had only those is made again, and questions that were waiting in the
        // queue go back into the box after the one being asked.
        try{
          const kept=await stored('cindyChatComposer');
          for(const [chatId,c] of Array.isArray(kept)?kept:[]){
            if(typeof chatId!=='string'||!c||typeof c!=='object')continue;
            let chat=chats.get(chatId);
            if(!chat){const url=str(c.url,8192);chat={id:chatId,tabId:null,url,title:str(c.title,500),site:hostOf(url),favicon:favicon({favIconUrl:c.favicon}),messages:[],draft:'',detached:false,quotes:[],live:null,tabs:[],queue:[],shots:[],notice:null,pending:null,restore:null,created:num(c.created),updated:num(c.created)};chats.set(chatId,chat);}
            // Quotes added to the box come back; a selection on the page that was quoted comes back as one.
            const quotes=quoteTexts(c.quotes,c.quotePinned===true?c.quote:null);if(quotes.length)chat.quotes=quoteItems(quotes);
            const live=quoteText(typeof c.live==='string'?c.live:c.quotePinned===true?'':c.quote);if(live&&!quotes.includes(live))chat.live=live;
            chat.tabs=tabList(c.tabs);
            // Each waiting question comes back as itself, with its quote, tabs, model and the page it was
            // asked about; pictures are too big to keep and are said to be gone.
            const queued=(Array.isArray(c.queue)?c.queue:[]).map(queueItemOf).filter(Boolean);
            if(queued.length&&!chat.queue.length){chat.queue=queued;chat.queuePaused='restored';}
          }
        }catch{}
        try{
          const bound=(await session?.get('cindyChatTabs'))?.cindyChatTabs??await restoreTabs?.(chrome);
          for(const [tabId,chatId] of Array.isArray(bound)?bound:[]){const chat=chats.get(chatId);if(Number.isInteger(tabId)&&chat){chat.tabId=tabId;tabChats.set(tabId,chatId);}}
        }catch{}
        for(const chat of chats.values())if(chat.pending?.reattach)reattach(chat);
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
      const saved=list.map(c=>({id:c.id,url:c.url,title:c.title,site:c.site,favicon:c.favicon,draft:c.draft,detached:c.detached,created:c.created,updated:c.updated,...(c.sites?.length?{sites:c.sites}:{}),...(c.goal?{goal:c.goal}:{}),...(c.asks?.length?{asks:c.asks}:{}),...(c.inCindy?{inCindy:true,syncCursor:c.syncCursor||null,...(c.syncTask?{syncTask:c.syncTask}:{})}:{}),
        messages:((shots,timed)=>c.messages.slice(-MAX_MESSAGES).map(m=>({role:m.role,text:m.text.slice(0,MAX_TEXT),...(m.model?{model:m.model}:{}),...(m.quotes?.length?{quotes:m.quotes}:{}),...(m.tabs?{tabs:m.tabs}:{}),...(m.source?{source:m.source}:{}),...(m.page?{page:m.page}:{}),...(m.transcript?{transcript:true}:{}),...(m.limited==='review'||m.limited==='ask'?{limited:m.limited,...(m.unasked&&m.limited==='ask'?{unasked:m.unasked}:{})}:{}),...(m.stopped?{stopped:true}:{}),...(m.truncated?{truncated:true}:{}),...(typeof m.failed==='string'?{failed:m.failed.slice(0,80)}:{}),...(m.widen?{widen:m.widen}:{}),...(m.cindyId?{cindyId:m.cindyId,inCindy:true,...(m.running?{running:true}:{}),...(m.waiting?{waiting:true}:{})}:{}),...(m.at?{at:m.at}:{}),...(m.timeline?.length&&timed.has(m)?{timeline:m.timeline}:plainSteps(m).length?{steps:plainSteps(m)}:{}),...(m.worked?{worked:m.worked}:{}),...(m.shots?.length&&shots.has(m)?{shots:m.shots}:{})})))(keepShots(c),new Set(c.messages.filter(m=>m.timeline?.length).slice(-KEEP_TIMELINES)))}));
      const composer=[...chats.values()].filter(c=>keep.has(c.id)||c.tabId!=null).filter(c=>c.quotes.length||c.live||c.tabs.length||c.queue.length)
        .map(c=>[c.id,{quotes:c.quotes.map(q=>q.text),...(c.live?{live:c.live}:{}),tabs:c.tabs,queue:c.queue.map(q=>({id:q.id,question:q.question,...(q.quotes?.length?{quotes:q.quotes}:{}),...(q.tabs?.length?{tabs:q.tabs}:{}),...(q.route?{route:q.route}:{}),...(q.modelName?{modelName:q.modelName}:{}),...(q.page?{page:q.page}:{}),...(q.shots?.length||q.lostImages?{lostImages:(q.shots?.length||0)+(q.lostImages||0)}:{})})),url:c.url,title:c.title,favicon:c.favicon,created:c.created}]);
      const running=Object.fromEntries([...chats.values()].filter(c=>c.pending?.sent&&!c.pending.stopping).map(c=>[c.id,{id:c.pending.id,model:c.pending.model,started:c.pending.started,...(typeof c.pending.full==='boolean'?{full:c.pending.full}:{})}]));
      // What is being asked and typed is kept where a reload or update of the extension leaves it; which
      // tab shows which chat is not, since tab numbers start again with the browser.
      writing++;
      local.set({cindyChats:saved,cindyChatComposer:composer,cindyChatRunning:running})
        .then(()=>{lastSaveFailed=false;},()=>{lastSaveFailed=true;}).finally(()=>{writing--;});
      session?.set({cindyChatTabs:[...tabChats]}).catch(()=>{});
    }
    function save(){clearTimeout(saveTimer);saveTimer=setTimeout(()=>{saveTimer=null;persist();},250);}
    function idlePanelTabs(){
      const ids=[];
      for(const client of clients){
        const idle=client.updateIdle,chat=chats.get(client.chatId);
        if(!idle||idle.version!==updateNotice?.version||now()-idle.since<30000||!chat||chat.tabId!==idle.tabId||
           chat.draft||chat.quotes.length||chat.tabs.length||chat.queue.length||ids.includes(idle.tabId))return null;
        ids.push(idle.tabId);
      }
      return ids;
    }
    function updateBlocked(){
      if((clients.size&&!idlePanelTabs())||saveTimer!==null||writing||lastSaveFailed||trashed.size)return true;
      for(const a of allowances.values())if(a.until>=now())return true;
      for(const c of chats.values()){
        if(c.pending||c.syncing||c.capturing||c.shots.length||c.queue.some(q=>q.shots?.length))return true;
        if(c.approval&&now()-c.approval.at<=APPROVAL_MAX_MS)return true;
      }
      return false;
    }
    let updateNotice=null;
    function notifyUpdate(version,manual=false){
      const message={type:'extensionUpdate',version,...(manual?{manual:true}:{})};
      updateNotice=version?message:null;
      for(const client of clients){client.updateIdle=null;post(client,message);}
    }
    function updateTabs(){
      const entries=[];
      for(const [tabId,id] of tabChats){
        const c=chats.get(id);
        if(c&&(kept(c)||c.quotes.length||c.tabs.length||c.queue.length))entries.push([tabId,id,c.url]);
      }
      return entries;
    }

    // The last answer stopped at a site this chat may not use yet: the user is offered to allow it.
    const widenOf=chat=>{
      const last=chat.messages.at(-1);
      if(chat.pending||last?.role!=='assistant'||last.widen)return null;
      const own=siteOf(chat.url),allowed=chat.sites||[];
      return [...(last.timeline||[])].reverse().find(i=>i.type==='step'&&i.error==='PAGE_OUT_OF_SCOPE'&&i.site&&i.site!==own&&!allowed.includes(i.site))?.site||null;
    };
    const view=chat=>chat&&{id:chat.id,...(chat.inCindy?{inCindy:true}:{}),...(chat.sites?.length?{sites:chat.sites}:{}),...(widenOf(chat)?{widen:widenOf(chat)}:{}),url:chat.url,title:chat.title,site:chat.site,favicon:chat.favicon,messages:chat.messages,draft:chat.draft,quotes:chat.quotes,live:chat.live||null,tabs:chat.tabs,queue:chat.queue.map(q=>({id:q.id,question:q.question,...(q.quotes?.length?{quotes:q.quotes}:{}),...(q.shots?.length?{shot:true}:{}),...(q.lostImages?{lostImages:q.lostImages}:{}),...(q.page?.url&&!samePage(q.page.url,chat.url)?{page:q.page}:{})})),...(chat.queuePaused&&chat.queue.length?{queuePaused:chat.queuePaused}:{}),restore:chat.restore,shots:chat.shots.map(s=>({id:s.id,...shotView(s)})),detached:chat.detached,notice:chat.notice,
      pending:chat.pending&&{id:chat.pending.id,opened:chat.pending.opened||0,text:chat.pending.text,stage:chat.pending.stage,...(chat.pending.stopping?{stopping:true}:{}),model:chat.pending.model,question:chat.pending.question,regenerate:chat.pending.regenerate,started:chat.pending.started,steps:chat.pending.steps,timeline:chat.pending.timeline,waiting:chat.pending.waiting,interaction:chat.pending.interaction,answering:chat.pending.answering,answered:chat.pending.answered},
      canContinue:chat.messages.some(m=>m.role==='assistant'),...(chat.approval?{approval:{id:chat.approval.id,kind:chat.approval.kind,label:chat.approval.label,site:chat.approval.site,...(chat.approval.allowed?{allowed:true}:{})}}:{})};
    const post=(client,message)=>{try{client.port.postMessage(message);}catch{}};
    const trashed=new Map();
    const allowances=new Map();
    function history(){
      return [...chats.values()].filter(kept).sort((a,b)=>b.updated-a.updated).slice(0,MAX_CHATS)
        .map(c=>({id:c.id,title:c.title||c.site||c.url,site:c.site,updated:c.updated,count:c.messages.length,preview:str(c.messages.find(m=>m.role==='user')?.text||c.title||c.site,120),asked:c.messages.filter(m=>m.role==='user').slice(-12).map(m=>str(m.text,160)),running:!!c.pending}));
    }
    function historyChanged(){
      let items;
      for(const c of clients)if(c.history)post(c,{type:'history',items:items??=history()});
    }
    function publish(chat,{except}={}){for(const c of clients)if(c.chatId===chat.id&&c!==except)post(c,{type:'chat',chat:view(chat)});historyChanged();}
    function reportOpened(chat,id,opened){
      const p=chat.pending;
      if(!p||p.id!==id||!Number.isSafeInteger(opened)||opened<=(p.opened||0)||p.stopping)return;
      p.opened=opened;
      for(const client of clients)if(client.chatId===chat.id)post(client,{type:'readActivity',chatId:chat.id,runId:id,opened});
    }
    function stream(chat){const p=chat.pending;for(const c of clients)if(c.chatId===chat.id)post(c,{type:'stream',chatId:chat.id,runId:p?.id,text:p?.text||'',stage:p?.stage||'',stopping:!!p?.stopping,steps:p?.steps||[],timeline:p?.timeline||[],waiting:!!p?.waiting,interaction:p?.interaction||null,answering:p?.answering||null,answered:p?.answered||null});}

    function fresh(tab){
      const url=str(tab?.url,8192);
      const chat={id:uuid(),tabId:tab?.id??null,url,title:str(tab?.title,500),site:hostOf(url),favicon:favicon(tab),messages:[],draft:'',detached:false,quotes:[],live:null,tabs:[],queue:[],shots:[],notice:null,pending:null,restore:null,created:now(),updated:now()};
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
      // After the extension was reloaded or updated no tab knows its chat: a chat whose answer was read on
      // after it, on this same page, is the one this tab was showing.
      if(!chat&&!tabChats.has(tab.id)){const bound=new Set(tabChats.values());chat=[...chats.values()].filter(c=>c.revivedRun&&!bound.has(c.id)&&samePage(c.url,tab.url)).sort((a,b)=>b.updated-a.updated)[0]||null;if(chat)delete chat.revivedRun;}
      if(chat&&!samePage(chat.url,tab.url)){
        if(!chat.messages.length&&!chat.pending){chat.url=str(tab.url,8192);chat.title=str(tab.title,500);chat.site=hostOf(chat.url);chat.shots=chat.shots.filter(uploaded);}
        // A chat whose answer is still being written follows its tab, as when its agent opens a link.
        else if(chat.pending){chat.url=str(tab.url,8192);chat.title=str(tab.title,500)||chat.title;chat.site=hostOf(chat.url);chat.shots=chat.shots.filter(uploaded);}
        // Like the app's side panels, a conversation goes on when its tab moves to another page of the same
        // site, as long as it was used in the last half hour; the next question carries the new page. Another
        // site starts a new chat, so its page never shares an agent task with what was read before. A quote
        // or a screenshot of the old page stays behind.
        else if(now()-chat.updated<=FOLLOW_MS&&siteOf(chat.url)&&siteOf(chat.url)===siteOf(tab.url)){chat.url=str(tab.url,8192);chat.title=str(tab.title,500)||chat.title;chat.site=hostOf(chat.url);chat.shots=chat.shots.filter(uploaded);chat.quotes=[];chat.live=null;chat.approval=null;}
        else chat=null;
      }
      if(!chat)chat=fresh(tab);
      else if(!chat.messages.length&&tab.title)chat.title=str(tab.title,500);
      chat.favicon=favicon(tab)||chat.favicon;
      bind(tab,chat);return chat;
    }

    // The chat's first question is its goal; every question is noted, shortened, for when the recent
    // turns no longer reach back to it.
    function noteAsk(chat,question){
      if(!chat.goal&&!chat.messages.some(m=>m.role==='user'))chat.goal=question.slice(0,GOAL_MAX);
      chat.asks=[...asksOf(chat.asks),{text:question.slice(0,ASK_MAX),at:now()}].slice(-ASKS_MAX);
    }
    function contextFor(chat,quoted,{page,regenerate,revised,tabs,mark,pictures=[],tabId,full=false,project='',cut=false,unseen=0,resumeOf='',sites=[]}){
      const ctx={v:2,...(project?{project}:{}),...(sites.length?{sites}:{}),...(page?{}:{page:false}),...(resumeOf?{resume:resumeOf.slice(0,1500)}:{}),...(page&&cut?{cut:true}:{}),...(page&&unseen>0?{unseen:Math.min(unseen,50)}:{}),...(Number.isInteger(tabId)?{tab:{id:tabId}}:{}),...(full?{full:true}:{}),...(pictures.length===1&&uploaded(pictures[0])?{image:'upload'}:{}),...(pictures.length>1?{images:pictures.map(s=>uploaded(s)?'upload':'shot')}:{}),...(regenerate?{regenerate:true}:{}),...(revised?{revised:true}:{}),...(tabs?{tabs,tabMark:mark}:{}),...quoted};
      // How the conversation began (where lasting instructions usually are) goes along whenever the
      // recent turns below no longer reach back to it.
      const earlierTurns=chat.messages.slice(0,-1),opening=(chat.goal||(earlierTurns[0]?.role==='user'?earlierTurns[0].text:'')).slice(0,GOAL_MAX);
      // Requests made before what the recent turns below reach back to: the newest that fit, oldest first,
      // with how many older ones were left out.
      const olderAsks=window=>{
        const since=window.length?Number(window[0].at)||Infinity:Infinity,list=asksOf(chat.asks).slice(0,-1).filter(a=>a.at<since&&a.text!==opening.slice(0,ASK_MAX));
        const kept=[];let used=0;
        for(const a of [...list].reverse()){if(used+a.text.length>ASKED_ROOM)break;kept.unshift(a.text);used+=a.text.length;}
        return kept.length?{asked:kept,...(list.length>kept.length?{askedLeftOut:list.length-kept.length}:{})}:{};
      };
      let earlier='',reached=0;
      const reserve=(opening?opening.length+40:0)+(asksOf(chat.asks).length>1?ASKED_ROOM+200:0),room=CONTEXT_MAX-reserve;
      for(const m of [...earlierTurns].reverse()){
        const text=m.text.length>1500?m.text.slice(0,1500)+'…':m.text,line=m.role+': '+text+'\n';
        if(JSON.stringify({...ctx,earlier:line+earlier}).length>room)break;
        earlier=line+earlier;reached++;
      }
      // The recent turns reach back to the start only when nothing was cut, here or by the message limit.
      const whole=reached===earlierTurns.length&&(!chat.goal||!earlierTurns.length||earlierTurns[0]?.role==='user'&&earlierTurns[0].text.slice(0,GOAL_MAX)===chat.goal);
      const first=opening&&!whole?{first:opening}:{},asked=whole?{}:olderAsks(earlierTurns.slice(earlierTurns.length-reached));
      return JSON.stringify(earlier?{...ctx,...first,...asked,earlier}:{...ctx,...first,...asked});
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
    // A question waiting its turn, as kept: what it asks and everything that goes with it.
    const queueItemOf=q=>{
      if(typeof q==='string'){const question=str(q,QUESTION_MAX).trim();return question?{id:uuid(),question,shots:[]}:null;}
      if(!q||typeof q!=='object')return null;
      const question=str(q.question,QUESTION_MAX).trim();if(!question)return null;
      const page=q.page&&typeof q.page.url==='string'?{url:str(q.page.url,8192),title:str(q.page.title,500)}:null;
      const quotes=quoteTexts(q.quotes,q.quote);
      return {id:typeof q.id==='string'?q.id.slice(0,64):uuid(),question,...(quotes.length?{quotes}:{}),tabs:tabList(q.tabs),shots:[],...(q.route&&typeof q.route==='object'?{route:q.route}:{}),...(typeof q.modelName==='string'?{modelName:str(q.modelName,200)}:{}),...(page?{page}:{}),...(Number.isInteger(q.lostImages)&&q.lostImages>0?{lostImages:Math.min(q.lostImages,MAX_IMAGES)}:{})};
    };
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
        // It is about the page the user is looking at now; if the tab moves on before its turn, it waits.
        // A queue that had emptied starts afresh, not paused.
        if(!chat.queue.length)chat.queuePaused=null;
        chat.queue.push({id:uuid(),question,quotes:boxQuotes(chat),tabs:chat.tabs,shots:chat.shots,route:m.route,modelName:m.modelName,...(chat.url?{page:{url:chat.url,title:chat.title}}:{})});
        chat.quotes=[];chat.live=null;chat.tabs=[];chat.shots=[];
        if(!m.keepDraft){chat.draft='';chat.draftClearedAt=now();}
        publish(chat);save();return;
      }
      const last=chat.messages.at(-1),regenerate=m.regenerate===true&&last?.role==='assistant'&&chat.messages.at(-2)?.role==='user';
      // An answer is regenerated only on the page its question was asked on.
      if(regenerate&&chat.messages.at(-2).page?.url&&!samePage(chat.messages.at(-2).page.url,chat.url))return;
      let question=str(m.question,QUESTION_MAX).trim(),quotes=m.queued?m.queued.quotes||[]:boxQuotes(chat),extra=(m.queued?m.queued.tabs:chat.tabs)||[],shots=(m.queued?m.queued.shots:chat.shots)||[],replaced=null;
      if(regenerate){replaced=chat.messages.pop();const asked=chat.messages.at(-1);question=asked.text;quotes=asked.quotes||[];extra=[];shots=sameShots(asked.shots,chat.lastShots)?chat.lastShots:[];}
      else{if(!question)return;noteAsk(chat,question);chat.messages.push({role:'user',text:question,...(chat.url?{page:{url:chat.url,title:chat.title}}:{}),...(quotes.length?{quotes}:{}),...(extra.length?{tabs:extra.map(t=>({title:t.title,url:t.url}))}:{}),...(shots.length?{shots:shots.map(shotView)}:{}),at:now()});if(chat.messages.length===1&&!chat.title)chat.title=question.slice(0,80);}
      const id=uuid(),modelName=str(m.modelName,200),revised=chat.revised===true;
      // Continuing a request that failed partway: the agent is told what it was, to finish only what is missing.
      const resumeOf=m.resume===true?str(chat.messages.slice(0,-1).findLast(x=>x.role==='user'&&!x.resume)?.text,1500):'';
      if(m.resume===true&&!regenerate){const asked=chat.messages.at(-1);if(asked?.role==='user')asked.resume=true;}
      chat.pending={id,text:'',stage:'',model:modelName,question,regenerate,started:now(),steps:[],timeline:[],waiting:false};chat.notice=null;chat.updated=now();chat.revised=false;
      if(!m.queued&&!regenerate&&!m.resume&&!m.approved&&!m.keepDraft){chat.draft='';chat.draftClearedAt=now();}
      if(!m.queued&&!regenerate){chat.quotes=[];chat.live=null;chat.tabs=[];chat.shots=[];}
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
          // A page with no text to read (a form, a canvas, a page still filling in) still goes with the
          // question by its address and tab, so the agent can look at it and act on it with its own tools.
          else{page={...read,text:read.text.trim()?read.text:'',documentId:top.documentId};if(!read.text.trim())notice={key:'noText'};}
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
        // Quotes ride ahead of the page text under a mark made for this question, as a list the plugin
        // takes off again; a plugin that does not know them gets them joined, the way it took one.
        let quoted={},head='';
        if(quotes.length&&cfg.features.includes('webpage-chat-quotes-v1')){
          const fit=fitQuotes(quotes),list=JSON.stringify(fit.quotes),quoteMark=uuid().replace(/-/g,'').slice(0,8);
          head='[cindy-quotes '+quoteMark+']'+list+'\n';quoted={quotes:{mark:quoteMark,length:list.length}};
          if(fit.cut)notice=notice||{key:'quotesCut'};
          const room=19900-head.length;if(page&&page.text.length>room)page={...page,text:page.text.slice(0,room),truncated:true};
        }else if(quotes.length){const joined=quotes.join('\n\n');quoted={quote:joined.slice(0,LEGACY_QUOTE_MAX)};if(joined.length>LEGACY_QUOTE_MAX)notice=notice||{key:'quotesCut'};}
        const route=m.route&&typeof m.route==='object'?m.route:undefined;
        // The chat runs in the mode chosen in the side panel: auto-review, or full access.
        // and in the local project chosen there (last chosen, kept for every chat), or none.
        const kept=await chrome.storage.local.get(['cindyAgentMode','cindyProject']).catch(()=>({}));
        const full=kept.cindyAgentMode==='full';
        const project=cfg?.features?.includes('webpage-chat-projects-v1')&&typeof kept.cindyProject?.id==='string'?kept.cindyProject.id.slice(0,4096):'';
        if(!live())return;
        chat.pending.full=full;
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
        // Cindy takes no empty text: a page with none goes as "-", which the plugin reads as no text.
        const payload=()=>({op:'conversation',scenario:'webpage-chat',instruction:question,text:head+(page?.text.trim()?page.text:'-'),
          context:contextFor(chat,quoted,{page:!!page,regenerate,revised,tabs:others.length,mark,pictures,tabId:page?.documentId?tab?.id:undefined,full,project,cut:!!page?.truncated,unseen:page?.unseen||0,resumeOf,sites:chat.sites||[]}),source:page?page.source:{url:'',title:''},...(route?{route}:{}),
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
        // From here the run may act on the page: what it did is kept, whatever happens next, and a restart
        // of this worker reads the same run on rather than asking again.
        chat.pending.sent=true;chat.pending.stage='opening-task';persist();stream(chat);
        const reading={
          // Words in flight are only what Cindy reports now: once a step starts they are narration in the timeline.
          onTabOpened:n=>reportOpened(chat,id,n),
          onProgress:p=>{if(!live())return;chat.pending.text=typeof p?.text==='string'?p.text:'';if(typeof p?.stage==='string')chat.pending.stage=p.stage;
            if(Number.isSafeInteger(p?.workStartedAt)&&p.workStartedAt>0&&p.workStartedAt<=now()+5000&&now()-p.workStartedAt<36e5)chat.pending.started=p.workStartedAt;
            if(Array.isArray(p?.steps))chat.pending.steps=stepsOf(p.steps);if(Array.isArray(p?.timeline))chat.pending.timeline=timelineOf(p.timeline);chat.pending.waiting=p?.waiting===true;
            chat.pending.interaction=chat.pending.waiting?interactionOf(p?.interaction):null;stream(chat);},
        };
        const result=await readOn(chat,id,await request({request:payload(),tabId:tab?.id,documentId:page?.documentId,chatId:chat.id,pageless:!page?.documentId,...reading},id),{tabId:tab?.id,...reading});
        if(!live())return;
        if(!result?.ok)throw Object.assign(Error(result?.error||'MODEL_UNAVAILABLE'),{detail:typeof result?.detail==='string'?result.detail.slice(0,300):undefined});
        // The answer arrived before the stop took effect: it is shown, and the queue stays where it is.
        if(chat.pending.stopping){chat.pending.stopping=false;if(chat.queue.length)chat.queuePaused='stopped';}
        const steps=stepsOf(result.steps).length?stepsOf(result.steps):chat.pending.steps;
        // What the agent said last is the answer itself; a live timeline may still hold it as narration.
        const sofar=chat.pending.timeline.slice();while(sofar.at(-1)?.type==='text')sofar.pop();
        const timeline=settled(timelineOf(result.timeline).length?timelineOf(result.timeline):sofar);
        const limited=limitedOf(full,result.permission),unasked=unaskedOf(limited,result.unasked);
        const worked=Number.isFinite(result.worked)&&result.worked>=0?Math.min(Math.round(result.worked),36e5):Math.max(0,now()-chat.pending.started);
        chat.messages.push({role:'assistant',...answerOf(result.text),model:modelName||str(result.model,200),...(limited?{limited}:{}),...(unasked?{unasked}:{}),...(page?.source.url?{source:{url:page.source.url,title:page.source.title}}:{}),...(page?.transcript?{transcript:true}:{}),...(steps.length||timeline.length?{worked}:{}),...(steps.length?{steps}:{}),...(timeline.length?{timeline}:{}),at:now()});
        chat.notice=page?.truncated?{key:'partial'}:limited?{key:limitedNotice(limited,unasked)}:notice;
        adoptCindy(chat,result);
      }catch(error){
        if(!live())return;
        const p=chat.pending;
        // Stopping: the stop itself settles this turn once Cindy confirms it (see stop).
        if(p.stopping)return;
        chat.notice={error:error?.message||'MODEL_UNAVAILABLE',...(error?.detail?{detail:error.detail}:{})};
        if(regenerate){if(replaced)chat.messages.push(replaced);}
        // The run had started: what it said and did stays in the chat, with the reason it ended, and the
        // user can continue from there instead of asking the same thing again.
        else if(p.sent){chat.messages.push(endedTurn(p,{failed:error?.message||'MODEL_UNAVAILABLE'}));if(chat.queue.length)chat.queuePaused='failed';}
        // Nothing reached Cindy: the question goes back to the box as it was, and the queue waits.
        else if(chat.messages.at(-1)?.role==='user'){chat.messages.pop();if(quotes.length&&!chat.quotes.length)chat.quotes=quoteItems(quotes);if(extra.length&&!chat.tabs.length)chat.tabs=extra;if(shots.length&&!chat.shots.length)chat.shots=shots;
          chat.draft=[question,chat.draft].filter(Boolean).join('\n').slice(0,QUESTION_MAX);chat.restore=uuid();if(chat.queue.length)chat.queuePaused='failed';}
      }finally{
        if(live()&&!chat.pending.stopping)finishTurn(chat);
      }
    }
    // Cindy ran a turn with less than the user chose for it (the plugin's settings in Cindy allow less, or the
    // user declined there): the answer itself says with what, for as long as it is kept. What was chosen is
    // the turn's own, kept with its run across a restart; a turn whose choice is not known (started by an
    // older version) is marked only when it ran asking the user, which is less than either choice.
    const limitedOf=(full,ran)=>ran==='ask'?'ask':full===true&&ran==='review'?'review':null;
    // A chat delivered to Cindy's task list goes on there too: what is asked there is read back into this
    // chat from its first answer, without opening it from the side panel first. A chat that moved to another
    // task starts reading that one from where its answer was.
    function adoptCindy(chat,result){
      if(result?.inCindy!==true||typeof result.task!=='string'||result.task.length>100)return;
      if(chat.inCindy&&chat.syncTask===result.task)return;
      chat.inCindy=true;chat.syncTask=result.task;chat.syncCursor=typeof result.cursor==='string'&&result.cursor.length<=200?result.cursor:null;
    }
    // Cindy could not ask the user for the chosen permission this time (unasked): that is no decision of
    // theirs. Either the chat tries again on its next question, or an earlier request failed and only
    // Cindy's own retry in that chat reopens it ('cindy').
    const unaskedOf=(limited,code)=>limited==='ask'&&typeof code==='string'?(code==='RETRY_IN_CINDY'?'cindy':true):false;
    const limitedNotice=(limited,unasked)=>limited==='review'?'permissionLimited':unasked==='cindy'?'permissionRetryInCindy':unasked?'permissionUnasked':'permissionAsking';
    // Reads on a run that was being answered when the extension's worker stopped. Its result comes back as
    // any answer does; a run Cindy no longer holds ends as unfinished, with what the user can do next.
    async function reattach(chat){
      const p=chat.pending,id=p.id,live=()=>chat.pending?.id===id;
      try{
        const reading={onTabOpened:n=>reportOpened(chat,id,n),
          onProgress:x=>{if(!live())return;p.text=typeof x?.text==='string'?x.text:'';if(typeof x?.stage==='string')p.stage=x.stage;if(Array.isArray(x?.steps))p.steps=stepsOf(x.steps);if(Array.isArray(x?.timeline))p.timeline=timelineOf(x.timeline);p.waiting=x?.waiting===true;p.interaction=p.waiting?interactionOf(x?.interaction):null;stream(chat);}};
        const result=await readOn(chat,id,await request({attach:true,request:{op:'conversation',scenario:'webpage-chat',instruction:p.question.slice(0,QUESTION_MAX)||'-',text:'-',source:{url:'',title:''}},chatId:chat.id,pageless:true,...reading},id),{tabId:chat.tabId,...reading});
        if(!live()||p.stopping)return;
        if(!result?.ok)throw Error(result?.error||'MODEL_UNAVAILABLE');
        const steps=stepsOf(result.steps),timeline=settled(timelineOf(result.timeline).length?timelineOf(result.timeline):p.timeline),limited=limitedOf(p.full,result.permission),unasked=unaskedOf(limited,result.unasked);
        chat.messages.push({role:'assistant',...answerOf(result.text),model:p.model||str(result.model,200),...(limited?{limited}:{}),...(unasked?{unasked}:{}),...(steps.length||timeline.length?{worked:now()-p.started}:{}),...(steps.length?{steps}:{}),...(timeline.length?{timeline}:{}),at:now()});
        if(limited)chat.notice={key:limitedNotice(limited,unasked)};
        adoptCindy(chat,result);
      }catch(error){
        if(!live()||p.stopping)return;
        const code=error?.message==='REQUEST_EXPIRED'?'RUN_NOT_RECOVERED':error?.message||'MODEL_UNAVAILABLE';
        chat.messages.push(endedTurn(p,{failed:code}));chat.notice={error:code};
      }
      if(live()&&!p.stopping)finishTurn(chat);
    }
    // The plugin restarted under this answer (it was updated, or Cindy restarted) and lost the request. Cindy
    // may still hold the run, or have finished it: it is read on under the same id, which Stop still reaches,
    // and never asked again. A plugin just starting up is given a few seconds to come back.
    async function readOn(chat,id,result,reading){
      const pause=ms=>new Promise(r=>setTimeout(r,ms)),following=()=>chat.pending?.id===id&&!chat.pending.stopping;
      for(let tries=0;result?.ok===false&&result.error==='REQUEST_EXPIRED'&&tries<3&&following();tries++){
        if(tries)await pause(RESUME_PAUSE_MS);
        const cfg=await config().catch(()=>null);
        if(!following())break;
        if(!cfg)continue;
        if(!cfg.features?.includes('webpage-chat-resume-v1'))break;
        result=await request({request:{op:'task',id:uuid(),text:'resume',context:JSON.stringify({request:id}),source:{url:'',title:''}},chatId:chat.id,resume:true,...(Number.isInteger(reading.tabId)?{tabId:reading.tabId}:{}),onTabOpened:reading.onTabOpened,onProgress:reading.onProgress},id);
      }
      return result;
    }
    // What a turn did, kept as an answer when it ended without one: its words so far and each step, a step
    // whose result never came back is not called done.
    function endedTurn(p,mark){
      const timeline=settled(p.timeline||[]);if(p.text.trim())while(timeline.at(-1)?.type==='text')timeline.pop();
      return {role:'assistant',text:p.text,model:p.model,...mark,...(p.steps?.length||timeline.length?{worked:now()-p.started}:{}),...(p.steps?.length?{steps:p.steps}:{}),...(timeline.length?{timeline}:{}),at:now()};
    }
    // The turn is over: the next thing waiting goes, unless the queue is paused or its page has gone.
    function finishTurn(chat){
      chat.pending=null;chat.updated=now();
      // A step the user allowed while the answer ran goes first, before any question waiting in line.
      const allowed=chat.approval?.allowed?chat.approval:null;
      let next=allowed||chat.queuePaused||chat.notice?.error?null:chat.queue[0]||null;
      if(next&&next.page?.url&&chat.url&&!samePage(next.page.url,chat.url)){chat.queuePaused='pageChanged';next=null;}
      if(next&&!allowed)chat.queue.shift();
      publish(chat);save();
      if(allowed)Promise.resolve(decide(chat,{id:allowed.id,decision:'allow',...allowed.allowed})).catch(()=>{});
      else if(next)ask({chatId:chat.id,question:next.question,route:next.route,modelName:next.modelName,queued:next}).catch(()=>{});
    }
    // Stop keeps what was already written, like the app. The turn reads "stopping" until Cindy confirms
    // the stop (or does not answer in time, which is said); a step that was under way may have taken
    // effect, so it is not called "not run". Questions waiting in line stay there, paused.
    function stop(chat,{notice=true,why=null}={}){
      const p=chat?.pending;if(!p)return;
      // Stop means stop: a step allowed during the answer waits for the user again.
      if(chat.approval)delete chat.approval.allowed;
      if(chat.queue.length)chat.queuePaused='stopped';
      const settle=confirmed=>{
        if(chat.pending!==p)return;
        if(p.text.trim()||p.steps?.length||p.timeline?.length)chat.messages.push(endedTurn(p,{stopped:true}));
        if(notice)chat.notice={key:confirmed?why||'stopped':'stopUnconfirmed'};
        finishTurn(chat);
      };
      // A chat that is going away (deleted, its tab closed) does not wait for the answer.
      if(!notice){Promise.resolve(cancel(p.id)).catch(()=>{});settle(true);return;}
      if(p.stopping)return;
      p.stopping=true;publish(chat);stream(chat);
      // Cindy taking the cancel is not yet a stopped run: Cindy is asked until the run has really ended.
      // The whole stop has one deadline, kept by its own timer; each wait uses only what is left of it.
      // A stop Cindy cannot confirm in time, or cannot be asked about, says so; it ends once, so a late
      // reply changes nothing.
      const deadline=now()+STOP_WAIT_MS,pause=ms=>new Promise(r=>setTimeout(r,ms));
      let over=false;
      const end=confirmed=>{if(over)return;over=true;clearTimeout(watchdog);settle(confirmed);};
      const watchdog=setTimeout(()=>end(false),STOP_WAIT_MS);
      const within=work=>Promise.race([Promise.resolve().then(work),pause(Math.max(0,deadline-now())).then(()=>null)]).catch(()=>null);
      (async()=>{
        const taken=await within(()=>cancel(p.id));
        if(over)return;
        if(taken?.ok!==true)return end(false);
        const cfg=await within(()=>config());
        if(over)return;
        if(!cfg?.features?.includes('webpage-chat-state-v1'))return end(false);
        while(!over&&chat.pending===p&&now()<deadline){
          const seen=await within(()=>request({request:{op:'task',id:uuid(),text:'state',source:{url:'',title:''}},chatId:chat.id,state:true},uuid()));
          if(over)return;
          if(seen?.ok&&seen.ended===true)return end(true);
          await pause(Math.min(STOP_POLL_MS,Math.max(0,deadline-now())));
        }
        end(false);
      })();
    }
    // The user started typing: Cindy gets this chat's task and agent ready with the model, mode and project
    // the question will go with, so the answer does not first wait for the agent to start. Once per chat
    // and model a while; a chat already answering, or a Cindy that cannot, is left alone.
    const warmed=new Map();
    async function warm(chat,route){
      if(!chat||chat.pending)return;
      const kept=await chrome.storage.local.get(['cindyAgentMode','cindyProject']).catch(()=>({}));
      const cfg=await config().catch(()=>null);
      if(!cfg?.features?.includes('webpage-chat-warm-v1')||chat.pending)return;
      const full=kept.cindyAgentMode==='full';
      const project=cfg.features.includes('webpage-chat-projects-v1')&&typeof kept.cindyProject?.id==='string'?kept.cindyProject.id.slice(0,4096):'';
      const context=JSON.stringify({...(route&&typeof route==='object'?{route}:{}),...(full?{full:true}:{}),...(project?{project}:{})});
      const last=warmed.get(chat.id);
      if(last&&last.context===context&&now()-last.at<WARM_EVERY_MS)return;
      warmed.set(chat.id,{context,at:now()});
      const r=await request({request:{op:'task',id:uuid(),text:'warm',context,source:{url:'',title:''}},chatId:chat.id,warm:true},uuid()).catch(()=>null);
      if(r?.ok!==true||r.warmed!==true)warmed.delete(chat.id);
    }
    async function continueInCindy(chat){
      if(!chat?.messages.some(m=>m.role==='assistant')&&!chat?.pending)throw Error('NO_TASK');
      const r=await request({request:{op:'task',id:uuid(),text:'continue',source:{url:'',title:''}},chatId:chat.id,reveal:true},uuid());
      if(!r?.ok||typeof r.taskId!=='string')throw Error(r?.error||'OPEN_TASK_FAILED');
      // From now on the chat may go on in Cindy too; what is asked there is read back into this chat.
      if(!chat.inCindy||chat.syncTask!==r.taskId){chat.inCindy=true;chat.syncTask=r.taskId;chat.syncCursor=typeof r.cursor==='string'&&r.cursor.length<=200?r.cursor:null;save();}
      await openTask(r.taskId);
    }
    // What was asked in Cindy on this chat's task, and the agent's last words on it, join the chat in
    // time order, marked as said in Cindy. A turn read again updates its answer in place.
    async function syncFromCindy(chat){
      if(!chat?.inCindy||chat.syncing||chat.pending)return;
      chat.syncing=true;
      try{
        const r=await request({request:{op:'task',id:uuid(),text:'sync',context:JSON.stringify({cursor:chat.syncCursor||null}),source:{url:'',title:''}},chatId:chat.id,sync:true},uuid());
        if(!r?.ok||!Array.isArray(r.turns)||chat.pending)return;
        let changed=false;
        for(const t of r.turns.slice(0,20)){
          if(typeof t?.id!=='string'||t.id.length>100||typeof t.question!=='string'||!t.question.trim())continue;
          const at=num(t.at)||now(),{text:answer,truncated=false}=answerOf(t.answer),running=t.running===true,waiting=running&&t.waiting===true,timeline=timelineOf(t.timeline),worked=!running&&timeline.length&&Number.isFinite(t.worked)&&t.worked>=0?Math.round(Math.min(t.worked,864e5)):null;
          let asked=chat.messages.find(m=>m.role==='user'&&m.cindyId===t.id);
          if(!asked){
            const typed=splitQuotes(str(t.question,QUESTION_MAX+QUOTE_MAX*MAX_QUOTES));
            asked={role:'user',text:str(typed.text,QUESTION_MAX),...(typed.quotes.length?{quotes:typed.quotes}:{}),cindyId:t.id,inCindy:true,at};
            noteAsk(chat,asked.text);
            const place=chat.messages.findIndex(m=>(m.at||0)>at);
            chat.messages.splice(place<0?chat.messages.length:place,0,asked);changed=true;
          }
          const said=chat.messages.find(m=>m.role==='assistant'&&m.cindyId===t.id);
          const work=m=>{if(truncated)m.truncated=true;else delete m.truncated;if(waiting)m.waiting=true;else delete m.waiting;if(timeline.length)m.timeline=timeline;else delete m.timeline;if(worked!==null)m.worked=worked;else delete m.worked;if(running)m.started=at;else delete m.started;return m;};
          if(said){if(said.text!==answer||!!said.running!==running||!!said.waiting!==waiting||JSON.stringify(said.timeline||[])!==JSON.stringify(timeline)||(said.worked??null)!==worked){said.text=answer;if(running)said.running=true;else delete said.running;work(said);changed=true;}}
          else if(answer||running||timeline.length){chat.messages.splice(chat.messages.indexOf(asked)+1,0,work({role:'assistant',text:answer,cindyId:t.id,inCindy:true,...(running?{running:true}:{}),at:num(t.answeredAt)||at}));changed=true;}
        }
        if(typeof r.cursor==='string'&&r.cursor.length<=200&&r.cursor!==chat.syncCursor){chat.syncCursor=r.cursor;changed=true;}
        if(changed){chat.updated=now();publish(chat);save();}
      }catch{}
      finally{chat.syncing=false;}
    }

    async function handle(client,m){
      await load();
      const chat=typeof m?.chatId==='string'?chats.get(m.chatId):null;
      switch(m?.type){
        case 'watch':{
          if(!m.tab||!Number.isInteger(m.tab.id)){client.chatId=null;post(client,{type:'chat',chat:null});return;}
          const c=chatFor(m.tab);client.chatId=c.id;post(client,{type:'chat',chat:view(c)});if(c.inCindy)syncFromCindy(c);return;
        }
        case 'config':{
          try{const r=await config();post(client,{type:'config',ok:true,locale:r?.locale||'en',features:r?.features||[],...(typeof r?.userBubble==='string'?{userBubble:r.userBubble.slice(0,16)}:{})});}
          catch(error){post(client,{type:'config',ok:false,error:error?.message||'CINDY_DISCONNECTED'});}
          return;
        }
        case 'ask':return ask(m);
        case 'stop':return stop(chat);
        case 'new':{
          if(!m.tab||!Number.isInteger(m.tab.id))return;
          const c=fresh(m.tab);bind(m.tab,c);client.chatId=c.id;post(client,{type:'chat',chat:view(c)});return;
        }
        // What is being typed is kept while an answer runs too; a draft typed before the box was last
        // emptied (a question sent or queued) does not come back.
        case 'draft':{
          if(!chat||Number(m.at)<(chat.draftClearedAt||0))return;
          const draft=str(m.draft,QUESTION_MAX);
          if(chat.draft===draft)return;
          chat.draft=draft;
          if(draft)chat.updated=Math.max(chat.updated,now());
          save();historyChanged();return;
        }
        // Questions paused in the queue go on: the next one is asked now, about the page as it is.
        // The user answers the offer to work on another site. Allowed, the site joins this chat's sites
        // and the work goes on there; declined, what was done stays as it is.
        case 'widen':{
          const site=chat&&widenOf(chat);
          if(!site||m.site!==site)return;
          const allow=m.allow===true;
          chat.messages.at(-1).widen=allow?'allowed':'declined';
          if(allow)chat.sites=[...(chat.sites||[]).filter(s=>s!==site),site].slice(-MAX_SITES);
          chat.updated=now();publish(chat);save();
          const question=str(m.question,QUESTION_MAX).trim();
          if(allow&&question)return ask({chatId:chat.id,question,route:m.route,modelName:m.modelName,keepDraft:true});
          return;
        }
        case 'sync':if(chat)await syncFromCindy(chat);return;
        case 'warm':if(chat)await warm(chat,m.route);return;
        case 'media':{
          if(!chat||typeof m.url!=='string'||!m.url||m.url.length>2048)return;
          const offset=Number.isSafeInteger(m.offset)&&m.offset>0?m.offset:0;
          const r=await request({request:{op:'task',id:uuid(),text:'media',context:JSON.stringify({url:m.url,...(offset?{offset}:{})}),source:{url:'',title:''}},chatId:chat.id,media:true},uuid()).catch(()=>null);
          const valid=r?.ok&&typeof r.data==='string'&&/^(image\/(png|jpeg|gif|webp)|(video|audio)\/[a-z0-9.+-]+)$/.test(r.mimeType);
          post(client,{type:'media',id:m.id,url:m.url,offset,...(valid?{data:r.data,mimeType:r.mimeType,size:num(r.size),...(Number.isSafeInteger(r.nextOffset)&&r.nextOffset>offset?{nextOffset:r.nextOffset}:{})}:{data:null})});
          return;
        }
        case 'call':{
          const call=m.call;
          if(!chat||typeof m.id!=='string'||!call||typeof call.plugin!=='string'||typeof call.tool!=='string')return;
          const text=JSON.stringify(call);
          const r=text.length>20000?null:await request({request:{op:'task',id:uuid(),text:'call',translation:text,source:{url:'',title:''}},chatId:chat.id,media:true},uuid()).catch(()=>null);
          post(client,{type:'call',id:m.id,outcome:r?.ok&&r.outcome?r.outcome:{ok:false,message:''},...(r?.ok?{}:{error:str(r?.error,80)})});
          return;
        }
        case 'bubble':{
          const cfg=await config().catch(()=>null);
          if(typeof cfg?.userBubble==='string')post(client,{type:'bubble',userBubble:cfg.userBubble.slice(0,16)});
          return;
        }
        case 'unwiden':{
          if(!chat||typeof m.site!=='string')return;
          chat.sites=(chat.sites||[]).filter(s=>s!==m.site);publish(chat);save();
          // Taken back while an answer runs: the tab it holds is lent again without that site, so its next
          // steps there are refused. If Cindy cannot do that, the answer stops rather than go on there.
          const p=chat.pending;if(!p||p.stopping)return;
          const canScope=(await config().catch(()=>null))?.features?.includes('webpage-chat-scope-v1');
          const r=canScope?await request({request:{op:'task',id:uuid(),text:'scope',context:JSON.stringify({sites:chat.sites}),source:{url:'',title:''}},chatId:chat.id,scope:true},uuid()).catch(()=>null):null;
          if(chat.pending===p&&(r?.ok!==true||r.applied!==true))stop(chat,{why:'scopeStopped'});
          return;
        }
        case 'resumeQueue':{
          if(!chat||!chat.queue.length)return;
          chat.queuePaused=null;
          if(chat.pending){publish(chat);save();return;}
          const next=chat.queue.shift();publish(chat);save();
          return ask({chatId:chat.id,question:next.question,route:next.route,modelName:next.modelName,queued:next});
        }
        // A passage the user added from the panel; the panel already shows it under the id it chose.
        case 'addQuote':if(chat){addQuote(chat,m.text,m.id);publish(chat);save();}return;
        // Removing the page's selection keeps that same selection from coming straight back.
        case 'removeQuote':if(chat){
          if(m.id==='live'){if(chat.live)chat.dismissedQuote=chat.live;chat.live=null;}
          else chat.quotes=chat.quotes.filter(q=>q.id!==m.id);
          publish(chat);save();}return;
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
          if(at>=0){chat.queue.splice(at,1);if(!chat.queue.length)chat.queuePaused=null;publish(chat);save();}return;
        }
        case 'editQueue':{
          const at=chat?(typeof m.id==='string'?chat.queue.findIndex(q=>q.id===m.id):-1):-1;
          if(at<0)return;
          const [picked]=chat.queue.splice(at,1);
          if(!chat.queue.length)chat.queuePaused=null;
          chat.draft=picked.question;chat.restore=uuid();
          for(const q of picked.quotes||[])addQuote(chat,q);
          if(picked.tabs?.length){const seen=new Set(chat.tabs.map(t=>t.id));chat.tabs=[...chat.tabs,...picked.tabs.filter(t=>!seen.has(t.id))].slice(0,MAX_TABS);}
          if(picked.shots?.length){const back=picked.shots.filter(s=>uploaded(s)||samePage(s.url,chat.url));const merged=[...back,...chat.shots.filter(s=>!back.includes(s))];chat.shots=merged.slice(0,MAX_IMAGES);}
          publish(chat);save();return;
        }
        case 'shotFull':{
          const shot=chat&&typeof m.shotId==='string'?chat.shots.find(s=>s.id===m.shotId):null;
          post(client,{type:'shotFull',id:m.id,base64:shot?.base64||null});return;
        }
        case 'edit':{
          // Take the last question back to change it; its answer goes with it.
          if(!chat||chat.pending)return;
          const last=chat.messages.at(-1),asked=last?.role==='assistant'?chat.messages.at(-2):last;
          if(asked?.role!=='user')return;
          chat.messages.splice(chat.messages.indexOf(asked));
          chat.draft=asked.text;chat.quotes=quoteItems(asked.quotes||[]);chat.live=null;chat.revised=true;chat.notice=null;chat.restore=uuid();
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
      port.onMessage.addListener(m=>{
        if(m?.type==='updateIdle'){
          if(!updateNotice||updateNotice.manual||m.version!==updateNotice.version||!Number.isSafeInteger(m.tabId)||m.tabId<=0||
             port.sender?.url!==chrome.runtime.getURL('sidepanel.html?tab='+m.tabId))client.updateIdle=null;
          else client.updateIdle??={tabId:m.tabId,version:m.version,since:now()};
          return;
        }
        handle(client,m).catch(()=>{});
      });
      if(updateNotice)post(client,updateNotice);
    }
    // A closed tab stops its unanswered question; its chat stays in history.
    async function tabClosed(tabId){
      await load();
      const chat=chats.get(tabChats.get(tabId));tabChats.delete(tabId);
      for(const c of chats.values())if(c.tabId===tabId){c.tabId=null;stop(c,{notice:false});if(!kept(c))chats.delete(c.id);}
      if(chat)save();
    }
    // Text picked on the page with "Ask Cindy": added to that tab's chat as a quote, the panel opens on it.
    async function quote(tab,text){
      await load();
      const chat=chatFor(tab);addQuote(chat,clipQuote(text));chat.dismissedQuote=null;publish(chat);return chat.id;
    }
    // The page's current selection, while the panel shows that tab: one more quote after those the user
    // added, which follows the selection and leaves with it. Added quotes stay until sent or removed.
    async function selection(tabId,text){
      await load();
      const chat=chats.get(tabChats.get(tabId));
      if(!chat||![...clients].some(c=>c.chatId===chat.id))return;
      const picked=quoteText(clipQuote(text));
      if(picked){
        if(picked===chat.dismissedQuote||picked===chat.live||chat.quotes.some(q=>q.text===picked))return;
        chat.live=picked;chat.dismissedQuote=null;
      }else{
        chat.dismissedQuote=null;
        if(!chat.live)return;
        chat.live=null;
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
    // Allowing while the answer still runs is kept and takes effect as it ends, so the agent is told at
    // once and the time starts then; a card from another chat on the tab, or older than ten minutes, only
    // goes away.
    function decide(chat,m){
      const a=chat?.approval;
      if(!a||a.id!==m.id)return;
      if(chat.pending&&m.decision==='allow'){a.allowed={question:str(m.question,500),...(m.route?{route:m.route}:{}),...(typeof m.modelName==='string'?{modelName:str(m.modelName,200)}:{})};publish(chat);return;}
      chat.approval=null;
      const current=tabChats.get(a.tabId)===chat.id&&now()-a.at<=APPROVAL_MAX_MS;
      if(m.decision!=='allow'||!current){publish(chat);return;}
      allowances.set(a.tabId,{token:a.token,kind:a.kind,label:a.label,site:a.site,chatId:chat.id,until:now()+ALLOWANCE_MS});
      publish(chat);
      return ask({chatId:chat.id,question:m.question,...(m.route?{route:m.route}:{}),modelName:m.modelName,approved:true});
    }
    return {connect,tabClosed,quote,selection,load,history,updateBlocked,updateTabs,idlePanelTabs,notifyUpdate,busyOn,stopOn,needsApproval,allowanceFor,allowanceUsed,_chats:chats};
  }
  globalThis.CindyChatService={create,readChatPage,samePage};
})();
