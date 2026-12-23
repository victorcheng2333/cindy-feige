'use strict';
// References to Cindy tasks (cindy://session/…) in questions and answers, shown as the app shows them:
// a pill with the task's title that opens that task, or a quote pill for one message of it.
(()=>{
  const TEXT={zh:{task:'某个任务',message:'引用的消息',open:'在 Cindy 中打开：{{title}}'},en:{task:'A session',message:'Quoted message',open:'Open in Cindy: {{title}}'}};
  const ICONS={
    task:'<path d="m15 10 5 5-5 5"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/>',
    message:'<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 12a2 2 0 0 0 2-2V8H8"/><path d="M14 12a2 2 0 0 0 2-2V8h-2"/>',
  };
  const config={open:null,title:null,locale:'en'},titles=new Map();
  const words=()=>TEXT[/^zh/.test(config.locale)?'zh':'en'];
  const escape=text=>String(text??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const parse=href=>globalThis.CindyQuotes?.parseSessionDeepLinkHref(String(href||''))||null;
  const keyOf=target=>(target.deviceId||'')+'\n'+target.sessionId;

  // Where a text refers to tasks: [title](cindy://session/…), or the link by itself.
  function find(text){
    const core=globalThis.CindyQuotes,found=[];
    if(!core||!text.includes('://session/'))return found;
    let from=0;
    for(const match of text.matchAll(new RegExp(core.SESSION_DEEP_LINK_RE_SOURCE,'g'))){
      const href=match[0].replace(/[.,;:!?]+$/,''),end=match.index+href.length;
      if(match.index<from||!parse(href))continue;
      const open=text.slice(match.index-2,match.index)===']('&&text[end]===')'?core.findMarkdownLabelStart(text,match.index-2):-1;
      const titled=open>=from,label=titled?core.unescapeMarkdownLabelBrackets(text.slice(open+1,match.index-2)).trim():'';
      found.push({start:titled?open:match.index,end:titled?end+1:end,href,label:label===href?'':label});
      from=found.at(-1).end;
    }
    return found;
  }
  function shown(href,label){
    const target=parse(href),given=String(label||'').replace(/\s+/g,' ').trim(),title=target&&titles.get(keyOf(target));
    if(target?.messageClientId)return {target,label:given||words().message,title:title||given||words().message};
    return {target,label:given||title||words().task,title:given||title||words().task,wanted:!given&&!title};
  }
  const picture=target=>`<svg class="session-link-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[target.messageClientId?'message':'task']}</svg>`;
  function html(href,label){
    const {target,label:name,title,wanted}=shown(href,label);if(!target)return escape(label||href);
    if(wanted)queueMicrotask(()=>void lookUp(href,target));
    // Not a button element: like the app's pill, its words belong to the text around it when that is quoted.
    return `<span class="session-link" role="button" tabindex="0" data-session-link="${escape(href)}"${wanted?' data-untitled':''} title="${escape(words().open.replace('{{title}}',()=>title))}">${picture(target)}<span class="session-link-text">${escape(name)}</span></span>`;
  }
  // In a box being written in, the pill stands for the words it was made from and does not open. A link
  // without a title is asked about even when the title is known: the words change only after the box is set.
  function draft({href,label,words}){
    const {target,label:name,title}=shown(href,label),untitled=!label&&!target.messageClientId;
    if(untitled)queueMicrotask(()=>void lookUp(href,target));
    return `<span class="session-link" contenteditable="false" data-session-link="${escape(href)}" data-words="${escape(words)}"${untitled?' data-untitled':''} title="${escape(title)}">${picture(target)}<span class="session-link-text">${escape(name)}</span></span>`;
  }
  function node(href,label){const box=document.createElement('template');box.innerHTML=html(href,label);return box.content.firstChild;}
  // The words alone, for places that show one plain line.
  function plain(text){
    let out='',from=0;
    for(const link of find(text)){out+=text.slice(from,link.start)+shown(link.href,link.label).label;from=link.end;}
    return out+text.slice(from);
  }

  // A link that came without a title takes the task's own once Cindy says what it is.
  async function lookUp(href,target){
    const key=keyOf(target);if(titles.get(key)){name(key);return;}
    if(titles.has(key)||!config.title)return;
    titles.set(key,'');
    const title=await Promise.resolve(config.title(href)).catch(()=>'');
    if(typeof title!=='string'||!title.trim()){setTimeout(()=>{if(!titles.get(key))titles.delete(key);},60000);return;}
    titles.set(key,title.trim());name(key);
  }
  function name(key){
    const title=titles.get(key);
    for(const link of document.querySelectorAll('.session-link[data-untitled]')){
      const href=link.dataset.sessionLink,other=parse(href);if(!other||keyOf(other)!==key)continue;
      if(link.dataset.words===undefined){link.replaceWith(node(href,''));continue;}
      // Changed in place, so undo still knows the pill it put in; the words take the title as the app's do.
      link.querySelector('.session-link-text').textContent=link.title=title;delete link.dataset.untitled;
      const label=title.replace(/[[\]\\]/g,' ').replace(/@/g,'＠').replace(/\s+/g,' ').trim();
      if(label)link.dispatchEvent(new CustomEvent('session-link-titled',{bubbles:true,detail:`[${label}](${href})`}));
    }
  }
  const linkOf=event=>event.target instanceof Element?event.target.closest('.session-link:not([data-words])'):null;
  document.addEventListener('click',event=>{const link=linkOf(event);if(link&&getSelection().isCollapsed)config.open?.(link.dataset.sessionLink);});
  document.addEventListener('keydown',event=>{
    const link=linkOf(event);if(!link||event.key!=='Enter'&&event.key!==' '||event.isComposing)return;
    event.preventDefault();if(!event.repeat)config.open?.(link.dataset.sessionLink);
  });
  globalThis.CindySessionLink={configure:values=>Object.assign(config,values),parse,find,html,draft,node,plain};
})();
