'use strict';
(()=>{
  const {chatPageKey}=globalThis.CindyLearning;
  function sameSnapshot(a,b){
    if(a===b)return true;
    if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
    const keys=Object.keys(a);
    return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&sameSnapshot(a[k],b[k]));
  }
  function reconcile(parent,nodes){
    const keep=new Set(nodes);
    for(const child of Array.from(parent.children))if(!keep.has(child))child.remove();
    let next=parent.firstChild;
    for(const node of nodes){
      if(next===node)next=next.nextSibling;
      else parent.insertBefore(node,next);
    }
  }

  function pageMarker(page,askedOn){
    const mark=document.createElement('div'),label=document.createElement('span');
    let where=page.title;
    try{where=where||new URL(page.url).hostname;}catch{}
    label.textContent=askedOn.replace('{{page}}',()=>where||page.url);
    mark.className='page-switch';
    mark.setAttribute('role','separator');
    mark.dataset.chatCopyExclude='';
    mark.title=page.url;
    mark.append(label);
    return mark;
  }

  function linkQuestion(body,text){
    let from=0;
    for(const link of globalThis.CindySessionLink?.find(text)||[]){
      linkPages(body,text.slice(from,link.start));
      body.append(globalThis.CindySessionLink.node(link.href,link.label));
      from=link.end;
    }
    linkPages(body,text.slice(from));
  }
  function linkPages(body,text){
    const {BARE_HTTP_URL_RE_SOURCE,clipBareHttpAutolink}=globalThis.CindyQuotes;
    const pattern=new RegExp(BARE_HTTP_URL_RE_SOURCE,'gi');
    let start=0;
    for(const match of text.matchAll(pattern)){
      const length=clipBareHttpAutolink(match[0],{prefix:text.slice(0,match.index)});
      const raw=match[0].slice(0,length);
      let url;
      try{url=new URL(raw);}catch{continue;}
      if(!['http:','https:'].includes(url.protocol)||url.username||url.password)continue;
      const link=document.createElement('a');
      link.textContent=raw;link.href=url.href;link.target='_blank';link.rel='noopener noreferrer';
      body.append(text.slice(start,match.index),link);
      start=match.index+length;
    }
    body.append(text.slice(start));
  }

  function previousQuestion(list,button,label){
    let last=0,timer,suppressed=false;
    const hide=()=>{clearTimeout(timer);button.hidden=true;};
    const reset=()=>{hide();last=list.scrollTop;suppressed=true;};
    const resume=()=>{suppressed=false;};
    for(const event of ['wheel','pointerdown','touchstart'])list.addEventListener(event,resume,{passive:true});
    list.addEventListener('keydown',resume);
    const target=()=>{
      const rows=list.querySelectorAll('.turn.user'),top=list.getBoundingClientRect().top+8;
      let low=0,high=rows.length;
      while(low<high){
        const mid=(low+high)>>1;
        if(rows[mid].getBoundingClientRect().bottom<top)low=mid+1;
        else high=mid;
      }
      return rows[low-1];
    };
    list.addEventListener('scroll',()=>{
      const delta=list.scrollTop-last;last=list.scrollTop;
      if(list.hidden||suppressed||delta>1)return hide();
      if(delta>=-1)return;
      const row=target();
      if(!row)return hide();
      const preview=row.querySelector('.user-text').textContent.trim().split('\n',1)[0].slice(0,120);
      button.title=label()+(preview?' · '+preview:'');
      button.setAttribute('aria-label',button.title);
      button.hidden=false;
      clearTimeout(timer);
      timer=setTimeout(()=>{if(document.activeElement!==button)hide();},3000);
    },{passive:true});
    button.onblur=hide;
    button.onclick=()=>{
      const row=target();
      reset();
      if(!row)return;
      list.focus({preventScroll:true});
      list.scrollTo({top:list.scrollTop+row.getBoundingClientRect().top-list.getBoundingClientRect().top-8,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
    };
    return reset;
  }

  const questionStep=item=>item?.type==='step'&&item.kind==='tool'&&
    (item.detail==='ask_user_question_async'||item.detail==='ask user question async'&&/\bcindy_helper\b/.test(item.label||''));
  const askedInApp=message=>message?.timeline?.some(item=>questionStep(item)&&item.status==='done');
  function answeredQuestion(item,previous){
    if(!item.inCindy||!askedInApp(previous))return null;
    const pair=/^>\s*([^\n]+)\s*\n\s*\n([\s\S]+)$/.exec(item.text);
    return pair?{question:pair[1].trim(),answer:pair[2].trim()}:null;
  }

  function narration(items,end,preview=''){
    let start=end;
    while(start>0&&items[start-1].type==='text')start--;
    const parts=items.slice(start,end).map(item=>item.text.trim()).filter(Boolean);
    const recorded=parts.join('\n\n'),current=preview.trim();
    if(!current||!parts.length)return {start,text:recorded||preview};
    if(current.startsWith(recorded))return {start,text:preview};
    if(parts.includes(current)||recorded.startsWith(current))return {start,text:recorded};
    const last=parts.at(-1);
    if(current.startsWith(last)||last.length>=599&&current.startsWith(last.slice(0,598)))parts.pop();
    return {start,text:[...parts,preview].join('\n\n')};
  }

  function questionState(item,chat){
    const {cindyId,at,appDirect,appQueueId,appSent,appQueued,appQueuePos,appQueueConsuming,appSteerFallback,appDelivery,inCindy,page,...shown}=item;
    const steered=appDelivery==='steer';
    return [shown,!!inCindy&&!chat.appTask,page?.brief,page?.kind,page?.url,
      appSent&&(appQueued||steered)?[!!appQueued,appQueuePos,!!appSteerFallback,steered]:null];
  }

  function create({list,messageRow,updateTurnAction,approvalCard}){
    let rows=[],stream=null,approval=null;
    function reset(){
      rows=[];stream=null;approval=null;
    }
    function update(chat,{locale,ready,askedOn,animate,live}){
      const {messages,pending}=chat;
      const lastAnswer=pending?-1:messages.findLastIndex(m=>m.role==='assistant');
      const lastQuestion=pending?-1:messages.findLastIndex(m=>m.role==='user');
      const liveAt=live?.message?messages.indexOf(live.message):-1;
      const ended=!live&&stream?messages.length-1:-1;
      if(!live)stream=null;
      else{
        const turn=messages.findLastIndex((m,i)=>m.role==='user'&&(liveAt<0||i<liveAt)),run=pending?.id;
        if(stream?.locale!==locale||stream.turn!==turn||run&&stream.run&&stream.run!==run){
          const node=document.createElement('div');
          node.className='message assistant-live';
          node.dataset.selectionQuoteScope='';
          stream={turn,locale,node};
        }
        if(run)stream.run=run;
      }
      const nodes=[];
      let lastPage=null;
      rows=messages.map((item,index)=>{
        const user=item.role==='user',previous=rows[index];
        if(index===liveAt){nodes.push(stream.node);return {live:true};}
        const last=index===messages.length-1&&!pending;
        const state=[user?questionState(item,chat):item,locale,last&&(item.failed||chat.widen)?ready:null,!!(last&&(item.failed||askedInApp(item))),last?chat.widen??null:null,
          !!(user&&item.inCindy&&askedInApp(messages[index-1])),
          last&&item.failed==='TASK_PERMISSION_EXCEEDED'?[chat.settings?.full,chat.changing]:null];
        const reuse=previous?.row&&sameSnapshot(previous.state,state);
        let marker=null;
        if(user&&item.page?.url){
          const page=chatPageKey(item.page.url);
          if(lastPage!==null&&lastPage!==page){
            marker=(reuse&&previous.marker)||pageMarker(item.page,askedOn);
            nodes.push(marker);
          }
          lastPage=page;
        }
        const row=reuse?previous.row:messageRow(item,index,last,animate&&(index>=rows.length||!!previous?.live),index===ended&&!previous?{live:true}:previous);
        if(Number.isFinite(item.at))row.dataset.turnAt=String(item.at);
        const question=messages[index-1],url=question?.page?.url;
        const retry=index===lastAnswer&&question?.role==='user'&&(!url||chatPageKey(url)===chatPageKey(chat.url));
        const action=user?index===lastQuestion:retry;
        if(!item.inCindy&&(!reuse||action!==previous.action||(!user&&action&&previous.ready!==ready)))updateTurnAction(row,user,action);
        nodes.push(row);
        return {row,item,locale,state,marker,action,ready};
      });
      if(live&&liveAt<0)nodes.push(stream.node);
      if(!chat.approval)approval=null;
      else{
        const state=[chat.approval,!!pending,locale,ready];
        if(!sameSnapshot(approval?.state,state)){
          approval={state,node:approvalCard(chat.approval)};
          approval.node.dataset.chatCopyExclude='';
        }
        nodes.push(approval.node);
      }
      reconcile(list,nodes);
      return stream?.node??null;
    }
    return {update,reset};
  }

  globalThis.CindyChatView={create,sameSnapshot,linkQuestion,previousQuestion,askedInApp,answeredQuestion,questionStep,narration};
})();
