'use strict';
// The list that opens above the side panel's composer: quick prompts (typed "/" or picked from the
// + button) and the tabs that can be added to a question. One list at a time, driven by the keyboard
// from the text box or by the pointer. It only renders what it is given; the panel owns the data.
(()=>{
  const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  // The text box points screen readers at the highlighted row, so arrowing through the list is announced.
  function create({host,anchor,input,onClose=()=>{}}){
    // The button that opened the list counts as part of it: pressing it again closes the list instead of
    // the outside press closing it and the click opening it again.
    let items=[],active=-1,title='',open=false,emptyText='',trigger=anchor,revision=0,completeOnTab=false;
    function paint(){
      host.replaceChildren();
      if(title){const t=el('div','menu-title',title);t.setAttribute('role','presentation');host.append(t);}
      if(!items.length&&emptyText)host.append(el('div','menu-empty',emptyText));
      items.forEach((item,index)=>{
        if(item.heading){const h=el('div','menu-title',item.heading);h.setAttribute('role','presentation');host.append(h);return;}
        const row=el('button','menu-item'+(index===active?' active':'')+(item.checked?' checked':''));row.type='button';row.dataset.index=String(index);row.id=host.id+'-option-'+index;row.setAttribute('role','option');
        row.setAttribute('aria-selected',String(index===active));if(item.disabled)row.disabled=true;
        const mark=el('span','menu-icon');if(item.icon)mark.append(item.icon());
        const text=el('span','menu-text');text.append(el('span','menu-label',item.label));if(item.hint)text.append(el('span','menu-hint',item.hint));
        row.append(mark,text);if(item.trailing)row.append(item.trailing());
        // Keep the text box focused: the list is an extension of it.
        row.addEventListener('mousedown',e=>e.preventDefault());
        row.onclick=()=>choose(index);
        row.onpointermove=()=>{if(active!==index&&!item.disabled){active=index;markActive();}};
        host.append(row);
      });
      host.hidden=!open;announce();
    }
    function announce(){
      if(!input)return;
      input.setAttribute('aria-expanded',String(open));
      if(open&&active>=0)input.setAttribute('aria-activedescendant',host.id+'-option-'+active);else input.removeAttribute('aria-activedescendant');
    }
    function markActive(){
      for(const row of host.querySelectorAll('.menu-item')){const on=Number(row.dataset.index)===active;row.classList.toggle('active',on);row.setAttribute('aria-selected',String(on));if(on)row.scrollIntoView?.({block:'nearest'});}
      announce();
    }
    const selectable=()=>items.map((item,index)=>item.heading||item.disabled?-1:index).filter(i=>i>=0);
    function show(next){
      revision++;completeOnTab=next.completeOnTab===true;
      if(trigger!==(next.trigger||anchor))trigger?.setAttribute('aria-expanded','false');
      items=next.items||[];title=next.title||'';emptyText=next.empty||'';open=true;trigger=next.trigger||anchor;
      host.classList.toggle('compact',next.compact===true);
      const list=selectable();active=list.includes(next.active)?next.active:list[0]??-1;
      trigger?.setAttribute('aria-expanded','true');paint();
      host.scrollTop=0;
      if(active>0)host.querySelector('.menu-item.active')?.scrollIntoView({block:'nearest'});
    }
    function close(){if(!open)return;revision++;open=false;items=[];active=-1;host.hidden=true;host.replaceChildren();trigger?.setAttribute('aria-expanded','false');announce();onClose();}
    function move(step){const list=selectable();if(!list.length)return;const at=list.indexOf(active);active=list[(at+step+list.length)%list.length];markActive();}
    function choose(index=active){const item=items[index];if(!item||item.heading||item.disabled)return false;item.run();return true;}
    // Keys from the text box while the list is open; true means the key was used.
    function key(event){
      if(!open||event.isComposing||event.keyCode===229)return false;
      if(event.key==='Tab'&&(event.shiftKey||!completeOnTab)){close();return false;}
      if(event.key==='ArrowDown'){move(1);return true;}
      if(event.key==='ArrowUp'){move(-1);return true;}
      if(event.key==='Escape'){close();return true;}
      if((event.key==='Enter'&&!event.shiftKey)||event.key==='Tab')return choose();
      return false;
    }
    document.addEventListener('pointerdown',e=>{if(open&&!host.contains(e.target)&&!trigger?.contains(e.target))close();},true);
    return {show,close,key,get isOpen(){return open;},get revision(){return revision;}};
  }
  globalThis.CindyComposerMenu={create};
})();
