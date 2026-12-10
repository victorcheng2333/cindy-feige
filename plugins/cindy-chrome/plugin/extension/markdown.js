'use strict';
// Markdown for side panel answers, following the Cindy app's message renderer (MarkdownRenderer.tsx):
// GFM, no hard breaks on single newlines, raw HTML dropped, links opened outside the panel, and code
// blocks with a copy button. Model output is untrusted: HTML is never rendered, images become their
// alt text, and only http(s)/mailto links stay links.
(()=>{
  const lib=globalThis.marked;
  const escape=text=>String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const safeHref=href=>{try{const u=new URL(href);return ['http:','https:','mailto:'].includes(u.protocol)?u.href:null;}catch{return null;}};
  const parser=new lib.Marked({gfm:true,breaks:false,renderer:{
    html:()=> '',
    image:({text})=>escape(text||''),
    link({href,title,tokens}){const inner=this.parser.parseInline(tokens),url=safeHref(href);
      return url?`<a href="${escape(url)}"${title?` title="${escape(title)}"`:''} target="_blank" rel="noopener noreferrer">${inner}</a>`:inner;},
    code:({text,lang})=>`<div class="md-code"><pre><code${lang?` data-lang="${escape(String(lang).split(/\s/)[0])}"`:''}>${escape(text)}</code></pre></div>`,
    table(token){const head=token.header.map(c=>`<th>${this.parser.parseInline(c.tokens)}</th>`).join(''),rows=token.rows.map(r=>`<tr>${r.map(c=>`<td>${this.parser.parseInline(c.tokens)}</td>`).join('')}</tr>`).join('');
      return `<div class="md-table"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;},
  }});
  // CommonMark will not close **bold** that ends on punctuation right before a letter, which is how
  // Chinese is written ("**注意：**这里"), nor open one that starts on punctuation after a letter. Like the
  // app's CJK-friendly markdown, such a pair still reads as bold.
  parser.use({extensions:[{name:'cjkStrong',level:'inline',
    start(src){const i=src.indexOf('**');return i<0?undefined:i;},
    tokenizer(src){
      const m=/^\*\*(?!\s)([^*\n]*?[^\s*])\*\*/.exec(src);
      // Only CJK text gets the relaxed rule, and code, links, escapes and HTML stay with marked's own.
      if(!m||!/^[\p{P}\p{S}]|[\p{P}\p{S}]$/u.test(m[1])||!/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\u3000-\u303f\uff00-\uffef]/u.test(m[1])||/[`\\<]|\]\(/.test(m[1]))return;
      return {type:'strong',raw:m[0],text:m[1],tokens:this.lexer.inlineTokens(m[1])};
    }}]});
  let current={};
  const withOptions=(options,run)=>{const saved=current;current=options||{};try{return run();}finally{current=saved;}};
  const rich=globalThis.CindyRichAnswer;
  if(rich)parser.use({extensions:[{name:'cindyUi',level:'block',
    start(src){const m=/(^|\n) {0,3}(`{3,}|~{3,})[ \t]*cindy-ui/.exec(src);return m?m.index+m[1].length:undefined;},
    tokenizer(src){const f=rich.fence(src);return f?{type:'cindyUi',raw:f.raw,lines:f.lines,complete:f.complete}:undefined;},
    renderer(token){
      const {html,dropped}=rich.html(rich.parse(token.lines),{markdown:text=>parser.parse(text)});
      const note=dropped&&token.complete&&current.richNote?`<p class="rich-answer-caption rich-answer-note">${escape(current.richNote)}</p>`:'';
      return `<div class="rich-answer">${html}${note}</div>`;
    }}]});
  function decorate(box,{copyLabel='Copy',copiedLabel='Copied',icon}={}){
    for(const block of box.querySelectorAll('.md-code')){
      if(block.querySelector('.md-copy'))continue;
      const code=block.querySelector('code'),button=document.createElement('button');button.type='button';button.className='md-copy';button.title=copyLabel;button.setAttribute('aria-label',copyLabel);
      if(icon)button.append(icon('copy'));
      button.onclick=async()=>{try{await navigator.clipboard.writeText(code.textContent);button.replaceChildren(icon?icon('check'):'');button.title=copiedLabel;setTimeout(()=>{button.replaceChildren(icon?icon('copy'):'');button.title=copyLabel;},1500);}catch{}};
      // The fence's language sits in the block's top bar, across from the copy button, as in the app.
      const lang=code.dataset.lang;
      if(lang&&!block.querySelector('.md-lang')){const label=document.createElement('span');label.className='md-lang';label.textContent=lang.slice(0,24);block.append(label);}
      block.append(button);
    }
    return box;
  }
  function render(text,options={}){
    const box=document.createElement('div');box.className='md';
    const template=document.createElement('template');template.innerHTML=withOptions(options,()=>parser.parse(String(text||'')));
    box.append(template.content);
    return decorate(box,options);
  }
  // While an answer streams, blocks that are already complete keep their nodes: only the block being
  // written is rebuilt, so the reader can select and copy earlier text mid-answer.
  function update(box,text,options={}){
    box.classList.add('md','md-live');
    const tokens=parser.lexer(String(text||'')),blocks=tokens.filter(t=>t.type!=='space');
    const nodes=[...box.children];let i=0;
    while(i<blocks.length-1&&i<nodes.length&&nodes[i].dataset.raw===blocks[i].raw)i++;
    for(const node of nodes.slice(i))node.remove();
    for(const token of blocks.slice(i)){
      const wrap=document.createElement('div');wrap.className='md-block';wrap.dataset.raw=token.raw;
      const template=document.createElement('template');template.innerHTML=withOptions(options,()=>parser.parser(Object.assign([token],{links:tokens.links})));
      wrap.append(template.content);box.append(decorate(wrap,options));
    }
    return box;
  }
  globalThis.CindyMarkdown={render,update};
})();
