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

  const readChatPage=globalThis.CindyReadChatPage;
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
    const split=core.splitQuotedMessage(text),items=placedQuotes(split.quotes.map((q,i)=>({text:q.text,at:split.positions[i]})));
    return items.length?{text:split.text,quotes:items.map(q=>q.text),quoteAt:spotsIn(items)}:{text,quotes:[]};
  };
  // Where each quote sits in the question's words, as offsets beside the list of quotes. Without them
  // (questions kept before, or none moved) the quotes come first.
  const placedQuotes=list=>{const out=[];for(const q of list){const text=quoteText(q.text);if(text&&!out.some(o=>o.text===text))out.push({text,at:Number.isInteger(q.at)&&q.at>0?q.at:0});}return out.slice(0,MAX_QUOTES).sort((a,b)=>a.at-b.at);};
  const spotsIn=items=>items.some(q=>q.at>0)?items.map(q=>q.at):undefined;
  const quoteSpots=(at,quotes,text)=>Array.isArray(at)&&at.length===quotes?.length&&at.every((n,i)=>Number.isInteger(n)&&n>=(i?at[i-1]:0)&&n<=text.length)&&at.some(n=>n>0)?at:undefined;
  const withSpots=(at,quotes,text)=>{const spots=quoteSpots(at,quotes,text);return spots?{quoteAt:spots}:{};};
  // Sent quotes share one budget beside the page text: a small one keeps its words, long ones are shortened.
  const fitQuotes=list=>{
    const total=list.reduce((n,q)=>n+q.length,0);if(total<=QUOTES_SENT_MAX)return {quotes:list,cut:false};
    const room=shareRoom(list.map(q=>q.length),QUOTES_SENT_MAX-list.length);
    return {quotes:list.map((q,i)=>q.length<=room[i]?q:q.slice(0,Math.max(1,room[i])).trimEnd()+'…'),cut:true};
  };
  const pageable=url=>/^https?:/i.test(url||'')&&!globalThis.MyBrowserNetwork?.chatPageIssue(url);
  const hostOf=url=>{try{const u=new URL(url);return /^https?:$/.test(u.protocol)?u.hostname.replace(/^www\./,''):'';}catch{return '';}};
  const siteOf=url=>{const host=hostOf(url).toLowerCase(),labels=host.split('.');return labels.length>2&&['m','mobile'].includes(labels[0])?labels.slice(1).join('.'):host;};
  // Other sites the user let one chat work on, beyond the page's own; a plain site name each.
  const MAX_SITES=8,RUN_KEEP_MS=2*60*60*1000,RESUME_PAUSE_MS=2000,SENT_CLOCK_SLACK_MS=5000;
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
  function fitPages(primary,tabs,mark,budget,preview){
    if(budget<1)throw Error('REQUEST_TOO_LARGE');
    if(!primary&&!tabs.length)return null;
    const parts=primary?[primary]:[];
    const headers=primary?['']:[];
    for(const tab of tabs){
      const header=(parts.length?'\n\n':'')+'---\n## Other tab '+mark+': '+tab.title.replace(/\s+/g,' ')+' ('+tab.url+')\n';
      budget-=header.length;
      parts.push(tab);headers.push(header);
    }
    if(budget<parts.length*2)throw Error('REQUEST_TOO_LARGE');
    const room=shareRoom(parts.map(p=>p.text.length),budget);
    const text=parts.map((part,i)=>{
      const body=part.text.slice(0,room[i]).replace(/[\uD800-\uDBFF]$/,'');
      if(preview)preview.push({
        title:part.source?.title||part.title||'',url:part.source?.url||part.url||'',
        kind:part.transcript?'video':part.pdf?'pdf':part.kind||'plain',
        text:body,cut:!!part.truncated||body.length<part.text.length,
      });
      return headers[i]+body;
    }).join('');
    const truncated=parts.some((p,i)=>p.truncated||room[i]<p.text.length);
    return {...(primary||{source:{url:'',title:''}}),text,truncated};
  }
  // What a run waits for, as Cindy summarised it; rendered as text only.
  const interactionOf=v=>v&&typeof v==='object'&&typeof v.ref==='string'&&/^[0-9a-f]{32}$/.test(v.ref)&&['permission','question','plan','other'].includes(v.kind)?v:null;
  const stepsOf=list=>Array.isArray(list)?list.filter(s=>s&&STEP_KINDS.has(s.kind)).slice(0,MAX_STEPS).map(s=>({kind:s.kind,detail:str(s.detail,240)})):[];
  // The run as Cindy reports it, in order: what the agent said, each step with its outcome, thinking.
  const TIMELINE_KINDS=new Set(['page','click','type','key','choose','hover','drag','scroll','open','tabs','shot','wait','close','upload',...STEP_KINDS]),STEP_STATES=new Set(['running','done','failed','skipped','waiting','unknown']);
  // The files an answer came with, as their cards show them.
  const FILE_URL=/^xdt-file:\/\/[^\s]{1,2030}$/;
  const filesOf=list=>(Array.isArray(list)?list:[]).filter(f=>f&&typeof f.name==='string'&&f.name.trim()).slice(0,20)
    .map(f=>({name:str(f.name,200),title:str(f.title,160).trim()||str(f.name,200),...(Number.isSafeInteger(f.size)&&f.size>0?{size:f.size}:{}),...(f.delivered===true?{delivered:true}:{}),...(typeof f.url==='string'&&FILE_URL.test(f.url)?{url:f.url}:{})}));
  const withFiles=list=>{const files=filesOf(list);return files.length?{files}:{};};
  const timelineOf=list=>{
    if(!Array.isArray(list))return [];
    if(list.length===1&&list[0]?.type==='elapsed'&&Number.isSafeInteger(list[0].ms)&&list[0].ms>=1000&&list[0].ms<=36e5)
      return [{type:'elapsed',ms:list[0].ms}];
    const out=[];
    for(const item of list.slice(0,MAX_TIMELINE+1)){
      const before=out.length;
      if(item?.type==='text'&&typeof item.text==='string'&&item.text.trim())out.push({type:'text',text:str(item.text,600)});
      else if(item?.type==='step'&&TIMELINE_KINDS.has(item.kind)&&STEP_STATES.has(item.status))out.push({type:'step',kind:item.kind,detail:str(item.detail,240),...(typeof item.label==='string'&&item.label.trim()?{label:str(item.label.trim(),240)}:{}),status:item.status,
        ...(item.status==='done'&&item.empty===true?{empty:true}:{}),
        ...(Number.isFinite(item.ms)&&item.ms>=0?{ms:Math.round(Math.min(item.ms,36e5))}:{}),...((item.status==='failed'&&typeof item.error==='string'&&item.error.trim())||(item.status==='skipped'&&item.error==='REVIEW_REQUIRED')||(item.status==='unknown'&&item.error==='STEP_HALTED')?{error:str(item.error,160)}:{}),
        ...(item.status==='failed'&&item.error==='PAGE_OUT_OF_SCOPE'&&siteName(item.site)?{site:item.site}:{})});
      else if(item?.type==='think'){const ms=Number.isFinite(item.ms)&&item.ms>0?Math.round(Math.min(item.ms,36e5)):0,text=typeof item.text==='string'&&item.text.trim()?str(item.text.trim(),600):'';if(ms>=1000||text)out.push({type:'think',ms,...(text?{text}:{})});}
      else if(item?.type==='more'&&Number.isInteger(item.count)&&item.count>0)out.push({type:'more',count:Math.min(item.count,9999)});
      if(out.length>before&&item.type!=='more'){
        const key=item.type==='text'?'beforeMs':'phaseMs';
        if(Number.isSafeInteger(item[key])&&item[key]>0&&item[key]<=36e5)out.at(-1)[key]=item[key];
      }
    }
    return out;
  };
  // An answer whose run is no longer kept in full keeps its plain list of steps.
  const plainSteps=m=>m.steps?.length?m.steps:(m.timeline||[]).filter(item=>item.type==='step').slice(0,MAX_STEPS).map(item=>({kind:STEP_KINDS.has(item.kind)?item.kind:'browse',detail:item.detail}));
  // A stopped or finished run leaves nothing spinning.
  // A step whose outcome never came back is not reported as done: its result is unknown.
  const settled=list=>list.map(item=>item.type==='step'&&item.status==='running'?{...item,status:'unknown'}:item);

  function create({chrome,request,cancel,config:readConfig,connection=()=>null,openTask,capture,transcript=null,pdfText=null,shrink=null,restoreTabs=null,now=Date.now,uuid=()=>crypto.randomUUID()}){
    const chats=new Map(),tabChats=new Map(),clients=new Set();
    const local=chrome.storage.local,session=chrome.storage.session;
    let loaded=null,saveTimer=null,writing=0,lastSaveFailed=false;
    let writeTail=Promise.resolve(),fullSave=false;
    const savedChats=new Set(),drafts=new Map();
    // The browser and Cindy sometimes never answer: nothing the user waits for hangs on one reply.
    const limit=(work,ms,code)=>{let timer;return Promise.race([Promise.resolve(work),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(code)),ms);})]).finally(()=>clearTimeout(timer));};
    const PAGE_READ_MS=8000,CONFIG_MS=15000;
    const CONFIG_SHARED_MS=3000;
    let readingConfig=null;
    async function config(){
      const target=connection();
      // One read serves whoever asks meanwhile, but not one that got stuck: the next to ask reads anew.
      if(readingConfig&&readingConfig.target===target&&now()-readingConfig.at<CONFIG_SHARED_MS)return readingConfig.result;
      const current={target,at:now(),result:limit(readConfig(),CONFIG_MS,'CINDY_DISCONNECTED')};
      readingConfig=current;
      try{return await current.result;}
      finally{if(readingConfig===current)readingConfig=null;}
    }

    let defaults={project:null,full:false};
    const projectOf=p=>typeof p?.id==='string'&&p.id.length<=4096&&/^(\/|[A-Za-z]:[\\/])/.test(p.id)
      ?{id:p.id,label:str(p.label,200)||p.id.split(/[\\/]/).filter(Boolean).at(-1)||p.id}:null;
    const settingsOf=v=>({project:projectOf(v?.project),full:v?.full===true});
    const changeOf=v=>typeof v?.full==='boolean'?{full:v.full}:v?.project===null||projectOf(v?.project)?{project:projectOf(v.project)}:null;
    const modelRoute=globalThis.CindyLearning.chatModelRoute;
    const canRecap=globalThis.CindyLearning.chatCanRecap;
    const savedSettings=c=>({settings:c.settings,...(c.nextSettings?{nextSettings:c.nextSettings}:{}),
      ...(c.pickedRoute?{pickedRoute:c.pickedRoute}:{})});
    function selectedModel(chat){
      return chat.pickedRoute||chat.taskModel||null;
    }
    function acceptedModel(chat,route){
      const current=modelRoute(route);
      if(!current)return;
      if(chat.taskModel)chat.taskModel=current;
      if(JSON.stringify(chat.pickedRoute)===JSON.stringify(current))chat.pickedRoute=null;
    }
    async function rememberChoice(change,next){
      const mode='full' in change;
      defaults={...defaults,...(mode?{full:next.full}:{project:next.project})};
      await local.set(mode?{cindyAgentMode:next.full?'full':'auto'}:{cindyProject:next.project}).catch(()=>{});
    }
    async function applySettings(chat,change=null,remember=true){
      if(chat.pending||chat.changing||chat.appTask)return false;
      const before=JSON.stringify([chat.settings,chat.syncTask]);
      chat.changing=true;
      chat.checkingSettings=!change;
      let failed=false,recovered=false;
      if(change&&!chat.queuePaused)chat.notice=null;
      publish(chat);
      try{
        let next={...chat.settings,...change};
        if(chat.messages.length||chat.syncTask){
          const cfg=await config();
          if(!cfg?.features?.includes('webpage-chat-settings-v1')){
            if(change)throw Error('UPDATE_CINDY');
            return true;
          }
          const patch=change&&('full' in change?change:{project:change.project?.id||''});
          const last=chat.messages.at(-1),ask=chat.messages.at(-2);
          const probe=!change&&last?.failed==='TASK_FAILED'&&last.role==='assistant'&&!last.inCindy&&
            ask?.role==='user'&&!ask.inCindy&&!ask.quotes?.length&&cfg.features.includes('webpage-chat-recap-v1');
          const marker=probe?await globalThis.CindyLearning.answerMarker(ask.text).catch(()=>null):null;
          const context=JSON.stringify({boundTask:chat.syncTask,includeModel:true,...(patch?{change:patch}:{}),
            ...(marker?{failedTurn:{marker,at:ask.at,end:last.at}}:{})});
          const onProgress=update=>{
            if(!chat.changing||!change||chat.confirmingMode===!!update?.waiting)return;
            chat.confirmingMode=!!update?.waiting;publish(chat);
          };
          const result=await request({request:{op:'task',id:uuid(),text:'settings',context,source:{url:'',title:''}},chatId:chat.id,settings:true,onProgress},uuid());
          if(!result?.ok)throw Error(result?.error||'CHAT_CHANGE_FAILED');
          if(result.bound){
            if(!result.task||chat.syncTask&&result.task!==chat.syncTask||typeof result.project!=='string'||typeof result.full!=='boolean')throw Error('TASK_BINDING_INVALID');
            if(change&&'full' in change&&change.full!==result.full)throw Error('STALE_REVISION');
            const project=projectOf({id:result.project,label:result.project===next.project?.id?next.project.label:''});
            if(result.project&&!project)throw Error('TASK_BINDING_INVALID');
            next={project,full:result.full};
            chat.syncTask=result.task;
            chat.taskModel=modelRoute(result.taskModel);
            const recovery=result.recovery;
            if(marker&&chat.messages.at(-1)===last&&chat.messages.at(-2)===ask&&canRecap(recovery?.code)&&
              typeof recovery.requestId==='string'&&/^[a-f0-9-]{36}$/.test(recovery.requestId)){
              chat.messages=chat.messages.slice(0,-1).concat({...last,failed:recovery.code,requestId:recovery.requestId});
              if(chat.notice?.error==='TASK_FAILED')chat.notice=null;
              recovered=true;
            }
          }else if(chat.syncTask)throw Error('TASK_BINDING_INVALID');
        }
        chat.settings=next;
        if(change&&remember){
          await rememberChoice(change,next);
          warmed.delete(chat.id);
        }
        return true;
      }catch(e){
        failed=true;
        chat.notice={error:e?.message||'CHAT_CHANGE_FAILED'};
        if(chat.queue.length)chat.queuePaused='failed';
        return false;
      }finally{
        chat.changing=false;chat.checkingSettings=false;chat.confirmingMode=false;
        const changed=recovered||before!==JSON.stringify([chat.settings,chat.syncTask]);
        publish(chat,{checked:!change&&!changed&&!failed});
        if(change||lastSaveFailed||changed)save();
      }
    }
    function refreshSettings(chat){
      if(chat.appTask||chat.pending||chat.changing||(!chat.messages.length&&!chat.syncTask))return false;
      void applySettings(chat);
      return true;
    }

    const quoteItems=(list,at)=>quoteTexts(list).map((text,i)=>({id:uuid(),text,...(at?.length===list.length&&Number.isInteger(at[i])?{at:at[i]}:{})}));
    // Quotes already in the box move along when words are put ahead of theirs.
    const shiftQuotes=(chat,by)=>{chat.quotes=chat.quotes.map(q=>({...q,at:(q.at||0)+by}));if(chat.live)chat.liveAt=(chat.liveAt||0)+by;};
    // Where the panel has each quote in the box, in order.
    function placeQuotes(chat,list){
      const at=new Map((Array.isArray(list)?list:[]).filter(e=>Array.isArray(e)&&typeof e[0]==='string'&&Number.isInteger(e[1])&&e[1]>=0&&e[1]<=QUESTION_MAX).map(([id,n],i)=>[id,{n,i}]));
      const before=JSON.stringify([chat.quotes,chat.liveAt]),rank=q=>at.get(q.id)?.i??at.size;
      chat.quotes=chat.quotes.map(q=>at.has(q.id)?{...q,at:at.get(q.id).n}:q).sort((a,b)=>rank(a)-rank(b));
      if(at.has('live'))chat.liveAt=at.get('live').n;
      return before!==JSON.stringify([chat.quotes,chat.liveAt]);
    }
    // What goes with the next question: the quotes added, then the page's selection.
    const boxItems=chat=>placedQuotes([...chat.quotes,...(chat.live&&pageable(chat.url)?[{text:chat.live,at:chat.liveAt}]:[])]);
    const boxQuotes=chat=>boxItems(chat).map(q=>q.text);
    function addQuote(chat,value,id,at){
      const text=quoteText(value);
      if(!text||chat.quotes.some(q=>q.text===text)||chat.quotes.length>=MAX_QUOTES)return;
      chat.quotes=[...chat.quotes,{id:typeof id==='string'&&/^[\w-]{1,64}$/.test(id)&&!chat.quotes.some(q=>q.id===id)?id:uuid(),text,...(Number.isInteger(at)?{at}:chat.live===text&&chat.liveAt?{at:chat.liveAt}:{})}];
      if(chat.live===text)chat.live=null;
    }
    const pageInfo=(page,brief=page?.brief)=>page&&typeof page.url==='string'?{
      url:str(page.url,8192),title:str(page.title,500),...(brief===true?{brief:true}:{}),
      ...(brief&&['files','review','errors','tables','outline','plain'].includes(page.kind)?{kind:page.kind}:{}),
    }:null;
    function revive(c,run){
      if(!c||typeof c.id!=='string'||!Array.isArray(c.messages))return null;
      if(taskIdOf(c.appTask))return appChat({id:c.id,taskId:c.appTask,title:c.chatTitle,project:c.settings?.project,url:str(c.url,8192),pageTitle:str(c.title,500),favicon:str(c.favicon,4000),
        draft:str(c.draft,QUESTION_MAX),detached:c.detached===true,created:num(c.created),updated:num(c.updated)});
      const messages=c.messages.filter(m=>m&&typeof m.text==='string'&&(m.role==='user'||m.role==='assistant')).slice(-MAX_MESSAGES)
        .map(m=>{const steps=stepsOf(m.steps),timeline=timelineOf(m.timeline);const {steps:_,timeline:_____,shot:__,shots:____,page:___,quote:______,quotes:_______,...rest}=m;const shots=shotsOf(m),quotes=m.role==='user'?quoteTexts(m.quotes,m.quote):[];const page=pageInfo(m.page);delete rest.quoteAt;delete rest.files;return {...rest,...withFiles(m.files),...(quotes.length?{quotes,...withSpots(m.quoteAt,quotes,m.text)}:{}),...(steps.length?{steps}:{}),...(timeline.length?{timeline:settled(timeline)}:{}),...(shots.length?{shots}:{}),...(page?{page}:{})};});
      let draft=str(c.draft,QUESTION_MAX);
      // The extension restarted before this question was answered. If its run had reached Cindy, the
      // chat reads that run on (see reattach); otherwise the question goes back in the box.
      let restore=null,pending=null,revivedRun=false,back=[],backAt;
      const reading=run&&typeof run.id==='string'&&/^[a-f0-9-]{36}$/.test(run.id)&&messages.at(-1)?.role==='user';
      if(reading)revivedRun=true;
      if(reading)pending={id:run.id,text:'',stage:'reconnecting',model:str(run.model,200),question:messages.at(-1).text,regenerate:false,started:num(run.started)||now(),steps:[],timeline:[],waiting:false,sent:true,reattach:true,...(typeof run.full==='boolean'?{full:run.full}:{})};
      else if(messages.at(-1)?.role==='user'){
        const q=messages.pop();
        if(!q.quoteOnly)draft=[q.text,draft].filter(Boolean).join('\n').slice(0,QUESTION_MAX);
        back=q.quotes||[];backAt=q.quoteAt;restore=uuid();
      }
      const sites=[...new Set((Array.isArray(c.sites)?c.sites:[]).map(siteName).filter(Boolean))].slice(0,MAX_SITES);
      for(const m of messages){
        if(m.widen!=='allowed'&&m.widen!=='declined')delete m.widen;
        if(m.limited===true)m.limited='review';if(m.limited!=='review'&&m.limited!=='ask')delete m.limited;if(!(m.unasked===true||m.unasked==='cindy')||m.limited!=='ask')delete m.unasked;
        if(!(typeof m.cindyId==='string'&&m.cindyId.length<=100)){delete m.cindyId;delete m.inCindy;delete m.running;}
      }
      const goal=str(c.goal,GOAL_MAX)||(messages[0]?.role==='user'?messages[0].text.slice(0,GOAL_MAX):''),asks=asksOf(c.asks);
      const inCindy=c.inCindy===true,syncCursor=typeof c.syncCursor==='string'&&c.syncCursor.length<=200?c.syncCursor:null,syncTask=typeof c.syncTask==='string'&&c.syncTask.length<=100?c.syncTask:null;
      return {id:c.id,settings:settingsOf(c.settings),nextSettings:changeOf(c.nextSettings),pickedRoute:modelRoute(c.pickedRoute),tabId:null,url:str(c.url,8192),title:str(c.title,500),chatTitle:inCindy?str(c.chatTitle,200):'',site:str(c.site,200),favicon:str(c.favicon,4000),messages,draft,sites,...(goal?{goal}:{}),asks,...(inCindy?{inCindy,syncCursor,...(syncTask?{syncTask}:{})}:{}),...(revivedRun?{revivedRun}:{}),detached:c.detached===true,quotes:quoteItems(back,backAt),live:null,tabs:[],queue:[],shots:[],notice:null,pending,restore,created:num(c.created),updated:num(c.updated)};
    }
    function load(){
      return loaded||=(async()=>{
        // Turns that were being answered when the extension's worker stopped, or the extension was reloaded
        // or updated (which clears its session storage): their runs go on in Cindy. Older ones are let go.
        const stored=async key=>{try{const v=(await local.get(key))?.[key];if(v!==undefined)return v;}catch{}try{return (await session?.get(key))?.[key];}catch{return undefined;}};
        const [prefs,keptRuns,history,composer,tabState,draftState]=await Promise.all([
          local.get(['cindyProject','cindyAgentMode']).catch(()=>({})),
          stored('cindyChatRunning'),
          local.get('cindyChats').catch(()=>({})),
          stored('cindyChatComposer'),
          session?.get('cindyChatTabs').catch(()=>null),
          local.get('cindyChatDrafts').catch(()=>null),
        ]);
        defaults={project:projectOf(prefs.cindyProject),full:prefs.cindyAgentMode==='full'};
        const running=keptRuns&&typeof keptRuns==='object'
          ?Object.fromEntries(Object.entries(keptRuns).filter(([,r])=>now()-num(r?.started)<RUN_KEEP_MS)):{};
        const restored=Array.isArray(draftState?.cindyChatDrafts)?draftState.cindyChatDrafts:[];
        const pendingDrafts=new Map(restored.filter(d=>typeof d?.id==='string'&&typeof d.draft==='string').map(d=>[d.id,d]));
        for(const item of Array.isArray(history?.cindyChats)?history.cindyChats:[]){
          try{
            const overlay=pendingDrafts.get(item?.id);
            const valid=overlay&&overlay.created===item?.created&&num(overlay.updated)>=num(item?.updated);
            const chat=revive(valid?{...item,draft:overlay.draft,updated:overlay.updated}:item,running[item?.id]);
            if(chat&&!chats.has(chat.id)){
              chats.set(chat.id,chat);savedChats.add(chat.id);
              if(valid)drafts.set(chat.id,overlay);
            }
          }catch{}
        }
        // The background was restarted (Chrome stops idle extension workers): the quote and tabs come
        // back, a chat that had only those is made again, and questions that were waiting in the
        // queue go back into the box after the one being asked.
        try{
          for(const [chatId,c] of Array.isArray(composer)?composer:[]){
            if(typeof chatId!=='string'||!c||typeof c!=='object')continue;
            let chat=chats.get(chatId);
            if(!chat){const url=str(c.url,8192);chat={id:chatId,settings:settingsOf(c.settings),tabId:null,url,title:str(c.title,500),site:hostOf(url),favicon:favicon({favIconUrl:c.favicon}),messages:[],draft:'',detached:false,quotes:[],live:null,tabs:[],queue:[],shots:[],notice:null,pending:null,restore:null,created:num(c.created),updated:num(c.created)};chats.set(chatId,chat);}
            // Quotes added to the box come back; a selection on the page that was quoted comes back as one.
            const quotes=quoteTexts(c.quotes,c.quotePinned===true?c.quote:null);if(quotes.length)chat.quotes=quoteItems(quotes,chat.restore?undefined:c.quoteAt);
            const live=quoteText(typeof c.live==='string'?c.live:c.quotePinned===true?'':c.quote);if(live&&!quotes.includes(live)){chat.live=live;if(Number.isInteger(c.liveAt)&&!chat.restore)chat.liveAt=c.liveAt;}
            chat.tabs=tabList(c.tabs);
            chat.brief=c.brief===true&&(pageable(chat.url)||chat.tabs.length>0)&&samePage(c.url,chat.url);
            // Each waiting question comes back as itself, with its quote, tabs, model and the page it was
            // asked about; pictures are too big to keep and are said to be gone.
            const queued=(Array.isArray(c.queue)?c.queue:[]).map(queueItemOf).filter(Boolean);
            if(queued.length&&!chat.queue.length){chat.queue=queued;chat.queuePaused='restored';}
          }
        }catch{}
        try{
          const bound=tabState?.cindyChatTabs??await restoreTabs?.(chrome);
          for(const [tabId,chatId] of Array.isArray(bound)?bound:[]){const chat=chats.get(chatId);if(Number.isInteger(tabId)&&chat){chat.tabId=tabId;tabChats.set(tabId,chatId);}}
        }catch{}
        for(const chat of chats.values()){
          if(chat.pending?.reattach)reattach(chat);
          else if(chat.nextSettings){chat.nextSettings=null;chat.notice={key:'changeInterrupted'};}
        }
      })();
    }
    const kept=chat=>chat.appTask?chat.tabId!=null||!!chat.draft.trim():chat.messages.length>0||!!chat.draft.trim();
    const hasComposer=chat=>!!(chat.brief||chat.quotes.length||chat.live||chat.tabs.length||chat.queue.length);
    const saveBindings=()=>session?.set({cindyChatTabs:[...tabChats]}).catch(()=>{});
    function storeSnapshot(data,full){
      writing++;
      writeTail=writeTail.then(async()=>{
        try{
          await local.set(data);
          if(full)lastSaveFailed=false;
        }catch{
          lastSaveFailed=true;
          if(!full)save();
        }finally{writing--;}
      });
    }
    function saveDraft(chat){
      if(!savedChats.has(chat.id)||lastSaveFailed||!kept(chat)||chat.quotes.length||chat.live){save();return;}
      drafts.set(chat.id,{id:chat.id,created:chat.created,updated:chat.updated,draft:chat.draft});
      if(fullSave)return;
      clearTimeout(saveTimer);
      saveTimer=setTimeout(()=>{
        saveTimer=null;
        if(lastSaveFailed){persist();return;}
        storeSnapshot({cindyChatDrafts:[...drafts.values()]},false);
      },250);
    }
    function persist(){
      clearTimeout(saveTimer);saveTimer=null;fullSave=false;
      const list=[...chats.values()].filter(kept).sort((a,b)=>b.updated-a.updated).slice(0,MAX_CHATS)
        .map(chat=>chat.pending?.beforeRevision?{...chat,...chat.pending.beforeRevision}:chat);
      const keep=new Set(list.map(c=>c.id));
      for(const [id,chat] of chats)if(!keep.has(id)&&!chat.pending&&!kept(chat)&&![...tabChats.values()].includes(id))chats.delete(id);
      for(const [id,chat] of chats)if(!keep.has(id)&&kept(chat)&&!chat.pending&&chat.tabId==null)chats.delete(id);
      // Previews of the last few pictures in a chat are kept, at most MAX_SHOTS in all; older ones go,
      // so history stays small.
      const keepShots=c=>{const keep=new Set();let n=0;for(const m of [...c.messages].reverse()){if(!m.shots?.length)continue;if(n+m.shots.length>MAX_SHOTS)break;n+=m.shots.length;keep.add(m);}return keep;};
      const saved=list.map(c=>c.appTask?{id:c.id,appTask:c.appTask,settings:c.settings,chatTitle:c.chatTitle,url:c.url,title:c.title,favicon:c.favicon,detached:c.detached,created:c.created,updated:c.updated,messages:[],
        draft:c.pending&&!c.pending.sent?[c.pending.question,c.draft].filter(Boolean).join('\n').slice(0,QUESTION_MAX):c.draft}:({id:c.id,...savedSettings(c),url:c.url,title:c.title,site:c.site,favicon:c.favicon,draft:c.draft,detached:c.detached,created:c.created,updated:c.updated,...(c.sites?.length?{sites:c.sites}:{}),...(c.goal?{goal:c.goal}:{}),...(c.asks?.length?{asks:c.asks}:{}),...(c.inCindy?{inCindy:true,...(c.chatTitle?{chatTitle:c.chatTitle}:{}),syncCursor:c.syncCursor||null,...(c.syncTask?{syncTask:c.syncTask}:{})}:{}),
        messages:((shots,timed)=>c.messages.slice(-MAX_MESSAGES).map(m=>({role:m.role,text:m.text.slice(0,MAX_TEXT),...(m.model?{model:m.model}:{}),...(m.quotes?.length?{quotes:m.quotes,...(m.quoteAt?{quoteAt:m.quoteAt}:{})}:{}),...(m.tabs?{tabs:m.tabs}:{}),...(m.source?{source:m.source}:{}),...(m.page?{page:m.page}:{}),...(m.quoteOnly?{quoteOnly:true}:{}),...(m.transcript?{transcript:true}:{}),...(m.limited==='review'||m.limited==='ask'?{limited:m.limited,...(m.unasked&&m.limited==='ask'?{unasked:m.unasked}:{})}:{}),...(m.stopped?{stopped:true}:{}),...(m.requestId?{requestId:m.requestId}:{}),...(m.truncated?{truncated:true}:{}),...(typeof m.failed==='string'?{failed:m.failed.slice(0,80)}:{}),...(m.widen?{widen:m.widen}:{}),...(m.cindyId?{cindyId:m.cindyId,inCindy:true,...(m.running?{running:true}:{}),...(m.waiting?{waiting:true}:{})}:{}),...(m.at?{at:m.at}:{}),...(m.timeline?.length&&timed.has(m)?{timeline:m.timeline}:plainSteps(m).length?{steps:plainSteps(m)}:{}),...(m.worked?{worked:m.worked}:{}),...(m.shots?.length&&shots.has(m)?{shots:m.shots}:{})})))(keepShots(c),new Set(c.messages.filter(m=>m.timeline?.length).slice(-KEEP_TIMELINES)))}));
      const composer=[...chats.values()].filter(c=>keep.has(c.id)||c.tabId!=null).filter(hasComposer)
        .map(c=>[c.id,{settings:c.settings,...(c.brief?{brief:true}:{}),quotes:c.quotes.map(q=>q.text),quoteAt:c.quotes.map(q=>q.at||0),...(c.live?{live:c.live,liveAt:c.liveAt||0}:{}),tabs:c.tabs,queue:c.queue.map(q=>({id:q.id,question:q.question,...(q.quotes?.length?{quotes:q.quotes,...(q.quoteAt?{quoteAt:q.quoteAt}:{})}:{}),...(q.tabs?.length?{tabs:q.tabs}:{}),...(q.route?{route:q.route}:{}),...(q.modelName?{modelName:q.modelName}:{}),...(q.page?{page:q.page}:{}),...(q.shots?.length||q.lostImages?{lostImages:(q.shots?.length||0)+(q.lostImages||0)}:{})})),url:c.url,title:c.title,favicon:c.favicon,created:c.created}]);
      const running=Object.fromEntries([...chats.values()].filter(c=>c.pending?.sent&&!c.pending.stopping&&!c.appTask).map(c=>[c.id,{id:c.pending.id,model:c.pending.model,started:c.pending.started,...(typeof c.pending.full==='boolean'?{full:c.pending.full}:{})}]));
      // What is being asked and typed is kept where a reload or update of the extension leaves it; which
      // tab shows which chat is not, since tab numbers start again with the browser.
      drafts.clear();savedChats.clear();
      for(const id of keep)savedChats.add(id);
      storeSnapshot({cindyChats:saved,cindyChatComposer:composer,cindyChatRunning:running,cindyChatDrafts:[]},true);
      saveBindings();
    }
    function save(){
      if(fullSave)return;
      clearTimeout(saveTimer);fullSave=true;
      saveTimer=setTimeout(persist,250);
    }
    function idlePanelTabs(){
      const ids=[];
      for(const client of clients){
        const idle=client.updateIdle,chat=chats.get(client.chatId);
        if(!idle||idle.version!==updateNotice?.version||now()-idle.since<30000||!chat||chat.tabId!==idle.tabId||
           chat.draft||chat.brief||chat.quotes.length||chat.tabs.length||chat.queue.length||ids.includes(idle.tabId))return null;
        ids.push(idle.tabId);
      }
      return ids;
    }
    function updateBlocked(){
      if((clients.size&&!idlePanelTabs())||saveTimer!==null||writing||lastSaveFailed||trashed.size)return true;
      for(const a of allowances.values())if(a.until>=now())return true;
      for(const c of chats.values()){
        if(c.pending||c.changing||c.nextSettings||c.syncing||c.capturing||c.shots.length||c.queue.some(q=>q.shots?.length))return true;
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
        if(c&&(kept(c)||c.brief||c.quotes.length||c.tabs.length||c.queue.length))entries.push([tabId,id,c.url]);
      }
      return entries;
    }

    // The last answer stopped at a site this chat may not use yet: the user is offered to allow it.
    const widenOf=chat=>{
      const last=chat.messages.at(-1);
      if(chat.appTask||chat.pending||last?.role!=='assistant'||last.widen)return null;
      const own=siteOf(chat.url),allowed=chat.sites||[];
      return [...(last.timeline||[])].reverse().find(i=>i.type==='step'&&i.error==='PAGE_OUT_OF_SCOPE'&&i.site&&i.site!==own&&!allowed.includes(i.site))?.site||null;
    };
    const sentTabs=new WeakMap();
    function editableTurn(chat){
      const last=chat.messages.at(-1),asked=last?.role==='assistant'?chat.messages.at(-2):last;
      if(chat.pending||last?.running||last?.inCindy||asked?.role!=='user'||asked.inCindy)return null;
      const shots=sameShots(asked.shots,chat.lastShots)?chat.lastShots:[];
      return {asked,shots,tabs:sentTabs.get(asked)||[]};
    }
    function editAvailability(chat){
      const turn=editableTurn(chat);
      if(!turn)return null;
      return {
        images:turn.shots.map(s=>uploaded(s)||samePage(s.url,chat.url)),
        tabs:turn.tabs.length,
      };
    }
    const view=chat=>chat&&{id:chat.id,chatTitle:chat.chatTitle||'',usage:chat.usage||null,quota:chat.quota||null,editAvailability:editAvailability(chat),...savedSettings(chat),taskModel:selectedModel(chat),changing:!!chat.changing,...(chat.confirmingMode?{confirmingMode:true}:{}),...(chat.checkingSettings?{checkingSettings:true}:{}),...(chat.inCindy?{inCindy:true}:{}),...(chat.appTask?{appTask:chat.appTask,...(chat.appLoading?{appLoading:true}:{}),...(chat.appPermission?{appPermission:chat.appPermission}:{}),...(chat.appQueue?.length?{appQueue:chat.appQueue}:{})}:{}),...(chat.syncTask?{syncTask:chat.syncTask}:{}),...(chat.sites?.length?{sites:chat.sites}:{}),...(widenOf(chat)?{widen:widenOf(chat)}:{}),url:chat.url,title:chat.title,site:chat.site,favicon:chat.favicon,messages:chat.messages,draft:chat.draft,brief:!!chat.brief,quotes:chat.quotes,live:chat.live||null,liveAt:chat.liveAt,tabs:chat.tabs,queue:chat.queue.map(q=>({id:q.id,question:q.question,...(q.quotes?.length?{quotes:q.quotes}:{}),...(q.shots?.length?{shot:true}:{}),...(q.lostImages?{lostImages:q.lostImages}:{}),...(q.page?.url&&!samePage(q.page.url,chat.url)?{page:q.page}:{})})),...(chat.queuePaused&&chat.queue.length?{queuePaused:chat.queuePaused}:{}),restore:chat.restore,shots:chat.shots.map(s=>({id:s.id,...shotView(s)})),detached:chat.detached,notice:chat.notice,
      pending:chat.pending&&{id:chat.pending.id,opened:chat.pending.opened||0,text:chat.pending.text,stage:chat.pending.stage,...(chat.pending.stopping?{stopping:true}:{}),model:chat.pending.model,question:chat.pending.question,regenerate:chat.pending.regenerate,started:chat.pending.started,steps:chat.pending.steps,timeline:chat.pending.timeline,waiting:chat.pending.waiting,interaction:chat.pending.interaction,answering:chat.pending.answering,answered:chat.pending.answered},
      canContinue:!!chat.appTask||chat.messages.some(m=>m.role==='assistant'),...(chat.approval?{approval:{id:chat.approval.id,kind:chat.approval.kind,label:chat.approval.label,site:chat.approval.site,...(chat.approval.allowed?{allowed:true}:{})}}:{})};
    const post=(client,message)=>{try{client.port.postMessage(message);}catch{}};
    const trashed=new Map();
    const allowances=new Map();
    function history(){
      return [...chats.values()].filter(c=>!c.appTask&&kept(c)).sort((a,b)=>b.updated-a.updated).slice(0,MAX_CHATS)
        .map(c=>({id:c.id,...(c.syncTask?{task:c.syncTask}:{}),...(c.settings?.project?{project:c.settings.project.id}:{}),title:c.title||c.site||c.url,chatTitle:c.chatTitle,site:c.site,updated:c.updated,count:c.messages.length,preview:globalThis.CindyLearning.chatPreview(c.messages.find(m=>m.role==='user'))||str(c.title||c.site,120),asked:c.messages.filter(m=>m.role==='user').slice(-12).map(m=>str(m.text,160)),running:!!c.pending}));
    }
    function historyChanged(){
      let items;
      for(const c of clients)if(c.history)post(c,{type:'history',items:items??=history()});
    }
    function publish(chat,{except,checked=false}={}){
      for(const c of clients)if(c.chatId===chat.id&&c!==except){
        if(checked&&c.compactCheck){
          const {messages,...state}=view(chat);
          post(c,{type:'settingsChecked',chat:state});
        }else post(c,{type:'chat',chat:view(chat)});
      }
      historyChanged();
    }
    function reportOpened(chat,id,opened){
      const p=chat.pending;
      if(!p||p.id!==id||!Number.isSafeInteger(opened)||opened<=(p.opened||0)||p.stopping)return;
      p.opened=opened;
      for(const client of clients)if(client.chatId===chat.id)post(client,{type:'readActivity',chatId:chat.id,runId:id,opened});
    }
    function progressReader(chat,id){
      return {
        onTabOpened:n=>reportOpened(chat,id,n),
        onProgress:update=>{
          const p=chat.pending;
          if(p?.id!==id)return;
          p.text=typeof update?.text==='string'?update.text:'';
          if(typeof update?.stage==='string')p.stage=update.stage;
          const start=update?.workStartedAt;
          if(Number.isSafeInteger(start)&&start>0&&start<=now()+5000&&now()-start<36e5)p.started=start;
          if(Array.isArray(update?.steps))p.steps=stepsOf(update.steps);
          if(Array.isArray(update?.timeline))p.timeline=timelineOf(update.timeline);
          p.waiting=update?.waiting===true;
          p.interaction=p.waiting?interactionOf(update?.interaction):null;
          stream(chat);
        },
      };
    }
    const workedFor=(result,p)=>Number.isFinite(result.worked)&&result.worked>=0?
      Math.min(Math.round(result.worked),36e5):Math.max(0,now()-p.started);
    function stream(chat){const p=chat.pending;for(const c of clients)if(c.chatId===chat.id)post(c,{type:'stream',chatId:chat.id,runId:p?.id,started:p?.started,text:p?.text||'',stage:p?.stage||'',stopping:!!p?.stopping,steps:p?.steps||[],timeline:p?.timeline||[],waiting:!!p?.waiting,interaction:p?.interaction||null,answering:p?.answering||null,answered:p?.answered||null});}

    function fresh(tab){
      const url=str(tab?.url,8192);
      const chat={id:uuid(),settings:{...defaults},tabId:tab?.id??null,url,title:str(tab?.title,500),site:hostOf(url),favicon:favicon(tab),messages:[],draft:'',detached:false,quotes:[],live:null,tabs:[],queue:[],shots:[],notice:null,pending:null,restore:null,created:now(),updated:now()};
      chats.set(chat.id,chat);return chat;
    }
    function bind(tab,chat){
      const previous=chats.get(tabChats.get(tab.id));
      if(previous&&previous!==chat){if(previous.tabId===tab.id)previous.tabId=null;if(!kept(previous)&&!previous.pending)chats.delete(previous.id);}
      if(!pageable(chat.url))chat.live=null;
      chat.tabId=tab.id;tabChats.set(tab.id,chat.id);
      if(!kept(chat)&&!chat.pending&&!hasComposer(chat)&&(!previous||!hasComposer(previous))&&!lastSaveFailed)saveBindings();
      else save();
    }
    // One chat per tab and page: a tab that moves to another page starts a new chat; the old one stays in history.
    function chatFor(tab){
      let chat=chats.get(tabChats.get(tab.id));
      if(chat&&chat.tabId===tab.id&&samePage(chat.url,tab.url)&&!lastSaveFailed&&
         (chat.messages.length||!tab.title||str(tab.title,500)===chat.title)&&
         (favicon(tab)||chat.favicon)===chat.favicon&&(pageable(chat.url)||!chat.live))return chat;
      // After the extension was reloaded or updated no tab knows its chat: a chat whose answer was read on
      // after it, on this same page, is the one this tab was showing.
      if(!chat&&!tabChats.has(tab.id)){const bound=new Set(tabChats.values());chat=[...chats.values()].filter(c=>c.revivedRun&&!bound.has(c.id)&&samePage(c.url,tab.url)).sort((a,b)=>b.updated-a.updated)[0]||null;if(chat)delete chat.revivedRun;}
      if(chat&&!samePage(chat.url,tab.url)){
        chat.brief=false;
        chat.live=null;
        if(!chat.messages.length&&!chat.pending){chat.url=str(tab.url,8192);chat.title=str(tab.title,500);chat.site=hostOf(chat.url);chat.shots=chat.shots.filter(uploaded);}
        // A chat whose answer is still being written follows its tab, as when its agent opens a link.
        else if(chat.pending||chat.appTask){chat.url=str(tab.url,8192);chat.title=str(tab.title,500)||chat.title;chat.site=hostOf(chat.url);chat.shots=chat.shots.filter(uploaded);}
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
    const taskIdOf=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(v)?v:null;
    // The task a cindy://session link names, however the link got into the chat.
    const linkOf=href=>{const link=typeof href==='string'&&href.length<=2000?globalThis.CindyQuotes?.parseSessionDeepLinkHref(href):null;return link||null;};
    function appChat({id=uuid(),taskId,title='',project=null,url='',pageTitle='',favicon='',draft='',detached=false,created=now(),updated=now()}){
      return {id,appTask:taskId,appLoading:true,appQueue:[],inCindy:true,syncTask:taskId,syncCursor:null,chatTitle:str(title,200),settings:{project:projectOf(project),full:false},
        tabId:null,url,title:pageTitle,site:hostOf(url),favicon,messages:[],draft,detached,quotes:[],live:null,tabs:[],queue:[],shots:[],notice:null,pending:null,restore:null,created,updated};
    }
    const appRequest=(text,context,chatId=uuid())=>request({request:{op:'task',id:uuid(),text,context:JSON.stringify(context),source:{url:'',title:''}},chatId,app:true},uuid());
    async function listAppTasks(client,m){
      const reply=data=>post(client,{type:'appTasks',key:m.key,...data});
      try{
        const r=await appRequest('app-list',{scope:m.scope==='project'?'project':'recent',...(typeof m.project==='string'?{project:m.project}:{}),
          ...(typeof m.query==='string'&&m.query.trim()?{query:m.query.trim().slice(0,200)}:{}),...(typeof m.cursor==='string'?{cursor:m.cursor}:{})});
        if(!r?.ok||!Array.isArray(r.items))throw Error(r?.error||'APP_HISTORY_UNAVAILABLE');
        reply({ok:true,items:r.items.filter(item=>taskIdOf(item?.id)).map(item=>({id:item.id,title:str(item.title,200),updated:num(item.updated),
          ...(projectOf({id:item.project})?{project:item.project,projectName:str(item.projectName,200)}:{})})),cursor:typeof r.cursor==='string'?r.cursor:null});
      }catch(error){reply({ok:false,error:error?.message||'APP_HISTORY_UNAVAILABLE'});}
    }
    // The task's own model and permissions, as last read from Cindy.
    function applyAppRuntime(chat,r){
      if(!r?.taskModel&&!r?.permission)return false;
      const model=modelRoute(r?.taskModel),permission=/^[A-Za-z]{1,40}$/.test(r?.permission||'')?r.permission:null;
      const before=JSON.stringify([chat.taskModel||null,chat.appPermission||null]);
      chat.taskModel=model;chat.appPermission=permission;
      chat.settings={...chat.settings,full:permission==='bypassPermissions'};
      return JSON.stringify([model,permission])!==before;
    }
    async function configureApp(chat,change){
      if(chat.changing)return;
      chat.changing=true;chat.appRevision=(chat.appRevision||0)+1;chat.notice=null;publish(chat);
      try{
        const r=await appRequest('app-configure',{task:chat.appTask,...change},chat.id);
        if(!r?.ok)throw Error(r?.error||'CHAT_CHANGE_FAILED');
        applyAppRuntime(chat,r);
      }catch(error){chat.notice={error:error?.message||'CHAT_CHANGE_FAILED'};}
      finally{chat.changing=false;chat.appRevision++;publish(chat);save();}
    }
    const DIRECT_GRACE_MS=15000;
    // The link to Cindy failed, not the thing asked for: worth asking again.
    const LINK_LOST=/^(CINDY_DISCONNECTED|NATIVE_HOST_UNAVAILABLE|TIMEOUT|SESSION_CHANGED|BRIDGE_REQUEST_FAILED|HOST_NOT_READY|STORAGE_TIMEOUT)$/;
    const picturesOf=list=>(Array.isArray(list)?list:[]).filter(url=>typeof url==='string'&&/^cindy-media:\/\/[\w./-]{1,300}$/.test(url)).slice(0,8);
    const NOT_DELIVERED=/^(UPDATE_CINDY|UPDATE_CINDY_CHROME|INVALID_INPUT|TARGET_UNAVAILABLE|TARGET_NOT_FOUND|TARGET_READ_ONLY|DELIVERY_REJECTED|PERMISSION_DENIED|RATE_LIMITED|SOURCE_EXPIRED|PAYLOAD_TOO_LARGE|NOT_READY|HOST_NOT_READY|INVALID_PARAMS|UNSUPPORTED_CAPABILITY|NATIVE_HOST_UNAVAILABLE|PAGE_CHANGED)$/;
    async function sendToApp(chat,id,message){
      const result=await limit(request(message,id),60000,'TIMEOUT').catch(error=>({ok:false,error:error?.message}));
      if(chat.pending?.id!==id)return;
      const asked=chat.messages.at(-1);
      if(result?.ok&&result.accepted===true){
        asked.inCindy=true;asked.appSent=true;
        asked.appDelivery=result.delivery==='steer'?'steer':'queue';
        if(typeof result.queueId==='string'&&result.queueId)asked.appQueueId=result.queueId;
        if(result.direct===true)asked.appDirect=now();
        if(result.queued===true){
          asked.appQueued=true;
          if(Number.isSafeInteger(result.queuePosition)&&result.queuePosition>0)asked.appQueuePos=result.queuePosition;
          if(result.requestedDelivery==='steer')asked.appSteerFallback=true;
        }else if(result.consuming===true){
          asked.appQueueConsuming=true;
        }
        return;
      }
      const code=result?.error||'DELIVERY_UNCERTAIN';
      if(NOT_DELIVERED.test(code)){chat.pending.sent=false;throw Error(code);}
      asked.inCindy=true;asked.appSent=true;
      chat.notice={error:'DELIVERY_UNCERTAIN'};
    }
    function contextFor(chat,quoted,{page,regenerate,revised,tabs,mark,matchTaskModel,pictures=[],tabId,full=false,project='',cut=false,unseen=0,resumeOf='',recapFor,continueReading,sites=[],alternateDelivery=false}){
      const ctx={v:2,...(chat.syncTask?{boundTask:chat.syncTask}:{}),...(matchTaskModel?{matchTaskModel:true}:{}),...(project?{project}:{}),...(sites.length?{sites}:{}),...(page?{}:{page:false}),...(resumeOf?{resume:resumeOf.slice(0,1500)}:{}),...(page&&cut?{cut:true}:{}),...(page&&unseen>0?{unseen:Math.min(unseen,50)}:{}),...(Number.isInteger(tabId)?{tab:{id:tabId}}:{}),...(full?{full:true}:{}),...(pictures.length===1&&uploaded(pictures[0])?{image:'upload'}:{}),...(pictures.length>1?{images:pictures.map(s=>uploaded(s)?'upload':'shot')}:{}),...(regenerate?{regenerate:true}:{}),...(revised?{revised:true}:{}),...(tabs?{tabs,tabMark:mark}:{}),...quoted};
      if(chat.appTask)return JSON.stringify({v:2,appTask:chat.appTask,...(alternateDelivery?{alternateDelivery:true}:{}),...(page?{}:{page:false}),...(page&&cut?{cut:true}:{}),...(ctx.image?{image:ctx.image}:{}),...(ctx.images?{images:ctx.images}:{}),...(tabs?{tabs,tabMark:mark}:{}),...quoted});
      if(recapFor)return JSON.stringify({...ctx,recapFor});
      if(continueReading)ctx.continueReading=continueReading;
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
    async function readTabs(list,live,brief,locale){
      const each=Math.floor(TABS_BUDGET/Math.max(1,list.length));
      const reads=await Promise.all(list.slice(0,MAX_TABS).map(async item=>{
        const tab=await chrome.tabs.get(item.id).catch(()=>null);
        if(!live())return;
        if(!tab||!pageable(tab.url)||!samePage(tab.url,item.url))return {moved:true};
        try{
          const results=await limit(chrome.scripting.executeScript({target:{tabId:tab.id},func:readChatPage,args:[each,brief,locale||'en']}),PAGE_READ_MS,'PAGE_SLOW');
          const read=results.find(r=>r.frameId===0)?.result;
          if(!samePage(read?.source?.url,item.url))return {moved:true};
          if(read?.text?.trim())return {id:item.id,title:str(read.source.title||tab.title,200),url:str(read.source.url,2000),text:read.text,kind:read.kind,truncated:read.truncated};
        }catch{}
      }));
      const checked=await Promise.all(reads.map(async item=>{
        if(!item||item.moved||!live())return item;
        const tab=await chrome.tabs.get(item.id).catch(()=>null);
        return tab&&samePage(tab.url,item.url)?item:{moved:true};
      }));
      return {tabs:checked.filter(item=>item&&!item.moved),moved:checked.filter(item=>item?.moved).length};
    }
    // A question waiting its turn, as kept: what it asks and everything that goes with it.
    const queueItemOf=q=>{
      if(typeof q==='string'){const question=str(q,QUESTION_MAX).trim();return question?{id:uuid(),question,shots:[]}:null;}
      if(!q||typeof q!=='object')return null;
      const question=str(q.question,QUESTION_MAX).trim();if(!question)return null;
      const page=pageInfo(q.page);
      const quotes=quoteTexts(q.quotes,q.quote);
      return {id:typeof q.id==='string'?q.id.slice(0,64):uuid(),question,...(quotes.length?{quotes,...withSpots(q.quoteAt,quotes,question)}:{}),tabs:tabList(q.tabs),shots:[],...(q.route&&typeof q.route==='object'?{route:q.route}:{}),...(typeof q.modelName==='string'?{modelName:str(q.modelName,200)}:{}),...(page?{page}:{}),...(Number.isInteger(q.lostImages)&&q.lostImages>0?{lostImages:Math.min(q.lostImages,MAX_IMAGES)}:{})};
    };
    const tabList=list=>{const picked=(Array.isArray(list)?list:[]).filter(t=>t&&Number.isInteger(t.id)&&pageable(t.url)).slice(0,MAX_TABS)
      .map(t=>({id:t.id,title:str(t.title,200)||str(t.url,200),url:str(t.url,2000),favicon:favicon(t)||favicon({favIconUrl:t.favicon})}));return picked.filter((t,i)=>picked.findIndex(x=>x.id===t.id)===i);};
    function revise(client,chat,m){
      const turn=chat&&client.chatId===chat.id&&editableTurn(chat);
      const reject=key=>post(client,{type:'revisionRejected',chatId:m.chatId,key});
      if(!turn||chat.changing||chat.approval||turn.asked.at!==m.at||turn.asked.text!==m.original||
        chat.messages.length!==m.count||!samePage(chat.url,m.url)||typeof m.question!=='string'||!m.question.trim()||m.question.length>QUESTION_MAX)return reject('editChanged');
      if(chat.queue.length)return reject('editQueuedFirst');
      const keep=(items,indices)=>items.filter((_,i)=>Array.isArray(indices)&&indices.includes(i));
      const shots=keep(turn.shots,m.images),tabs=keep(turn.tabs,m.tabs);
      if(shots.length!==m.images?.length||tabs.length!==m.tabs?.length||shots.some(s=>!uploaded(s)&&!samePage(s.url,chat.url)))return reject('editChanged');
      const quotes=keep(turn.asked.quotes||[],m.quotes);
      if(quotes.length!==m.quotes?.length)return reject('editChanged');
      const quoteAt=quoteSpots(m.quoteAt,quotes,m.question.trim());
      const previous={messages:chat.messages,asks:chat.asks,goal:chat.goal,lastShots:chat.lastShots,title:chat.title};
      chat.messages=chat.messages.slice(0,chat.messages.indexOf(turn.asked));
      chat.asks=chat.asks?.slice(0,-1);
      if(!chat.messages.length&&chat.goal===turn.asked.text.slice(0,GOAL_MAX)){
        chat.goal='';
        if(chat.title===turn.asked.text.slice(0,80))chat.title='';
      }
      return ask({chatId:chat.id,question:m.question,route:m.route,modelName:m.modelName,keepDraft:true},{previous,shots,tabs,quotes,quoteAt,original:turn.asked,retry:()=>post(client,{type:'revisionRetry',edit:m})});
    }
    function inheritsModel(chat,route){
      return !!(chat.syncTask&&chat.taskModel&&(!chat.pickedRoute||JSON.stringify(chat.pickedRoute)!==JSON.stringify(modelRoute(route))));
    }
    async function preparePages(chat,{tab,sourcePage,quoteOnly=false,extra,brief,quotes,cfg,live,preview}){
      let page=null,notice=null;
      if(!quoteOnly&&!chat.detached&&pageable(sourcePage?.url)){
        if(!tab||!samePage(tab.url,sourcePage?.url)||!samePage(chat.url,sourcePage?.url))throw Error('PAGE_CHANGED');
        // A page that does not answer in time is left out, and the question goes on without its text.
        const results=await limit(chrome.scripting.executeScript({target:{tabId:tab.id},func:readChatPage,args:[extra.length?MAIN_WITH_TABS:PAGE_BUDGET,brief,cfg.locale||'en']}),PAGE_READ_MS,'PAGE_SLOW')
          .catch(error=>{if(error?.message!=='PAGE_SLOW')throw error;return null;});
        if(!live())return;
        const top=results?.find(r=>r.frameId===0),read=top?.result;
        if(!results)notice={key:'pageSlow'};
        else if(!read?.source?.url||!samePage(read.source.url,sourcePage.url)||!samePage(chat.url,sourcePage.url))throw Error('PAGE_CHANGED');
        const captions=transcript&&read?await limit(transcript(tab.id,read.source.url),20000,'PAGE_SLOW').catch(()=>null):null;
        const room=extra.length?8000:15000;
        if(!live())return;
        if(captions?.text){
          const mark=uuid().replace(/-/g,'').slice(0,8);
          const head='## Video transcript '+mark+(captions.language?' ('+captions.language+')':'')+'\n';
          const body=(head+captions.text).slice(0,room),cut=captions.truncated||head.length+captions.text.length>room;
          const whole=body+(read.text.trim()?'\n\n---\n## Page '+mark+'\n'+read.text:''),text=whole.slice(0,extra.length?12000:19900);
          page={...read,text,truncated:read.truncated||cut||whole.length>text.length,documentId:top.documentId,transcript:true};
        }
        else if(!read)page=null;
        else if(read.pdf){
          const mark=uuid().replace(/-/g,'').slice(0,8);
          const doc=pdfText?await pdfText(read.source.url,extra.length?9000:18000).catch(()=>null):null;
          const title=read.source.title.replace(/\s+/g,' ').trim().slice(0,200);
          if(!live())return;
          if(doc?.text)page={...read,text:('## PDF document '+mark+(title?': '+title:'')+' ('+doc.pages+' pages'+(doc.truncated?', first '+doc.read+' read':'')+')\n'+doc.text).slice(0,19900),truncated:!!doc.truncated,documentId:top.documentId,pdf:true};
          else page={...read,text:'## PDF document '+mark+'\nThis tab shows a PDF: '+read.source.url+(title?'\nTitle: '+title:'')+'\nIts text is not part of the page. Before answering anything about what it says, download the PDF from that address with your tools and read it; do not answer from memory or from the title alone.',documentId:top.documentId,pdf:true};
        }
        else{page={...read,text:read.text.trim()?read.text:'',documentId:top.documentId};if(!read.text.trim())notice={key:'noText'};}
      }
      const {tabs:others,moved}=extra.length?await readTabs(extra.filter(t=>t.id!==tab?.id),live,brief,cfg.locale):{tabs:[],moved:0};
      if(!live())return;
      if(moved&&!notice)notice={key:'tabMoved'};
      const mark=others.length?uuid().replace(/-/g,'').slice(0,8):'';
      let quoted={},head='';
      if(quotes.length&&cfg.features.includes('webpage-chat-quotes-v1')){
        const fit=fitQuotes(quotes),list=JSON.stringify(fit.quotes),quoteMark=uuid().replace(/-/g,'').slice(0,8);
        head='[cindy-quotes '+quoteMark+']'+list+'\n';quoted={quotes:{mark:quoteMark,length:list.length}};
        if(fit.cut)notice=notice||{key:'quotesCut'};
      }else if(quotes.length){const joined=quotes.join('\n\n');quoted={quote:joined.slice(0,LEGACY_QUOTE_MAX)};if(joined.length>LEGACY_QUOTE_MAX)notice=notice||{key:'quotesCut'};}
      const primary=page;
      page=fitPages(primary,others,mark,19900-head.length,preview);
      return {page,primary,others,mark,head,quoted,notice};
    }
    async function previewPages(client,chat,m){
      if(!chat||client.chatId!==chat.id||typeof m.id!=='string')return;
      const id=m.id,tabId=chat.tabId,url=chat.url,extra=chat.tabs,brief=chat.brief===true;
      const quotes=boxQuotes(chat);
      client.preview=id;
      const live=()=>clients.has(client)&&client.preview===id&&client.chatId===chat.id&&chats.get(chat.id)===chat&&
        tabId===chat.tabId&&url===chat.url&&extra===chat.tabs&&brief===(chat.brief===true)&&JSON.stringify(boxQuotes(chat))===JSON.stringify(quotes);
      const reply=data=>post(client,{type:'pagePreview',chatId:chat.id,id,...data});
      try{
        if(tabId!==m.tabId||!samePage(url,m.url)||!Number.isInteger(tabId))throw Error('PAGE_CHANGED');
        const tab=await chrome.tabs.get(tabId);
        if(!live()||!samePage(tab.url,url))throw Error('PAGE_CHANGED');
        const cfg=await config();
        if(!live())throw Error('PAGE_CHANGED');
        const pages=[];
        const result=await preparePages(chat,{tab,sourcePage:pageInfo(chat),extra,brief,quotes,cfg,live,preview:pages});
        if(!live()||!result)throw Error('PAGE_CHANGED');
        const current=await chrome.tabs.get(tabId);
        if(!live()||!samePage(current.url,url))throw Error('PAGE_CHANGED');
        reply({pages,missing:extra.length-result.others.length});
      }catch{
        if(client.preview===id&&client.chatId===chat.id)reply({failed:true});
      }finally{
        if(client.preview===id)client.preview=null;
      }
    }
    const preparing=new WeakMap();
    function unfinishedReading(chat,m){
      const last=chat.messages.at(-1),previous=chat.messages.at(-2);
      if(!last?.failed||last.role!=='assistant'||last.inCindy||previous?.role!=='user'||previous.inCindy||
        m.queued||m.keepDraft||m.regenerate||m.resume||m.approved||m.recapFor!==undefined||
        chat.pending||chat.changing||chat.approval||chat.nextSettings||chat.capturing||chat.brief||chat.detached||
        chat.shots.length||chat.tabs.length||boxQuotes(chat).length||previous.quotes?.length||previous.shots?.length||previous.tabs?.length||
        !previous.page?.url||!samePage(previous.page.url,chat.url))return null;
      const intent=globalThis.CindyLearning.chatReadingIntent;
      if(intent(m.question)!=='continue'||!['summary','explain'].includes(intent(previous.text)))return null;
      if(canRecap(last.failed)&&last.requestId)return {recapFor:last.requestId};
      return last.failed==='TASK_FAILED'?{continueReading:previous.text}:null;
    }
    // Held in the queue while Cindy is asked to take it into the running turn, so it is never lost.
    async function steer(chat,running,asked,waiting,alternate){
      chat.steering=waiting.id;waiting.steering=true;chat.queue.push(waiting);publish(chat);
      const cfg=await config().catch(()=>null);
      const r=cfg?.features?.includes('webpage-chat-steer-v1')
        ?await appRequest('steer',{run:running.id,id:waiting.id,question:waiting.question,quotes:waiting.quotes,...(waiting.quoteAt?{quoteAt:waiting.quoteAt}:{}),...(alternate?{alternate:true}:{})},chat.id).catch(()=>null)
        :null;
      chat.steering=null;delete waiting.steering;
      const at=chat.queue.indexOf(waiting);
      // Removed or taken back to the box while Cindy was asked.
      if(at<0){publish(chat);save();return;}
      if(r?.ok&&(r.steered||r.uncertain)){
        chat.queue.splice(at,1);
        if(r.steered){
          noteAsk(chat,waiting.question);
          asked.steers=[...(asked.steers||[]),{text:waiting.question,...(waiting.quotes.length?{quotes:waiting.quotes,...(waiting.quoteAt?{quoteAt:waiting.quoteAt}:{})}:{}),at:now()}];
        }else{chat.draft=chat.draft||waiting.question;chat.restore=uuid();chat.notice={error:'DELIVERY_UNCERTAIN'};}
      }
      publish(chat);save();
      // The answer ended while Cindy was asked: what still waits goes now.
      if(!chat.pending&&chat.queue.includes(waiting)&&!chat.queuePaused&&!chat.notice?.error){
        chat.queue.splice(chat.queue.indexOf(waiting),1);
        await ask({chatId:chat.id,question:waiting.question,route:waiting.route,modelName:waiting.modelName,queued:waiting});
      }
    }
    async function ask(m,revision=null){
      const chat=chats.get(m.chatId);if(!chat)return;
      if(chat.appTask&&(m.regenerate||m.resume||m.approved||m.recapFor!==undefined||revision))return;
      const continuation=!revision&&unfinishedReading(chat,m);
      const recapFor=m.recapFor??continuation?.recapFor;
      if(recapFor!==undefined){
        const turn=chat.messages.at(-1);
        if(typeof recapFor!=='string'||!/^[a-f0-9-]{36}$/.test(recapFor)||!canRecap(turn?.failed)||turn.requestId!==recapFor||
          chat.changing||chat.pending||chat.nextSettings||chat.approval||m.resume||m.regenerate||m.queued||revision)return;
      }
      const matchTaskModel=inheritsModel(chat,m.route);
      // Quotes stand among the words of the box; a question asked from elsewhere takes them ahead of its own.
      const placed=!m.queued&&!revision&&Array.isArray(m.quoteAt);
      if(placed)placeQuotes(chat,m.quoteAt);
      const boxAt=text=>placed?quoteSpots(boxItems(chat).map(q=>q.at),boxQuotes(chat),text):undefined;
      if(chat.changing){
        if(m.question&&!m.keepDraft){chat.draft=m.question;chat.restore=uuid();}
        publish(chat);save();return;
      }
      // Asking something else sets aside a step that was waiting for the user's OK.
      if(chat.approval&&m.approved!==true)chat.approval=null;
      // A screenshot still being taken goes with this question, not the next one.
      if(!recapFor&&!revision&&chat.capturing)await chat.capturing;
      // Sent while an answer is being written: it waits its turn, like the app's queue.
      if(chat.pending){
        const question=str(m.question,QUESTION_MAX).trim();
        if(!question||m.regenerate===true||m.resume===true||chat.queue.length>=MAX_QUEUE)return;
        // It is about the page the user is looking at now; if the tab moves on before its turn, it waits.
        // A queue that had emptied starts afresh, not paused.
        if(!chat.queue.length)chat.queuePaused=null;
        const waitingAt=boxAt(question),waiting={id:uuid(),question,quotes:boxQuotes(chat),...(waitingAt?{quoteAt:waitingAt}:{}),tabs:chat.tabs,shots:chat.shots,route:m.route,modelName:m.modelName,...(chat.url?{page:pageInfo(chat)}:{})};
        const asked=chat.messages.findLast(x=>x.role==='user'),running=chat.pending;
        // Only words and quotes can join the running turn, on the same page, and ahead of nothing in line.
        const join=running.sent&&!running.stopping&&!chat.appTask&&chat.inCindy!==false&&asked&&!chat.queue.length&&!chat.steering&&
          !waiting.tabs.length&&!waiting.shots.length&&(!asked.page?.url||!chat.url||samePage(asked.page.url,chat.url));
        chat.quotes=[];chat.live=null;chat.tabs=[];chat.shots=[];chat.brief=false;
        if(!m.keepDraft){chat.draft='';chat.draftClearedAt=now();}
        if(!join){chat.queue.push(waiting);publish(chat);save();return;}
        await steer(chat,running,asked,waiting,m.alternateDelivery===true);
        return;
      }
      const last=chat.messages.at(-1),regenerate=m.regenerate===true&&last?.role==='assistant'&&chat.messages.at(-2)?.role==='user';
      // An answer is regenerated only on the page its question was asked on.
      if(regenerate&&chat.messages.at(-2).page?.url&&!samePage(chat.messages.at(-2).page.url,chat.url))return;
      let question=str(m.question,QUESTION_MAX).trim(),quotes=m.queued?m.queued.quotes||[]:boxQuotes(chat),extra=(m.queued?m.queued.tabs:chat.tabs)||[],shots=(m.queued?m.queued.shots:chat.shots)||[],replaced=null;
      let spots=m.queued?m.queued.quoteAt:boxAt(question);
      const previousGoal=chat.goal,previousAsks=chat.asks,previousTitle=chat.title;
      const resumed=m.resume===true?chat.messages.findLast(x=>x.role==='user'&&!x.resume):null;
      const original=regenerate?chat.messages.at(-2):revision?.original||m.queued||resumed;
      const quoteOnly=!!recapFor||original?.quoteOnly===true;
      const brief=!quoteOnly&&(original?original.page?.brief===true&&samePage(original.page.url,chat.url):chat.brief===true);
      const sourcePage=chat.url&&!quoteOnly?pageInfo(chat,brief):null;
      if(recapFor){quotes=[];extra=[];shots=[];}
      if(resumed?.quoteOnly){quotes=resumed.quotes||[];spots=undefined;extra=[];shots=[];}
      if(revision)({quotes,quoteAt:spots,tabs:extra,shots}=revision);
      if(regenerate){replaced=chat.messages.pop();const asked=chat.messages.at(-1);question=asked.text;quotes=asked.quotes||[];spots=asked.quoteAt;extra=[];shots=sameShots(asked.shots,chat.lastShots)?chat.lastShots:[];}
      else{if(!question)return;noteAsk(chat,question);chat.messages.push({role:'user',text:question,...(sourcePage?{page:sourcePage}:{}),...(quoteOnly?{quoteOnly:true}:{}),...(quotes.length?{quotes,...withSpots(spots,quotes,question)}:{}),...(extra.length?{tabs:extra.map(t=>({title:t.title,url:t.url}))}:{}),...(shots.length?{shots:shots.map(shotView)}:{}),at:now()});if(chat.messages.length===1&&!chat.title)chat.title=question.slice(0,80);}
      if(!regenerate&&extra.length)sentTabs.set(chat.messages.at(-1),extra);
      const id=uuid(),modelName=str(m.modelName,200),revised=!!revision||chat.revised===true;
      // Continuing a request that failed partway: the agent is told what it was, to finish only what is missing.
      const resumeOf=str(resumed?.text,1500);
      if(m.resume===true&&!regenerate){const asked=chat.messages.at(-1);if(asked?.role==='user')asked.resume=true;}
      chat.pending={id,text:'',stage:'',model:modelName,question,regenerate,started:now(),steps:[],timeline:[],waiting:false};chat.notice=null;chat.updated=now();chat.revised=false;
      if(revision)chat.pending.beforeRevision=revision.previous;
      if((!recapFor||continuation)&&!m.queued&&!regenerate&&!m.resume&&!m.approved&&!m.keepDraft){chat.draft='';chat.draftClearedAt=now();}
      if(!quoteOnly&&!revision&&!m.queued&&!regenerate){chat.quotes=[];chat.live=null;chat.tabs=[];chat.shots=[];chat.brief=false;}
      if(shots.length)chat.lastShots=shots;
      const restoreUnsent=()=>{
        if(regenerate){if(replaced)chat.messages.push(replaced);return;}
        if(chat.messages.at(-1)?.role!=='user')return;
        chat.messages.pop();chat.goal=previousGoal;chat.asks=previousAsks;
        if(!previousTitle&&chat.title===question.slice(0,80))chat.title=previousTitle;
        if(recapFor&&!continuation||resumed?.quoteOnly)return;
        if(brief&&samePage(sourcePage?.url,chat.url))chat.brief=true;
        shiftQuotes(chat,chat.draft?question.length+1:0);
        if(quotes.length&&!chat.quotes.length)chat.quotes=quoteItems(quotes,spots);
        if(extra.length&&!chat.tabs.length)chat.tabs=extra;
        if(shots.length&&!chat.shots.length)chat.shots=shots;
        chat.draft=[question,chat.draft].filter(Boolean).join('\n').slice(0,QUESTION_MAX);chat.restore=uuid();
      };
      preparing.set(chat.pending,restoreUnsent);
      publish(chat);save();
      const live=()=>chat.pending?.id===id;
      try{
        const cfg=await config();
        if(!live())return;
        if(!cfg?.features?.includes('webpage-chat-v1'))throw Error('UPDATE_CINDY_CHROME');
        if(recapFor&&!cfg.features.includes('webpage-chat-recap-v1'))throw Error('UPDATE_CINDY_CHROME');
        const tab=!recapFor&&chat.tabId!=null?await chrome.tabs.get(chat.tabId).catch(()=>null):null;
        if(!live())return;
        const prepared=await preparePages(chat,{tab,sourcePage,quoteOnly,extra,brief,quotes,cfg,live});
        if(!live()||!prepared)return;
        const {primary,others,mark,head,quoted}=prepared;
        if(quoted.quotes&&quoteSpots(spots,quotes,question))quoted.quotes.at=spots;
        let {page,notice}=prepared;
        // The question keeps the title its page really had; a single-page site may not have updated the
        // tab's title when the chat moved.
        if(page?.source?.title&&samePage(page.source.url,chat.url)){const title=str(page.source.title,500),asked=chat.messages.findLast(x=>x.role==='user');if(asked?.page&&samePage(asked.page.url,page.source.url))asked.page.title=title;chat.title=title;}
        const route=m.route&&typeof m.route==='object'?m.route:undefined;
        const {full,project:chosen}=chat.settings;
        const project=chat.appTask?'':chosen?.id||'';
        if(chat.appTask&&!cfg.features.includes('app-tasks-v1'))throw Error('UPDATE_CINDY');
        if(project&&!cfg.features.includes('webpage-chat-projects-v1'))throw Error('UPDATE_CINDY');
        if(!live())return;
        chat.pending.full=full;
        // A screenshot goes only with a question about the page it shows; a picture the user added goes
        // with any question. Both need a Cindy that carries pictures, and several need a newer one.
        let pictures=shots.filter(s=>uploaded(s)||(pageable(chat.url)&&samePage(s.url,chat.url)));
        if(pictures.length<shots.length)notice=notice||{key:'shotDropped'};
        if(pictures.length&&!cfg.features.includes('learning-image-v1')){notice=notice||{key:pictures.some(uploaded)?'imageDropped':'shotDropped'};pictures=[];}
        if(pictures.some(uploaded)&&!cfg.features.includes('webpage-chat-upload-v1')){pictures=pictures.filter(s=>!uploaded(s));notice=notice||{key:'imageDropped'};}
        if(pictures.length>1&&!(cfg.features.includes('webpage-chat-images-v1')&&cfg.features.includes('learning-images-v1'))){pictures=pictures.slice(0,1);notice=notice||{key:'imagesOne'};}
        // The question shows only the pictures that really went with it.
        if(pictures.length<shots.length){const asked=chat.messages.findLast(x=>x.role==='user');if(asked){if(pictures.length)asked.shots=pictures.map(shotView);else delete asked.shots;}chat.lastShots=pictures;}
        const images=pictures.map(s=>s.base64);
        // Cindy takes no empty text: a page with none goes as "-", which the plugin reads as no text.
        const payload=()=>({op:'conversation',scenario:'webpage-chat',instruction:question,text:head+(page?.text.trim()?page.text:'-'),
          context:contextFor(chat,quoted,{page:!!page,regenerate,revised,tabs:others.length,mark,matchTaskModel,pictures,tabId:page?.documentId?tab?.id:undefined,full,project,cut:!!page?.truncated,unseen:page?.unseen||0,resumeOf,recapFor,continueReading:continuation?.continueReading,sites:recapFor?[]:chat.sites||[],alternateDelivery:m.alternateDelivery===true}),source:page?page.source:{url:'',title:''},...(route&&!chat.appTask?{route}:{}),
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
          if(others.length){
            const current=await Promise.all(others.map(item=>chrome.tabs.get(item.id).catch(()=>null)));
            if(!live())return;
            if(current.some((t,i)=>!t||!samePage(t.url,others[i].url)))throw Error('PAGE_CHANGED');
          }
          over=size()-REQUEST_MAX;
        }
        if(over>0&&page){page=fitPages(primary,others,mark,page.text.length-over-200);over=size()-REQUEST_MAX;}
        if(over>0)throw Error('REQUEST_TOO_LARGE');
        // From here the run may act on the page: what it did is kept, whatever happens next, and a restart
        // of this worker reads the same run on rather than asking again.
        if(brief&&primary&&chat.messages.at(-1)?.page){
          chat.messages.at(-1).page.kind=page?.kind||'plain';
        }
        if(extra.length){
          const asked=chat.messages.at(-1);
          const included=extra.filter(item=>others.some(tab=>tab.id===item.id));
          if(included.length)asked.tabs=others.map(item=>({title:item.title,url:item.url,...(brief?{kind:item.kind||'plain'}:{})}));
          else delete asked.tabs;
          sentTabs.set(asked,included);
        }
        preparing.delete(chat.pending);
        delete chat.pending.beforeRevision;
        chat.pending.sent=true;chat.pending.stage='opening-task';persist();stream(chat);
        if(chat.appTask){
          chat.notice=page?.truncated?{key:'partial'}:notice;
          await sendToApp(chat,id,{request:payload(),tabId:tab?.id,documentId:page?.documentId,chatId:chat.id,pageless:!page?.documentId});
          return;
        }
        const reading=progressReader(chat,id);
        const result=await readOn(chat,id,await request({request:payload(),tabId:tab?.id,documentId:page?.documentId,chatId:chat.id,pageless:!page?.documentId,...reading},id),{tabId:tab?.id,...reading});
        if(!live())return;
        if(!result?.ok&&(result?.error==='TASK_MODEL_CHANGED'||recapFor&&['RUN_NOT_RECOVERED','STALE_REVISION','TASK_NOT_FOUND','TASK_BUSY'].includes(result?.error))){
          chat.pending.sent=false;
          if(recapFor&&result?.error==='RUN_NOT_RECOVERED')throw Error('CHAT_RECAP_STALE');
        }
        if(!result?.ok)throw Object.assign(Error(result?.error||'MODEL_UNAVAILABLE'),{detail:typeof result?.detail==='string'?result.detail.slice(0,300):undefined});
        // The answer arrived before the stop took effect: it is shown, and the queue stays where it is.
        if(chat.pending.stopping){chat.pending.stopping=false;if(chat.queue.length)chat.queuePaused='stopped';}
        const steps=stepsOf(result.steps).length?stepsOf(result.steps):chat.pending.steps;
        // What the agent said last is the answer itself; a live timeline may still hold it as narration.
        const sofar=chat.pending.timeline.slice();while(sofar.at(-1)?.type==='text')sofar.pop();
        const timeline=settled(timelineOf(result.timeline).length?timelineOf(result.timeline):sofar);
        const limited=limitedOf(full,result.permission),unasked=unaskedOf(limited,result.unasked);
        const worked=workedFor(result,chat.pending);
        chat.messages.push({role:'assistant',...answerOf(result.text),model:modelName||str(result.model,200),...(limited?{limited}:{}),...(unasked?{unasked}:{}),...(page?.source.url?{source:{url:page.source.url,title:page.source.title}}:{}),...(page?.transcript?{transcript:true}:{}),...(steps.length||timeline.length?{worked}:{}),...(steps.length?{steps}:{}),...(timeline.length?{timeline}:{}),...withFiles(result.files),at:now()});
        chat.notice=page?.truncated?{key:'partial'}:limited?{key:limitedNotice(limited,unasked)}:notice;
        adoptCindy(chat,result);
        if(chat.syncTask)acceptedModel(chat,m.route);
      }catch(error){
        if(!live())return;
        const p=chat.pending;
        // Stopping: the stop itself settles this turn once Cindy confirms it (see stop).
        if(p.stopping)return;
        chat.notice={error:error?.message||'MODEL_UNAVAILABLE',...(error?.detail?{detail:error.detail}:{})};
        if(revision&&!p.sent){
          Object.assign(chat,revision.previous);
          if(chat.queue.length)chat.queuePaused='failed';
          revision.failed=true;
        }
        else if(regenerate){if(replaced)chat.messages.push(replaced);}
        // The run had started: what it said and did stays in the chat, with the reason it ended, and the
        // user can continue from there instead of asking the same thing again.
        else if(p.sent){chat.messages.push(endedTurn(p,{failed:error?.message||'MODEL_UNAVAILABLE'}));if(chat.queue.length)chat.queuePaused='failed';}
        // Nothing reached Cindy: the question goes back to the box as it was, and the queue waits.
        else{restoreUnsent();if(chat.queue.length)chat.queuePaused='failed';}
      }finally{
        if(live()&&!chat.pending.stopping){
          await finishTurn(chat);
          if(['TASK_PERMISSION_EXCEEDED','STALE_REVISION','TASK_MODEL_CHANGED'].includes(chat.notice?.error))refreshSettings(chat);
          if(revision?.failed)revision.retry();
          if(chat.appTask&&chat.messages.at(-1)?.appSent)void syncFromCindy(chat);
        }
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
      chat.usageAt=null;
      chat.quotaRetries=null;
      if(result?.inCindy!==true||typeof result.task!=='string'||result.task.length>100)return;
      if(chat.inCindy&&chat.syncTask===result.task)return;
      chat.usage=null;chat.quota=null;chat.chatTitle='';
      chat.taskModel=null;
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
        const reading=progressReader(chat,id);
        const result=await readOn(chat,id,await request({attach:true,request:{op:'conversation',scenario:'webpage-chat',instruction:p.question.slice(0,QUESTION_MAX)||'-',text:'-',source:{url:'',title:''}},chatId:chat.id,pageless:true,...reading},id),{tabId:chat.tabId,...reading});
        if(!live()||p.stopping)return;
        if(!result?.ok)throw Error(result?.error||'MODEL_UNAVAILABLE');
        const steps=stepsOf(result.steps),timeline=settled(timelineOf(result.timeline).length?timelineOf(result.timeline):p.timeline),limited=limitedOf(p.full,result.permission),unasked=unaskedOf(limited,result.unasked);
        chat.messages.push({role:'assistant',...answerOf(result.text),model:p.model||str(result.model,200),...(limited?{limited}:{}),...(unasked?{unasked}:{}),...(steps.length||timeline.length?{worked:workedFor(result,p)}:{}),...(steps.length?{steps}:{}),...(timeline.length?{timeline}:{}),...withFiles(result.files),at:now()});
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
      if(following()&&result?.ok===false&&(canRecap(result.error)||result.error==='CHAT_NO_REPLY')){
        const timeline=timelineOf(result.timeline);
        if(timeline.length)chat.pending.timeline=timeline;
        if(!['CHAT_READ_FAILED','CHAT_READ_INVALID_ARGUMENT'].includes(result.error))chat.pending.text='';
      }
      return result;
    }
    // What a turn did, kept as an answer when it ended without one: its words so far and each step, a step
    // whose result never came back is not called done.
    function endedTurn(p,mark){
      const timeline=settled(p.timeline||[]);if(p.text.trim())while(timeline.at(-1)?.type==='text')timeline.pop();
      if(canRecap(mark.failed))mark.requestId=p.id;
      return {role:'assistant',text:p.text,model:p.model,...mark,...(p.steps?.length||timeline.length?{worked:now()-p.started}:{}),...(p.steps?.length?{steps:p.steps}:{}),...(timeline.length?{timeline}:{}),at:now()};
    }
    // The turn is over: the next thing waiting goes, unless the queue is paused or its page has gone.
    async function finishTurn(chat){
      chat.pending=null;chat.updated=now();
      if(chat.nextSettings&&!chat.approval?.allowed){
        const change=chat.nextSettings;
        chat.nextSettings=null;
        if(!await applySettings(chat,change))return;
      }
      // A step the user allowed while the answer ran goes first, before any question waiting in line.
      const allowed=chat.approval?.allowed?chat.approval:null;
      let next=allowed||chat.queuePaused||chat.notice?.error?null:chat.queue[0]||null;
      if(next&&next.page?.url&&chat.url&&!samePage(next.page.url,chat.url)){chat.queuePaused='pageChanged';next=null;}
      // One still being offered to the finished turn is sent by steer() once that settles.
      if(next?.steering)next=null;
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
        if(p.beforeRevision)Object.assign(chat,p.beforeRevision);
        else if(p.text.trim()||p.steps?.length||p.timeline?.length)chat.messages.push(endedTurn(p,{stopped:true}));
        if(notice)chat.notice={key:confirmed?why||'stopped':'stopUnconfirmed'};
        finishTurn(chat);
      };
      if(!p.sent&&preparing.has(p)){
        if(!p.beforeRevision)preparing.get(p)();
        preparing.delete(p);settle(true);return;
      }
      // A chat that is going away (deleted, its tab closed) does not wait for the answer.
      if(!notice){Promise.resolve(cancel(p.id)).catch(()=>{});settle(true);return;}
      if(p.stopping||chat.appTask)return;
      p.stopping=true;publish(chat);stream(chat);
      // Cindy taking the cancel is not yet a stopped run: Cindy is asked until the run has really ended.
      // The whole stop has one deadline, kept by its own timer; each wait uses only what is left of it.
      // A stop Cindy cannot confirm in time, or cannot be asked about, says so; it ends once, so a late
      // reply changes nothing.
      const deadline=now()+STOP_WAIT_MS,pause=ms=>new Promise(r=>setTimeout(r,ms));
      let over=false;
      const end=confirmed=>{if(over)return;over=true;clearTimeout(watchdog);settle(confirmed);};
      const watchdog=setTimeout(()=>end(false),STOP_WAIT_MS);
      const within=async work=>{
        let timer;
        const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(null),Math.max(0,deadline-now()));});
        try{return await Promise.race([Promise.resolve().then(work),timeout]);}
        catch{return null;}
        finally{clearTimeout(timer);}
      };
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
      if(!chat||chat.pending||chat.appTask)return;
      const pick=selectedModel(chat),task=chat.syncTask;
      const cfg=await config().catch(()=>null);
      if(task!==chat.syncTask||pick!==selectedModel(chat)||chats.get(chat.id)!==chat)return;
      if(!cfg?.features?.includes('webpage-chat-warm-v1')||chat.pending||chat.changing||chat.nextSettings)return;
      const {full,project}=chat.settings;
      const context=JSON.stringify({boundTask:chat.syncTask,...(inheritsModel(chat,route)?{matchTaskModel:true}:{}),...(route&&typeof route==='object'?{route}:{}),...(full?{full:true}:{}),...(project?{project:project.id}:{})});
      const last=warmed.get(chat.id);
      if(last&&last.context===context&&now()-last.at<WARM_EVERY_MS)return;
      const requestState={context,at:now()};
      warmed.set(chat.id,requestState);
      const r=await request({request:{op:'task',id:uuid(),text:'warm',context,source:{url:'',title:''}},chatId:chat.id,warm:true},uuid()).catch(()=>null);
      if(warmed.get(chat.id)===requestState&&(r?.ok!==true||r.warmed!==true))warmed.delete(chat.id);
    }
    async function continueInCindy(chat){
      if(chat?.appTask){await openTask(chat.appTask,chat.tabId);return;}
      if(!chat?.messages.some(m=>m.role==='assistant')&&!chat?.pending)throw Error('NO_TASK');
      const r=await request({request:{op:'task',id:uuid(),text:'continue',source:{url:'',title:''}},chatId:chat.id,reveal:true},uuid());
      if(!r?.ok||typeof r.taskId!=='string')throw Error(r?.error||'OPEN_TASK_FAILED');
      // From now on the chat may go on in Cindy too; what is asked there is read back into this chat.
      if(!chat.inCindy||chat.syncTask!==r.taskId){chat.inCindy=true;chat.syncTask=r.taskId;chat.syncCursor=typeof r.cursor==='string'&&r.cursor.length<=200?r.cursor:null;save();}
      await openTask(r.taskId,chat.tabId);
    }
    // What was asked in Cindy on this chat's task, and the agent's last words on it, join the chat in
    // time order, marked as said in Cindy. A turn read again updates its answer in place.
    function settleAppRead(chat,r,revision){
      const failed=!r?.ok||!Array.isArray(r.turns)?r?.error||'APP_HISTORY_UNAVAILABLE':null,before=JSON.stringify([chat.appLoading,chat.notice]);
      const changed=!failed&&!chat.changing&&revision===chat.appRevision&&applyAppRuntime(chat,r);
      chat.appLoading=false;
      const transient=failed&&chat.messages.length>0&&/^(CINDY_DISCONNECTED|NATIVE_HOST_UNAVAILABLE|TIMEOUT)$/.test(failed);
      if(failed&&!transient)chat.notice={error:failed,appRead:true};
      else if(chat.notice?.appRead)chat.notice=null;
      if(changed||JSON.stringify([chat.appLoading,chat.notice])!==before)publish(chat);
    }
    async function syncFromCindy(chat,refreshUsage=false){
      if(!chat?.inCindy||chat.pending)return;
      // A read that got no answer (the browser had paused this worker, say) does not hold up the next one.
      if(chat.syncing&&now()-chat.syncing.at<(chat.appLoading?6000:20000)){
        if(refreshUsage&&!chat.readingUsage)chat.refreshQueued=true;
        return;
      }
      const status=refreshUsage||chat.usageAt==null||now()-chat.usageAt>=120000;
      const retry=!status&&chat.quotaRetries?.length>0&&now()>=chat.quotaRetries[0];
      const reading=chat.syncing={at:now(),n:chat.reads=(chat.reads||0)+1};
      chat.readingUsage=status;
      try{
        const owner=chat.syncTask,turn=chat.messages.at(-1);
        const canCheck=!chat.appTask&&status&&owner&&turn?.role==='assistant'&&!turn.inCindy&&!turn.stopped&&!turn.failed&&turn!==chat.checkedTiming;
        const times=canCheck&&turn.worked>0&&turn.timeline?.some(i=>i.type==='text')&&!turn.timeline.some(i=>i.phaseMs||i.beforeMs||i.type==='more');
        const plain=canCheck&&!turn.worked&&!turn.steps?.length&&!turn.timeline?.length&&!turn.truncated&&turn.text&&turn.at>0;
        const context=JSON.stringify({cursor:chat.syncCursor||null,...(owner?{modelTask:owner}:{}),...(status?{status:true}:retry?{quota:true}:{}),
          ...(times?{timing:{task:owner,worked:turn.worked}}:plain?{timing:{task:owner,at:turn.at,length:turn.text.trim().length}}:{})});
        const revision=chat.appRevision;
        const r=chat.appTask?await appRequest('app-sync',{task:chat.appTask,cursor:chat.syncCursor||null,...(status?{status:true}:retry?{quota:true}:{})},chat.id).catch(error=>({ok:false,error:error?.message})):
          await request({request:{op:'task',id:uuid(),text:'sync',context,source:{url:'',title:''}},chatId:chat.id,sync:true},uuid());
        if(chat.readDone>reading.n)return;
        if(r?.ok)chat.readDone=reading.n;
        if(chat.appTask&&chats.get(chat.id)===chat&&!chat.pending&&(r?.ok||chat.syncing===reading))settleAppRead(chat,r,revision);
        const marker=plain&&r?.ok&&r.busy===false&&typeof r.timedMarker==='string'&&r.timedMarker.length===64
          ?await globalThis.CindyLearning.answerMarker(turn.text).catch(()=>null):null;
        if(!r?.ok||!Array.isArray(r.turns)||chat.pending||chat.syncTask!==owner||chat.messages.at(-1)!==turn||chats.get(chat.id)!==chat)return;
        const title=str(r.chatTitle,200).replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/g,' ').trim();
        const usage=globalThis.CindyLearning.chatUsage(r.usage);
        let details=false;
        if(owner&&r.modelTask===owner&&r.busy===false&&!chat.changing){
          const current=modelRoute(r.taskModel);
          if(current&&JSON.stringify(current)!==JSON.stringify(chat.taskModel)){
            chat.taskModel=current;details=true;
          }
        }
        if(title&&title!=='New Maker'&&chat.chatTitle!==title){chat.chatTitle=title;details=true;historyChanged();}
        if(chat.appTask&&usage&&JSON.stringify(chat.usage||null)!==JSON.stringify(usage)){
          chat.usage=usage;details=true;
        }
        if((status||retry)&&(chat.appTask||r.busy!==true)){
          const quota=globalThis.CindyLearning.chatQuota(r.quota);
          if(status){
            if(r.busy!==true)chat.usageAt=now();
            if((!chat.appTask||usage)&&JSON.stringify(chat.usage||null)!==JSON.stringify(usage)){chat.usage=usage;details=true;}
          }
          if(quota)chat.quotaRetries=null;
          else if(status&&r.busy!==true){
            const delays=chat.quota?[5000,15000,30000,45000]:[15000,45000];
            chat.quotaRetries=delays.map(delay=>chat.usageAt+delay);
          }else if(chat.quotaRetries?.length){
            const at=now();
            chat.quotaRetries=chat.quotaRetries.filter(due=>due>at);
          }
          if((!chat.appTask||quota||r.busy!==true)&&JSON.stringify(chat.quota||null)!==JSON.stringify(quota)){chat.quota=quota;details=true;}
        }
        let changed=false,retimed=false;
        if((times||plain)&&r.busy===false){
          chat.checkedTiming=turn;
          const timed=timelineOf(r.timed);
          if(marker&&marker===r.timedMarker&&timed[0]?.type==='elapsed'){
            turn.timeline=timed;turn.worked=timed[0].ms;retimed=true;
          }else if(times&&timed.some(i=>i.phaseMs||i.beforeMs)&&JSON.stringify(timed.map(({phaseMs,beforeMs,...rest})=>rest))===JSON.stringify(turn.timeline)){
            turn.timeline=timed;retimed=true;
          }
        }
        for(const t of r.turns.slice(0,20)){
          if(typeof t?.id!=='string'||t.id.length>100||typeof t.question!=='string')continue;
          const pictures=picturesOf(t.pictures);if(!t.question.trim()&&!pictures.length)continue;
          const at=num(t.at)||now(),{text:answer,truncated=false}=answerOf(t.answer),running=t.running===true,waiting=running&&t.waiting===true,timeline=timelineOf(t.timeline),files=filesOf(t.files),worked=!running&&timeline.length&&Number.isFinite(t.worked)&&t.worked>=0?Math.round(Math.min(t.worked,864e5)):null;
          let asked=chat.messages.find(m=>m.role==='user'&&m.cindyId===t.id);
          const typed=asked?null:splitQuotes(str(t.question,QUESTION_MAX+QUOTE_MAX*MAX_QUOTES));
          if(!asked&&chat.appTask){
            asked=chat.messages.find(m=>m.appSent&&m.text===str(typed.text,QUESTION_MAX).trim()&&at>=m.at-SENT_CLOCK_SLACK_MS);
            if(asked){asked.cindyId=t.id;asked.at=at;delete asked.appSent;delete asked.appDirect;delete asked.appDelivery;delete asked.appQueued;delete asked.appQueuePos;delete asked.appQueueConsuming;delete asked.appSteerFallback;changed=true;}
          }
          if(!asked){
            asked={role:'user',text:str(typed.text,QUESTION_MAX),...(typed.quotes.length?{quotes:typed.quotes,...(typed.quoteAt?{quoteAt:typed.quoteAt}:{})}:{}),...(pictures.length?{pictures}:{}),cindyId:t.id,inCindy:true,at};
            if(asked.text)noteAsk(chat,asked.text);
            const place=chat.messages.findIndex(m=>(m.at||0)>at);
            chat.messages.splice(place<0?chat.messages.length:place,0,asked);changed=true;
          }
          const said=chat.messages.find(m=>m.role==='assistant'&&m.cindyId===t.id);
          const work=m=>{if(truncated)m.truncated=true;else delete m.truncated;if(waiting)m.waiting=true;else delete m.waiting;if(timeline.length)m.timeline=timeline;else delete m.timeline;if(worked!==null)m.worked=worked;else delete m.worked;if(files.length)m.files=files;else delete m.files;if(running)m.started=at;else delete m.started;return m;};
          if(said){if(said.text!==answer||!!said.running!==running||!!said.waiting!==waiting||JSON.stringify(said.timeline||[])!==JSON.stringify(timeline)||(said.worked??null)!==worked||JSON.stringify(said.files||[])!==JSON.stringify(files)){said.text=answer;if(running)said.running=true;else delete said.running;work(said);changed=true;}}
          else if(answer||running||timeline.length||files.length){chat.messages.splice(chat.messages.indexOf(asked)+1,0,work({role:'assistant',text:answer,cindyId:t.id,inCindy:true,...(running?{running:true}:{}),at:num(t.answeredAt)||at}));changed=true;}
        }
        if(chat.appTask){
          const norm=s=>String(s||'').replace(/\s+/gu,' ').trim();
          const rawQueue=Array.isArray(r.queued)?r.queued.filter(q=>q&&typeof q.text==='string'&&q.text.trim()).slice(0,20).map((q,i)=>({
            id:str(q.id,100)||String(i),
            position:Number.isSafeInteger(q.position)&&q.position>0?q.position:i+1,
            text:str(q.text,400),
            consuming:q.consuming===true,
          })):[];
          const matchedIds=new Set();
          for(const m of chat.messages){
            if(!m.appSent||m.role!=='user')continue;
            const mt=norm(m.text);
            const hit=rawQueue.find(q=>m.appQueueId&&q.id===m.appQueueId)||rawQueue.find(q=>!matchedIds.has(q.id)&&(q.text===mt||mt.startsWith(q.text.replace(/…$/,''))));
            if(hit){
              matchedIds.add(hit.id);
              // Sent while the task was idle, it only passes through the queue: that is not waiting in line.
              if(m.appDirect&&(hit.consuming||now()-m.appDirect<DIRECT_GRACE_MS))continue;
              const nextQueued=!hit.consuming,nextPos=hit.position,nextConsuming=hit.consuming;
              if(!!m.appQueued!==nextQueued||m.appQueuePos!==nextPos||!!m.appQueueConsuming!==nextConsuming){
                m.appQueued=nextQueued;m.appQueuePos=nextPos;m.appQueueConsuming=nextConsuming;changed=true;
              }
            }else if(m.appQueued||m.appQueuePos!=null||m.appQueueConsuming){
              delete m.appQueued;delete m.appQueuePos;delete m.appQueueConsuming;changed=true;
            }
          }
          // One already shown as a question may still be on its way to the agent.
          const latest=chat.messages.findLast(m=>m.role==='user'),shownIds=new Set(chat.messages.filter(m=>m.cindyId&&m.appQueueId).map(m=>m.appQueueId));
          const extraQueue=rawQueue.filter(q=>!matchedIds.has(q.id)&&!shownIds.has(q.id)&&!(q.consuming&&latest?.cindyId&&q.text===norm(latest.text).slice(0,400)));
          if(JSON.stringify(chat.appQueue||[])!==JSON.stringify(extraQueue)){chat.appQueue=extraQueue;changed=true;}
        }
        if(typeof r.cursor==='string'&&r.cursor.length<=200&&r.cursor!==chat.syncCursor){chat.syncCursor=r.cursor;changed=true;}
        if(changed||retimed){
          if(!status||r.busy===true)chat.usageAt=null;
          if(changed)chat.updated=now();
          publish(chat);save();
        }else if(details){
          for(const c of clients)if(c.chatId===chat.id)post(c,{type:'chatStatus',chatId:chat.id,chatTitle:chat.chatTitle,usage:chat.usage,quota:chat.quota,taskModel:selectedModel(chat)});
        }
        if(r.settingsChanged===true&&!chat.nextSettings)refreshSettings(chat);
      }catch{}
      finally{
        if(chat.syncing===reading){chat.syncing=null;chat.readingUsage=false;}
        if(!chat.syncing&&chat.refreshQueued){
          chat.refreshQueued=false;
          if(chats.get(chat.id)===chat&&[...clients].some(c=>c.chatId===chat.id))void syncFromCindy(chat,true);
        }
      }
    }

    function addShot(chat,m,image){
      const id=typeof m.uploadId==='string'&&/^[a-f0-9-]{36}$/.test(m.uploadId)?m.uploadId:uuid();
      if(chat.shots.length>=MAX_IMAGES||chat.shots.some(s=>s.id===id))return false;
      const after=Array.isArray(m.after)?m.after.slice(0,MAX_IMAGES):null;
      const index=after?chat.shots.findIndex(s=>!after.includes(s.id)):-1;
      chat.shots=chat.shots.slice();
      chat.shots.splice(index<0?chat.shots.length:index,0,{id,...image});
      return true;
    }
    function imageResult(client,m,ok){
      if(typeof m.uploadId==='string'&&/^[a-f0-9-]{36}$/.test(m.uploadId))
        post(client,{type:'imageResult',chatId:m.chatId,uploadId:m.uploadId,ok});
    }
    async function archiveInApp(task){
      const cfg=await config().catch(()=>null);
      if(cfg?.features?.includes('app-tasks-v1'))await appRequest('app-archive',{task}).catch(()=>{});
    }
    async function handle(client,m){
      await load();
      const chat=typeof m?.chatId==='string'?chats.get(m.chatId):null;
      switch(m?.type){
        case 'watch':{
          client.compactCheck=m.compactCheck===true;
          if(!m.tab||!Number.isInteger(m.tab.id)){client.chatId=null;post(client,{type:'chat',chat:null});return;}
          const c=chatFor(m.tab);client.chatId=c.id;
          if(!refreshSettings(c))post(client,{type:'chat',chat:view(c)});
          if(c.inCindy)syncFromCindy(c);
          return;
        }
        case 'config':{
          try{const r=await config();post(client,{type:'config',ok:true,locale:r?.locale||'en',features:r?.features||[],...(typeof r?.userBubble==='string'?{userBubble:r.userBubble.slice(0,16)}:{}),...(r?.followUp==='steer'?{followUp:'steer'}:{})});}
          catch(error){post(client,{type:'config',ok:false,error:error?.message||'CINDY_DISCONNECTED'});}
          return;
        }
        case 'useAutoForRetry':{
          if(!chat||chat.id!==client.chatId||chat.changing||chat.pending||chat.nextSettings||!chat.settings.full||
             chat.messages.at(-1)?.failed!=='TASK_PERMISSION_EXCEEDED')return;
          await applySettings(chat,{full:false},false);
          return;
        }
        case 'pickModel':{
          if(!chat||chat.id!==client.chatId||(!chat.messages.length&&!chat.syncTask))return;
          const route=modelRoute(m.route);
          if(chat.appTask){if(route&&chat.taskModel)await configureApp(chat,{route});return;}
          if(!route||JSON.stringify(route)===JSON.stringify(chat.pickedRoute))return;
          chat.pickedRoute=route;
          warmed.delete(chat.id);save();
          for(const c of clients)if(c.chatId===chat.id)post(c,{type:'taskModel',chatId:chat.id,taskModel:route});
          return;
        }
        case 'changeSettings':{
          if(!chat||chat.id!==client.chatId||chat.changing)return;
          const change=changeOf(m.change);
          if(chat.appTask){if(change&&'full' in change&&chat.appPermission)await configureApp(chat,change);return;}
          if(m.cancel){chat.nextSettings=null;publish(chat);save();return;}
          if(!change)return;
          if('full' in change&&chat.settings.full===change.full&&!chat.nextSettings){
            await rememberChoice(change,chat.settings);return;
          }
          if(chat.pending){chat.nextSettings=change;publish(chat);persist();return;}
          await applySettings(chat,change);return;
        }
        case 'revise':return revise(client,chat,m);
        case 'previewPages':return previewPages(client,chat,m);
        case 'cancelPreview':if(client.preview===m.id)client.preview=null;return;
        case 'brief':{
          if(!chat||chat.id!==client.chatId||chat.tabId!==m.tabId||!samePage(chat.url,m.url)||(!pageable(chat.url)&&!chat.tabs.length))return;
          chat.brief=m.enabled===true;publish(chat);save();return;
        }
        case 'ask':if(m.recapFor!==undefined&&m.chatId!==client.chatId)return;return ask(m);
        case 'stop':return stop(chat);
        case 'new':{
          if(!m.tab||!Number.isInteger(m.tab.id))return;
          const c=fresh(m.tab);bind(m.tab,c);client.chatId=c.id;post(client,{type:'chat',chat:view(c)});return;
        }
        // What is being typed is kept while an answer runs too; a draft typed before the box was last
        // emptied (a question sent or queued) does not come back.
        case 'draft':{
          if(!chat||Number(m.at)<(chat.draftClearedAt||0))return;
          const draft=str(m.draft,QUESTION_MAX),moved=placeQuotes(chat,m.quoteAt);
          if(chat.draft===draft&&!moved)return;
          chat.draft=draft;
          if(draft)chat.updated=Math.max(chat.updated,now());
          saveDraft(chat);historyChanged();return;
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
        case 'sync':if(chat&&chat.id===client.chatId)await syncFromCindy(chat,m.refreshUsage===true);return;
        case 'warm':if(chat)await warm(chat,m.route);return;
        case 'media':{
          if(!chat||typeof m.url!=='string'||!m.url||m.url.length>2048)return;
          const offset=Number.isSafeInteger(m.offset)&&m.offset>0?m.offset:0;
          const file=m.file===true,wanted={url:m.url,...(offset?{offset}:{}),...(file?{file}:{})};
          const r=await (chat.appTask?appRequest('app-media',{task:chat.appTask,...wanted},chat.id):
            request({request:{op:'task',id:uuid(),text:'media',context:JSON.stringify(wanted),source:{url:'',title:''}},chatId:chat.id,media:true},uuid())).catch(error=>({ok:false,error:error?.message}));
          const valid=r?.ok&&typeof r.data==='string'&&(file?/^[\w.+-]+\/[\w.+-]+$/:/^(image\/(png|jpeg|gif|webp)|(video|audio)\/[a-z0-9.+-]+)$/).test(r.mimeType);
          post(client,{type:'media',id:m.id,url:m.url,offset,...(valid?{data:r.data,mimeType:r.mimeType,size:num(r.size),...(Number.isSafeInteger(r.nextOffset)&&r.nextOffset>offset?{nextOffset:r.nextOffset}:{})}:{data:null,...(LINK_LOST.test(r?.error||'')?{again:true}:{})})});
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
        case 'tabs':if(chat){
          chat.tabs=tabList((Array.isArray(m.tabs)?m.tabs:[]).filter(t=>t?.id!==chat.tabId));
          if(!pageable(chat.url)&&!chat.tabs.length)chat.brief=false;
          publish(chat);save();
        }return;
        case 'selection':if(Number.isInteger(m.tabId))await selection(m.tabId,m.text);return;
        case 'capture':{
          if(!chat||!capture||chat.capturing||!pageable(chat.url)){imageResult(client,m,false);return;}
          if(chat.shots.length>=MAX_IMAGES){chat.notice={key:'imagesMax'};publish(chat);imageResult(client,m,false);return;}
          let accepted=false;
          chat.captureId=m.uploadId;
          let done;chat.capturing=new Promise(r=>{done=r;});
          try{
            if(chat.tabId==null)throw Error('SCREENSHOT_UNAVAILABLE');
            const tabId=chat.tabId,url=chat.url,shot=await capture(tabId);
            if(chat.captureId!==m.uploadId){imageResult(client,m,false);return;}
            if(chat.tabId!==tabId||!samePage(url,chat.url)||!samePage(shot.url,url))throw Error('PAGE_CHANGED');
            accepted=addShot(chat,m,{base64:shot.base64,thumb:shot.thumb,url});
            if(!accepted)throw Error('IMAGES_FULL');
            if(chat.notice?.key==='shotFailed')chat.notice=null;
          }catch(error){chat.notice={key:error?.message==='IMAGES_FULL'?'imagesMax':'shotFailed'};}
          finally{chat.capturing=null;chat.captureId=null;done();}
          publish(chat);imageResult(client,m,accepted);return;
        }
        case 'unshot':if(chat){
          if(chat.captureId&&(!m.id||m.id===chat.captureId))chat.captureId=null;
          chat.shots=typeof m.id==='string'?chat.shots.filter(s=>s.id!==m.id):[];publish(chat);
        }return;
        case 'image':{
          if(!chat){imageResult(client,m,false);return;}
          const image=uploadOf(m.image);
          const accepted=!!image&&addShot(chat,m,image);
          if(!accepted)chat.notice={key:chat.shots.length>=MAX_IMAGES?'imagesMax':'imageFailed'};
          else if(chat.notice&&!chat.notice.error)chat.notice=null;
          publish(chat);imageResult(client,m,accepted);return;
        }
        case 'approval':return decide(chat,m);
        case 'answer':{
          // The user's answer to what the run waits for. Allowing also asks in Cindy's own dialog.
          const p=chat?.pending;
          if(!p?.interaction||p.interaction.ref!==m.ref||p.answering||p.answered===m.ref)return;
          p.answering=m.ref;
          if(chat.notice?.answerRef===m.ref){chat.notice=null;publish(chat);}
          stream(chat);
          const r=await request({request:{op:'answer',ref:m.ref,answer:m.answer,source:{url:'',title:''}},chatId:chat.id},uuid()).catch(e=>({ok:false,error:e?.message}));
          if(chat.pending!==p)return;
          p.answering=null;
          if(p.interaction?.ref!==m.ref){stream(chat);return;}
          if(r?.ok&&r.answered)p.answered=m.ref;
          else if(r?.error!=='TARGET_UNAVAILABLE'){
            const notice=r?.ok?{key:'allowCancelled'}:
              r?.error==='ALLOW_IN_CINDY'||r?.error==='ANSWER_IN_CINDY'?{key:'allowElsewhere'}:
              r?.error==='TASK_BUSY'?{key:'allowBusy'}:{error:r?.error||'ANSWER_FAILED'};
            chat.notice={...notice,answerRef:m.ref};publish(chat);
          }
          stream(chat);return;
        }
        case 'unqueue':{
          const at=chat?(typeof m.id==='string'?chat.queue.findIndex(q=>q.id===m.id):-1):-1;
          if(at>=0){chat.queue.splice(at,1);if(!chat.queue.length)chat.queuePaused=null;publish(chat);save();}return;
        }
        case 'editQueue':{
          const at=chat?(typeof m.id==='string'?chat.queue.findIndex(q=>q.id===m.id):-1):-1;
          if(at<0)return;
          const picked=chat.queue[at],typed=(typeof m.draft==='string'?m.draft:chat.draft).trim();
          const draft=typed?picked.question+'\n'+typed:picked.question;
          placeQuotes(chat,m.quoteAt);
          const tabs=[...new Map([...(picked.tabs||[]),...chat.tabs].map(t=>[t.id,t])).values()];
          const shots=[...(picked.shots||[]),...chat.shots];
          const quotes=new Set([...chat.quotes.map(q=>q.text),chat.live,...(picked.quotes||[])].filter(Boolean));
          const problem=draft.length>QUESTION_MAX?'queueTextLimit':
            shots.length>MAX_IMAGES?'queueImageLimit':
            tabs.length>MAX_TABS?'queueTabLimit':
            quotes.size>MAX_QUOTES?'queueQuoteLimit':
            (picked.shots||[]).some(s=>!uploaded(s)&&!samePage(s.url,chat.url))?'queueShotMoved':null;
          if(problem){chat.notice={key:problem};publish(chat);return;}
          chat.queue.splice(at,1);
          if(!chat.queue.length)chat.queuePaused=null;
          chat.draft=draft;chat.restore=uuid();chat.notice=null;
          shiftQuotes(chat,typed?picked.question.length+1:picked.question.length);
          for(const [i,q] of (picked.quotes||[]).entries())addQuote(chat,q,undefined,picked.quoteAt?.[i]||0);
          chat.tabs=tabs;chat.shots=shots;
          if(picked.page?.brief&&samePage(picked.page.url,chat.url))chat.brief=true;
          publish(chat);save();return;
        }
        case 'shotFull':{
          const shot=chat&&typeof m.shotId==='string'?chat.shots.find(s=>s.id===m.shotId):null;
          post(client,{type:'shotFull',id:m.id,base64:shot?.base64||null});return;
        }
        case 'edit':{
          // Take the last question back to change it; its answer goes with it.
          if(!chat||chat.pending||chat.appTask)return;
          const last=chat.messages.at(-1),asked=last?.role==='assistant'?chat.messages.at(-2):last;
          if(asked?.role!=='user')return;
          chat.messages.splice(chat.messages.indexOf(asked));
          chat.draft=asked.text;chat.quotes=quoteItems(asked.quotes||[],asked.quoteAt||(asked.quotes||[]).map(()=>0));chat.live=null;chat.revised=true;chat.notice=null;chat.restore=uuid();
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
        case 'appTasks':return listAppTasks(client,m);
        case 'openLink':{
          const link=linkOf(m.href);let ok=!!link;
          if(link)try{await openTask(link.sessionId,chat?.tabId,{device:link.deviceId,message:link.messageClientId});}catch{ok=false;}
          post(client,{type:'linkOpened',ok});return;
        }
        case 'linkTitle':{
          const link=linkOf(m.href),r=link?await appRequest('app-title',{task:link.sessionId,...(link.deviceId?{device:link.deviceId}:{})}).catch(()=>null):null;
          post(client,{type:'linkTitle',id:m.id,title:r?.ok?str(r.title,200):''});return;
        }
        case 'openApp':{
          const taskId=taskIdOf(m.taskId);
          if(!taskId||!m.tab||!Number.isInteger(m.tab.id))return;
          let target=[...chats.values()].find(c=>c.syncTask===taskId);
          if(!target){
            target=appChat({taskId,title:m.title,project:m.project});
            chats.set(target.id,target);
          }
          return handle(client,{type:'open',chatId:target.id,tab:m.tab});
        }
        case 'open':{
          if(!chat||!m.tab||!Number.isInteger(m.tab.id))return;
          if(!samePage(chat.url,str(m.tab.url,8192))){chat.shots=chat.shots.filter(uploaded);chat.brief=false;chat.live=null;}
          chat.url=str(m.tab.url,8192);chat.favicon=favicon(m.tab)||chat.favicon;
          if(chat.appTask){chat.title=str(m.tab.title,500);chat.site=hostOf(chat.url);}
          for(const [tabId,id] of tabChats)if(id===chat.id&&tabId!==m.tab.id)tabChats.delete(tabId);
          bind(m.tab,chat);client.chatId=chat.id;
          if(!refreshSettings(chat)){post(client,{type:'chat',chat:view(chat)});historyChanged();}
          if(chat.inCindy)syncFromCindy(chat);
          return;
        }
        case 'delete':{
          if(!chat)return;
          // A deleted chat can come back for a few seconds, like the app's reversible archive.
          const updated=chat.updated;stop(chat,{notice:false});chats.delete(chat.id);chat.tabId=null;
          clearTimeout(trashed.get(chat.id)?.timer);trashed.set(chat.id,{chat,updated,timer:setTimeout(()=>{
            trashed.delete(chat.id);
            if(chat.syncTask&&!chat.appTask)void archiveInApp(chat.syncTask);
          },UNDO_MS)});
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
      if(chat){
        if(hasComposer(chat)||lastSaveFailed)save();
        else saveBindings();
      }
    }
    // Text picked on the page with "Ask Cindy": added to that tab's chat as a quote, the panel opens on it.
    async function quote(tab,text){
      await load();
      const chat=chatFor(tab);if(!pageable(chat.url))return chat.id;addQuote(chat,clipQuote(text));chat.dismissedQuote=null;publish(chat);save();return chat.id;
    }
    // The page's current selection, while the panel shows that tab: one more quote after those the user
    // added, which follows the selection and leaves with it. Added quotes stay until sent or removed.
    async function selection(tabId,text){
      await load();
      const chat=chats.get(tabChats.get(tabId));
      if(!chat||![...clients].some(c=>c.chatId===chat.id))return;
      const picked=pageable(chat.url)?quoteText(clipQuote(text)):'';
      if(picked){
        if(picked===chat.dismissedQuote||picked===chat.live||chat.quotes.some(q=>q.text===picked))return;
        if(!chat.live)delete chat.liveAt;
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
      if(!chat||chat.appTask||!APPROVABLE.has(step?.kind)||typeof step.token!=='string'||!step.token)return false;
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
