'use strict';
(()=>{
  function mount({view,it,box,actions,copy,el,icon,button,answer,locked}){
    const questions=it.questions;
    const previous=view.response;
    if(!previous||previous.ref!==it.ref||!globalThis.CindyChatView.sameSnapshot(previous.questions,questions)){
      view.response={ref:it.ref,questions,at:0,answers:questions.map(()=>({choices:new Set(),text:''}))};
    }
    const state=view.response;
    const complete=entry=>entry.choices.size>0||!!entry.text.trim();
    const part=el('div','waiting-question'),count=el('span','waiting-count');
    part.setAttribute('aria-live','polite');
    box.classList.add('question-card');
    box.querySelector('.waiting-head').append(count);
    box.append(part);
    const previousButton=button(copy.backQuestion,'waiting-action',()=>go(state.at-1));
    const submit=button(copy.submitAnswer,'waiting-action primary',()=>{
      if(locked||submit.disabled)return;
      if(state.at<questions.length-1){go(state.at+1);return;}
      const missing=state.answers.findIndex(entry=>!complete(entry));
      if(missing>=0){go(missing);return;}
      const answers=state.answers.map(entry=>({
        choices:[...entry.choices],...(entry.text.trim()?{text:entry.text.trim()}:{}),
      }));
      submit.disabled=true;
      if(!answer({kind:'question',answers}))submit.disabled=false;
    });
    submit.dataset.act='submit';
    submit.setAttribute('aria-keyshortcuts','Enter');
    actions.append(previousButton,submit);
    function go(index){
      if(locked||index<0||index>=questions.length)return;
      state.at=index;
      show();
      box.tabIndex=-1;
      box.focus({preventScroll:true});
      box.scrollIntoView({block:'nearest'});
    }
    function show(){
      const q=questions[state.at],entry=state.answers[state.at];
      const numbered=q.options.length<=9;
      const label=state.at===questions.length-1?copy.submitAnswer:copy.nextQuestion;
      const key=el('kbd','waiting-kbd','Enter');key.setAttribute('aria-hidden','true');
      submit.replaceChildren(el('span','waiting-label',label),key);
      submit.setAttribute('aria-label',label);
      previousButton.hidden=state.at===0;
      count.hidden=questions.length===1;
      count.textContent=(state.at+1)+' / '+questions.length;
      part.replaceChildren();
      const subtitle=[q.header,q.multiSelect&&copy.multiSelect].filter(Boolean).join(' · ');
      if(subtitle)part.append(el('div','waiting-subject',subtitle));
      part.append(el('div','waiting-ask',q.question));
      const options=el('div','waiting-options');
      options.setAttribute('role',q.multiSelect?'group':'radiogroup');
      options.setAttribute('aria-label',q.question);
      const own=el('textarea','waiting-input');
      own.rows=1;own.maxLength=4000;own.placeholder=copy.answerPlaceholder;
      own.setAttribute('aria-label',copy.answerPlaceholder);
      own.disabled=locked;own.value=entry.text;
      const update=()=>{
        for(const option of options.children){
          const selected=entry.choices.has(option.dataset.label);
          option.classList.toggle('on',selected);
          option.setAttribute('aria-checked',String(selected));
        }
        submit.disabled=locked||!complete(entry);
      };
      for(const [index,choice] of q.options.entries()){
        const option=el('button','waiting-option');
        option.type='button';option.disabled=locked;option.dataset.label=choice.label;
        option.setAttribute('role',q.multiSelect?'checkbox':'radio');
        option.setAttribute('aria-label',choice.label);
        const content=el('span','waiting-copy');
        content.append(el('span','waiting-option-label',choice.label));
        if(choice.description){
          content.append(el('span','waiting-description',choice.description));
          option.setAttribute('aria-description',choice.description);
        }
        const mark=el('span','choice-mark');
        mark.setAttribute('aria-hidden','true');mark.append(icon('check',12,2.5));
        option.append(mark,content);
        if(numbered){
          const number=String(index+1),badge=el('kbd','waiting-num',number);
          badge.setAttribute('aria-hidden','true');option.dataset.num=number;
          option.setAttribute('aria-keyshortcuts',number);option.append(badge);
        }
        option.onclick=()=>{
          if(!q.multiSelect){
            entry.choices.clear();entry.text=own.value='';own.style.height='';
          }
          if(q.multiSelect&&entry.choices.has(choice.label))entry.choices.delete(choice.label);
          else entry.choices.add(choice.label);
          update();
        };
        option.onkeydown=e=>{
          if(e.isComposing||e.keyCode===229||e.altKey||e.metaKey||e.ctrlKey)return;
          const delta={ArrowDown:1,ArrowRight:1,ArrowUp:-1,ArrowLeft:-1}[e.key];
          if(!delta)return;
          e.preventDefault();e.stopPropagation();
          const next=options.children[(index+delta+q.options.length)%q.options.length];
          next.focus();
          if(!q.multiSelect)next.click();
        };
        options.append(option);
      }
      own.onkeydown=e=>{
        if(e.key!=='Enter'||e.shiftKey||e.isComposing||e.keyCode===229||e.repeat)return;
        e.preventDefault();e.stopPropagation();
        if(!submit.disabled)submit.click();
      };
      own.oninput=()=>{
        entry.text=own.value;
        if(!q.multiSelect&&entry.text.trim())entry.choices.clear();
        own.style.height='auto';own.style.height=own.scrollHeight+'px';update();
      };
      if(options.childElementCount)part.append(options);
      part.append(own);
      if(own.value)requestAnimationFrame(()=>{if(own.isConnected)own.style.height=own.scrollHeight+'px';});
      update();
    }
    show();
  }
  globalThis.CindyQuestionCard={mount};
})();
