import {createTimeline} from './translation-task.js';

const PAGE=200,READ_PAGES=6,TURNS=20,LIST_PAGES=10,LIST_MAX=60,TEXT_MAX=120001,CONTEXT_MAX=32000;
const WORKING=new Set(['provisioning','running','waiting-permission','waiting-answer']);
const ROLES=['user','assistant','tool_use','tool_result','ask_user','plan_review'];
const HARNESS={'claude-code':'cc',codex:'codex',pi:'pi',antigravity:'antigravity'};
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

export function createAppHistory({call,targets,archive,locale=()=>'en',now=Date.now}){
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
    return {generation:value.generation,agentKind,
      ...(agentKind&&profile.model&&profile.provider_id?{taskModel:{agentKind,providerId:device?'remote~'+device+'~'+profile.provider_id:profile.provider_id,
        model:profile.model,effort:profile.effort||'',fastMode:profile.fast===true||profile.fast==='ultrafast'?profile.fast:false}}:{}),
      ...(typeof value.permission_mode==='string'?{permission:value.permission_mode}:{})};
  }
  const shownRuntime=({taskModel,permission})=>({...(taskModel?{taskModel}:{}),...(permission?{permission}:{})});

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
        ...(route.effort?{effort:route.effort}:{}),...(route.agentKind==='antigravity'?{}:{fast:route.fastMode})};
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

  async function sync({taskId,cursor=null}){
    if(!validTaskId(taskId))fail('INVALID_INPUT');
    const since=/^\d{10,16}$/.test(cursor||'')?Number(cursor):0;
    const [digest,runtime]=await Promise.all([read('get_task_digest',{session_id:taskId}),runtimeOf(taskId).then(shownRuntime,()=>({}))]);
    const rows=await rowsSince(taskId,since);
    const turns=[];
    let turn=null;
    for(const row of rows){
      if(typeof row?.id!=='string'||row.rewindAt)continue;
      const createdAt=timeOf(row.createdAt);
      if(row.role==='user'){
        const question=questionText(row.content);
        if(!question)continue;
        turn={id:row.id.slice(0,100),question:question.slice(0,TEXT_MAX),answer:'',at:createdAt,answeredAt:0,end:0,completed:false,work:createTimeline(locale())};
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
    const busy=WORKING.has(digest.phase),latest=turns.at(-1);
    const shown=turns.slice(-TURNS).map(({work,end,completed,...item})=>{
      const running=busy&&!completed&&item.id===latest?.id;
      if(!running)work.finish(false);
      const finish=item.answeredAt||end,timeline=running?work.items():work.items(item.at,finish);
      const worked=!running&&timeline.length?work.worked(item.at,finish):null;
      return {...item,...(running?{running:true}:{}),...(running&&/^waiting-/.test(digest.phase)?{waiting:true}:{}),
        ...(timeline.length?{timeline}:{}),...(worked!==null?{worked}:{})};
    });
    return {...runtime,turns:shown,cursor:latest?.at?String(latest.at):since?String(since):null,busy,
      ...(typeof digest.title==='string'&&digest.title.trim()?{chatTitle:digest.title.trim().slice(0,200)}:{})};
  }

  async function send({taskId,requestId,question,context='',images=[]}){
    if(!validTaskId(taskId)||typeof requestId!=='string'||!/^[a-f0-9-]{36}$/.test(requestId)||!question?.trim())fail('INVALID_INPUT');
    if(typeof targets?.send!=='function')fail('UPDATE_CINDY');
    try{
      const result=await targets.send({target:{kind:'task',id:taskId},requestKey:'chrome-'+requestId,text:question,delivery:'queue',
        ...(context?{context:context.slice(0,CONTEXT_MAX)}:{}),
        ...(images.length?{attachments:images.map(({image,name})=>({base64:image,name}))}:{})});
      if(result?.accepted!==true)fail('DELIVERY_UNCERTAIN');
      return {ok:true,accepted:true,task:taskId,at:now()};
    }catch(error){fail(codeOf(error,'DELIVERY_UNCERTAIN'));}
  }

  async function archiveTask({taskId}){
    if(!validTaskId(taskId)||typeof archive!=='function')fail('INVALID_INPUT');
    try{await archive({taskId});return {archived:true};}
    catch(error){fail(codeOf(error,'APP_HISTORY_UNAVAILABLE'));}
  }
  return {list,sync,send,configure,archive:archiveTask};
}
