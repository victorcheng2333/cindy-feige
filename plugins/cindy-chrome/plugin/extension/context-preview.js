'use strict';
(()=>{
  function create({el,iconButton,send}){
    let active=null;
    function close(){
      if(!active)return;
      const {dialog,id,timer}=active;
      active=null;
      clearTimeout(timer);
      if(id)send({type:'cancelPreview',id});
      if(dialog.open)dialog.close();
      dialog.remove();
    }
    function receive(message){
      if(!active||!active.id||message.id!==active.id||message.chatId!==active.chatId)return;
      const {body,copy,refresh}=active;
      clearTimeout(active.timer);active.id=null;
      refresh.disabled=false;
      body.removeAttribute('aria-busy');
      body.replaceChildren();
      if(message.failed||!message.pages?.length){
        body.append(el('p','preview-info',copy.previewError));
        return;
      }
      if(message.missing)body.append(el('p','preview-info',copy.previewMissing.replace('{{n}}',message.missing)));
      for(const [index,page] of message.pages.entries()){
        const section=el('details','preview-page'),summary=el('summary');
        section.dataset.kind=page.kind;
        section.open=index===0;
        const label=el('span','preview-title',page.title||page.url);
        label.title=page.title||page.url;
        const meta=[copy.briefKinds[page.kind]||copy.briefKinds.plain,copy.previewLength.replace('{{n}}',page.text.length)];
        if(page.cut)meta.push(copy.previewCut);
        summary.append(label,el('span','preview-meta',meta.join(' · ')));
        section.append(summary,el('div','preview-url',page.url),el('pre',null,page.text||copy.previewEmpty));
        body.append(section);
      }
      body.scrollTop=0;
    }
    function open(target,copy){
      close();
      const dialog=el('dialog','page-preview'),head=el('div','preview-head');
      const refresh=iconButton('icon-button','refresh',copy.previewRefresh,15);
      const dismiss=iconButton('icon-button','x',copy.previewClose,16);
      const body=el('div','preview-body');
      const state={dialog,refresh,body,copy,chatId:target.chatId};
      active=state;
      dialog.setAttribute('aria-label',copy.preview);
      head.append(el('strong',null,copy.preview),refresh,dismiss);
      body.setAttribute('aria-live','polite');
      dialog.append(head,el('p','preview-info',copy.previewHint),body);
      const load=()=>{
        const id=crypto.randomUUID();
        state.id=id;refresh.disabled=true;
        body.setAttribute('aria-busy','true');
        body.replaceChildren(el('p','preview-info',copy.previewLoading));
        const fail=()=>receive({id,chatId:target.chatId,failed:true});
        state.timer=setTimeout(()=>{send({type:'cancelPreview',id});fail();},55000);
        if(!send({type:'previewPages',id,...target}))fail();
      };
      refresh.onclick=load;
      dismiss.onclick=close;
      dialog.onclose=()=>{if(active===state)close();};
      dialog.onclick=e=>{
        if(e.target!==dialog)return;
        const r=dialog.getBoundingClientRect();
        if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close();
      };
      document.body.append(dialog);
      dialog.showModal();load();
    }
    return {open,receive,close};
  }
  globalThis.CindyPagePreview={create};
})();
