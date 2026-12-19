'use strict';
globalThis.CindyReadChatPage=function readChatPage(budget,brief=false){
  const LIMIT=Number.isInteger(budget)&&budget>0?Math.min(budget,18000):18000,ELEMENTS=25000,LINKS=60;
  const skip='script,style,noscript,template,svg,canvas,iframe,object,input,textarea,select,button,dialog:not([open]),[hidden],[aria-hidden="true"],[data-cindy],[data-cindy-panel],[data-cindy-selection-entry],[data-cindy-translation],[data-cindy-captions],[contenteditable]';
  let out=[],length=0,truncated=false,omitted=false,seen=0,links=0,buffer='';
  function push(text){
    if(truncated||!text)return;
    const gap=out.length?1:0,room=LIMIT-length-gap;
    if(room<=0){truncated=true;return;}
    if(text.length>room){text=text.slice(0,room).replace(/[\uD800-\uDBFF]$/,'');truncated=true;}
    if(text){out.push(text);length+=gap+text.length;}
  }
  const flush=()=>{const text=buffer.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').replace(/[ \t\r\f\v ]+/g,' ').replace(/ *\n */g,'\n').trim();buffer='';push(text);};
  const clean=text=>String(text||'').replace(/\s+/g,' ').trim();
  const blockish=new Set(['block','flex','grid','list-item','table','table-row','flow-root','table-caption']);
  function display(node){
    if(node.matches(skip))return '';
    const style=getComputedStyle(node);
    if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse')return '';
    return style.display==='contents'||node.getClientRects().length?style.display:'';
  }
  function inlineText(node,max){
    if(max===undefined&&!node.querySelector(skip))return node.innerText||'';
    max??=LIMIT;
    const walk=document.createTreeWalker(node,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT,{
      acceptNode(child){
        if(child.nodeType===3)return NodeFilter.FILTER_ACCEPT;
        const mode=display(child);
        if(!mode)return NodeFilter.FILTER_REJECT;
        return child.tagName==='BR'||blockish.has(mode)?NodeFilter.FILTER_ACCEPT:NodeFilter.FILTER_SKIP;
      },
    });
    let text='',child;
    while((child=walk.nextNode())){
      if(++seen>ELEMENTS||text.length>=max){omitted=true;break;}
      if(child.nodeType===1){if(text&&!text.endsWith('\n'))text+='\n';continue;}
      if(child.length>max-text.length)omitted=true;
      text+=child.substringData(0,max-text.length);
    }
    return text;
  }
  function highlights(root){
    if(!root||root.closest(skip)||!display(root))return null;
    const compactLimit=Math.min(LIMIT,4000);
    const nodes=(selector,limit,within=root)=>{
      const items=[];
      for(const node of within.querySelectorAll(selector)){
        if(++seen>ELEMENTS||items.length>=limit)break;
        if(!node.closest(skip)&&display(node))items.push(node);
      }
      return items;
    };
    const label=(node,max=160)=>clean(inlineText(node,max)).replace(/[\uD800-\uDBFF]$/,'');
    const section=(kind,heading,lines,more=false)=>{
      const content=['## '+heading,...lines].join('\n');
      return {kind,text:content.slice(0,compactLimit).replace(/[\uD800-\uDBFF]$/,''),truncated:more||content.length>compactLimit||seen>ELEMENTS};
    };
    const review=/\/(?:pull\/\d+|merge_requests\/\d+|commit\/[a-f\d]+|compare\/)/i.test(location.pathname);
    const paths=new Set();
    if(review){
      const folders=new Map();
      for(const item of nodes('[role="treeitem"][aria-label]',100)){
        if(item.querySelector(':scope > [role="group"]')||!item.querySelector('a[href*="#diff-"]'))continue;
        const path=clean(item.getAttribute('aria-label'));
        if(!path||path.length>260)continue;
        const parts=[path];
        for(let dir=item.parentElement?.closest('[role="treeitem"]');dir&&parts.length<=16;dir=dir.parentElement?.closest('[role="treeitem"]')){
          if(!folders.has(dir)){
            const name=dir.firstElementChild;
            folders.set(dir,name&&!name.closest(skip)&&display(name)&&name.getAttribute('role')!=='group'?label(name,260):'');
          }
          const folder=folders.get(dir);
          if(!folder)break;
          parts.unshift(folder);
        }
        paths.add(parts.join('/'));
      }
    }
    const fileHeaders='.file-header[data-path],.file-info a[href^="#diff-"],.diff-file .file-title-name,[data-testid="diff-file-header"],[data-testid="file-title-name"],[data-testid="file-name"]';
    if(!paths.size)for(const node of nodes(fileHeaders,100)){
      if(!review&&node.matches('[data-testid="file-name"]'))continue;
      const file=nodes('.file-title-name,.file-info a,[data-testid="file-name"],a[href^="#diff-"]',1,node)[0]||node;
      const path=label(file,260);
      if(path)paths.add(path);
    }
    if(!paths.size&&review){
      for(const node of nodes('a[href*="#diff-"],[data-file-path] .file-name',80)){
        const path=label(node,260);
        if(path&&(/[/.]/.test(path)||/^(Dockerfile|Makefile|LICENSE)$/i.test(path)))paths.add(path);
      }
    }
    const blocks=[];
    if(!paths.size)for(const node of nodes('pre',6)){
      const sample=inlineText(node,Math.min(LIMIT,12000));
      for(const match of sample.matchAll(/^diff --git a\/[^\r\n]+? b\/([^\r\n]+)$/gm))paths.add(clean(match[1]).slice(0,260));
      if(/^--- (?:a\/|\/dev\/null)/m.test(sample)&&/^@@ /m.test(sample)){
        for(const match of sample.matchAll(/^\+\+\+ b\/([^\r\n\t]+)/gm))paths.add(clean(match[1]).slice(0,260));
      }
      blocks.push(sample);
    }
    if(paths.size)return section('files','Changed files · visible paths only',
      [...paths].slice(0,64).map(path=>'- '+path),paths.size>64||omitted);
    const headings=nodes('h1,h2,h3,h4,h5,h6,[role="heading"],[data-block-type^="heading"],[data-type="heading"]',40);
    const errors=nodes('[role="alert"],.error-message,.exception-message,[data-testid="error-message"],.stacktrace',6).map(n=>inlineText(n,900));
    const errorPattern=/(?:\b(?:uncaught|traceback|[\w.]*error|[\w.]*exception|failed|failure|not found|bad gateway|service unavailable|access denied)\b|^[45]\d\d\b|错误|异常|失败|无法访问|出错)/i;
    const diagnostic=/^(?:(?:HTTP\s*)?[45]\d\d\b|(?:uncaught|traceback|bad gateway|internal server error|service unavailable|access denied)\b|[\w.]*(?:Error|Exception)\s*[:：]|请求失败|页面出错|无法访问|服务器错误)/i;
    const summaries=[...errors.filter(text=>errorPattern.test(text.trim().slice(0,240))),
      ...[...headings.slice(0,2).map(n=>label(n)),...blocks].filter(text=>diagnostic.test(text.trim().slice(0,240)))]
      .filter(Boolean)
      .map(text=>text.trim().split(/\r?\n/).slice(0,6).map(line=>clean(line).slice(0,220)).filter(Boolean).join('\n'));
    if(summaries.length)return section('errors','Error excerpts',new Set(summaries));
    const metrics=nodes('.ant-statistic,.metric-card,[data-testid="metric"],[data-testid="statistic"],.chart-title,.dashboard-component-chart-holder .header-title',16)
      .map(n=>label(n)).filter(Boolean);
    const tables=[];
    const grid='table,[role="table"],[role="grid"],[role="treegrid"]';
    for(const table of nodes(grid,5)){
      if(table.parentElement?.closest(grid))continue;
      const rows=[];
      for(const row of nodes('tr,[role="row"]',6,table)){
        if(row.closest(grid)!==table)continue;
        const cells=nodes('th,td,[role="columnheader"],[role="rowheader"],[role="cell"],[role="gridcell"]',12,row);
        const values=cells.map(cell=>label(cell,80).replace(/\|/g,'/'));
        if(values.some(Boolean))rows.push('| '+values.join(' | ')+' |');
      }
      if(!rows.length)continue;
      const caption=nodes('caption',1,table)[0];
      tables.push((caption?label(caption)+'\n':'')+rows.join('\n'));
    }
    const doc=/(^|\.)(?:feishu\.cn|larksuite\.com|larkoffice\.com)$/.test(location.hostname)||!!root.closest('article,[role="document"]')||!!root.querySelector('article,[role="document"]');
    if((metrics.length||tables.length)&&!(doc&&headings.length>1)){
      const title=headings[0]&&label(headings[0]);
      return section('tables','Dashboard / tables · visible samples only',[title,...metrics,...tables].filter(Boolean));
    }
    if(headings.length>1||doc&&headings.length){
      const outline=[];
      for(const node of headings){
        const title=label(node);
        if(!title)continue;
        const next=node.nextElementSibling;
        const excerpt=next?.matches('p,blockquote,li,[data-block-type="text"]')&&display(next)?label(next,180):'';
        outline.push('- '+title+(excerpt?' — '+excerpt:''));
      }
      if(outline.length)return section('outline','Document outline · excerpts',outline);
    }
    return null;
  }
  function readTable(table){
    let count=0,columns=0;
    for(const row of table.rows){
      if(truncated)break;
      if(++seen>ELEMENTS||count===60){omitted=true;break;}
      if(!display(row)||row.parentElement?.matches(skip))continue;
      const values=[];
      for(const cell of row.cells){
        if(++seen>ELEMENTS||values.length===12){omitted=true;break;}
        if(!display(cell)){values.push('');continue;}
        const text=clean(inlineText(cell)).replace(/\|/g,'/');
        if(text.length>200)omitted=true;
        values.push(text.slice(0,200));
      }
      if(!values.length)continue;
      if(!count)columns=values.length;
      if(count===1)push('|'+' --- |'.repeat(columns));
      push('| '+values.join(' | ')+' |');
      count++;
    }
  }
  function walk(root){
    for(const node of root.childNodes){
      if(truncated)return;
      if(node.nodeType===3){buffer+=node.textContent;continue;}
      if(node.nodeType!==1)continue;
      if(++seen>ELEMENTS){truncated=true;return;}
      const mode=display(node);
      if(!mode)continue;
      const tag=node.tagName;
      if(/^H[1-6]$/.test(tag)){flush();const text=clean(inlineText(node));if(text)push('#'.repeat(Number(tag[1]))+' '+text);continue;}
      if(tag==='PRE'){flush();const text=inlineText(node).replace(/\n+$/,'');if(text.length>4000)omitted=true;if(text.trim())push('```\n'+text.slice(0,4000)+'\n```');continue;}
      if(tag==='TABLE'){
        flush();readTable(node);continue;
      }
      if(tag==='BR'){buffer+='\n';continue;}
      if(tag==='IMG'){const alt=clean(node.alt);if(alt)buffer+=' ['+alt+'] ';continue;}
      if(tag==='A'&&node.href&&/^https?:/.test(node.href)){
        const text=clean(inlineText(node));
        if(text&&links<LINKS&&text.length<120&&text!==node.href){buffer+=' ['+text+']('+node.href.slice(0,300)+') ';links++;}
        else if(text)buffer+=' '+text+' ';
        continue;
      }
      if(tag==='LI'){flush();buffer='- ';walk(node);flush();continue;}
      if(blockish.has(mode)||tag==='P'||tag==='BLOCKQUOTE'){flush();walk(node);flush();continue;}
      walk(node);
    }
  }
  const read=root=>{out=[];length=0;truncated=false;omitted=false;seen=0;links=0;buffer='';if(root&&!root.closest(skip)&&display(root)){walk(root);flush();}return {text:out.join('\n'),truncated:truncated||omitted};};
  const primary=document.querySelector('main,article,[role="main"]');
  const summary=brief&&document.contentType!=='application/pdf'?highlights(primary||document.body):null;
  let res=summary||(primary?read(primary):{text:'',truncated:false});
  if(!summary&&res.text.length<200&&document.body&&primary!==document.body){const whole=read(document.body);if(whole.text.length>res.text.length)res=whole;}
  let unseen=0;for(const node of document.querySelectorAll('canvas,iframe,svg,embed,object')){if(unseen>=50)break;const box=node.getBoundingClientRect();if(box.width>=120&&box.height>=80&&!node.closest('[aria-hidden="true"],[hidden]'))unseen++;}
  return {...res,source:{url:location.href,title:document.title.slice(0,500)},...(unseen?{unseen}:{}),...(document.contentType==='application/pdf'?{pdf:true}:{})};
};
