'use strict';
globalThis.CindyReadChatPage=function readChatPage(budget,brief=false,locale='en'){
  const LIMIT=Number.isInteger(budget)&&budget>0?Math.min(budget,18000):18000,ELEMENTS=25000,LINKS=60;
  const skip='script,style,noscript,template,svg,canvas,iframe,object,input,textarea,select,button,dialog:not([open]),[hidden],[aria-hidden="true"],[data-cindy],[data-cindy-panel],[data-cindy-selection-entry],[data-cindy-translation],[data-cindy-captions],[contenteditable]';
  let out=[],length=0,truncated=false,omitted=false,seen=0,links=0,buffer='',scanLimit=LIMIT,sections=[];
  function push(text,heading=false){
    if(truncated||!text)return;
    const gap=out.length?1:0,room=scanLimit-length-gap;
    if(room<=0){truncated=true;return;}
    if(text.length>room){text=text.slice(0,room).replace(/[\uD800-\uDBFF]$/,'');truncated=true;}
    if(text){
      if(heading&&out.length)sections.push(out.length);
      out.push(text);length+=gap+text.length;
    }
  }
  function excerpts(){
    const starts=[0,...sections],parts=starts.map((start,i)=>out.slice(start,starts[i+1]).join('\n'));
    const count=Math.min(48,Math.floor(LIMIT/160),parts.length);
    const chosen=count===parts.length?parts:Array.from({length:count},(_,i)=>parts[Math.round(i*(parts.length-1)/(count-1))]);
    let remaining=LIMIT-chosen.length+1;
    const fit=new Array(chosen.length);
    [...chosen.keys()].sort((a,b)=>chosen[a].length-chosen[b].length).forEach((i,k)=>{
      const room=Math.floor(remaining/(chosen.length-k)),part=chosen[i];
      let sample=part;
      if(part.length>room){
        const boundary=part.lastIndexOf('\n',room-7);
        const end=boundary>=room/2?boundary:room-7;
        const head=part.slice(0,end).replace(/[\uD800-\uDBFF]$/,'').trimEnd();
        sample=head+((head.match(/^```/gm)||[]).length%2?'\n```':'')+'\n…';
      }
      fit[i]=sample;remaining-=sample.length;
    });
    return fit.join('\n');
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
  const grid='table,[role="table"],[role="grid"],[role="treegrid"]';
  const rowSelector='tr,[role="row"]';
  const cellSelector='th,td,[role="columnheader"],[role="rowheader"],[role="cell"],[role="gridcell"]';
  function* tableRows(table,maxRows,maxChars){
    const native=table.tagName==='TABLE';
    const until=Array(12).fill(0);
    const span=(cell,name,fallback)=>{
      const n=Number(cell.getAttribute(name));
      return Number.isSafeInteger(n)&&n>0?n:fallback;
    };
    let count=0,index=0,group=null;
    for(const row of native?table.rows:table.querySelectorAll(rowSelector)){
      if(++seen>ELEMENTS||count>=maxRows){if(maxRows===60)omitted=true;break;}
      if(!native&&row.closest(grid)!==table)continue;
      if(native&&row.parentElement!==group){group=row.parentElement;until.fill(0);}
      index++;
      if(row.closest(skip)||!display(row))continue;
      const values=until.map(end=>end>=index?'':null);
      const start=Number(row.getAttribute('aria-colindex'));
      let column=Number.isSafeInteger(start)&&start>0?start-1:0;
      for(const cell of native?row.cells:row.querySelectorAll(cellSelector)){
        if(++seen>ELEMENTS){omitted=true;break;}
        if(!native&&(cell.closest(rowSelector)!==row||cell.closest(grid)!==table||cell.parentElement?.closest(cellSelector)))continue;
        const position=Number(cell.getAttribute('aria-colindex'));
        if(Number.isSafeInteger(position)&&position>0)column=position-1;
        while(column<12&&values[column]!==null)column++;
        if(column>=12){omitted=true;break;}
        const width=span(cell,'aria-colspan',cell.colSpan||1);
        const height=span(cell,'aria-rowspan',cell.rowSpan===0?Infinity:cell.rowSpan||1);
        const end=Math.min(12,column+width);
        if(column+width>12)omitted=true;
        for(let i=column;i<end;i++){
          values[i]='';
          until[i]=index+height-1;
        }
        if(!cell.closest(skip)&&display(cell)){
          const value=clean(inlineText(cell,maxChars+1)).replace(/\|/g,'/');
          if(value.length>maxChars)omitted=true;
          values[column]=value.slice(0,maxChars).replace(/[\uD800-\uDBFF]$/,'');
        }
        column=end;
      }
      if(!values.some(Boolean))continue;
      count++;
      yield values.slice(0,values.findLastIndex(v=>v!==null)+1);
    }
  }
  function highlights(root){
    if(!root||root.closest(skip)||!display(root))return null;
    const compactLimit=Math.min(LIMIT,4000);
    const zh=locale==='zh-CN';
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
    const fileName=node=>label(node,260).replace(/^[\u200e\u200f]+|[\u200e\u200f]+$/g,'');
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
      const path=fileName(file);
      if(path)paths.add(path);
    }
    if(!paths.size&&review){
      for(const node of nodes('a[href*="#diff-"],[data-file-path] .file-name',80)){
        const path=fileName(node);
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
    const description=nodes('.js-issue-body .comment-body,.js-issue-body .markdown-body,.merge-request-description,.detail-page-description,[data-testid="issuable-description"],[data-testid="description-content"],[data-testid="pull-request-body"]',1)[0];
    if(paths.size||review&&description){
      const cut=paths.size>64||omitted;
      const title=nodes('.js-issue-title,[data-testid="issuable-title"],[data-testid="issue-title"],h1',1)[0];
      const firstFile=root.querySelector('.diff-file,.file-header,[data-testid="diff-file-header"],a[href*="#diff-"],[role="treeitem"],[data-file-path],pre');
      const stats=nodes('#diffstat,.diffbar .diffstat,.diff-stats-summary,[data-testid="diff-summary"],[data-testid="diff-stats-summary"]',6)
        .filter(n=>!firstFile||!n.contains(firstFile)&&(n.compareDocumentPosition(firstFile)&Node.DOCUMENT_POSITION_FOLLOWING))
        .map(n=>label(n,160)).find(t=>/[+−-]\s*\d|\d+\s*(additions?|deletions?|新增|删除)/i.test(t));
      const reported=review&&!stats&&nodes('header:has(h1) .sr-only,header:has(h1) [data-testid="diffstat"]',12)
        .filter(n=>!n.closest('.diff-file,.file-header,[data-testid="diff-file-header"]'))
        .map(n=>label(n,160).match(/^Lines changed:\s*([\d,]+)\s*additions?\s*(?:&|and)\s*([\d,]+)\s*deletions?$/i))
        .find(Boolean);
      const total=stats||(reported?'+'+reported[1]+' −'+reported[2]:'');
      const details=[title&&label(title,200),total,description&&label(description,500)].filter(Boolean);
      const heading=paths.size?(zh?'改动文件（仅页面可见路径）':'Changed files · visible paths only'):(zh?'评审概览':'Review overview');
      return section(paths.size?'files':'review',heading,[...details,...[...paths].slice(0,64).map(path=>'- '+path)],cut);
    }
    const headings=nodes('h1,h2,h3,h4,h5,h6,[role="heading"],[data-block-type^="heading"],[data-type="heading"]',40);
    const errors=nodes('[role="alert"],.error-message,.exception-message,[data-testid="error-message"],.stacktrace',6).map(n=>inlineText(n,900));
    const errorPattern=/(?:\b(?:uncaught|traceback|[\w.]*error|[\w.]*exception|failed|failure|not found|bad gateway|service unavailable|access denied)\b|^[45]\d\d\b|错误|异常|失败|无法访问|出错)/i;
    const diagnostic=/^(?:(?:HTTP\s*)?[45]\d\d\b|(?:uncaught|traceback|bad gateway|internal server error|service unavailable|access denied)\b|[\w.]*(?:Error|Exception)\s*[:：]|请求失败|页面出错|无法访问|服务器错误)/i;
    const summaries=[...errors.filter(text=>errorPattern.test(text.trim().slice(0,240))),
      ...[...headings.slice(0,2).map(n=>label(n)),...blocks].filter(text=>diagnostic.test(text.trim().slice(0,240)))]
      .filter(Boolean)
      .map(text=>text.trim().split(/\r?\n/).slice(0,6).map(line=>clean(line).slice(0,220)).filter(Boolean).join('\n'));
    const warnings=[...new Set(summaries)].slice(0,2).map(text=>text.split('\n')[0].slice(0,120));
    const notes=warnings.length?[zh?'页面提示':'Page notices',...warnings]:[];
    const metrics=nodes('.ant-statistic,.metric-card,[data-testid="metric"],[data-testid="statistic"],.chart-title,.dashboard-component-chart-holder .header-title',16)
      .map(n=>label(n)).filter(Boolean);
    const tables=[];
    for(const table of nodes(grid,5)){
      if(table.parentElement?.closest(grid))continue;
      const rows=Array.from(tableRows(table,6,80),values=>'| '+values.join(' | ')+' |');
      if(!rows.length)continue;
      const caption=nodes('caption',1,table)[0];
      tables.push((caption?label(caption)+'\n':'')+rows.join('\n'));
    }
    const doc=/(^|\.)(?:feishu\.cn|larksuite\.com|larkoffice\.com)$/.test(location.hostname)||!!root.closest('article,[role="document"]')||!!root.querySelector('article,[role="document"]');
    const evidence=[...metrics,...tables];
    const outline=[];
    if(headings.length>1||doc&&headings.length){
      for(const node of headings){
        const title=label(node);
        if(!title)continue;
        const next=node.nextElementSibling;
        const excerpt=next?.matches('p,blockquote,li,[data-block-type="text"]')&&display(next)?label(next,180):'';
        outline.push('- '+title+(excerpt?' — '+excerpt:''));
      }
    }
    if(evidence.length&&!(doc&&outline.length>1)){
      const title=headings[0]&&label(headings[0]);
      return section('tables',zh?'看板与表格（仅可见样例）':'Dashboard / tables · visible samples only',[title,...evidence,...notes].filter(Boolean));
    }
    if(outline.length&&!diagnostic.test(label(headings[0]))){
      if(evidence.length){
        const excerpt=outline.join('\n'),limit=Math.floor(compactLimit/2);
        return section('outline',zh?'文档提纲（节选）':'Document outline · excerpts',[excerpt.slice(0,limit).replace(/[\uD800-\uDBFF]$/,''),zh?'表格样例':'Table samples',...evidence,...notes],excerpt.length>limit);
      }
      return section('outline',zh?'文档提纲（节选）':'Document outline · excerpts',[...outline,...notes]);
    }
    if(summaries.length){
      const primaryError=headings.length&&diagnostic.test(label(headings[0]));
      if(!primaryError&&nodes('p,li,blockquote',10).some(n=>!n.closest('[role="alert"],.error-message,.exception-message')&&label(n)))return null;
      return section('errors',zh?'报错摘要':'Error excerpts',new Set(summaries));
    }
    return null;
  }
  function readTable(table){
    let count=0,columns=0;
    for(const values of tableRows(table,60,200)){
      if(!count)columns=values.length;
      if(count===1)push('|'+' --- |'.repeat(columns));
      push('| '+values.join(' | ')+' |');
      if(truncated)break;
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
      if(/^H[1-6]$/.test(tag)){flush();const text=clean(inlineText(node));if(text)push('#'.repeat(Number(tag[1]))+' '+text,true);continue;}
      if(tag==='PRE'){flush();const text=inlineText(node).replace(/\n+$/,'');if(text.length>4000)omitted=true;if(text.trim())push('```\n'+text.slice(0,4000)+'\n```');continue;}
      if(node.matches(grid)){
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
  const read=root=>{
    out=[];sections=[];length=0;truncated=false;omitted=false;seen=0;links=0;buffer='';
    if(root&&!root.closest(skip)&&display(root)){
      scanLimit=LIMIT>=2048&&root.querySelector('h2,h3')?LIMIT*5:LIMIT;
      walk(root);flush();
    }
    const text=length>LIMIT&&sections.length?excerpts():out.join('\n').slice(0,LIMIT).replace(/[\uD800-\uDBFF]$/,'');
    return {text,truncated:truncated||omitted||length>LIMIT};
  };
  const primary=document.querySelector('main,article,[role="main"]');
  const summary=brief&&document.contentType!=='application/pdf'?highlights(primary||document.body):null;
  let res=summary||(primary?read(primary):{text:'',truncated:false});
  if(!summary&&res.text.length<200&&document.body&&primary!==document.body){const whole=read(document.body);if(whole.text.length>res.text.length)res=whole;}
  let unseen=0;for(const node of document.querySelectorAll('canvas,iframe,svg,embed,object')){if(unseen>=50)break;const box=node.getBoundingClientRect();if(box.width>=120&&box.height>=80&&!node.closest('[aria-hidden="true"],[hidden]'))unseen++;}
  let title=document.title.slice(0,500);
  if(/^(?:untitled|home|首页|无标题|未命名|新建标签页|https?:\/\/\S+)?$/i.test(clean(title.replace(/\p{Cf}/gu,'')))){
    for(const selector of ['meta[property="og:title"]','meta[name="description" i]','meta[property="og:description"]']){
      const value=clean(document.querySelector(selector)?.content?.slice(0,500));
      if(value){title=value;break;}
    }
  }
  return {...res,source:{url:location.href,title},...(unseen?{unseen}:{}),...(document.contentType==='application/pdf'?{pdf:true}:{})};
};
