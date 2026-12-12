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

  function create({list,messageRow,updateTurnAction,approvalCard}){
    let rows=[],stream=null,approval=null;
    function reset(){
      rows=[];stream=null;approval=null;
    }
    function update(chat,{locale,ready,askedOn,animate}){
      const {messages,pending}=chat;
      const lastAnswer=pending?-1:messages.findLastIndex(m=>m.role==='assistant');
      const lastQuestion=pending?-1:messages.findLastIndex(m=>m.role==='user');
      const nodes=[];
      let lastPage=null;
      rows=messages.map((item,index)=>{
        const user=item.role==='user',previous=rows[index];
        const last=index===messages.length-1&&!pending;
        const state=[item,locale,ready,!!(last&&item.failed),last?chat.widen??null:null];
        const reuse=previous&&sameSnapshot(previous.state,state);
        let marker=null;
        if(user&&item.page?.url){
          const page=chatPageKey(item.page.url);
          if(lastPage!==null&&lastPage!==page){
            marker=(reuse&&previous.marker)||pageMarker(item.page,askedOn);
            nodes.push(marker);
          }
          lastPage=page;
        }
        const row=reuse?previous.row:messageRow(item,index,last,animate&&index>=rows.length);
        const question=messages[index-1],url=question?.page?.url;
        const retry=index===lastAnswer&&question?.role==='user'&&(!url||chatPageKey(url)===chatPageKey(chat.url));
        const action=user?index===lastQuestion:retry;
        if(!item.inCindy&&(!reuse||action!==previous.action))updateTurnAction(row,user,action);
        nodes.push(row);
        return {row,state,marker,action};
      });
      if(!pending)stream=null;
      else{
        if(stream?.id!==pending.id||stream.locale!==locale){
          const node=document.createElement('div');
          node.className='message assistant-live';
          node.dataset.selectionQuoteScope='';
          stream={id:pending.id,locale,node};
        }
        nodes.push(stream.node);
      }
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

  globalThis.CindyChatView={create,sameSnapshot};
})();
