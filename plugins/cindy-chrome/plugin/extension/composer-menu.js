'use strict';
// The list that opens above the side panel's composer: quick prompts (typed "/" or picked from the
// + button), permissions, projects, and the tabs that can be added to a question. One list at a time,
// driven by the keyboard from the text box (or its own search input) or by the pointer.
(()=>{
  const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  // The text box points screen readers at the highlighted row, so arrowing through the list is announced.
  function create({host,anchor,input,onClose=()=>{}}){
    // The button that opened the list counts as part of it: pressing it again closes the list instead of
    // the outside press closing it and the click opening it again.
    let allItems=[],items=[],active=-1,title='',open=false,emptyText='',trigger=anchor,revision=0,completeOnTab=false;
    let searchCfg=null,query='',searchBox=null,listHost=null;
    const selectable=()=>items.map((item,index)=>item.heading||item.disabled?-1:index).filter(i=>i>=0);
    function visibleItems(){
      const q=query.trim().toLowerCase();
      if(!q||!searchCfg)return allItems;
      return allItems.filter(item=>item.filterable&&String(item.searchText||item.label||'').toLowerCase().includes(q));
    }
    function paintList(){
      if(!listHost)return;
      listHost.replaceChildren();
      items=visibleItems();
      const list=selectable();
      if(!list.includes(active))active=list[0]??-1;
      if(!items.length){
        const msg=query.trim()&&searchCfg?.emptyText?searchCfg.emptyText:emptyText;
        if(msg)listHost.append(el('div','menu-empty',msg));
      }
      items.forEach((item,index)=>{
        if(item.heading){const h=el('div','menu-title',item.heading);h.setAttribute('role','presentation');listHost.append(h);return;}
        const row=el('button','menu-item'+(index===active?' active':'')+(item.checked?' checked':''));row.type='button';row.dataset.index=String(index);row.id=host.id+'-option-'+index;row.setAttribute('role','option');
        row.setAttribute('aria-selected',String(index===active));if(item.disabled)row.disabled=true;if(item.title)row.title=item.title;
        const mark=el('span','menu-icon');if(item.icon)mark.append(item.icon());
        const text=el('span','menu-text');text.append(el('span','menu-label',item.label));if(item.hint)text.append(el('span','menu-hint',item.hint));
        row.append(mark,text);if(item.trailing)row.append(item.trailing());
        // Keep the text box (or search input) focused: the list is an extension of it.
        row.addEventListener('mousedown',e=>e.preventDefault());
        row.onclick=()=>choose(index);
        row.onpointermove=()=>{host.classList.add('engaged');if(active!==index&&!item.disabled){active=index;markActive();}};
        listHost.append(row);
      });
      announce();
    }
    function paint(){
      host.replaceChildren();
      searchBox=null;
      if(title){const t=el('div','menu-title',title);t.setAttribute('role','presentation');host.append(t);}
      if(searchCfg){
        const wrap=el('div','menu-search-wrap');
        searchBox=el('input','menu-search');searchBox.type='search';searchBox.placeholder=searchCfg.placeholder||'';
        searchBox.setAttribute('aria-label',searchCfg.placeholder||'');searchBox.value=query;
        searchBox.oninput=()=>{query=searchBox.value;active=-1;paintList();};
        searchBox.onkeydown=e=>{
          if(e.isComposing||e.keyCode===229)return;
          if(e.key==='Escape'){
            e.preventDefault();e.stopPropagation();
            if(query){query='';searchBox.value='';active=-1;paintList();}
            else{close();input?.focus();}
            return;
          }
          if(e.key==='ArrowDown'){e.preventDefault();move(1);return;}
          if(e.key==='ArrowUp'){e.preventDefault();move(-1);return;}
          if(e.key==='Enter'){e.preventDefault();choose();}
        };
        wrap.append(searchBox);host.append(wrap);
      }
      listHost=el('div','menu-list');
      host.append(listHost);
      paintList();
      host.hidden=!open;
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
    function show(next){
      revision++;completeOnTab=next.completeOnTab===true;
      if(trigger!==(next.trigger||anchor))trigger?.setAttribute('aria-expanded','false');
      allItems=next.items||[];title=next.title||'';emptyText=next.empty||'';open=true;trigger=next.trigger||anchor;
      searchCfg=next.search||null;query=searchCfg&&next.keepQuery?query:'';
      host.classList.toggle('compact',next.compact===true);
      host.classList.toggle('align-end',next.align==='end');
      host.classList.remove('engaged');
      items=visibleItems();
      const list=selectable();active=list.includes(next.active)?next.active:list[0]??-1;
      trigger?.setAttribute('aria-expanded','true');paint();
      host.scrollTop=0;
      if(searchBox&&next.focusSearch!==false)setTimeout(()=>{if(open&&searchBox?.isConnected)searchBox.focus({preventScroll:true});},0);
      else if(active>0)host.querySelector('.menu-item.active')?.scrollIntoView({block:'nearest'});
    }
    function close(){if(!open)return;revision++;open=false;allItems=[];items=[];active=-1;query='';searchCfg=null;searchBox=null;listHost=null;host.hidden=true;host.classList.remove('align-end');host.replaceChildren();trigger?.setAttribute('aria-expanded','false');announce();onClose();}
    function move(step){const list=selectable();if(!list.length)return;host.classList.add('engaged');const at=list.indexOf(active);active=list[(at+step+list.length)%list.length];markActive();}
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
