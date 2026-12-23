'use strict';
// Markdown for side panel answers, following the Cindy app's message renderer (MarkdownRenderer.tsx):
// GFM, no hard breaks on single newlines, math, highlighted code, diffs, mermaid diagrams, footnotes and
// cindy-ui blocks. Model output is untrusted: HTML is never rendered and only http(s)/mailto links
// navigate. Web pictures load as the answer shows, as in the app, without sending a referrer.
(()=>{
  const lib=globalThis.marked,core=globalThis.CindyRichCore,rich=globalThis.CindyRichAnswer,tasks=globalThis.CindySessionLink;
  const base=new URL('vendor/',document.currentScript.src).href;
  const escape=text=>String(text??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const plainText=html=>{const box=document.createElement('template');box.innerHTML=html;return box.content.textContent;};
  const safeHref=href=>{try{const u=new URL(href);return ['http:','https:','mailto:'].includes(u.protocol)?u.href:null;}catch{return null;}};
  const TEXT={
    zh:{imageLoading:'正在读取图片…',imageInCindy:'图片在 Cindy 中查看',openFile:'在 Cindy 中打开：{{path}}',picture:'图片',diagram:'流程图',close:'关闭',playVideo:'播放视频',playAudio:'播放音频',mediaLoading:'正在读取… {{percent}}%',mediaFailed:'读取失败，在 Cindy 中查看'},
    en:{imageLoading:'Loading picture…',imageInCindy:'View the picture in Cindy',openFile:'Open in Cindy: {{path}}',picture:'Picture',diagram:'Diagram',close:'Close',playVideo:'Play video',playAudio:'Play audio',mediaLoading:'Loading… {{percent}}%',mediaFailed:"Couldn't load. View in Cindy"},
  };
  const config={openTask:null,loadMedia:null,changed:null,locale:'en'};
  const words=()=>TEXT[config.locale==='zh-CN'?'zh':'en'];
  let current={blocks:[]};

  const isLocalTarget=href=>/^(xdt-file:|xdt-image:|xdt-video:|xdt-audio:|file:|cindy-media:|cindy:)/i.test(href)||/^(\/(?!\/)|~\/|\.\.?\/|[A-Za-z]:[\\/])/.test(href);
  const isHostImage=href=>/^(xdt-image:|xdt-video:|xdt-audio:|xdt-file:|file:|cindy-media:\/\/)/i.test(href)||/^(\/(?!\/)|~\/|[A-Za-z]:[\\/])/.test(href);
  const isInlineImage=href=>/^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(href);

  const AUDIO=/\.(mp3|wav|ogg|m4a|aac|flac)(?:$|[?#])/i,VIDEO=/\.(mp4|webm|mov|m4v)(?:$|[?#])/i;
  const playableKind=(href,hint)=>hint==='audio'||/^xdt-audio:/i.test(href)||AUDIO.test(href)?'audio':hint==='video'||/^xdt-video:/i.test(href)||VIDEO.test(href)?'video':null;
  const media=new Map(),requested=new Set(),progress=new Map();
  let mediaVersion=0,deferred=false,failedAt=0;
  function releaseMedia(item){
    if(item?.url?.startsWith('blob:'))URL.revokeObjectURL(item.url);
  }
  function configure(values){
    if(Object.hasOwn(values,'mediaScope')&&values.mediaScope!==config.mediaScope){
      mediaVersion++;deferred=false;
      for(const item of media.values())releaseMedia(item);
      media.clear();requested.clear();progress.clear();
      for(const dialog of document.querySelectorAll('dialog.md-lightbox,dialog.rich-answer-dialog'))dialog.close();
    }
    Object.assign(config,values);
    if(deferred&&!config.mediaPaused){
      deferred=false;
      queueMicrotask(()=>{
        for(const node of document.querySelectorAll('.md-media[data-kind=host]'))requestMedia(node.dataset.src);
        rich?.repaint();
      });
    }
  }
  const imageHtml=(src,alt)=>`<img class="md-image" src="${escape(src)}" alt="${escape(alt)}" referrerpolicy="no-referrer">`;
  function mediaBody(kind,src,alt){
    const t=words(),state=media.get(src);
    if(kind==='remote')return imageHtml(src,alt);
    if(kind==='video'||kind==='audio'){
      const direct=/^https?:\/\//i.test(src)?src:state?.url;
      if(direct){
        const autoplay=state?.autoplay===true;if(autoplay)state.autoplay=false;
        return `<${kind} class="md-${kind}" src="${escape(direct)}" controls preload="metadata"${autoplay?' autoplay':''}></${kind}>`;
      }
      if(state===null||!config.loadMedia)return `<button type="button" class="md-media-load" data-open-cindy><strong>${t.mediaFailed}</strong>${alt?`<span>${escape(alt)}</span>`:''}</button>`;
      const busy=requested.has(src),name=alt||src.split(/[\\/]/).pop();
      return `<button type="button" class="md-media-load md-play" data-play${busy?' disabled':''}><strong>▶ ${busy?t.mediaLoading.replace('{{percent}}',progress.get(src)||0):kind==='audio'?t.playAudio:t.playVideo}</strong><span>${escape(name)}</span></button>`;
    }
    if(typeof state?.url==='string')return imageHtml(state.url,alt);
    if(state===null||!config.loadMedia)return `<button type="button" class="md-media-load" data-open-cindy><strong>${t.imageInCindy}</strong>${alt?`<span>${escape(alt)}</span>`:''}</button>`;
    return `<span class="md-media-wait">${t.imageLoading}</span>`;
  }
  const mediaHtml=(kind,src,alt)=>`<span class="md-media" data-kind="${kind}" data-src="${escape(src)}" data-alt="${escape(alt)}">${mediaBody(kind,src,alt)}</span>`;
  function repaintMedia(src){
    for(const node of document.querySelectorAll('.md-media'))if(node.dataset.src===src)node.innerHTML=mediaBody(node.dataset.kind,src,node.dataset.alt);
    rich?.repaint();
    config.changed?.();
  }
  function requestMedia(src,play=false){
    if(requested.has(src)||media.has(src)||!config.loadMedia)return;
    if(config.mediaPaused&&!play){deferred=true;return;}
    const version=mediaVersion;
    requested.add(src);if(play)repaintMedia(src);
    const report=percent=>{
      if(version!==mediaVersion||progress.get(src)===percent)return;
      progress.set(src,percent);if(play)repaintMedia(src);
    };
    Promise.resolve(config.loadMedia(src,report))
      .then(found=>{
        if(version!==mediaVersion){releaseMedia(found);return;}
        if(found!==undefined)media.set(src,typeof found?.url==='string'?{url:found.url,autoplay:play}:null);
      },()=>{if(version===mediaVersion)media.set(src,null);})
      .finally(()=>{
        if(version!==mediaVersion)return;
        if(media.get(src)===null)failedAt=Date.now();
        requested.delete(src);progress.delete(src);repaintMedia(src);
      });
  }
  // What could not be read may be readable by now: Cindy was updated or restarted meanwhile.
  function retryMedia(){
    if(Date.now()-failedAt<10000)return;
    const lost=[...media].filter(([,found])=>found===null).map(([src])=>src);if(!lost.length)return;
    failedAt=Date.now();
    for(const src of lost){media.delete(src);repaintMedia(src);}
    for(const src of new Set([...document.querySelectorAll('.md-media[data-kind=host]')].map(node=>node.dataset.src)))if(lost.includes(src))requestMedia(src);
  }
  function queueMedia(src){
    const version=mediaVersion;
    queueMicrotask(()=>{if(version===mediaVersion)requestMedia(src);});
  }
  // One picture kept by Cindy, on its own: those sent with a question.
  function picture(src,alt=''){
    const box=document.createElement('template');box.innerHTML=mediaHtml('host',src,alt||words().picture);
    if(!media.has(src))queueMedia(src);
    return box.content.firstChild;
  }
  const pictureFor=src=>{
    if(/^https?:\/\//i.test(src)||isInlineImage(src))return src;
    if(!isHostImage(src))return null;
    const found=media.get(src);if(found)return found.url;if(found===null)return null;
    queueMedia(src);return undefined;
  };
  const playerFor=(src,name,hint)=>/^https?:\/\//i.test(src)||isHostImage(src)?mediaHtml(playableKind(src,hint)||'video',src,name):escape(name);

  let mermaidReady=null,mermaidId=0;
  const diagrams=new Map(),drawing=new Set();
  const dark=()=>globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches===true;
  const loadMermaid=()=>mermaidReady??=new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src=base+'mermaid.min.js';
    script.onload=()=>resolve(globalThis.mermaid);script.onerror=()=>{mermaidReady=null;reject(Error('MERMAID_UNAVAILABLE'));};
    document.head.append(script);
  });
  const diagramKey=source=>(dark()?'d':'l')+source;
  function draw(source){
    const key=diagramKey(source);if(drawing.has(key)||diagrams.has(key))return;drawing.add(key);
    loadMermaid().then(async mermaid=>{
      mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:dark()?'dark':'default',fontFamily:'inherit',suppressErrorRendering:true});
      const {svg}=await mermaid.render('cindy-mermaid-'+(++mermaidId),source);diagrams.set(key,svg);
    }).catch(()=>diagrams.set(key,null)).finally(()=>{
      drawing.delete(key);
      for(const node of document.querySelectorAll('.md-mermaid'))paintDiagram(node);
      config.changed?.();
    });
  }
  function paintDiagram(node){
    const source=node.dataset.source;if(source===undefined)return;
    const svg=diagrams.get(diagramKey(source));
    if(typeof svg==='string'){if(!node.classList.contains('drawn')){node.classList.add('drawn');node.innerHTML=`<button type="button" class="md-diagram" data-zoom-diagram aria-label="${words().diagram}">${svg}</button>`;}}
    else if(svg===undefined)draw(source);
  }

  const libraries=new Map();
  function loadResource(file){
    return new Promise((resolve,reject)=>{
      const style=file.endsWith('.css'),resource=document.createElement(style?'link':'script');
      if(style){resource.rel='stylesheet';resource.href=base+file;}
      else resource.src=base+file;
      resource.onload=resolve;
      resource.onerror=()=>{resource.remove();reject(Error('RENDER_LIBRARY_UNAVAILABLE'));};
      if(style)document.head.insertBefore(resource,document.querySelector('link[href$="sidepanel.css"]'));
      else document.head.append(resource);
    });
  }
  function library(file){
    if(!libraries.has(file)){
      libraries.set(file,loadResource(file).catch(()=>loadResource(file)).catch(error=>{
        libraries.delete(file);
        throw error;
      }));
    }
    return libraries.get(file);
  }
  let mathReady=!!globalThis.katex,codeReady=!!globalThis.CindyHighlight;
  let loadingMath=null,loadingCode=null;
  function highlight(text,lang){
    const hljs=globalThis.CindyHighlight;
    if(!codeReady||!hljs||!lang||text.length>100000||!hljs.getLanguage(lang))return escape(text);
    try{return hljs.highlight(text,{language:lang,ignoreIllegals:true}).value;}catch{return escape(text);}
  }
  function diffHtml(text){
    const lines=Array.from(core.classifyDiffLines(text.replace(/^\n+|\n+$/g,'').split('\n')));
    return `<div class="md-code md-diff"><pre><code data-lang="diff" data-raw="${escape(text)}">${lines.map(({text:line,type},i)=>`<span class="md-diff-line ${type}"><span class="md-diff-number">${i+1}</span><span class="md-diff-sign">${type==='add'?'+':type==='del'?'-':' '}</span><span class="md-diff-text">${escape(type==='ctx'?line:line.slice(1).replace(/^ /,''))||' '}</span></span>`).join('')}</code></pre></div>`;
  }
  function codeHtml(text,lang,closed){
    const name=String(lang||'').split(/\s/)[0],lower=name.toLowerCase();
    if(lower==='diff')return diffHtml(text);
    const block=`<div class="md-code"><pre><code${name?` data-lang="${escape(name)}"`:''} class="hljs">${highlight(text,lower)}</code></pre></div>`;
    return lower==='mermaid'&&closed?`<div class="md-mermaid" data-source="${escape(text)}">${block}</div>`:block;
  }
  function math(source,display){
    const katex=globalThis.katex;
    if(!katex||!mathReady){
      const tag=display?'div':'span',raw=display?'$$'+source+'$$':'$'+source+'$';
      return '<'+tag+' class="math-pending" data-math="'+escape(source)+'">'+escape(raw)+'</'+tag+'>';
    }
    const html=katex.renderToString(source,{displayMode:display,throwOnError:false,strict:'ignore',errorColor:'inherit',maxSize:20,maxExpand:200,output:'htmlAndMathml'});
    return display?`<div class="md-math">${html}</div>`:html;
  }
  function inlineMath(src){
    const open=/^\$+/.exec(src)?.[0].length||0;if(!open||open>2)return;
    const rest=src.slice(open);if(!rest||(open===1&&/^\s/.test(rest)))return;
    for(let i=0;i<rest.length;i++){
      const c=rest[i];
      if(c==='\n'||c==='`')return;
      if(c==='\\'){i++;continue;}
      if(c!=='$')continue;
      const close=/^\$+/.exec(rest.slice(i))[0].length;
      if(close!==open){i+=close-1;continue;}
      const body=rest.slice(0,i);
      if(!body.trim()||(open===1&&(/\s$/.test(body)||/^\d/.test(rest.slice(i+1)))))return;
      return {raw:src.slice(0,open+i+open),text:body.trim()};
    }
  }

  const parser=new lib.Marked({gfm:true,breaks:false,renderer:{
    html:()=> '',
    image({href,text}){
      const alt=text||'',playable=playableKind(href);
      if(playable&&(/^https?:\/\//i.test(href)||isHostImage(href)))return mediaHtml(playable,href,alt);
      if(isInlineImage(href))return imageHtml(href,alt);
      if(/^https?:\/\//i.test(href))return mediaHtml('remote',href,alt);
      if(isHostImage(href))return mediaHtml('host',href,alt);
      return escape(alt);
    },
    link({href,title,tokens}){
      const inner=this.parser.parseInline(tokens),url=safeHref(href);
      if(url)return `<a href="${escape(url)}"${title?` title="${escape(title)}"`:''} target="_blank" rel="noopener noreferrer">${inner}</a>`;
      if(!isLocalTarget(href))return inner;
      if(tasks?.parse(href)){const label=this.parser.parseInline(tokens,this.parser.textRenderer).trim();return tasks.html(href,label===href?'':plainText(label));}
      const playable=isHostImage(href)&&playableKind(href);if(playable)return mediaHtml(playable,href,this.parser.parseInline(tokens,this.parser.textRenderer));
      let path=href.replace(/^(xdt-file|file):\/\//i,'');try{path=decodeURIComponent(path);}catch{}
      return `<button type="button" class="md-file" data-open-cindy title="${escape(words().openFile.replace('{{path}}',path))}">${inner}</button>`;
    },
    code({text,lang,raw}){return codeHtml(text,lang,!/^ {0,3}(`{3,}|~{3,})/.test(raw)||/\n {0,3}(`{3,}|~{3,})[ \t]*\n*$/.test(raw));},
    table(token){
      const cell=(tag,c,i)=>`<${tag}${token.align[i]?` align="${token.align[i]}"`:''}${c.text.length>16?' data-long':''}>${this.parser.parseInline(c.tokens)}</${tag}>`;
      return `<div class="md-table"><table><thead><tr>${token.header.map((c,i)=>cell('th',c,i)).join('')}</tr></thead><tbody>${token.rows.map(r=>`<tr>${r.map((c,i)=>cell('td',c,i)).join('')}</tr>`).join('')}</tbody></table></div>`;
    },
  }});
  const atLineStart=(src,pattern)=>{const m=pattern.exec(src);return m?m.index+m[1].length:undefined;};
  parser.use({extensions:[
    {name:'cindyUi',level:'block',
      start:src=>atLineStart(src,/(^|\n) {0,3}(`{3,}|~{3,})[ \t]*cindy-ui/),
      tokenizer(src){const f=rich?.fence(src);return f?{type:'cindyUi',raw:f.raw,body:f.body,complete:f.complete}:undefined;},
      renderer(token){
        const at=current.blocks.push({body:token.body,complete:token.complete||!current.streaming})-1;
        return `<div class="rich-answer" data-rich-index="${at}"></div>`;
      }},
    {name:'mathBlock',level:'block',
      start:src=>atLineStart(src,/(^|\n) {0,3}\$\$/),
      tokenizer(src){const m=/^ {0,3}\$\$[ \t]*\n([\s\S]+?)\n[ \t]*\$\$[ \t]*(?:\n+|$)/.exec(src)||/^ {0,3}\$\$((?:\\.|[^$\\\n])+?)\$\$[ \t]*(?:\n+|$)/.exec(src);return m?{type:'mathBlock',raw:m[0],text:m[1].trim()}:undefined;},
      renderer:token=>math(token.text,true)},
    {name:'mathInline',level:'inline',
      start:src=>{const i=src.indexOf('$');return i<0?undefined:i;},
      tokenizer(src){const m=inlineMath(src);return m?{type:'mathInline',...m}:undefined;},
      renderer:token=>math(token.text,false)},
    {name:'footnote',level:'block',
      start:src=>atLineStart(src,/(^|\n)\[\^[^\]\s]{1,40}\]:/),
      tokenizer(src){const m=/^\[\^([^\]\s]{1,40})\]:[ \t]*([^\n]*(?:\n[ \t]{2,}[^\n]*)*)(?:\n+|$)/.exec(src);if(!m)return;const token={type:'footnote',raw:m[0],label:m[1],tokens:[]};this.lexer.inline(m[2].replace(/\n[ \t]+/g,' '),token.tokens);return token;},
      renderer(token){return `<div class="md-footnote"><sup>${escape(token.label)}</sup><span>${this.parser.parseInline(token.tokens)}</span></div>`;}},
    // A task link by itself reads as one too, as in the app.
    {name:'sessionLink',level:'inline',
      start:src=>{const i=tasks&&src.includes('://session/')?tasks.find(src)[0]?.start:undefined;return i>=0?i:undefined;},
      tokenizer(src){
        if(this.lexer.state.inLink||!/^[a-z][a-z-]*:\/\/session\//.test(src))return;
        const link=tasks?.find(src)[0];return link?.start===0?{type:'sessionLink',raw:src.slice(0,link.end),href:link.href}:undefined;
      },
      renderer:token=>tasks.html(token.href,'')},
    {name:'footnoteRef',level:'inline',
      start:src=>{const i=src.indexOf('[^');return i<0?undefined:i;},
      tokenizer(src){const m=/^\[\^([^\]\s]{1,40})\](?![(:])/.exec(src);return m?{type:'footnoteRef',raw:m[0],label:m[1]}:undefined;},
      renderer:token=>`<sup class="md-fnref">${escape(token.label)}</sup>`},
    // CommonMark will not close **bold** that ends on punctuation right before a letter, which is how
    // Chinese is written ("**注意：**这里"), nor open one that starts on punctuation after a letter. Like the
    // app's CJK-friendly markdown, such a pair still reads as bold.
    {name:'cjkStrong',level:'inline',
      start(src){const i=src.indexOf('**');return i<0?undefined:i;},
      tokenizer(src){
        const m=/^\*\*(?!\s)([^*\n]*?[^\s*])\*\*/.exec(src);
        // Only CJK text gets the relaxed rule, and code, links, escapes and HTML stay with marked's own.
        if(!m||!/^[\p{P}\p{S}]|[\p{P}\p{S}]$/u.test(m[1])||!/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}　-〿＀-￯]/u.test(m[1])||/[`\\<]|\]\(/.test(m[1]))return;
        return {type:'strong',raw:m[0],text:m[1],tokens:this.lexer.inlineTokens(m[1])};
      }},
  ]});
  const prepare=text=>core.normalizeMathDelimiters(core.stripInternalWebCitations(String(text||'')),{preserveLineCount:true});
  function withOptions(options,run){
    const saved=current;current=options;if(options.locale)config.locale=options.locale;
    try{return run();}finally{current=saved;}
  }
  const inner=(text,options)=>withOptions({...options,blocks:[]},()=>parser.parse(prepare(text)));

  function decorate(box,options){
    const {copyLabel='Copy',copiedLabel='Copied',icon}=options;
    for(const block of box.querySelectorAll('.md-code')){
      if(block.querySelector('.md-copy'))continue;
      const code=block.querySelector('code'),button=document.createElement('button');button.type='button';button.className='md-copy';button.title=copyLabel;button.setAttribute('aria-label',copyLabel);
      if(icon)button.append(icon('copy'));
      button.onclick=async()=>{const target=button.closest('.md-code')?.querySelector('code');if(!target)return;try{await navigator.clipboard.writeText(target.dataset.raw??target.textContent);button.replaceChildren(icon?icon('check'):'');button.title=copiedLabel;setTimeout(()=>{button.replaceChildren(icon?icon('copy'):'');button.title=copyLabel;},1500);}catch{}};
      // The fence's language sits in the block's top bar, across from the copy button, as in the app.
      const lang=code.dataset.lang;
      if(lang&&!block.querySelector('.md-lang')){const label=document.createElement('span');label.className='md-lang';label.textContent=lang.slice(0,24);block.append(label);}
      block.append(button);
    }
    return box;
  }
  function hydrate(root,options){
    decorate(root,options);
    const codeSelector='.md-code code.hljs[data-lang]:not([data-lang="mermaid" i])';
    if(!codeReady&&!loadingCode&&root.querySelector(codeSelector)){
      loadingCode=Promise.all([library('highlight.css'),library('highlight.min.js')]).then(()=>{
        if(!globalThis.CindyHighlight)return;
        codeReady=true;
        for(const node of document.querySelectorAll(codeSelector))node.innerHTML=highlight(node.textContent,node.dataset.lang.toLowerCase());
        config.changed?.();
      }).catch(()=>{}).finally(()=>{loadingCode=null;});
    }
    if(!mathReady&&!loadingMath&&root.querySelector('.math-pending')){
      loadingMath=Promise.all([library('katex/katex.min.css'),library('katex/katex.min.js')]).then(()=>{
        if(!globalThis.katex)return;
        mathReady=true;
        for(const node of document.querySelectorAll('.math-pending'))node.outerHTML=math(node.dataset.math,node.tagName==='DIV');
        config.changed?.();
      }).catch(()=>{}).finally(()=>{loadingMath=null;});
    }
    for(const node of root.querySelectorAll('.md-mermaid'))paintDiagram(node);
    for(const node of root.querySelectorAll('.md-media[data-kind=host]'))if(!media.has(node.dataset.src))queueMedia(node.dataset.src);
  }
  function mountRich(box,options,blocks,offset){
    if(!rich)return;
    for(const host of box.querySelectorAll('.rich-answer[data-rich-index]')){
      const at=Number(host.dataset.richIndex),block=blocks[at];if(!block||host.dataset.mounted)continue;host.dataset.mounted='1';
      rich.mount(host,{source:block.body,complete:block.complete,stateKey:`${options.stateKey||'answer'}:${offset+at}`,locale:config.locale,
        markdown:text=>inner(text,options),hydrate:root=>hydrate(root,options),send:options.send,call:options.call,image:pictureFor,player:playerFor,openTask:()=>config.openTask?.(),painted:()=>config.changed?.()});
    }
  }
  function render(text,options={}){
    const box=document.createElement('div');box.className='md';
    const blocks=[],run={...options,blocks};
    const template=document.createElement('template');template.innerHTML=withOptions(run,()=>parser.parse(prepare(text)));
    box.append(template.content);
    hydrate(box,options);
    mountRich(box,options,blocks,0);
    return box;
  }
  // While an answer streams, blocks that are already complete keep their nodes: only the block being
  // written is rebuilt, so the reader can select and copy earlier text mid-answer.
  const streamSnapshots=new WeakMap();
  const renderedTokens=new WeakMap();
  const safeBoundary=new Set(['paragraph','heading','hr','code','mathBlock','table','cindyUi']);
  function streamPart(source,previous,options){
    const lex=text=>withOptions({...options,blocks:[]},()=>parser.lexer(text));
    let offset=previous?.offset||0,count=previous?.count||0,richCount=previous?.richCount||0;
    let tokens=lex(source.slice(offset));
    if(offset&&Object.keys(tokens.links).length){
      offset=count=richCount=0;
      tokens=lex(source);
    }
    const base=count,baseRich=richCount,links=JSON.stringify(tokens.links);
    let boundary=null,kind='';
    if(!Object.keys(tokens.links).length){
      for(let i=0;i<tokens.length-1;i++){
        const token=tokens[i];
        if(!source.startsWith(token.raw,offset))break;
        if(token.type!=='mathBlock'&&/(?:^|\n) {0,3}\$\$/.test(token.raw))break;
        if(token.type==='cindyUi'&&!token.complete)break;
        offset+=token.raw.length;
        if(token.type!=='space'){
          count++;
          if(token.type==='cindyUi')richCount++;
          kind=token.type;
        }
        if(safeBoundary.has(kind)&&source.slice(offset-2,offset)==='\n\n')boundary={offset,count,richCount};
      }
      if(!boundary&&base)boundary={offset:previous.offset,count:base,richCount:baseRich};
    }
    return {base,baseRich,tokens,links,boundary};
  }
  function update(box,text,options={}){
    const previous=streamSnapshots.get(box);
    const same=previous&&previous.stateKey===options.stateKey&&previous.locale===options.locale&&box.classList.contains('md-live');
    if(same&&previous.text===text)return box;
    box.classList.add('md','md-live');
    const source=prepare(text).replace(/\r\n?/g,'\n');
    const resume=same&&previous.boundary&&box.childElementCount>=previous.boundary.count&&
      source.startsWith(previous.source.slice(0,previous.boundary.offset))?previous.boundary:null;
    const {base,baseRich,tokens,links,boundary}=streamPart(source,resume,options);
    const blocks=tokens.filter(t=>t.type!=='space');
    let i=0,richBefore=baseRich;
    if(same&&links===previous.links){
      while(i<blocks.length){
        const prior=renderedTokens.get(box.children[base+i]),next=blocks[i];
        if(!prior||prior.raw!==next.raw||prior.type!==next.type)break;
        if(next.type==='cindyUi')richBefore++;
        i++;
      }
    }
    while(box.childElementCount>base+i)box.lastElementChild.remove();
    for(const token of blocks.slice(i)){
      const wrap=document.createElement('div');wrap.className='md-block';
      renderedTokens.set(wrap,{raw:token.raw,type:token.type});
      const found=[],template=document.createElement('template');
      template.innerHTML=withOptions({...options,blocks:found,streaming:true},()=>parser.parser(Object.assign([token],{links:tokens.links})));
      wrap.append(template.content);options.decorateStream?.(wrap,box.childElementCount);box.append(wrap);hydrate(wrap,options);
      mountRich(wrap,options,found,richBefore);richBefore+=found.length;
    }
    streamSnapshots.set(box,{text,source,links,boundary,stateKey:options.stateKey,locale:options.locale});
    return box;
  }
  function zoom(content){
    const dialog=document.createElement('dialog');dialog.className='md-lightbox';
    const close=document.createElement('button');close.type='button';close.className='md-lightbox-close';close.textContent='×';close.setAttribute('aria-label',words().close);
    const body=document.createElement('div');body.append(content);dialog.append(close,body);document.body.append(dialog);
    close.onclick=()=>dialog.close();dialog.addEventListener('click',event=>{if(event.target===dialog||event.target===body)dialog.close();});
    dialog.onclose=()=>dialog.remove();dialog.showModal();
  }
  document.addEventListener('click',event=>{
    const target=event.target;if(!(target instanceof Element))return;
    if(target.closest('[data-open-cindy]')){config.openTask?.();return;}
    const play=target.closest('[data-play]');
    if(play){const node=play.closest('.md-media');if(node)requestMedia(node.dataset.src,true);return;}
    const image=target.closest('img.md-image');
    if(image){const copy=document.createElement('img');copy.src=image.src;copy.alt=image.alt;zoom(copy);return;}
    const diagram=target.closest('[data-zoom-diagram]');
    if(diagram){const svg=diagram.querySelector('svg');if(svg){const copy=svg.cloneNode(true);copy.style.maxWidth='none';const natural=svg.viewBox?.baseVal?.width;if(natural)copy.setAttribute('width',Math.round(natural));zoom(copy);}}
  });
  document.addEventListener('error',event=>{
    const image=event.target;if(!(image instanceof HTMLImageElement)||!image.classList.contains('md-image'))return;
    const node=image.closest('.md-media');if(!node)return;
    const url=safeHref(node.dataset.src),name=escape(node.dataset.alt||words().picture);
    node.innerHTML=url?`<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${name}</a>`:name;
  },true);
  // One video or sound kept by Cindy, on its own; it is read once it is played.
  function player(src,name,kind){const box=document.createElement('template');box.innerHTML=mediaHtml(kind,src,name);return box.content.firstChild;}
  globalThis.CindyMarkdown={render,update,configure,picture,player,retryMedia};
})();
