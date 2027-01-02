import {createTimeline,picturesIn,quotedText} from './translation-task.js';

const PAGE=200,READ_PAGES=6,TURNS=20,LIST_PAGES=10,LIST_MAX=60,TEXT_MAX=120001,CONTEXT_MAX=32000;
const WORKING=new Set(['provisioning','running','waiting-permission','waiting-answer']);
const ROLES=['user','assistant','tool_use','tool_result','ask_user','plan_review'];
const HARNESS={'claude-code':'cc',codex:'codex',pi:'pi',antigravity:'antigravity',acp:'acp'};
const harnessOf=agentKind=>Object.keys(HARNESS).find(name=>HARNESS[name]===agentKind);
const REMOTE=/^remote~([^~]+)~(.+)$/s;
const fail=code=>{throw Object.assign(Error(code),{code});};
const codeOf=(error,fallback)=>typeof error?.code==='string'?error.code:/^[A-Z][A-Z_]+$/.test(error?.message||'')?error.message:fallback;
export const validTaskId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(value);
const folderName=path=>typeof path==='string'?path.split(/[\\/]/).filter(Boolean).at(-1)||'':'';
const timeOf=value=>{const at=typeof value==='number'?value:Date.parse(value);return Number.isFinite(at)&&at>0?at:0;};

function plainText(content){
  let value=content;
  if(typeof value==='string'&&/^\s*[{[]/.test(value)){
    try{const parsed=JSON.parse(value);if(parsed&&typeof parsed==='object')value=parsed;}catch{}
  }
  if(typeof value==='string')return value;
  if(Array.isArray(value))return value.filter(part=>part?.type==='text'&&typeof part.text==='string').map(part=>part.text).join('');
  if(typeof value?.text==='string')return value.text;
  return value?.content===undefined?'':plainText(value.content);
}
const questionText=content=>plainText(content).split(/\n\n\[Plugin context\]\n/)[0].trim();

export function createAppHistory({call,targets,archive,accountUsage=null,followUpBehavior=null,locale=()=>'en',now=Date.now}){
  async function read(tool,args){
    if(typeof call!=='function')fail('UPDATE_CINDY');
    let result;
    try{result=await call('cindy_helper',tool,args);}
    catch(error){fail(codeOf(error,'APP_HISTORY_UNAVAILABLE')==='PERMISSION_DENIED'?'APP_HISTORY_NOT_ALLOWED':codeOf(error,'APP_HISTORY_UNAVAILABLE'));}
    let value=null;
    try{value=JSON.parse(result?.content?.find(item=>item?.type==='text')?.text);}catch{}
    if(result?.isError||value?.ok===false||!value){
      const code=value?.errorCode||value?.error;
      fail(code==='PERMISSION_DENIED'?'APP_HISTORY_NOT_ALLOWED':typeof code==='string'&&/^[A-Z][A-Z_]+$/.test(code)?code:'APP_HISTORY_UNAVAILABLE');
    }
    return value;
  }
  async function candidates(){
    if(typeof targets?.list!=='function')fail('UPDATE_CINDY');
    let result;
    try{result=await targets.list({targetKind:'task'});}
    catch(error){fail(codeOf(error,'APP_HISTORY_UNAVAILABLE')==='PERMISSION_DENIED'?'APP_HISTORY_NOT_ALLOWED':codeOf(error,'APP_HISTORY_UNAVAILABLE'));}
    return new Map((Array.isArray(result?.targets)?result.targets:[]).filter(item=>validTaskId(item?.id)).map(item=>[item.id,item]));
  }

  async function list({scope='recent',project='',query='',cursor=null}={}){
    const wanted=query.trim().toLowerCase();
    const [open,found]=await Promise.all([
      candidates(),
      wanted?read('search_chat_history',{query:wanted.slice(0,256),limit:50,context_radius:0,...(scope==='project'&&project?{workdir:project}:{})})
        .then(value=>new Set((Array.isArray(value.hits)?value.hits:[]).map(hit=>hit?.sessionId)),()=>new Set()):new Set(),
    ]);
    const items=[];
    let next=cursor;
    for(let page=0;page<LIST_PAGES;page++){
      const value=await read('list_sessions',{limit:100,time_field:'activity',order:'desc',...(scope==='project'&&project?{workdir:project}:{}),...(next?{cursor:next}:{})});
      for(const row of Array.isArray(value.sessions)?value.sessions:[]){
        const known=open.get(row?.id);
        if(!known||scope==='project'&&!project&&row.workspaceKind!=='dialogue')continue;
        const title=String(row.title||known.label||'').slice(0,200);
        if(wanted&&!title.toLowerCase().includes(wanted)&&!found.has(row.id))continue;
        items.push({id:row.id,title,updated:timeOf(row.lastActivityAt)||timeOf(row.userSendAt)||timeOf(row.updatedAt),
          ...(row.workspaceKind!=='dialogue'&&row.workingDir?{project:String(row.workingDir).slice(0,4096),projectName:folderName(row.workingDir).slice(0,200)}:{})});
      }
      next=value.hasMore===true&&typeof value.nextCursor==='string'?value.nextCursor:null;
      if(!next||items.length>=LIST_MAX)break;
    }
    return {items,cursor:next};
  }

  async function rowsSince(taskId,since){
    const rows=[];
    let cursor=null,questions=0;
    for(let page=0;page<READ_PAGES;page++){
      const value=await read('get_chat_history',{session_ids:[taskId],roles:ROLES,limit:PAGE,order:since?'asc':'desc',
        ...(since?{from:new Date(since).toISOString()}:{}),...(cursor?{cursor}:{})});
      const batch=Array.isArray(value.messages)?value.messages:[];
      rows.push(...batch);
      questions+=batch.filter(item=>item?.role==='user').length;
      cursor=value.hasMore===true&&typeof value.nextCursor==='string'?value.nextCursor:null;
      if(!cursor||!since&&questions>=TURNS)break;
    }
    return since?rows:rows.reverse();
  }

  // What the task runs on next: a change waiting for the current turn to end counts already.
  async function runtimeOf(taskId){
    const value=await read('get_session_runtime',{session_id:taskId});
    const profile=value.pending?.profile||value.effective||{},agentKind=HARNESS[profile.harness];
    const device=typeof profile.provider_device_id==='string'&&profile.provider_device_id!=='local'?profile.provider_device_id:'';
    const usage=globalThis.CindyLearning?.chatUsage?.(value.usage)||null;
    const contextTokens=Number.isSafeInteger(value.context_tokens)&&value.context_tokens>0?value.context_tokens:null;
    const resolvedConfig=agentKind&&profile.model&&profile.provider_id
      ?{agentKind,providerId:profile.provider_id,model:profile.model,...(device?{agentDeviceId:device}:{})}
      :null;
    return {generation:value.generation,agentKind,hasPendingModel:!!value.pending,usage,contextTokens,resolvedConfig,
      ...(agentKind&&profile.model&&profile.provider_id?{taskModel:{agentKind,providerId:device?'remote~'+device+'~'+profile.provider_id:profile.provider_id,
        model:profile.model,effort:profile.effort||'',fastMode:profile.fast===true||profile.fast==='ultrafast'?profile.fast:false}}:{}),
      ...(typeof value.permission_mode==='string'?{permission:value.permission_mode}:{})};
  }
  const shownRuntime=({taskModel,permission})=>({...(taskModel?{taskModel}:{}),...(permission?{permission}:{})});

  async function usageOf(taskId,runtime,allowWindowLookup){
    if(!runtime)return null;
    let usage=runtime.usage||null;
    if(!usage?.contextWindow&&!runtime.hasPendingModel&&allowWindowLookup){
      const cw=await read('get_session_context_window',{session_id:taskId}).catch(()=>null);
      const windowSize=Number.isSafeInteger(cw?.current_window)&&cw.current_window>0?cw.current_window:null;
      if(windowSize){
        const tokens=usage?.contextTokens||runtime.contextTokens||0;
        usage=globalThis.CindyLearning?.chatUsage?.({
          ...(usage||{scope:'session-total',tokens:null,costUSD:null,costBasis:'unknown',approximate:false}),
          contextWindow:windowSize,
          ...(tokens>0?{contextTokens:tokens}:{}),
        })||usage;
      }
    }
    return usage;
  }

const normalizeInline=text=>String(text||'').replace(/\s+/gu,' ').trim();
const queueQuestionText=content=>normalizeInline(questionText(content).replaceAll('<!-- cindy-composer-quote -->','')).split(/\s*\[Plugin context\](?:\s|$)/)[0].trim();

  async function queueOf(taskId){
    const value=await read('list_session_queue',{session_id:taskId}).catch(()=>null);
    const list=Array.isArray(value?.queue)?value.queue:Array.isArray(value?.messages)?value.messages:[];
    return list.slice(0,20).map((item,index)=>({
      id:typeof item?.queued_message_id==='string'?item.queued_message_id.slice(0,100):String(index),
      position:Number.isSafeInteger(item?.position)&&item.position>0?item.position:index+1,
      text:queueQuestionText(item?.content_summary??item?.content??'').slice(0,400),
      consuming:item?.consuming===true,
    })).filter(item=>item.text);
  }

  async function configure({taskId,route=null,permission=null}){
    if(!validTaskId(taskId)||!route&&!permission)fail('INVALID_INPUT');
    const apply=async patch=>{
      for(let attempt=0;;attempt++){
        const before=await runtimeOf(taskId);
        try{return await read('set_session_runtime',{session_id:taskId,expected_generation:before.generation,...patch(before)});}
        catch(error){if(error.code!=='CONFLICT'||attempt)throw error;}
      }
    };
    if(permission)await apply(()=>({permission_mode:permission}));
    if(route){
      const harness=harnessOf(route.agentKind),remote=REMOTE.exec(route.providerId);
      if(!harness)fail('INVALID_INPUT');
      const patch={provider_id:remote?remote[2]:route.providerId,model:route.model,
        ...(route.effort?{effort:route.effort}:{}),...(route.agentKind==='antigravity'||route.agentKind==='acp'?{}:{fast:route.fastMode})};
      let from;
      try{await apply(before=>{from=before.agentKind;return {...patch,harness,provider_device_id:remote?remote[1]:'local'};});}
      catch(error){
        const toAgy=route.agentKind==='antigravity',fromAgy=from==='antigravity';
        if(error.code!=='INVALID_ARGS'||!toAgy&&!fromAgy)throw error;
        // A Cindy that cannot move tasks to or from Agy yet still changes models within it.
        if(!toAgy||!fromAgy||remote)fail('APP_TASK_ENGINE_UNSUPPORTED');
        await apply(()=>patch);
      }
    }
    return shownRuntime(await runtimeOf(taskId));
  }

  async function sync({taskId,cursor=null,status=false,quota:wantQuota=false}){
    if(!validTaskId(taskId))fail('INVALID_INPUT');
    const since=/^\d{10,16}$/.test(cursor||'')?Number(cursor):0;
    const [digest,runtime]=await Promise.all([read('get_task_digest',{session_id:taskId}),runtimeOf(taskId).catch(()=>null)]);
    const busy=WORKING.has(digest.phase);
    const hasQueued=busy||(Number.isSafeInteger(digest.queued_count)&&digest.queued_count>0);
    const [rows,usage,quota,queued]=await Promise.all([
      rowsSince(taskId,since),
      usageOf(taskId,runtime,status||!since),
      (status||wantQuota)&&typeof accountUsage==='function'
        ?accountUsage({taskId,status:'active',resolvedConfig:runtime?.resolvedConfig||undefined}).catch(()=>null)
        :null,
      hasQueued?queueOf(taskId):[],
    ]);
    const turns=[];
    let turn=null;
    for(const row of rows){
      if(typeof row?.id!=='string'||row.rewindAt)continue;
      const createdAt=timeOf(row.createdAt);
      if(row.role==='user'){
        const question=questionText(row.content),pictures=picturesIn(row.content);
        if(!question&&!pictures.length)continue;
        turn={id:row.id.slice(0,100),question:question.slice(0,TEXT_MAX),...(pictures.length?{pictures}:{}),answer:'',at:createdAt,answeredAt:0,end:0,completed:false,work:createTimeline(locale())};
        turns.push(turn);
        continue;
      }
      if(!turn)continue;
      turn.end=createdAt||turn.end;
      turn.completed=row.role==='assistant'&&row.agentMeta?.turnCompleted===true;
      if(['ask_user','plan_review'].includes(row.role))continue;
      turn.work.add({...row,createdAt});
      if(row.role==='assistant'){
        const text=plainText(row.content).trim();
        if(text){turn.answer=text.slice(0,TEXT_MAX);turn.answeredAt=createdAt;}
      }
    }
    const latest=turns.at(-1);
    const shown=turns.slice(-TURNS).map(({work,end,completed,...item})=>{
      const running=busy&&!completed&&item.id===latest?.id;
      if(!running)work.finish(false);
      const finish=item.answeredAt||end,timeline=running?work.items():work.items(item.at,finish);
      const worked=!running&&timeline.length?work.worked(item.at,finish):null,files=work.files();
      return {...item,...(running?{running:true}:{}),...(running&&/^waiting-/.test(digest.phase)?{waiting:true}:{}),
        ...(timeline.length?{timeline}:{}),...(worked!==null?{worked}:{}),...(files.length?{files}:{})};
    });
    return {...(runtime?shownRuntime(runtime):{}),turns:shown,cursor:latest?.at?String(latest.at):since?String(since):null,busy,
      ...(usage?{usage}:{}),...(quota?{quota}:{}),...(queued.length?{queued}:{}),
      ...(typeof digest.title==='string'&&digest.title.trim()?{chatTitle:digest.title.trim().slice(0,200)}:{})};
  }

  async function send({taskId,requestId,question,quotes=[],quoteAt,context='',images=[],alternateDelivery=false}){
    if(!validTaskId(taskId)||typeof requestId!=='string'||!/^[a-f0-9-]{36}$/.test(requestId)||!question?.trim())fail('INVALID_INPUT');
    if(typeof targets?.send!=='function')fail('UPDATE_CINDY');
    // Every message passes through Cindy's queue; it waits there only behind work that was already going on.
    const [desired,idle,quoted]=await Promise.all([
      typeof followUpBehavior==='function'?Promise.resolve(followUpBehavior()).catch(()=>'queue'):'queue',
      read('get_task_digest',{session_id:taskId}).then(d=>typeof d.phase==='string'&&!WORKING.has(d.phase)&&!(d.queued_count>0),()=>false),
      quotedText(targets,question,quotes,quoteAt),
    ]);
    const defaultDelivery=desired==='steer'?'steer':'queue';
    const requestedDelivery=alternateDelivery?(defaultDelivery==='steer'?'queue':'steer'):defaultDelivery;
    const requestKey='chrome-'+requestId;
    try{
      const result=await targets.send({target:{kind:'task',id:taskId},requestKey,text:quoted||question,...(quoted?{quotesEncoded:true}:{}),delivery:requestedDelivery,
        ...(context?{context:context.slice(0,CONTEXT_MAX)}:{}),
        ...(images.length?{attachments:images.map(({image,name})=>({base64:image,name}))}:{})});
      if(result?.accepted!==true)fail('DELIVERY_UNCERTAIN');
      const delivery=result.delivery==='steer'?'steer':'queue';
      let queued=false,queuePosition=null,consuming=false,queueId='';
      if(delivery!=='steer'){
        const [list,receipt]=await Promise.all([queueOf(taskId),
          typeof targets.get==='function'?Promise.resolve(targets.get({requestKey})).catch(()=>null):null]);
        if(typeof receipt?.executionId==='string')queueId=receipt.executionId.slice(0,100);
        const trimmed=normalizeInline(question);
        const match=list.find(item=>queueId&&item.id===queueId)||list.findLast(item=>item.text===trimmed||trimmed.startsWith(item.text.replace(/…$/,'')));
        if(match&&!idle){
          queued=!match.consuming;
          queuePosition=match.position;
          consuming=match.consuming;
        }
      }
      return {ok:true,accepted:true,task:taskId,at:now(),delivery,requestedDelivery,...(queueId?{queueId}:{}),...(idle&&delivery!=='steer'?{direct:true}:{}),
        ...(queued?{queued:true,queuePosition}:{}),...(consuming?{consuming:true}:{})};
    }catch(error){fail(codeOf(error,'DELIVERY_UNCERTAIN'));}
  }

  // A picture, video or sound an answer shows, or a picture sent with a question, piece by piece; as a
  // file, anything the task handed over, byte for byte.
  async function media({taskId,url,offset=0,file=false}){
    if(!validTaskId(taskId)||typeof url!=='string'||!url)fail('INVALID_INPUT');
    if(typeof targets?.readMedia!=='function')fail('UPDATE_CINDY');
    let found;
    try{found=await targets.readMedia({target:{kind:'task',id:taskId},source:url,...(offset?{offset}:{}),...(file?{file:true}:{})});}
    catch(error){fail(codeOf(error,'MEDIA_UNAVAILABLE'));}
    if(typeof found?.data!=='string'||!(file?/^[\w.+-]+\/[\w.+-]+$/:/^(image\/(png|jpeg|gif|webp)|(video|audio)\/[a-z0-9.+-]+)$/).test(found.mimeType))fail('MEDIA_UNAVAILABLE');
    return {mimeType:found.mimeType,data:found.data,size:found.size,...(Number.isSafeInteger(found.nextOffset)?{nextOffset:found.nextOffset}:{})};
  }

  // The title of a task a link names. The link may name this computer or another one.
  async function title({taskId,device}){
    if(!validTaskId(taskId)||device!==undefined&&!validTaskId(device))fail('INVALID_INPUT');
    const of=id=>read('get_task_digest',{session_id:id}).then(d=>typeof d.title==='string'?d.title.trim().slice(0,200):'');
    try{return {title:await of(taskId)};}
    catch(error){if(!device)throw error;return {title:await of(device+'::'+taskId)};}
  }

  async function archiveTask({taskId}){
    if(!validTaskId(taskId)||typeof archive!=='function')fail('INVALID_INPUT');
    try{await archive({taskId});return {archived:true};}
    catch(error){fail(codeOf(error,'APP_HISTORY_UNAVAILABLE'));}
  }
  return {list,sync,send,configure,title,media,archive:archiveTask};
}
