// The side panel's question box: plain text with quotes and links to Cindy tasks sitting inside it, as in
// the app. It answers to the parts of a textarea the panel uses (value, selectionStart, setSelectionRange,
// placeholder…); value is the words alone, a task link among them written out, and quotes says where in
// them each quote sits.
(()=>{
  // After each quote there is always a spot for the caret, which value leaves out.
  const GAP='\u200b';
  const words=text=>text.replaceAll(GAP,'');
  const isChip=node=>node?.nodeType===1&&node.dataset.quoteId!==undefined;
  const isLink=node=>node?.nodeType===1&&node.dataset.words!==undefined;
  const escape=text=>text.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
  const linksIn=text=>globalThis.CindySessionLink?.find(text)||[];
  // The text as the box holds it, its task links as pills with a caret spot after each.
  function pieces(text,links=linksIn(text)){
    const out=[];let from=0,gap='';
    for(const link of links){
      out.push({text:gap+text.slice(from,link.start)},{pill:globalThis.CindySessionLink.draft({...link,words:text.slice(link.start,link.end)})});
      from=link.end;gap=GAP;
    }
    return [...out,{text:gap+text.slice(from)}].filter(p=>p.pill||p.text);
  }
  function nodeOf({text,pill}){
    if(!pill)return document.createTextNode(text);
    const holder=document.createElement('template');holder.innerHTML=pill;return document.importNode(holder.content,true).firstChild;
  }

  function create(box,{onRemove=()=>{},onRestore=()=>{},onTitled=()=>{},steady=()=>false}={}){
    let saved=null,pressed=false,disabled=false,readOnly=false,maxLength=4000,known=new Set();
    const editable=()=>{box.contentEditable=disabled||readOnly?'false':'plaintext-only';box.setAttribute('aria-disabled',String(disabled));box.tabIndex=disabled?-1:0;};
    box.setAttribute('role','textbox');box.setAttribute('aria-multiline','true');box.classList.add('composer-input');editable();

    function parts(){
      const list=[];
      const visit=parent=>{for(const node of parent.childNodes){
        if(isChip(node))list.push({chip:node,text:''});
        else if(isLink(node))list.push({chip:node,link:true,text:node.dataset.words});
        else if(node.nodeType===3)list.push({node,text:words(node.data)});
        else if(node.nodeName==='BR')list.push({node,text:'\n'});
        else visit(node);
      }};
      visit(box);
      let at=0;for(const part of list){part.at=at;at+=part.text.length;}
      return list;
    }
    // A line break that ends the box only opens the empty line after it once another follows.
    const textOf=list=>list.map(p=>p.text).join('').replace(/\n$/,'');
    const value=()=>textOf(parts());
    const quoted=list=>list.filter(p=>p.chip&&!p.link);
    const chips=()=>quoted(parts()).map(p=>p.chip);
    const placeOf=node=>[...node.parentNode.childNodes].indexOf(node);
    const holds=range=>!!range&&box.contains(range.startContainer)&&box.contains(range.endContainer);
    const selected=()=>{const s=getSelection();return s.rangeCount&&holds(s.getRangeAt(0))?s.getRangeAt(0):null;};
    const caret=()=>selected()||(holds(saved)?saved:null);

    function offsetOf(node,offset){
      const point=document.createRange();point.setStart(node,offset);let at=0;
      for(const part of parts()){
        if(part.node===node&&node.nodeType===3)return at+words(node.data.slice(0,offset)).length;
        const own=part.chip||part.node;
        if(point.comparePoint(own.parentNode,placeOf(own))>=0)return at;
        at+=part.text.length;
      }
      return at;
    }
    // The caret spot for an offset in the words, after any quote that sits there; never inside a link.
    function spot(offset){
      let found=null;
      for(const part of parts()){
        if(part.at>offset)break;
        if(part.link&&offset>part.at)found=[part.chip.parentNode,placeOf(part.chip)+1];
        if(part.node?.nodeType!==3||offset>part.at+part.text.length)continue;
        let index=0,left=offset-part.at;const data=part.node.data;
        while(index<data.length&&(left>0||data[index]===GAP)){if(data[index]!==GAP)left--;index++;}
        found=[part.node,index];
      }
      return found||[box,offset>0?box.childNodes.length:0];
    }
    const rangeAt=(start,end=start)=>{const r=document.createRange();r.setStart(...start);r.setEnd(...end);return r;};
    function choose(range){
      saved=range;
      if(document.activeElement===box){const s=getSelection();s.removeAllRanges();s.addRange(range.cloneRange());}
    }
    function refresh(){
      known=new Set(chips().map(c=>c.dataset.quoteId));
      box.toggleAttribute('data-empty',!value()&&!known.size);
    }
    const tail=text=>text.endsWith('\n')?text+'\n':text;
    function setValue(text){
      const kept=chips();
      box.replaceChildren(...kept.flatMap(c=>[c,document.createTextNode(GAP)]),...pieces(tail(text)).map(nodeOf));
      choose(rangeAt(spot(text.length)));refresh();
    }
    function insertQuote(chip,at){
      chip.contentEditable='false';
      const here=Number.isInteger(at)?rangeAt(spot(Math.min(at,value().length))):caret()?.cloneRange()||rangeAt(spot(value().length));
      here.collapse(false);here.insertNode(chip);
      const gap=document.createTextNode(GAP);chip.after(gap);
      for(const near of [chip.previousSibling,gap.nextSibling])if(near?.nodeType===3&&!near.data)near.remove();
      if(!Number.isInteger(at))choose(rangeAt([gap,1]));
      refresh();
      const low=chip.getBoundingClientRect().bottom-box.getBoundingClientRect().bottom;if(low>0)box.scrollTop+=low;
    }
    function removeQuote(id){
      const chip=chips().find(c=>c.dataset.quoteId===id);if(!chip)return;
      const next=chip.nextSibling;chip.remove();
      if(next?.nodeType===3&&next.data.startsWith(GAP)){if(next.data.length===1&&next.previousSibling)next.remove();else next.deleteData(0,1);}
      refresh();
    }
    // The quote right beside the caret, with nothing but caret spots between them.
    function beside(back){
      const range=selected();if(!range?.collapsed)return null;
      let {startContainer:node,startOffset:offset}=range;
      if(node.nodeType===3){
        if(words(back?node.data.slice(0,offset):node.data.slice(offset)))return null;
        node=back?node.previousSibling:node.nextSibling;
      }else node=node.childNodes[back?offset-1:offset];
      while(node?.nodeType===3&&!words(node.data))node=back?node.previousSibling:node.nextSibling;
      return isChip(node)||isLink(node)?node:null;
    }
    // Through the browser's own editing, so undo brings the link back and takes a pasted one out.
    function removeLink(link){
      const next=link.nextSibling;
      choose(rangeAt([link.parentNode,placeOf(link)],next?.nodeType===3&&next.data.startsWith(GAP)?[next,1]:[link.parentNode,placeOf(link)+1]));
      document.execCommand('delete');
    }
    function insertLinks(text,links){
      const range=selected(),end=(range?offsetOf(range.startContainer,range.startOffset):0)+text.length;
      box.contentEditable='true';
      try{document.execCommand('insertHTML',false,pieces(text,links).map(p=>p.pill||escape(p.text)).join(''));}finally{editable();}
      // The browser may leave the caret before a pill that cannot be selected.
      choose(rangeAt(spot(end)));
    }

    document.addEventListener('selectionchange',()=>{const range=selected();if(range)saved=range.cloneRange();});
    box.addEventListener('pointerdown',()=>{pressed=true;setTimeout(()=>{pressed=false;},0);});
    // The keyboard comes back to where the caret was, or to the end.
    const settle=()=>{if(document.activeElement===box)choose(holds(saved)?saved:rangeAt(spot(value().length)));};
    box.addEventListener('focus',()=>{if(!pressed)settle();});
    box.addEventListener('keydown',event=>{
      if(event.isComposing||event.keyCode===229||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey)return;
      const back=event.key==='Backspace'||event.key==='ArrowLeft';
      if(!back&&event.key!=='Delete'&&event.key!=='ArrowRight')return;
      const chip=beside(back);if(!chip)return;
      event.preventDefault();event.stopImmediatePropagation();
      if(event.key==='Backspace'||event.key==='Delete'){if(isLink(chip))removeLink(chip);else onRemove(chip.dataset.quoteId);}
      else choose(back?rangeAt([chip.parentNode,placeOf(chip)]):rangeAt(chip.nextSibling?.nodeType===3?[chip.nextSibling,1]:[chip.parentNode,placeOf(chip)+1]));
    });
    // Puts in as much of the text as there is room for, unless the browser can do it all by itself.
    function take(event,text,links=[]){
      const range=selected(),taken=range?offsetOf(range.endContainer,range.endOffset)-offsetOf(range.startContainer,range.startOffset):0;
      const room=Math.max(0,maxLength-value().length+taken);
      if(!links.length&&text.length<=room)return;
      event.preventDefault();
      // A link that does not fit whole would name another task.
      const cut=links.find(link=>link.start<room&&link.end>room)?.start??room;
      const part=text.slice(0,cut).replace(/[\uD800-\uDBFF]$/,''),whole=links.filter(link=>link.end<=cut);
      if(whole.length)insertLinks(part,whole);
      else if(part)document.execCommand('insertText',false,part);
    }
    box.addEventListener('paste',event=>{
      if(disabled||readOnly)return;
      const text=(event.clipboardData?.getData('text/plain')||'').replace(/\r\n?/g,'\n'),links=linksIn(text);
      if(links.length)take(event,text,links);
    });
    box.addEventListener('beforeinput',event=>{
      if(event.isComposing||!event.inputType.startsWith('insert')||event.inputType==='insertCompositionText')return;
      const text=event.data??event.dataTransfer?.getData('text/plain')??(/^insert(?:LineBreak|Paragraph)$/.test(event.inputType)?'\n':'');
      take(event,text,event.inputType==='insertFromDrop'?linksIn(text):[]);
    });
    box.addEventListener('session-link-titled',event=>{
      if(disabled||readOnly||steady())return;
      event.target.dataset.words=event.detail;onTitled();
    });
    // Quotes typed over or cut leave the question; one brought back by undo joins it again.
    box.addEventListener('input',()=>{
      const before=known,now=chips(),ids=new Set(now.map(c=>c.dataset.quoteId));refresh();
      for(const id of before)if(!ids.has(id))onRemove(id,{typed:true});
      for(const chip of now)if(!before.has(chip.dataset.quoteId))onRestore(chip);
    });
    for(const type of ['copy','cut'])box.addEventListener(type,event=>{
      const range=selected();if(!range||range.collapsed)return;
      event.preventDefault();event.clipboardData.setData('text/plain',parts().map(p=>p.text).join('').slice(offsetOf(range.startContainer,range.startOffset),offsetOf(range.endContainer,range.endOffset)));
      if(type==='cut'&&!disabled&&!readOnly)document.execCommand('delete');
    });

    const focus=box.focus.bind(box);
    Object.defineProperties(box,{
      value:{get:value,set:text=>setValue(String(text??''))},
      disabled:{get:()=>disabled,set:on=>{if(disabled!==!!on){disabled=!!on;editable();}}},
      readOnly:{get:()=>readOnly,set:on=>{if(readOnly!==!!on){readOnly=!!on;editable();}}},
      maxLength:{get:()=>maxLength,set:n=>{maxLength=Number(n)||maxLength;}},
      placeholder:{get:()=>box.dataset.placeholder||'',set:text=>{box.dataset.placeholder=text;}},
      selectionStart:{get:()=>{const r=caret();return r?offsetOf(r.startContainer,r.startOffset):value().length;}},
      selectionEnd:{get:()=>{const r=caret();return r?offsetOf(r.endContainer,r.endOffset):value().length;}},
      setSelectionRange:{value:(start,end=start)=>choose(rangeAt(spot(start),spot(end)))},
      focus:{value:options=>{focus(options);settle();}},
      chips:{get:chips},
      quotes:{get:()=>{const length=value().length;return quoted(parts()).map(p=>({id:p.chip.dataset.quoteId,at:Math.min(p.at,length)}));}},
      insertQuote:{value:insertQuote},
      removeQuote:{value:removeQuote},
      refreshQuotes:{value:refresh},
      clear:{value:()=>{box.replaceChildren();saved=null;refresh();}},
    });
    refresh();
    return box;
  }
  globalThis.CindyComposerInput={create};
})();
