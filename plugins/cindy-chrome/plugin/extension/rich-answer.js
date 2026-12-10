'use strict';
(()=>{
  const OPEN=/^ {0,3}(`{3,}|~{3,})[ \t]*cindy-ui(?:[ \t][^\n]*)?$/;
  const LISTED=/^(?:- |\d+\. )/;
  const LAYOUTS=new Set(['stack','group','row','grid']);
  const DROPPED=new Set(['diagram','svg','input','textarea','select','checkbox','radio','range','slider','toggle','form','annotate','calculation','plugin','repeat','tabs']);
  const STEP={done:'done',complete:'done',completed:'done',approved:'done',success:'done',passed:'done',current:'current',active:'current',running:'current',in_progress:'current',processing:'current',reviewing:'current',failed:'failed',rejected:'failed',error:'failed',cancelled:'failed',canceled:'failed',denied:'failed'};
  const STEP_MARK={done:'✓',current:'●',pending:'○',failed:'✕'};
  const COLORS={primary:'var(--sp-text)',secondary:'var(--sp-secondary)',tertiary:'var(--sp-tertiary)',success:'var(--sp-success)',warning:'var(--sp-warning)',danger:'var(--sp-danger)'};
  const escape=text=>String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const str=v=>typeof v==='string'?v:typeof v==='number'&&Number.isFinite(v)?String(v):typeof v==='boolean'?String(v):'';
  const num=(v,fallback)=>typeof v==='number'&&Number.isFinite(v)?v:fallback;
  const record=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
  const safeUrl=href=>{try{const u=new URL(href);return ['http:','https:'].includes(u.protocol)?u.href:null;}catch{return null;}};
  const color=v=>typeof v==='string'?COLORS[v]:undefined;

  function parse(lines){
    const nodes=new Map(),roots=[];let issues=0;
    for(const line of lines){
      if(!line.trim())continue;
      let op;try{op=JSON.parse(line);}catch{issues++;continue;}
      if(!record(op)||typeof op.id!=='string'){issues++;continue;}
      const props=record(op.props)?op.props:{};
      if(op.op==='create'&&!nodes.has(op.id)){
        nodes.set(op.id,{id:op.id,kind:String(op.kind||''),props:{...props},text:str(props.text),children:[]});
        const parent=typeof op.parent==='string'&&nodes.get(op.parent);(parent?parent.children:roots).push(op.id);
      }else if(op.op==='append'&&nodes.has(op.id))nodes.get(op.id).text+=str(op.text);
      else if(op.op==='patch'&&nodes.has(op.id)){const node=nodes.get(op.id);Object.assign(node.props,props);if('text' in props)node.text=str(props.text);}
    }
    return {nodes,roots,issues};
  }
  const statValue=node=>{const v=node.props.value;return record(v)||Array.isArray(v)?null:str(node.props.prefix)+str(v)+str(node.props.suffix);};
  const chartData=node=>Array.isArray(node.props.data)?node.props.data.slice(0,100).filter(record).map(d=>({label:str(d.label),value:typeof d.value==='string'&&d.value.trim()?Number(d.value):num(d.value,NaN)})).filter(d=>Number.isFinite(d.value)):[];
  const tableColumns=node=>Array.isArray(node.props.columns)?node.props.columns.slice(0,20).filter(c=>record(c)&&typeof c.key==='string').map(c=>({key:c.key,label:typeof c.label==='string'?c.label:c.key})):[];
  const tableRows=node=>Array.isArray(node.props.rows)?node.props.rows.slice(0,200).filter(record):[];
  const stepsOf=node=>Array.isArray(node.props.items)?node.props.items.slice(0,50).filter(record).map(x=>({label:str(x.label)||str(x.name)||str(x.title),status:STEP[str(x.status).toLowerCase()]||'pending',detail:str(x.detail)||[str(x.approver),str(x.at),str(x.comment)].filter(Boolean).join(' · ')})).filter(s=>s.label):[];

  function linePlot(data,width,props){
    const w=Math.max(180,width),height=Math.max(80,num(props.height,220)),top=Math.max(0,num(props.top,28)),bottom=height-Math.max(0,num(props.bottom,28));
    let min=data.length?Math.min(...data.map(d=>d.value)):0,max=data.length?Math.max(...data.map(d=>d.value)):1;
    if(props.includeZero===true){min=Math.min(0,min);max=Math.max(0,max);}
    const pad=(max-min||Math.abs(max)*.05||1)*.1;
    min=num(props.yMin,min-pad);max=num(props.yMax,max+pad);if(max<=min)max=min+1;
    const scale=Math.max(Math.abs(min),Math.abs(max),1),span=max/scale-min/scale,y=v=>bottom-((v/scale-min/scale)/span)*(bottom-top);
    const tickCount=Math.max(2,Math.min(50,Math.round(num(props.ticks,4)))),tickStep=(max-min)/(tickCount-1);
    const decimals=Math.max(0,Math.min(12,num(props.decimals,Math.ceil(-Math.log10(tickStep))+1)));
    const ticks=Array.from({length:tickCount},(_,i)=>{const value=min+tickStep*i;return {value,y:y(value),label:Number(value.toFixed(decimals)).toLocaleString(undefined,{maximumFractionDigits:decimals})};});
    const left=Math.max(0,num(props.left,Math.max(...ticks.map(t=>t.label.length*7))+12)),right=Math.max(0,num(props.right,20));
    const pointSpace=(w-left-right)/Math.max(1,data.length),longest=Math.max(1,...data.map(d=>String(d.value).length));
    const labelWidth=Math.max(1,...data.map(d=>Array.from(d.label).reduce((n,c)=>n+(c.charCodeAt(0)>255?12:7),0)));
    const labelStep=Math.max(1,Math.ceil((labelWidth+12)/Math.max(1,pointSpace)));
    return {width:w,height,labelY:height-6,left,right,ticks,
      labels:data.flatMap((d,i)=>props.showLabels===false||i%labelStep!==0?[]:[{label:d.label,x:left+(i+.5)*pointSpace}]),
      points:data.map((d,i)=>({...d,x:left+(i+.5)*pointSpace,y:y(d.value)})),
      showValues:typeof props.showValues==='boolean'?props.showValues:longest*8+16<=pointSpace};
  }
  const r=n=>Math.round(n*10)/10;
  function lineChart(data,label,props,width){
    const p=linePlot(data,width,props),stroke=color(props.color)||'currentColor',sw=num(props.strokeWidth,2),radius=num(props.pointRadius,3);
    const aria=`${label}. ${data.map(d=>`${d.label}: ${d.value}`).join(', ')}`;
    let out=`<svg class="rich-answer-line" role="img" aria-label="${escape(aria)}" viewBox="0 0 ${r(p.width)} ${r(p.height)}" preserveAspectRatio="xMidYMid meet">`;
    for(const t of p.ticks){
      if(props.showGrid!==false)out+=`<line x1="${r(p.left)}" x2="${r(p.width-p.right)}" y1="${r(t.y)}" y2="${r(t.y)}" class="rich-answer-chart-guide"/>`;
      out+=`<text x="${r(p.left-6)}" y="${r(t.y+4)}" text-anchor="end" class="rich-answer-chart-axis">${escape(t.label)}</text>`;
    }
    out+=`<polyline fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round" points="${p.points.map(q=>`${r(q.x)},${r(q.y)}`).join(' ')}"/>`;
    for(const t of p.labels)out+=`<text x="${r(t.x)}" y="${r(p.labelY)}" text-anchor="middle" class="rich-answer-chart-axis">${escape(t.label)}</text>`;
    for(const q of p.points){
      if(props.showPoints!==false)out+=`<circle cx="${r(q.x)}" cy="${r(q.y)}" r="${radius}" fill="${stroke}"/>`;
      if(p.showValues)out+=`<text x="${r(q.x)}" y="${r(q.y-10)}" text-anchor="middle" class="rich-answer-chart-value">${escape(q.value)}</text>`;
    }
    return out+'</svg>';
  }
  function barChart(data,props){
    const min=Math.min(0,...data.map(d=>d.value)),max=Math.max(0,...data.map(d=>d.value)),span=max-min||1,colors=Array.isArray(props.colors)?props.colors:[];
    return '<dl>'+data.map((d,i)=>{
      const fill=color(colors[i])||color(props.color);
      return `<div><div class="rich-answer-control-label"><dt>${escape(d.label)}</dt><dd>${escape(d.value)}</dd></div><div class="rich-answer-track"><div style="margin-left:${r((Math.min(0,d.value)-min)/span*100)}%;width:${r(Math.abs(d.value)/span*100)}%${fill?`;background:${fill}`:''}"></div></div></div>`;
    }).join('')+'</dl>';
  }

  function html(doc,{markdown,width=400}={}){
    const state={dropped:false},seen=new Set();
    const visit=id=>{
      const node=doc.nodes.get(id);if(!node||seen.has(id)||node.props.hidden===true)return '';seen.add(id);
      const p=node.props,label=str(p.label),kids=()=>node.children.map(visit).join(''),caption=str(p.caption)?`<p class="rich-answer-caption">${escape(p.caption)}</p>`:'';
      if(LAYOUTS.has(node.kind)){
        const style=node.kind==='grid'?` style="--rich-columns:${Math.round(Math.max(1,num(p.columns,2)))};--rich-mobile-columns:${Math.round(Math.max(1,num(p.mobileColumns,1)))}"`:'';
        return `<div class="rich-answer-layout rich-answer-${node.kind}"${style}>${kids()}</div>`;
      }
      switch(node.kind){
        case 'heading':return node.text.trim()||label?`<h3 class="rich-answer-heading">${escape(node.text.trim()||label)}</h3>`:'';
        case 'text':return node.text||label?`<p class="rich-answer-text">${escape(node.text||label)}</p>`:'';
        case 'markdown':return node.text.trim()?`<div class="rich-answer-content md">${markdown(node.text)}</div>`:'';
        case 'math':return node.text.trim()?`<p class="rich-answer-text rich-answer-math">${escape(node.text)}</p>`:'';
        case 'code':{const fence='`'.repeat(Math.max(3,...[...node.text.matchAll(/`+/g)].map(m=>m[0].length+1)));return `<div class="rich-answer-content md">${markdown(`${fence}${str(p.language).replace(/[^\w+-]/g,'')}\n${node.text}\n${fence}`)}</div>`;}
        case 'stat':{const v=statValue(node);if(v===null)state.dropped=true;return `<div class="rich-answer-stat"><div class="rich-answer-caption">${escape(label)}</div><output>${escape(v===null||v===''?'—':v)}</output></div>`;}
        case 'chart':{const data=chartData(node);if(!data.length&&!Array.isArray(p.data))state.dropped=true;
          return `<figure class="rich-answer-chart">${label?`<figcaption>${escape(label)}</figcaption>`:''}${str(p.variant)==='line'?lineChart(data,label,p,width):barChart(data,p)}${caption}</figure>`;}
        case 'table':{
          const columns=tableColumns(node),rows=tableRows(node);if(!Array.isArray(p.rows))state.dropped=true;
          if(!columns.length)return label?`<p class="rich-answer-caption">${escape(label)}</p>`:'';
          const numeric=columns.map(c=>rows.length>0&&rows.every(row=>typeof row[c.key]==='number'));
          return `<div class="rich-answer-table-block">${label?`<div class="rich-answer-caption">${escape(label)}</div>`:''}<div class="rich-answer-table-scroll"><table class="rich-answer-table"><thead><tr>${columns.map((c,i)=>`<th${numeric[i]?' data-numeric':''}>${escape(c.label)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${columns.map((c,i)=>`<td${numeric[i]?' data-numeric':''}>${escape(str(row[c.key]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>`;
        }
        case 'steps':{const steps=stepsOf(node);return `<figure class="rich-answer-steps-figure">${label?`<figcaption>${escape(label)}</figcaption>`:''}<ol class="rich-answer-steps">${steps.map(s=>`<li data-status="${s.status}"><span class="rich-answer-step-mark" aria-hidden="true">${s.status==='current'?'<span class="rich-answer-step-dot"></span>':s.status==='pending'?'':STEP_MARK[s.status]}</span><div class="rich-answer-step-body"><div>${escape(s.label)}</div>${s.detail?`<div class="rich-answer-caption">${escape(s.detail)}</div>`:''}</div></li>`).join('')}</ol></figure>`;}
        case 'divider':return '<hr class="rich-answer-divider">';
        case 'badge':return label||node.text?`<span class="rich-answer-badge">${escape(label||node.text)}</span>`:'';
        case 'image':case 'video':case 'audio':{const alt=str(p.alt)||str(p.caption)||label,url=safeUrl(str(p.src));return url?`<p class="rich-answer-text"><a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(alt||url)}</a></p>`:alt?`<p class="rich-answer-caption">${escape(alt)}</p>`:'';}
        case 'button':{
          const text=str(p.label)||str(p.text),send=str(p.send),open=safeUrl(str(p.open));
          if(open)return `<a class="rich-answer-button" href="${escape(open)}" target="_blank" rel="noopener noreferrer">${escape(text||open)}</a>`;
          if(send.trim()&&send.length<=16000)return `<button type="button" class="rich-answer-button" data-rich-send="${escape(send)}">${escape(text||send)}</button>`;
          state.dropped=true;return '';
        }
        case 'details':return `<details class="rich-answer-details"><summary>${escape(label||str(p.summary))}</summary><div class="rich-answer-layout rich-answer-stack">${kids()}</div></details>`;
      }
      if(DROPPED.has(node.kind)||!node.children.length)state.dropped=true;
      return node.children.length?`<div class="rich-answer-layout rich-answer-stack">${label?`<div class="rich-answer-caption">${escape(label)}</div>`:''}${kids()}</div>`:'';
    };
    return {html:doc.roots.map(visit).join(''),dropped:state.dropped||doc.issues>0};
  }

  const join=parts=>parts.filter(Boolean).reduce((all,part,i,list)=>all+(i?(LISTED.test(list[i-1].split('\n').pop())&&LISTED.test(part)?'\n':'\n\n'):'')+part,'');
  function markdownOf(doc){
    const seen=new Set();
    const visit=id=>{
      const node=doc.nodes.get(id);if(!node||seen.has(id)||node.props.hidden===true)return '';seen.add(id);
      const p=node.props,label=str(p.label),text=node.text;
      switch(node.kind){
        case 'heading':return text.trim()||label?`### ${text.trim()||label}`:'';
        case 'text':case 'markdown':case 'math':return text;
        case 'code':{const fence='`'.repeat(Math.max(3,...[...text.matchAll(/`+/g)].map(m=>m[0].length+1)));return `${fence}${str(p.language).replace(/[^\w+-]/g,'')}\n${text}\n${fence}`;}
        case 'stat':return `- ${label?label+'：':''}**${statValue(node)||'—'}**`;
        case 'chart':return join([label&&`**${label}**`,chartData(node).map(d=>`- ${d.label}：${d.value}`).join('\n')]);
        case 'table':{const columns=tableColumns(node),rows=tableRows(node),cell=v=>str(v).replace(/\|/g,'\\|').replace(/\n/g,' ');
          if(!columns.length)return label&&`**${label}**`;
          return join([label&&`**${label}**`,[`| ${columns.map(c=>cell(c.label)).join(' | ')} |`,`| ${columns.map(()=>'---').join(' | ')} |`,...rows.map(row=>`| ${columns.map(c=>cell(row[c.key])).join(' | ')} |`)].join('\n')]);}
        case 'steps':return join([label&&`**${label}**`,stepsOf(node).map(s=>`- ${STEP_MARK[s.status]} ${s.label}${s.detail?`：${s.detail}`:''}`).join('\n')]);
        case 'image':case 'video':case 'audio':{const alt=(str(p.alt)||str(p.caption)||label).replace(/[\[\]\\\n]/g,''),url=safeUrl(str(p.src));return url?`[${alt||url}](<${url}>)`:alt;}
        case 'button':{const open=safeUrl(str(p.open));return open?`[${str(p.label)||open}](<${open}>)`:'';}
        case 'divider':return '---';
        case 'badge':return label||text;
      }
      return join([node.children.length?label&&`**${label}**`:label,...node.children.map(visit)]);
    };
    return join(doc.roots.map(visit));
  }

  function fence(src){
    const m=/^ {0,3}(`{3,}|~{3,})[ \t]*cindy-ui(?:[ \t][^\n]*)?(?:\n|$)/.exec(src);if(!m)return null;
    const close=new RegExp(`^ {0,3}${m[1][0]==='`'?'`':'~'}{${m[1].length},}[ \\t]*$`),rest=src.slice(m[0].length),lines=rest.split('\n');
    const end=lines.findIndex(line=>close.test(line));
    if(end<0)return {raw:src,lines,complete:false};
    const body=lines.slice(0,end),consumed=body.concat(lines[end]).join('\n');
    return {raw:m[0]+consumed+(end+1<lines.length?'\n':''),lines:body,complete:true};
  }
  function text(source){
    const lines=String(source||'').split('\n'),out=[];let found=false;
    for(let i=0;i<lines.length;i++){
      const open=OPEN.exec(lines[i]);if(!open){out.push(lines[i]);continue;}
      found=true;const close=new RegExp(`^ {0,3}${open[1][0]==='`'?'`':'~'}{${open[1].length},}[ \\t]*$`),body=[];
      for(i++;i<lines.length&&!close.test(lines[i]);i++)body.push(lines[i]);
      out.push('',markdownOf(parse(body)),'');
    }
    return found?out.join('\n').replace(/\n{3,}/g,'\n\n').trim():String(source||'');
  }
  globalThis.CindyRichAnswer={parse,html,text,fence};
})();
