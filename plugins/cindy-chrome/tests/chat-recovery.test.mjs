import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createLearningService} from '../plugin/learning-service.js';
import {createTranslationTask} from '../plugin/translation-task.js';
import '../plugin/extension/learning-core.js';

const client=crypto.randomUUID(),view='page-chat:'+crypto.randomUUID(),scope=client+'/'+view;
const source={url:'https://docs.example.org/repo',title:'Design collection'};
const pageText='This article describes a design collection with color and typography examples. '.repeat(150);
const question='总结这个页面';
const route={agentKind:'antigravity',providerId:'antigravity',model:'gemini-helium',effort:'high',fastMode:false};
const problem={reason:'acp-request-failed',message:'Request contains an invalid argument.'};
const terminal={taskId:'original',inputMessageId:'user-1',runId:'run-1',acceptedAt:1000,completedAt:74000,status:'failed',acceptedConfig:route};
const observed=(action,content,id='tool-1')=>[
  {role:'tool_use',id:'call-'+id,toolUseId:id,createdAt:4000,content:{toolName:'MCP Tool call_tool',
    input:{ServerName:'cindy_browser',ToolName:'call_tool',Arguments:{name:'browser',args:{action}}}}},
  {role:'tool_result',id:'return-'+id,toolUseId:id,createdAt:5000,content},
];
const read=observed('read',{ok:true,pages:[{ok:true,text:'private page'}]});
const extract=observed('extract',{ok:true,action:'act',data:{result:{ok:true,records:[{item:'private extraction'}]}}});
const snapshot=observed('snapshot',{ok:true,action:'snapshot',summary:{ok:true,data:{snapshot:'- heading "private title"'}}});
function setup({work=[],status='failed',error=problem,older=false,revisionChange=false}={}){
  let state;
  const calls=[],leases=[],history=[],saves=[];
  const task={taskId:'original',revision:1,status:'active',permissionMode:'auto',resolvedConfig:route};
  const run={...terminal,status};
  const tasks={
    capabilities:async()=>({operations:['create','get','setModel','setHidden','send','getRun','readMessages','cancel'],
      hiddenTasks:true,messageContext:true,autoTitle:true,messageQuotes:!older}),
    create:async()=>task,get:async()=>task,setHidden:async()=>{},setModel:async()=>({task}),
    send:async params=>{
      calls.push(params);
      if(calls.length===1){
        if(revisionChange)task.revision++;
        history.push({role:'user',id:run.inputMessageId,createdAt:1010,content:{text:params.text+'\n\n[Plugin context]\n'+params.context+'\n[/Plugin context]'}},
          ...work,{role:'error',id:'err',createdAt:73999,content:error});
        return {...run};
      }
      const second={...terminal,inputMessageId:'user-2',runId:'run-2',acceptedAt:80000,status:'completed',outputMessageId:'reply-2'};
      history.push({role:'user',id:'user-2',createdAt:80001,content:params.text},{role:'assistant',id:'reply-2',createdAt:80011,content:'Recovered'});
      return second;
    },
    getRun:async()=>({...run}),
    readMessages:async({after})=>{
      const start=Number(after)||0;
      return {items:history.slice(start,start+2),nextCursor:start+2<history.length?String(start+2):null};
    },
  };
  const adapter=()=>createTranslationTask({tasks,kind:'chat',load:async()=>structuredClone(state),save:async s=>{state=structuredClone(s);saves.push(state);},
    leaseTab:async(...params)=>{leases.push(params);return {ok:true};},releaseTab:async()=>{},sleep:async()=>{}});
  const connect=()=>{
    const chat=adapter();
    const api=createLearningService({core:CindyLearning,model:chat,chatSettings:chat.settings,resumeChat:chat.resume});
    return {chat,api};
  };
  const {chat,api}=connect(),requestId=crypto.randomUUID();
  const ask=(instruction=question,ctx={},text=pageText)=>api.handle(client,{
    op:'conversation',scenario:'webpage-chat',instruction,text,view,route,source,
    context:JSON.stringify({v:2,tab:{id:5},cut:true,unseen:3,sites:['other.example'],...ctx}),
  },undefined,undefined,{id:requestId});
  const recap=instance=>instance.api.handle(client,{op:'conversation',scenario:'webpage-chat',view,route,
    instruction:'Use only previously read results',text:'-',source:{url:'',title:''},context:JSON.stringify({v:2,page:false,recapFor:requestId})},
    undefined,undefined,{id:crypto.randomUUID()});
  return {chat,api,requestId,connect,calls,task,history,run,leases,ask,recap,saves,entry:()=>state.entries['webpage-chat:'+scope]};
}

test('a plain page summary uses the attached text even when truncated, without another browser lease',async()=>{
  for(const input of [question,'请帮我总结一下当前页面的主要内容。','用几段话总结这个网页。','列出关键要点','Summarize this page','Summarise this page in a few short paragraphs.','List the key points of this page as bullets.']){
    const b=setup();
    await assert.rejects(b.ask(input),/CHAT_READ_INVALID_ARGUMENT/);
    assert.equal(b.leases.length,0);
    assert.equal(b.calls.length,1);
    const context=b.calls[0].context;
    assert.match(context,/Do not call tools/);
    assert.match(context,/excerpt/);
    assert.doesNotMatch(context,/cindy_browser|read more of the page|take a screenshot|other\.example|Use tools as needed/);
    assert.equal(JSON.parse(context.split('\n').at(-1)).page.text,pageText);
    assert.equal(b.entry().pending,undefined);
    assert.doesNotMatch(JSON.stringify(b.entry()),/This article describes/);
    const next=b.connect();
    await assert.rejects(next.chat.resume({scope,purpose:'webpage-chat',requestId:b.requestId}),/CHAT_READ_INVALID_ARGUMENT/);
    assert.equal((await b.recap(next)).text,'Recovered');
    assert.equal(b.leases.length,0);
    assert.equal(b.calls.length,2);
    assert.equal(b.calls[1].taskId,b.calls[0].taskId);
    assert.match(b.calls[1].context,/Do not call any tools/);
    const recorded=JSON.parse(b.calls[1].context.split('\n').at(-1));
    assert.equal(recorded.previousQuestion,input);
    assert.ok(recorded.pageExcerpt.length<=3600);
    assert.match(recorded.pageExcerpt,/design collection/);
    assert.doesNotMatch(JSON.stringify(b.saves.filter(s=>s.entries['webpage-chat:'+scope]?.pending?.recap)),/design collection/);
    await assert.rejects(b.recap(next),/RUN_NOT_RECOVERED/);
    assert.equal(b.calls.length,2);
  }
});

test('explicit actions, searches, unreadable pages and other attachments retain the normal workflow',async()=>{
  for(const [input,ctx={},text=pageText] of [
    ['总结这个页面并且打开其中的链接'],['搜索同类项目后总结这个页面'],['Summarize this page and verify it online'],
    ['没太懂，举几个例子，再去 GitHub 找真实案例'],['举例并查证'],['解释一下这个网页，然后点击按钮'],
    ['Explain it and check the links'],['继续搜索'],['继续'],['继续',{continueReading:'打开网站并填写表格'}],
    [question,{},'-'],[question,{},'https://example.org/'+'x'.repeat(400)],[question,{},'## PDF document 01abcd23\n'+pageText],
    [question,{quote:'Selection'}],[question,{tabs:1}],[question,{resume:'Earlier request'}],
  ]){
    const b=setup({status:'interrupted'});
    await assert.rejects(b.ask(input,ctx,text),/TASK_INTERRUPTED/);
    assert.equal(b.calls.length,1);
    assert.equal(b.leases.length,1);
    assert.equal(b.leases[0][1],5);
    assert.equal(b.entry().recap,undefined);
  }
});

test('summary continuations and explanatory follow-ups can use the attached evidence without acting on the page',async()=>{
  const earlier='user: 总结这个页面\nassistant: 这个仓库提供设计文档。\n';
  for(const [input,ctx,expected] of [
    ['继续',{continueReading:question},question],
    ['继续完成我上一个请求里还没做完的部分。',{resume:question},question],
    ['没太懂， 有什么作用， 给我拿一些 case 展开讲讲',{earlier}],
    ['这个项目有什么用？举几个例子。',{earlier}],
    ['Explain it in simple words. Give me some examples.',{earlier}],
  ]){
    const b=setup();
    await assert.rejects(b.ask(input,ctx,pageText+'Usage instructions at the end.'),/CHAT_READ_INVALID_ARGUMENT/);
    assert.equal(b.leases.length,0);
    assert.equal(b.calls.length,1);
    const prompt=b.calls[0].context,body=JSON.parse(prompt.split('\n').at(-1));
    assert.equal(body.question,expected||input);
    assert.equal(body.earlierConversation,ctx.earlier);
    assert.doesNotMatch(prompt,/cindy_browser|read more of the page/);
    assert.match(prompt,/Do not call tools/);
    if(!expected){
      await b.recap(b.connect());
      assert.match(b.calls[1].context,/Usage instructions at the end/);
    }
  }
});

test('only confirmed successful page, snapshot or extraction results enable recovery on model failure',async()=>{
  for(const work of [read,snapshot,extract]){
    const b=setup({work,error:{reason:'other',message:'private internal details'}});
    await assert.rejects(b.ask('Explore this site',{},'-'),/CHAT_READ_FAILED/);
    assert.equal(b.calls.length,1);
    assert.equal(b.entry().recap.input,terminal.inputMessageId);
    assert.doesNotMatch(JSON.stringify(b.entry()),/private/);
    await b.recap(b.connect());
    assert.equal(b.leases.length,1);
    const recovered=JSON.parse(b.calls[1].context.split('\n').at(-1));
    assert.deepEqual(recovered.readExcerpts,work===read?['private page']:work===extract?['private extraction']:[]);
    assert.doesNotMatch(b.calls[1].context,/private internal details|private title/);
    assert.doesNotMatch(JSON.stringify(b.saves),/private/);
  }
  for(const work of [[],observed('read',{ok:true,pages:[{ok:false,text:'error'}]}),
    observed('extract',{ok:true,data:{result:{ok:true,records:[{a:' ',b:null}]}}}),
    observed('snapshot',{ok:false,data:{snapshot:'error'}}),[read[0],{...read[1],toolUseId:'wrong'}],
    [read[0],{role:'user',id:'later',content:'new question',createdAt:4500},read[1]]]){
    const b=setup({work});
    await assert.rejects(b.ask('Explore this site',{},'-'),/TASK_FAILED/);
    assert.equal(b.entry().pending,undefined);
    assert.equal(b.entry().recap,undefined);
    await assert.rejects(b.recap(b.connect()),/RUN_NOT_RECOVERED/);
    assert.equal(b.calls.length,1);
  }
});

test('old failed conversations require the same last question, times and task, with no additional model call',async()=>{
  const b=setup({work:read,older:true});
  await assert.rejects(b.ask(question,{},'short page'),/CHAT_READ_INVALID_ARGUMENT/);
  delete b.entry().recap;
  const {api}=b.connect();
  const original={at:975,end:74200,marker:await CindyLearning.answerMarker(question)};
  const settings=patch=>api.handle(client,{op:'task',text:'settings',id:crypto.randomUUID(),view,source:{url:'',title:''},
    context:JSON.stringify({failedTurn:{...original,...patch}})});
  for(const change of [{at:3000},{end:69000},{marker:'a'.repeat(64)}])assert.equal((await settings(change)).recovery,undefined);
  assert.deepEqual((await settings({})).recovery,{requestId:b.requestId,code:'CHAT_READ_INVALID_ARGUMENT'});
  b.history.push({id:'new-question',role:'user',content:question,createdAt:75000});
  assert.equal((await settings({})).recovery,undefined);
  await assert.rejects(b.recap(b.connect()),/RUN_NOT_RECOVERED/);
  assert.equal(b.calls.length,1);
});

test('an already executed page step is never replayed because the task revision changed',async()=>{
  const b=setup({work:read,revisionChange:true});
  const start=b.ask('Explore',{},'-');
  await assert.rejects(start,/CHAT_READ_INVALID_ARGUMENT/);
  b.run.status='completed';
  await assert.rejects(b.recap(b.connect()),/RUN_NOT_RECOVERED/);
  assert.equal(b.calls.length,1);
});

test('a page title quoted by the plugin is not part of the failed user question',async()=>{
  const b=setup({work:extract,older:true});
  await assert.rejects(b.ask(question,{},'short page'),/CHAT_READ_INVALID_ARGUMENT/);
  delete b.entry().recap;
  const quoted=CindyQuotes.encodePluginQuotedMessage(['网页标题：'+source.title],question);
  assert.ok(CindyQuotes.isPluginQuotedMessage(quoted));
  b.history[0].content.text=quoted+'\n\n[Plugin context]\n'+b.calls[0].context+'\n[/Plugin context]';
  const result=await b.connect().chat.settings({scope,purpose:'webpage-chat',failedTurn:{
    at:960,end:74200,marker:await CindyLearning.answerMarker(question),
  }});
  assert.equal(result.recovery.requestId,b.requestId);
});
