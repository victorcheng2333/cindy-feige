'use strict';
(()=>{
  const el=(name,cls,text)=>{
    const node=document.createElement(name);
    node.className=cls;
    if(text!==undefined)node.textContent=text;
    return node;
  };
  const clean=value=>String(value||'').replace(/data:image\/[^;]+;base64,[\w+/=]+/gi,'').replace(/\s+/g,' ').trim();
  const readable=value=>clean(value
    .replace(/<!--[\s\S]*?-->/g,'')
    .replace(/!?\[([^\]\n]{1,500})\]\([^)]*\)/g,'$1')
    .replace(/^[ \t]*(?:#{1,6}|>|[-+*])[ \t]+/gm,'')
    .replace(/^ *(?:```|~~~)[^\n]*$/gm,'')
    .replace(/\*\*|`|__|\$\$/g,'')
    .replace(/^[ \t]*\|[- :|]+\|[ \t]*$/gm,'')
    .replace(/\|/g,' · '));
  function excerpt(node,value,query,size=88){
    const at=query?value.toLocaleLowerCase().indexOf(query):-1;
    const offset=at>12?at-10:0;
    const end=Math.min(value.length,offset+size);
    if(offset)node.append('…');
    if(at<0)node.append(value.slice(offset,end));
    else{
      node.append(value.slice(offset,at));
      node.append(el('mark','question-match',value.slice(at,Math.min(end,at+query.length))));
      if(at+query.length<end)node.append(value.slice(at+query.length,end));
    }
    if(end<value.length)node.append('…');
    return node;
  }

  function create({list,trigger,icon,words,onJump}){
    const pane=el('section','question-nav');
    pane.id='question-nav';pane.popover='auto';pane.setAttribute('role','dialog');
    const head=el('div','question-nav-head'),title=el('strong','question-nav-title');
    const close=el('button','icon-button');close.type='button';close.append(icon('x',15));
    head.append(title,close);
    const filter=el('input','question-filter');
    filter.type='search';filter.autocomplete='off';filter.spellcheck=false;
    filter.setAttribute('aria-haspopup','listbox');
    const choices=el('div','question-options');choices.id='question-options';
    choices.setAttribute('role','listbox');filter.setAttribute('aria-controls',choices.id);
    const empty=el('div','question-nav-empty');empty.setAttribute('role','status');
    pane.append(head,filter,choices,empty);document.body.append(pane);
    const total=el('span','question-num');
    trigger.append(icon('list',16),total);trigger.setAttribute('aria-controls',pane.id);
    let chat=null,entries=[],filtered=[],selected=-1,anchor=0,focusBefore=null,flash=null,flashTimer;
    const focusRow=row=>{row.tabIndex=-1;row.focus({preventScroll:true});};
    const isOpen=()=>pane.matches(':popover-open');
    const hide=()=>{if(isOpen())pane.hidePopover();};
    const dismiss=()=>{
      hide();
      if(focusBefore?.isConnected&&!focusBefore.disabled)focusBefore.focus({preventScroll:true});
      else trigger.focus({preventScroll:true});
    };
    const goto=entry=>{
      if(!entry||!entry.row.isConnected)return;
      hide();
      onJump();
      focusRow(entry.row);
      const top=list.scrollTop+entry.row.getBoundingClientRect().top-list.getBoundingClientRect().top;
      list.scrollTo({top:Math.max(0,top-12),behavior:'instant'});
      clearTimeout(flashTimer);flash?.classList.remove('nav-located');
      flash=entry.row;flash.classList.add('nav-located');
      flashTimer=setTimeout(()=>{flash?.classList.remove('nav-located');flash=null;},1200);
    };
    function select(index,scroll=true){
      const old=choices.children[selected];
      old?.setAttribute('aria-selected','false');
      selected=index;
      const next=choices.children[selected];
      if(!next){filter.removeAttribute('aria-activedescendant');return;}
      next.setAttribute('aria-selected','true');
      filter.setAttribute('aria-activedescendant',next.id);
      if(scroll)next.scrollIntoView({block:'nearest'});
    }
    function draw(){
      const query=filter.value.trim().toLocaleLowerCase();
      filtered=entries.filter(entry=>{
        if(!query)return true;
        entry.search??=[entry.question.toLocaleLowerCase(),entry.answer.toLocaleLowerCase()];
        return entry.search.some(text=>text.includes(query));
      });
      title.textContent=words().questionsCount.replace('{{n}}',query?filtered.length+' / '+entries.length:entries.length);
      const nodes=filtered.map((entry,i)=>{
        const option=el('div','question-option');option.id='question-option-'+entry.index;
        option.setAttribute('role','option');option.setAttribute('aria-selected','false');
        const index=el('span','question-index',String(entry.index+1).padStart(2,'0'));
        const body=el('div','question-option-body');
        const label=query?entry.question:entry.preview;
        body.append(excerpt(el('span','question-prompt'),label,query,120));
        if(entry.answer)body.append(excerpt(el('span','question-answer'),entry.answer,query));
        if(entry.index===anchor){index.classList.add('current');option.setAttribute('aria-current','true');}
        option.append(index,body);
        option.onpointermove=()=>{if(selected!==i)select(i,false);};
        option.onmousedown=e=>e.preventDefault();
        option.onclick=()=>goto(entry);
        return option;
      });
      choices.replaceChildren(...nodes);empty.hidden=nodes.length>0;
      const current=query?-1:filtered.findIndex(entry=>entry.index===anchor);
      select(!nodes.length?-1:current<0?0:current);
    }
    function indexMessages(){
      if(!chat||trigger.hidden)return;
      const rows=list.querySelectorAll('.turn.user');
      const top=list.getBoundingClientRect().top;
      anchor=0;entries=[];
      for(const [index,message] of chat.messages.entries()){
        if(message.role!=='user')continue;
        const row=rows[entries.length];if(!row)continue;
        const next=chat.messages[index+1];
        const answer=next?.role==='assistant'?next.text||'':'';
        const plain=answer.includes('cindy-ui')?globalThis.CindyRichAnswer.text(answer):answer;
        const linked=globalThis.CindyChatView.answeredQuestion(message,chat.messages[index-1]);
        const said=globalThis.CindySessionLink?.plain(message.text||'')??message.text;
        const question=linked?clean(linked.question+' · '+linked.answer):clean(said);
        const preview=linked?question:globalThis.CindyQuotes.promptPreviewLine(said,true)||question;
        if(row.getBoundingClientRect().top<=top+40)anchor=entries.length;
        entries.push({index:entries.length,row,question,preview,answer:readable(plain)});
      }
      if(globalThis.CindyReadingPosition.atBottom(list))anchor=entries.length-1;
    }
    function show(){
      if(!chat||trigger.hidden)return;
      indexMessages();
      filter.value='';pane.showPopover();trigger.setAttribute('aria-expanded','true');
      filter.focus({preventScroll:true});draw();
    }
    filter.addEventListener('input',event=>{if(!event.isComposing)draw();});
    filter.addEventListener('compositionend',draw);
    pane.addEventListener('keydown',event=>{
      if(event.isComposing||event.keyCode===229)return;
      if(event.key==='Escape'){
        event.preventDefault();event.stopPropagation();
        if(filter.value){filter.value='';filter.focus();draw();}else dismiss();
        return;
      }
      if(event.target!==filter)return;
      if(event.key==='Enter'){
        event.preventDefault();event.stopPropagation();
        if(!event.repeat)goto(filtered[selected]);
      }else if(event.key==='ArrowUp'||event.key==='ArrowDown'){
        event.preventDefault();event.stopPropagation();
        if(filtered.length)select((selected+(event.key==='ArrowUp'?-1:1)+filtered.length)%filtered.length);
      }
    });
    pane.addEventListener('beforetoggle',event=>{
      if(event.newState==='closed'){
        trigger.setAttribute('aria-expanded','false');
        entries=[];filtered=[];selected=-1;
        choices.replaceChildren();filter.value='';
      }
    });
    pane.addEventListener('focusout',()=>queueMicrotask(()=>{
      if(isOpen()&&!pane.contains(document.activeElement)&&document.activeElement!==trigger)hide();
    }));
    close.onclick=dismiss;
    trigger.onmousedown=e=>{focusBefore=document.activeElement;e.preventDefault();};
    trigger.popoverTargetElement=pane;
    trigger.popoverTargetAction='show';
    trigger.onclick=e=>{e.preventDefault();if(!e.detail)focusBefore=trigger;if(isOpen())dismiss();else show();};
    function update(next){
      if(next?.id!==chat?.id)hide();
      const previous=chat;
      chat=next;
      if(isOpen()&&!globalThis.CindyChatView.sameSnapshot(previous?.messages,next?.messages)){
        queueMicrotask(()=>{
          if(!isOpen()||next!==chat)return;
          const at=choices.scrollTop,entry=filtered[selected];
          indexMessages();draw();
          const match=filtered.findIndex(item=>item.row===entry?.row);
          if(match>=0){select(match,false);choices.scrollTop=at;}
        });
      }
      const count=chat?.messages.filter(item=>item.role==='user').length||0;
      trigger.hidden=count<4||list.hidden;
      if(trigger.hidden){hide();return;}
      const copy=words();
      const name=copy.questionsCount.replace('{{n}}',count);
      trigger.setAttribute('aria-label',name);trigger.title=name;
      total.textContent=String(count);if(!isOpen())title.textContent=name;
      pane.setAttribute('aria-label',copy.questionNav);
      choices.setAttribute('aria-label',copy.questionNav);
      close.setAttribute('aria-label',copy.closeNav);close.title=copy.closeNav;
      filter.placeholder=copy.findTurn;filter.setAttribute('aria-label',copy.findTurn);
      empty.textContent=copy.noTurn;
    }
    return {update,hide,isOpen};
  }
  globalThis.CindyQuestionNav={create};
})();
