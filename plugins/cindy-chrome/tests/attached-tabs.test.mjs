import test from 'node:test';
import assert from 'node:assert/strict';
import '../plugin/extension/network-guard.js';
import '../plugin/extension/learning-core.js';
import '../plugin/extension/page-reader.js';
import '../plugin/extension/chat-service.js';

const settle=()=>new Promise(resolve=>setImmediate(resolve));

async function scenario({project=null}={}){
  const pages=new Map(Array.from({length:5},(_,idx)=>[idx+1,{
    id:idx+1,title:'Article '+(idx+1),url:'https://article-'+(idx+1)+'.example/reader',
  }]));
  const memory={get:async()=>({cindyProject:project}),set:async()=>{}};
  const reads=[],sent=[],messages=[],pending=new Map(),lookup=new Map();
  const chrome={
    storage:{local:memory,session:memory},
    tabs:{get:async id=>{
      if(lookup.has(id))await lookup.get(id).promise;
      return pages.has(id)?{...pages.get(id)}:null;
    }},
    scripting:{executeScript:async({target,args})=>{
      const id=target.tabId,tab=pages.get(id);
      reads.push({id,budget:args[0],brief:args[1]});
      if(pending.has(id))await pending.get(id).promise;
      if(!tab)throw Error('TAB_CLOSED');
      return [{frameId:0,documentId:'doc-'+id,result:{text:(tab.content||'Page contents '+id).slice(0,args[0]),source:{url:tab.url,title:tab.title},truncated:false}}];
    }},
  };
  const service=CindyChatService.create({
    chrome,config:async()=>({features:['webpage-chat-v1','webpage-chat-projects-v1','webpage-chat-quotes-v1']}),
    request:async message=>{sent.push(message.request);return {ok:true,text:'Summary'};},
    cancel:async()=>({ok:true}),
  });
  let receive;
  service.connect({name:'cindy-chat',postMessage:m=>messages.push(m),
    onMessage:{addListener:listener=>{receive=listener;}},onDisconnect:{addListener(){}}});
  await service.load();
  receive({type:'watch',tab:pages.get(1)});
  await settle();
  const chatId=messages.at(-1).chat.id;
  const send=async(type,props={})=>{receive({type,chatId,...props});await settle();};
  await send('tabs',{tabs:[2,3,4,5].map(id=>pages.get(id))});
  const ask=()=>send('ask',{question:'Compare the three selected tabs.'});
  return {pages,reads,sent,messages,send,ask,lookup,pending};
}

test('an attached tab cannot block the other selected tabs and completion order cannot reorder the prompt',async t=>{
  const f=await scenario();
  assert.deepEqual(f.reads,[]);
  for(const id of [2,3,4])f.pending.set(id,Promise.withResolvers());
  await f.ask();
  const started=f.reads.map(r=>r.id);
  t.diagnostic('tabs started before releasing the first attachment '+started.join(','));
  for(const id of [4,3,2]){f.pending.get(id).resolve();await settle();}
  assert.deepEqual(started,[1,2,3,4]);
  assert.equal(f.sent.length,1);
  const request=f.sent[0],context=JSON.parse(request.context);
  assert.equal(context.tabs,3);
  assert.equal(context.tab.id,1);
  assert.deepEqual(f.reads.map(r=>r.budget),[10000,2800,2800,2800]);
  assert.deepEqual(f.reads.map(r=>r.brief),[false,false,false,false]);
  assert.deepEqual(request.text.match(/Page contents \d/g),[1,2,3,4].map(id=>'Page contents '+id));
  assert.equal(request.text.includes('Page contents 5'),false);
});

test('page highlights are scoped to one question and to the page the user chose',async()=>{
  const f=await scenario();
  const target={tabId:1,url:f.pages.get(1).url,enabled:true};
  await f.send('tabs',{tabs:[]});
  await f.send('brief',target);
  assert.deepEqual(f.reads,[]);
  assert.equal(f.messages.at(-1).chat.brief,true);
  await f.ask();
  assert.equal(f.messages.at(-1).chat.brief,false);
  await f.send('ask',{regenerate:true});
  await f.ask();
  await f.send('brief',target);
  f.pages.get(1).url+='?other=1';
  await f.send('watch',{tab:f.pages.get(1)});
  assert.equal(f.messages.at(-1).chat.brief,false);
  await f.send('brief',target);
  await f.ask();
  assert.deepEqual(f.reads.map(r=>r.brief),[true,true,false,false]);
});

test('the active page and added tabs use the same one-shot mode',async()=>{
  const f=await scenario();
  await f.send('brief',{tabId:1,url:f.pages.get(1).url,enabled:true});
  await f.ask();
  assert.deepEqual(f.reads.map(r=>r.brief),[true,true,true,true]);
  await f.send('tabs',{tabs:[f.pages.get(2)]});
  await f.ask();
  assert.deepEqual(f.reads.slice(4).map(r=>r.brief),[false,false]);
});

test('preview shares the send budget, leaves drafts intact and never dispatches',async()=>{
  const f=await scenario();
  const target={tabId:1,url:f.pages.get(1).url};
  await f.send('draft',{draft:'my note',at:Date.now()});
  await f.send('addQuote',{text:'A'.repeat(4000)});
  await f.send('addQuote',{text:'B'.repeat(4000)});
  for(const [id,tab] of f.pages)tab.content='Article '+id+' '+'text '.repeat(3000);
  assert.deepEqual(f.reads,[]);
  await f.send('previewPages',{...target,id:'test'});
  const preview=f.messages.at(-1);
  assert.equal(preview.type,'pagePreview');
  assert.deepEqual(preview.pages.map(p=>p.title),['Article 1','Article 2','Article 3','Article 4']);
  assert.ok(preview.pages.some(p=>p.cut));
  assert.deepEqual(f.sent,[]);
  await f.ask();
  const {text,context}=f.sent[0];
  const mark=JSON.parse(context).tabMark;
  const blocks=text.slice(text.indexOf('\n')+1).split('\n\n---\n## Other tab '+mark+': ');
  assert.deepEqual(blocks.map((s,i)=>i?s.slice(s.indexOf('\n')+1):s),preview.pages.map(p=>p.text));
});

test('a preview reads no new tab after cancellation and cannot leak into a different page',async()=>{
  const f=await scenario();
  const gate=Promise.withResolvers(),target={tabId:1,url:f.pages.get(1).url};
  f.pending.set(1,gate);
  await f.send('previewPages',{...target,id:'a'});
  await f.send('cancelPreview',{id:'a'});
  gate.resolve();await settle();
  assert.deepEqual(f.reads.map(r=>r.id),[1]);
  assert.equal(f.messages.some(m=>m.type==='pagePreview'),false);
  f.pages.get(1).url+='?other=1';
  await f.send('previewPages',{...target,id:'b'});
  assert.equal(f.messages.at(-1).failed,true);
  assert.equal(f.messages.at(-1).pages,undefined);
  assert.deepEqual(f.sent,[]);
});

test('requested page title is verified and kept with the quote but no location or page content goes with it',async()=>{
  const project={id:'/work/library',label:'Library'},f=await scenario({project});
  const target={tabId:1,url:f.pages.get(1).url};
  const action={...target,project:project.id,full:false,id:'live',text:'Revenue',question:'Check',title:'Article 1'};
  await f.send('selection',{tabId:1,text:action.text});
  await f.send('lookup',{...action,title:'Earlier dashboard'});
  assert.deepEqual(f.sent,[]);
  await f.send('lookup',action);
  assert.equal(f.sent.length,1);
  assert.match(f.sent[0].text,/Revenue.*Page title: Article 1/);
  assert.equal(JSON.parse(f.sent[0].context).page,false);
  assert.doesNotMatch(JSON.stringify(f.sent[0]),/https:|Page contents|Article 2/);
  assert.deepEqual(f.reads,[]);
});

test('a queued question keeps its own highlights and an interrupted read restores the original choice',async()=>{
  const f=await scenario();
  const target={tabId:1,url:f.pages.get(1).url,enabled:true};
  const gate=Promise.withResolvers();
  f.pending.set(1,gate);
  await f.ask();
  await f.send('brief',target);
  await f.send('ask',{question:'Which files changed?'});
  assert.equal(f.messages.at(-1).chat.brief,false);
  gate.resolve();await settle();
  assert.deepEqual(f.reads.filter(r=>r.id===1).map(r=>r.brief),[false,true]);
  assert.equal(f.sent.at(-1).instruction,'Which files changed?');
  const stop=Promise.withResolvers();
  f.pending.set(1,stop);
  await f.send('brief',target);
  await f.ask();await f.send('stop');
  assert.equal(f.messages.at(-1).chat.brief,true);
  stop.resolve();await settle();
  assert.equal(f.sent.length,2);
});

test('long quotes and page highlights share room without silently dropping the final tab',async()=>{
  const f=await scenario();
  for(const [id,tab] of f.pages)tab.content='Page contents '+id+' '+'示例'.repeat(8000);
  await f.send('addQuote',{text:'A'.repeat(4000)});
  await f.send('addQuote',{text:'B'.repeat(4000)});
  await f.ask();
  const [req]=f.sent;
  const ctx=JSON.parse(req.context);
  assert.equal(ctx.tabs,3);
  assert.equal(ctx.cut,true);
  assert.ok(req.text.length<=19900);
  assert.deepEqual(req.text.match(/Page contents \d/g),[1,2,3,4].map(id=>'Page contents '+id));
  assert.ok(req.text.includes('B'.repeat(4000)));
  for(const n of [2,3,4])assert.ok(req.text.includes('## Other tab '+ctx.tabMark+': Article '+n));
});

test('selection lookups use the verified project and quote alone and reject stale or duplicate requests',async()=>{
  const project={id:'/work/library',label:'Library'};
  const f=await scenario({project});
  const target={tabId:1,url:f.pages.get(1).url};
  const text='TypeError: missing title',question='Look up this error in my code.';
  const action={...target,id:'live',text,question,project:project.id,full:false};
  await f.send('draft',{draft:'My unsent question',at:Date.now()});
  await f.send('brief',{...target,enabled:true});
  await f.send('addQuote',{text:'private draft quote'});
  await f.send('selection',{tabId:1,text});
  for(const change of [{text:'earlier selection'},{project:'/work/wrong'},{full:true},{tabId:9},{url:'https://wrong.example/'}]){
    await f.send('lookup',{...action,...change});
  }
  assert.equal(f.sent.length,0);
  const gate=Promise.withResolvers();
  f.lookup.set(1,gate);
  await f.send('lookup',action);
  await f.send('lookup',action);
  gate.resolve();await settle();
  assert.deepEqual(f.reads,[]);
  assert.equal(f.sent.length,1);
  const req=f.sent[0],ctx=JSON.parse(req.context);
  assert.equal(ctx.project,project.id);
  assert.equal(ctx.page,false);
  assert.equal(ctx.tab,undefined);
  assert.equal(req.source.url,'');
  assert.equal(req.instruction,question);
  assert.equal(req.text.includes(text),true);
  assert.doesNotMatch(JSON.stringify(req),/unsent|private draft|article-|Page contents/);
  const chat=f.messages.at(-1).chat;
  assert.equal(chat.draft,'My unsent question');
  assert.equal(chat.tabs.length,3);
  assert.equal(chat.brief,true);
  assert.equal(chat.live,null);
  assert.equal(chat.quotes[0].text,'private draft quote');
  await f.send('ask',{regenerate:true});
  assert.equal(f.sent.length,2);
  assert.equal(JSON.parse(f.sent[1].context).page,false);
  assert.deepEqual(f.reads,[]);
  await f.send('ask',{resume:true,question:'Continue the previous lookup.'});
  assert.equal(f.sent.length,3);
  assert.equal(JSON.parse(f.sent[2].context).page,false);
  assert.equal(f.sent[2].text.includes(text),true);
  assert.equal(f.messages.at(-1).chat.draft,'My unsent question');
  assert.equal(f.messages.at(-1).chat.tabs.length,3);
  assert.equal(f.messages.at(-1).chat.brief,true);
  assert.deepEqual(f.reads,[]);
});

test('a tab that navigates or closes before dispatch is excluded even after it finished reading',async()=>{
  const f=await scenario();
  const last=Promise.withResolvers();
  f.pending.set(4,last);
  await f.ask();
  assert.equal(f.sent.length,0);
  f.pages.set(2,{id:2,url:'https://other.example/next'});
  f.pages.delete(3);
  last.resolve();await settle();
  assert.equal(f.sent.length,1);
  assert.deepEqual(f.sent[0].text.match(/Page contents \d/g),['Page contents 1','Page contents 4']);
  assert.equal(JSON.parse(f.sent[0].context).tabs,1);
  assert.equal(f.messages.at(-1).chat.notice.key,'tabMoved');
  assert.deepEqual(f.messages.at(-1).chat.messages[0].tabs.map(t=>t.title),['Article 4']);
});

test('a slow tab lookup cannot start a page read after the user stops',async()=>{
  const f=await scenario();
  const gate=Promise.withResolvers();
  for(const id of [2,3,4])f.lookup.set(id,gate);
  await f.ask();await f.send('stop');
  const restored=f.messages.at(-1).chat;
  assert.equal(restored.draft,'Compare the three selected tabs.');
  assert.equal(restored.tabs.length,3);
  assert.equal(restored.messages.length,0);
  assert.equal(restored.pending,null);
  gate.resolve();await settle();
  assert.deepEqual(f.reads.map(r=>r.id),[1]);
  assert.deepEqual(f.sent,[]);
  await f.send('ask',{question:'Only this request.'});
  assert.equal(f.sent.length,1);
  assert.equal(f.sent[0].context.includes('Compare the three selected tabs.'),false);
});

test('the remaining tabs survive one tab denying access without leaking its contents',async()=>{
  const f=await scenario();
  const gate=Promise.withResolvers();
  f.pending.set(3,gate);
  await f.ask();
  gate.reject(Error('NO_ACCESS'));await settle();
  assert.equal(f.sent.length,1);
  assert.deepEqual(f.sent[0].text.match(/Page contents \d/g),['Page contents 1','Page contents 2','Page contents 4']);
  assert.equal(JSON.parse(f.sent[0].context).tabs,2);
});
