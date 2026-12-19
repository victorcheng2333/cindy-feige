'use strict';
(()=>{
  const core=globalThis.CindyRichCore;
  const STATE_KEY='cindy.richAnswer.viewState.v1';
  let initialized=false,dirty=false;
  const save=value=>{
    try{localStorage.setItem(STATE_KEY,value);dirty=false;}catch{}
  };
  const store={
    read:async()=>{try{return localStorage.getItem(STATE_KEY);}catch{return null;}},
    write:async value=>save(value),
    writeSync:save,
  };
  const memory=new core.RichInteractionMemory(store),submissions=new core.RichSubmissionController(memory),calls=new core.RichCallController(memory);

  const TEXT={
    zh:{incomplete:'部分内容未能显示。',calculationUnavailable:'此项暂时无法计算。',invalidImageReference:'图片引用无效，无法显示。',send:'发送消息',sending:'正在发送…',sent:'已提交',sendFailed:'消息未提交，已保留填写内容',sendTooManyArguments:'这条消息一次处理的内容超过 {{limit}} 项。请让助手分组处理后重新生成。',sendValueUnavailable:'这条消息需要的值无法读取。请让助手检查表单字段。',sendTextUnavailable:'无法生成要发送的消息。',run:'执行',callDone:'已提交',calling:'正在执行…如果 Cindy 弹出确认，请在 Cindy 里处理',callFailed:'没有成功，填写内容已保留，可以重试。',callUnavailable:'这个按钮的操作无法使用，请让助手检查。',resultTooLarge:'已执行，但结果太大，这里显示不下。',video:'视频',audio:'音频',addRow:'添加一行',removeRow:'删除这一行',expand:'全屏查看',close:'关闭',step:{done:'已完成',current:'进行中',pending:'未开始',failed:'未通过'}},
    en:{incomplete:'Some content could not be displayed.',calculationUnavailable:'Unable to calculate this value.',invalidImageReference:'This image reference is invalid.',send:'Send Message',sending:'Sending…',sent:'Submitted',sendFailed:'The message was not submitted. Your entries are still here.',sendTooManyArguments:'This message uses more than {{limit}} items in one step. Ask the assistant to split them into smaller groups.',sendValueUnavailable:'A value this message uses is unavailable. Ask the assistant to check the form fields.',sendTextUnavailable:'Could not prepare the message to send.',run:'Run',callDone:'Submitted',calling:'Running… If Cindy asks you to confirm, answer there',callFailed:"Didn't go through. Your entries are kept; try again.",callUnavailable:"This button's action is unavailable. Ask the assistant to check it.",resultTooLarge:'Done, but the result is too large to show here.',video:'Video',audio:'Audio',addRow:'Add row',removeRow:'Remove row',expand:'Open full view',close:'Close',step:{done:'done',current:'in progress',pending:'not started',failed:'failed'}},
  };
  const palette={primary:'var(--sp-text)',secondary:'var(--sp-secondary)',tertiary:'var(--sp-tertiary)',success:'var(--sp-success)',warning:'var(--sp-warning)',danger:'var(--sp-danger)',border:'var(--sp-border)'};
  const SHOWN_LAYOUT=new Set(['stack','row','grid','group','tabs']);
  const MARKDOWN_KINDS=new Set(['markdown','code','diagram','math','image','video','audio']);
  const escape=text=>String(text??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const record=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
  const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
  const display=v=>typeof v==='string'||typeof v==='number'||typeof v==='boolean'?String(v):'';
  const kebab=name=>name.replace(/[A-Z]/g,c=>'-'+c.toLowerCase());
  const round=n=>Math.round(n*10)/10;
  const cellOf=(row,key)=>record(row)&&own(row,key)?row[key]:undefined;
  const invalidImage=src=>/^cindy-media:/i.test(src)&&!/^cindy-media:\/\/blobs\/[a-f0-9]{64}\.[a-zA-Z0-9]+$/.test(src)&&!/^cindy-media:\/\/client-wallpaper\/[a-f0-9]{64}\.(webp|mp4)$/.test(src);

  function icon(name,size=16,stroke=1.75){
    const nodes=core.icons[name]||core.icons.info;
    return `<svg class="rich-answer-icon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${nodes.map(([tag,attrs])=>`<${tag} ${Object.entries(attrs).filter(([k])=>k!=='key').map(([k,v])=>`${k}="${escape(v)}"`).join(' ')}/>`).join('')}</svg>`;
  }
  function visualStyle(node){
    const visual=core.richVisualStyle(node,palette);if(!Object.keys(visual).length)return '';
    const media=['image','video','audio'].includes(node.kind),box={...visual};
    if(media)for(const key of ['height','minHeight','maxHeight'])delete box[key];
    if(typeof box.width==='number'&&box.maxWidth===undefined)box.maxWidth='100%';
    if(typeof box.minWidth==='number')box.minWidth=`min(${box.minWidth}px, 100%)`;
    const unitless=key=>['fontWeight','opacity','flexGrow','flexShrink'].includes(key);
    const css=(key,v)=>typeof v==='number'&&!unitless(key)&&!(key==='lineHeight'&&v<=4)?`${v}px`:String(v);
    let out=Object.entries(box).map(([k,v])=>`${kebab(k)}:${css(k,v)}`);
    out=out.concat(Object.entries(visual).map(([k,v])=>`--rich-${k}:${css(k,v)}`));
    return out.join(';')+';';
  }
  function vectorSvg(node,label){
    const {viewBox,shapes}=core.richVector(node,palette);
    return `<svg class="rich-answer-svg" role="img" aria-label="${escape(label||core.richString(node,'alt'))}" viewBox="${escape(viewBox)}">${shapes.map(({type,props,text})=>{
      const {fill,stroke,...rest}=props,style=[fill&&`fill:${fill}`,stroke&&`stroke:${stroke}`].filter(Boolean).join(';');
      return `<${type} ${Object.entries(rest).map(([k,v])=>`${kebab(k)}="${escape(v)}"`).join(' ')}${style?` style="${escape(style)}"`:''}>${text?escape(text):''}</${type}>`;
    }).join('')}</svg>`;
  }
  function lineSvg(node,data,label,width){
    const plot=core.richLinePlot(data,width,node.props),stroke=core.richColor(node.props.color,palette)||'currentColor';
    const num=(key,fallback)=>core.richNumber(node,key,fallback),aria=`${label}. ${data.map(d=>`${d.label}: ${d.value}`).join(', ')}`;
    let out=`<svg class="rich-answer-line" role="img" aria-label="${escape(aria)}" viewBox="0 0 ${round(plot.width)} ${round(plot.height)}" style="height:${round(plot.height)}px">`;
    for(const t of plot.ticks){
      if(node.props.showGrid!==false)out+=`<line x1="${round(plot.left)}" x2="${round(plot.width-plot.right)}" y1="${round(t.y)}" y2="${round(t.y)}" class="rich-answer-chart-guide"/>`;
      out+=`<text x="${round(plot.left-6)}" y="${round(t.y+4)}" text-anchor="end" class="rich-answer-chart-axis">${escape(t.label)}</text>`;
    }
    out+=`<polyline fill="none" style="stroke:${stroke}" stroke-width="${num('strokeWidth',2)}" stroke-linejoin="round" stroke-linecap="round" points="${plot.points.map(p=>`${round(p.x)},${round(p.y)}`).join(' ')}"/>`;
    for(const t of plot.labels)out+=`<text x="${round(t.x)}" y="${round(plot.labelY)}" text-anchor="middle" class="rich-answer-chart-axis">${escape(t.label)}</text>`;
    for(const p of plot.points){
      if(node.props.showPoints!==false)out+=`<circle cx="${round(p.x)}" cy="${round(p.y)}" r="${num('pointRadius',3)}" style="fill:${stroke}"/>`;
      if(plot.showValues)out+=`<text x="${round(p.x)}" y="${round(p.y-10)}" text-anchor="middle" class="rich-answer-chart-value">${escape(p.value)}</text>`;
    }
    return out+'</svg>';
  }

  function morph(from,to){
    const next=[...to.childNodes];
    for(let i=0;i<next.length;i++){
      const n=next[i],o=from.childNodes[i];
      if(!o){from.appendChild(n);continue;}
      if(o.nodeType!==n.nodeType||o.nodeName!==n.nodeName){from.replaceChild(n,o);continue;}
      if(o.nodeType!==1){if(o.nodeValue!==n.nodeValue)o.nodeValue=n.nodeValue;continue;}
      for(const {name} of [...o.attributes])if(!n.hasAttribute(name))o.removeAttribute(name);
      for(const {name,value} of [...n.attributes])if(o.getAttribute(name)!==value)o.setAttribute(name,value);
      const typing=o===o.ownerDocument.activeElement;
      if(o.nodeName==='TEXTAREA'){if(!typing&&o.value!==n.value)o.value=n.value;continue;}
      if(o.nodeName==='INPUT'){const value=n.getAttribute('value')??'';if(!typing&&o.type!=='file'&&o.value!==value)o.value=value;o.checked=n.hasAttribute('checked');continue;}
      morph(o,n);
      if(o.nodeName==='SELECT'){const chosen=o.querySelector('option[selected]')||o.options[0];if(chosen)o.value=chosen.value;}
    }
    while(from.childNodes.length>next.length)from.lastChild.remove();
  }

  const mounted=new Set();
  const repaintAll=()=>{for(const view of mounted){if(view.seen&&!view.host.isConnected){view.dispose();continue;}view.paint();}};
  memory.subscribe(()=>schedule());
  submissions.subscribe(()=>schedule());
  calls.subscribe(()=>schedule());
  let scheduled=false;
  function schedule(){if(scheduled)return;scheduled=true;queueMicrotask(()=>{scheduled=false;repaintAll();});}

  function mount(host,options){
    if(!initialized){
      initialized=true;
      memory.load().then(()=>memory.subscribe(()=>{dirty=true;}));
      addEventListener('pagehide',()=>{if(dirty)memory.flushSync();});
    }
    const annotate=globalThis.CindyAnnotate;
    for(const view of mounted)if(view.seen&&!view.host.isConnected)view.dispose();
    const stream=new core.RichAnswerStream(),doc=stream.update(options.source,options.complete);
    const t=TEXT[options.locale==='zh-CN'?'zh':'en'],stateKey=options.stateKey;
    const actions=new Map(),chartWidths=new Map(),annotations=new Map();
    let width=host.clientWidth||undefined,observer=null;

    function build(){
      actions.clear();
      const edited=memory.get(stateKey),rootValues=core.richResolvedValues(doc,core.richWithWidth(edited,width));
      const awaited=core.richAwaitedResults(doc,rootValues);
      const nodeAt=(id,values)=>{const found=doc.nodes.get(id);return found&&core.richLaidOut(found,values);};
      const remember=(id,path,node,values)=>{const key=`${id}${path}`;actions.set(key,{node,values});return escape(key);};
      const render=(id,values,path,choice,seen)=>{
        const found=nodeAt(id,values);if(!found||core.richHidden(found)||seen.has(id))return '';
        const inner=content(id,values,path,choice,new Set(seen).add(id));if(!inner)return '';
        const style=visualStyle(found),styled=style?inner.replace(/^<([a-z0-9]+)((?:\s[a-z-]+(?:="[^"]*")?)*?)(\s*\/?)>/i,(m,tag,attrs,end)=>{
          const has=/\sstyle="([^"]*)"/.exec(attrs);
          return `<${tag}${has?attrs.replace(has[0],` style="${has[1]};${escape(style)}"`):`${attrs} style="${escape(style)}"`}${end}>`;
        }):inner;
        if(found.props.expand!==true||options.only)return styled;
        return `<div class="rich-answer-expandable">${styled}<button type="button" class="rich-answer-expand" data-a="expand" data-k="${remember(id,path,found,values)}" aria-label="${t.expand}" title="${t.expand}">${icon('expand',14)}</button></div>`;
      };
      const sendAction=(node,preview,key,ready,choice)=>{
        const {text,issue}=preview,status=submissions.status(`${stateKey}:sent:${key}`,text);
        const disabled=!ready||!options.send||!text||status==='sending'||status==='sent';
        const label=core.richString(node,'label',core.richString(node,'text'))||t.send;
        const feedback=status==='sending'?t.sending:status==='sent'?t.sent:'';
        const shown=text?`<p class="rich-answer-caption rich-answer-send-preview" title="${escape(text)}">${escape(text)}</p>`:'';
        const messages=(ready&&issue?`<p class="rich-answer-caption" role="status">${escape(String(t[issue]||t.sendTextUnavailable).replace('{{limit}}',core.RICH_EXPRESSION_ARGUMENT_LIMIT))}</p>`:'')+(status==='failed'?`<p class="rich-answer-caption" role="alert">${t.sendFailed}</p>`:'');
        const button=`<button type="button" class="rich-answer-button" data-a="send" data-k="${escape(key)}"${disabled?' disabled':''}><span>${escape(choice?label:feedback||label)}</span>${choice?icon(status==='sent'?'check':'enter',14):''}</button>`;
        return `<div class="rich-answer-layout rich-answer-stack rich-answer-send"${choice?' data-choice':''}>${choice?'':shown}${button}${choice?`<div class="rich-answer-choice-details">${shown}${messages}</div>`:messages}</div>`;
      };
      const callAction=(node,values,key,ready)=>{
        const {request,issue}=core.richCallPreview(node,values),{once}=core.richCallOptions(node),status=calls.state(`${stateKey}:call:${key}`,request);
        const busy=status.status==='calling',spent=once&&status.status==='done',disabled=!ready||!options.call||!request||busy||spent;
        const label=core.richString(node,'label',core.richString(node,'text'))||t.run;
        const notes=(busy?`<p class="rich-answer-caption" role="status">${t.calling}</p>`:'')+
          (ready&&issue?`<p class="rich-answer-caption" role="status">${escape(String(t[issue]||t.callUnavailable).replace('{{limit}}',core.RICH_EXPRESSION_ARGUMENT_LIMIT))}</p>`:'')+
          (status.status==='failed'||status.errorCode?`<p class="rich-answer-caption" role="alert">${escape(status.error??t[status.errorCode]??t.callFailed)}</p>`:'');
        return `<div class="rich-answer-layout rich-answer-stack rich-answer-send"><button type="button" class="rich-answer-button" data-a="call" data-k="${escape(key)}"${disabled?' disabled':''}${busy?' aria-busy="true"':''}>${busy?'<span class="rich-answer-spinner" aria-hidden="true"></span>':''}<span>${escape(spent?t.callDone:label)}</span></button>${notes}</div>`;
      };
      const content=(id,values,path,choice,seen)=>{
        const found=nodeAt(id,values);
        const node=SHOWN_LAYOUT.has(found.kind)?core.richShownLayout(found,child=>{const shown=nodeAt(child,values);return !!shown&&core.richHidden(shown);}):found;
        const key=`${id}${path}`,str=(name,fallback)=>core.richString(node,name,fallback),ready=options.complete&&!doc.issues;
        const kids=(inChoice=false,scope=values,scopePath=path)=>node.children.map(child=>render(child,scope,scopePath,inChoice,seen)).join('');
        if(node.kind==='image'&&invalidImage(str('src').trim()))return `<div class="rich-answer-layout rich-answer-stack"><p class="rich-answer-caption" role="status">${options.complete?t.invalidImageReference:'…'}</p></div>`;
        if(core.richReadsAwaited(node,awaited))return '';
        if(core.richCalculationUnavailable(node,values))return `<p class="rich-answer-caption" role="status">${options.complete?t.calculationUnavailable:'…'}</p>`;
        const bind=str('bind',id),label=str('label'),caption=str('caption')?`<div class="rich-answer-caption">${escape(str('caption'))}</div>`:'';
        const dynamic=node.props.src!==null&&typeof node.props.src==='object';
        if(['image','video','audio'].includes(node.kind)){
          const src=dynamic?core.richMediaSource(node,values):str('src').trim();if(!src)return '';
          if(node.kind==='image')return `<div class="rich-answer-content rich-answer-media md">${options.markdown(`![${str('alt').replace(/[\[\]\\\n\r]/g,'')}](<${src.replace(/[\n\r<>]/g,'')}>)`)}${caption}</div>`;
          const youtube=core.youtubeVideo(src),name=str('alt')||label||(node.kind==='audio'?t.audio:t.video);
          if(youtube)return `<div class="rich-answer-layout rich-answer-stack"><a class="rich-answer-poster" href="${escape(youtube.watch)}" target="_blank" rel="noopener noreferrer" title="${escape(name)}"><img src="${escape(youtube.poster)}" alt="${escape(name)}" referrerpolicy="no-referrer"><span aria-hidden="true">▶</span></a>${caption}</div>`;
          return `<div class="rich-answer-layout rich-answer-stack">${options.player?.(src,name,node.kind)??''}${caption}</div>`;
        }
        if(MARKDOWN_KINDS.has(node.kind))return `<div class="rich-answer-content md">${options.markdown(core.richMarkdown(node)||'')}${caption}</div>`;
        switch(node.kind){
          case 'svg':return vectorSvg(node,label);
          case 'heading':return `<h3 class="rich-answer-heading">${escape(core.richLabel(node,values))}</h3>`;
          case 'text':return `<p class="rich-answer-text">${escape(core.richLabel(node,values))}</p>`;
          case 'icon':{const name=str('name');return `<div class="rich-answer-icon-row">${icon(own(core.icons,name)?name:'info',core.richNumber(node,'size',20),core.richNumber(node,'strokeWidth',1.75))}<div><strong>${escape(label||name)}</strong>${str('text')?`<p class="rich-answer-text">${escape(str('text'))}</p>`:''}</div></div>`;}
          case 'divider':return '<hr class="rich-answer-divider">';
          case 'stack':case 'row':case 'grid':case 'group':{
            const choices=(node.kind==='row'||node.kind==='grid')&&node.children.length>1&&node.children.every(child=>{const item=nodeAt(child,values);return item?.kind==='button'&&'send' in item.props&&!('open' in item.props||'call' in item.props);});
            const weights=Array.isArray(node.props.weights),ratio=weights?node.props.weights.filter(v=>typeof v==='number'&&v>0).map(v=>`minmax(0, ${v}fr)`).join(' '):'';
            const style=`--rich-mobile-columns:${core.richNumber(node,'mobileColumns',1)};--rich-columns:${Math.round(Math.max(1,core.richNumber(node,'columns',2)))};${ratio?`--rich-ratio:${ratio};`:''}`;
            const inner=kids(choices);if(!inner)return '';
            return `<div class="rich-answer-layout rich-answer-${node.kind}${weights?' rich-answer-grid':''}${str('layout')==='aside'?' rich-answer-aside':''}"${choices?` data-choice-layout="${weights||node.props.layout==='aside'?'fixed':'flow'}"`:''} style="${style}">${inner}</div>`;
          }
          case 'stat':return `<div class="rich-answer-stat"><div class="rich-answer-caption">${escape(label)}</div><output>${escape(core.richLabel(node,values))}</output></div>`;
          case 'range':{const range=core.richRange(node,values[bind]);return `<label class="rich-answer-control"><span class="rich-answer-control-label"><span>${escape(label)}</span><output>${escape(range.value)}${escape(str('suffix'))}</output></span><input type="range" data-a="range" data-b="${escape(bind)}" min="${range.min}" max="${range.max}" step="${range.step}" value="${range.value}" aria-label="${escape(label)}"></label>`;}
          case 'input':{
            const type=str('type'),current=display(values[bind]),shared=`data-a="input" data-b="${escape(bind)}" maxlength="4096" aria-label="${escape(label)}" placeholder="${escape(str('placeholder'))}"`;
            return `<label class="rich-answer-control"><span>${escape(label)}</span>${type==='textarea'?`<textarea rows="3" ${shared}>${escape(current)}</textarea>`:`<input type="${type==='number'||type==='date'?type:'text'}"${type==='number'?' step="any" data-number':''} ${shared} value="${escape(current)}">`}</label>`;
          }
          case 'check':return `<label class="rich-answer-check"><input type="checkbox" data-a="check" data-b="${escape(bind)}"${values[bind]?' checked':''}><span>${escape(label||str('text'))}</span></label>`;
          case 'select':{
            const list=core.richOptions(node),current=String(values[bind]??'');
            return `<label class="rich-answer-control"><span>${escape(label)}</span><select class="rich-answer-select" data-a="input" data-b="${escape(bind)}">${list.some(o=>o.value==='')?'':`<option value="" disabled${current===''?' selected':''}>${escape(str('placeholder',label))}</option>`}${list.map(o=>`<option value="${escape(o.value)}"${o.value===current?' selected':''}>${escape(o.label)}</option>`).join('')}</select></label>`;
          }
          case 'button':
            if(own(node.props,'open')){const url=core.richOpenTarget(node,values),text=escape(label||str('text'));return url?`<a class="rich-answer-button" href="${escape(url)}" title="${escape(url)}" target="_blank" rel="noopener noreferrer"><span>${text}</span>${icon('external',14)}</a>`:`<button type="button" class="rich-answer-button" disabled><span>${text}</span></button>`;}
            if(own(node.props,'call'))return callAction(node,values,remember(id,path,node,values),ready);
            if(own(node.props,'send'))return sendAction(node,core.richSendPreview(node,values),remember(id,path,node,values),ready,choice);
            return `<button type="button" class="rich-answer-button" data-a="set" data-k="${remember(id,path,node,values)}"><span>${escape(label||str('text'))}</span></button>`;
          case 'form':
            if(own(node.props,'call'))return `<div class="rich-answer-layout rich-answer-stack">${kids()}${callAction(node,values,remember(id,path,node,values),ready)}</div>`;
            if(own(node.props,'send'))return `<div class="rich-answer-layout rich-answer-stack">${kids()}${sendAction(node,core.richSendPreview(node,values),remember(id,path,node,values),ready,false)}</div>`;
            return `<form class="rich-answer-layout rich-answer-stack" data-k="${remember(id,path,node,values)}">${kids()}${label?`<button type="submit" class="rich-answer-button">${escape(label)}</button>`:''}</form>`;
          case 'details':return `<details class="rich-answer-details" data-a="details" data-b="${escape(bind)}"${values[bind]?' open':''}><summary>${escape(label)}</summary><div class="rich-answer-layout rich-answer-stack">${kids()}</div></details>`;
          case 'tabs':{
            const selected=node.children.includes(String(values[bind]))?String(values[bind]):node.children[0];
            return `<div class="rich-answer-tabbed"><div class="rich-answer-tabs" role="tablist" aria-label="${escape(label)}">${node.children.map(child=>`<button type="button" role="tab" class="rich-answer-tab" aria-selected="${selected===child}" data-a="tab" data-b="${escape(bind)}" data-v="${escape(child)}">${escape(core.richString(doc.nodes.get(child),'label',child))}</button>`).join('')}</div>${node.children.map(child=>`<div role="tabpanel"${selected!==child?' hidden':''}>${render(child,values,path,false,seen)}</div>`).join('')}</div>`;
          }
          case 'repeat':{
            const {items,as}=core.richRepeat(node,values);
            if(!items.length)return label?`<p class="rich-answer-caption">${escape(str('empty')||label)}</p>`:'';
            return `<div class="rich-answer-layout rich-answer-stack rich-answer-repeat">${label?`<div class="rich-answer-caption">${escape(label)}</div>`:''}${items.map((item,index)=>`<div class="rich-answer-layout rich-answer-stack rich-answer-repeat-item">${kids(false,core.richRepeatScope(values,as,item,index,items.length),`${path}#${index}`)}</div>`).join('')}</div>`;
          }
          case 'annotate':{
            const src=core.richMediaSource(node,values),at=remember(id,path,node,values);
            if(!annotations.has(key))annotations.set(key,annotate.create(node));
            return `<div class="rich-answer-layout rich-answer-stack">${label?`<div class="rich-answer-caption">${escape(label)}</div>`:''}${annotate.html({node,view:annotations.get(key),marks:core.richMarks(values[bind]),key:at,image:src?options.image?.(src):null,locale:options.locale})}</div>`;
          }
          case 'badge':return `<span class="rich-answer-badge">${escape(core.richLabel(node,values))}</span>`;
          case 'steps':{
            const steps=core.richSteps(node,values),mark={done:icon('check',12,2.25),current:'<span class="rich-answer-step-dot"></span>',pending:'',failed:icon('x',12,2.25)};
            return `<figure class="rich-answer-steps-figure">${label?`<figcaption>${escape(label)}</figcaption>`:''}<ol class="rich-answer-steps"${str('direction')==='row'?' data-direction="row"':''}>${steps.map(s=>`<li data-status="${s.status}"${s.status==='current'?' aria-current="step"':''}><span class="rich-answer-step-mark" title="${t.step[s.status]}">${mark[s.status]}</span><div class="rich-answer-step-body"><span>${escape(s.label)}</span>${s.detail?`<span class="rich-answer-caption">${escape(s.detail)}</span>`:''}</div></li>`).join('')}</ol></figure>`;
          }
          case 'table':{
            const columns=core.richTableColumns(node),rows=core.richTableRows(node,values),editable=typeof node.props.bind==='string';
            const computed=new Set(columns.filter(c=>c.value!==undefined).map(c=>c.key));
            const numeric=new Set(columns.filter(c=>!(editable&&c.input)&&rows.length>0&&rows.every(row=>typeof cellOf(row,c.key)==='number'||cellOf(row,c.key)===undefined)).map(c=>c.key));
            const tableKey=editable?remember(id,path,node,values):'';
            const cellHtml=(row,index,column)=>{
              const cell=cellOf(row,column.key);
              if(!(editable&&column.input&&!computed.has(column.key))){
                const url=column.link&&core.richSafeUrl(cellOf(row,column.link));
                return url?`<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(core.richDisplay(cell)||url)}</a>`:escape(core.richDisplay(cell));
              }
              const shared=`data-a="cell" data-k="${tableKey}" data-row="${index}" data-col="${escape(column.key)}" aria-label="${escape(column.label)}"`;
              if(column.input==='select')return `<select class="rich-answer-select" ${shared}><option value="" disabled${display(cell)===''?' selected':''}>${escape(column.label)}</option>${column.options.map(o=>`<option value="${escape(o.value)}"${o.value===display(cell)?' selected':''}>${escape(o.label)}</option>`).join('')}</select>`;
              return `<input type="${column.input==='number'||column.input==='date'?column.input:'text'}"${column.input==='number'?' step="any"':''} maxlength="1024" ${shared} value="${escape(display(cell))}">`;
            };
            const long=text=>text.length>16;
            return `<div class="rich-answer-table-block">${label?`<div class="rich-answer-caption">${escape(label)}</div>`:''}<div class="rich-answer-table-scroll"><table class="rich-answer-table"${editable?' data-editable':''}><thead><tr>${columns.map(c=>`<th scope="col"${numeric.has(c.key)?' data-numeric':''}>${escape(c.label)}</th>`).join('')}${editable?'<th></th>':''}</tr></thead><tbody>${rows.map((row,index)=>`<tr>${columns.map(c=>`<td${numeric.has(c.key)?' data-numeric':''}${long(core.richDisplay(cellOf(row,c.key)))?' data-long':''}>${cellHtml(row,index,c)}</td>`).join('')}${editable?`<td><button type="button" class="rich-answer-row-remove" data-a="remove" data-k="${tableKey}" data-row="${index}" aria-label="${t.removeRow}" title="${t.removeRow}">${icon('x',14)}</button></td>`:''}</tr>`).join('')}</tbody></table></div>${editable&&rows.length<200?`<button type="button" class="rich-answer-button" data-a="add" data-k="${tableKey}">${icon('plus',14)}<span>${escape(str('addLabel')||t.addRow)}</span></button>`:''}</div>`;
          }
          case 'chart':{
            const data=core.richChart(node,values),figure=body=>`<figure class="rich-answer-chart">${label?`<figcaption>${escape(label)}</figcaption>`:''}${body}${caption}</figure>`;
            if(str('variant')==='line')return figure(`<div class="rich-answer-line-box" data-line="${remember(id,path,node,values)}">${lineSvg(node,data,label,chartWidths.get(key)||width||400)}</div>`);
            const min=Math.min(0,...data.map(d=>d.value)),max=Math.max(0,...data.map(d=>d.value)),span=max-min||1;
            return figure(`<dl>${data.map((d,i)=>{const fill=core.richColor(node.props.colors?.[i],palette)??core.richColor(node.props.color,palette);return `<div><div class="rich-answer-control-label"><dt>${escape(d.label)}</dt><dd>${escape(core.richDisplay(d.value))}</dd></div><div class="rich-answer-track"><div style="margin-left:${round((Math.min(0,d.value)-min)/span*100)}%;width:${round(Math.abs(d.value)/span*100)}%${fill?`;background:${fill}`:''}"></div></div></div>`;}).join('')}</dl>`);
          }
          default:return '';
        }
      };
      const roots=options.only?[options.only.id]:doc.roots;
      const body=roots.map(id=>render(id,options.only?options.only.values:rootValues,options.only?options.only.path:'',false,new Set())).join('');
      return body+(doc.issues>0&&!options.only?`<p class="rich-answer-caption" role="status">${t.incomplete}</p>`:'');
    }

    function paint(){
      const template=document.createElement('template');template.innerHTML=build();
      const next=template.content;
      options.hydrate?.(next);
      morph(host,next);
      let changed=false;
      for(const box of host.querySelectorAll('[data-line]')){
        const w=box.clientWidth,at=box.dataset.line;
        if(w&&chartWidths.get(at)!==w){chartWidths.set(at,w);changed=true;}
      }
      if(changed){const again=document.createElement('template');again.innerHTML=build();options.hydrate?.(again.content);morph(host,again.content);}
      options.painted?.(host);
    }

    const patch=values=>{memory.set(stateKey,values);};
    const tableRows=action=>{
      const {node,values}=action,computed=new Set(core.richTableColumns(node).filter(c=>c.value!==undefined).map(c=>c.key));
      return core.richTableRows(node,values).map(row=>Object.fromEntries(Object.entries(row).filter(([k])=>!computed.has(k))));
    };
    const fresh=key=>actions.get(key);
    function onInput(event){
      const el=event.target.closest?.('[data-a]');if(!el||!host.contains(el))return;
      const a=el.dataset.a,b=el.dataset.b;
      if(a==='range')patch({[b]:Number(el.value)});
      else if(a==='check')patch({[b]:el.checked});
      else if(a==='input')patch({[b]:el.hasAttribute('data-number')?core.richNumberInput(el.value):el.value});
      else if(a==='cell'){
        const action=fresh(el.dataset.k);if(!action)return;
        const column=core.richTableColumns(action.node).find(c=>c.key===el.dataset.col);
        const value=column?.input==='number'?core.richNumberInput(el.value):el.value;
        patch({[action.node.props.bind]:tableRows(action).map((row,i)=>i===Number(el.dataset.row)?{...row,[el.dataset.col]:value}:row)});
      }
    }
    function onClick(event){
      const el=event.target.closest?.('[data-a]');if(!el||!host.contains(el)||el.disabled)return;
      const a=el.dataset.a,key=el.dataset.k;
      if(a==='canvas')return;
      if(a==='tab'){patch({[el.dataset.b]:el.dataset.v});return;}
      const action=key!==undefined&&fresh(key);if(!action)return;
      if(a==='set')patch(core.richAction(action.node,action.values));
      else if(a==='remove')patch({[action.node.props.bind]:tableRows(action).filter((_,i)=>i!==Number(el.dataset.row))});
      else if(a==='add')patch({[action.node.props.bind]:[...tableRows(action),{}]});
      else if(a==='send'){const text=core.richSendPreview(action.node,action.values).text;if(text)void submissions.submit(`${stateKey}:sent:${key}`,text,async value=>!!await options.send(value));}
      else if(a==='call'){const {request}=core.richCallPreview(action.node,action.values),{result,once}=core.richCallOptions(action.node);if(request&&options.call)void calls.call(`${stateKey}:call:${key}`,{stateKey,result,once},request,options.call);}
      else if(a==='annotate')annotate.act(el.dataset.t,annotations.get(key),marksOf(action),(marks,fresh)=>commitMarks(key,marks,fresh)),paint();
      else if(a==='expand')expand(action,key);
    }
    function expand(action,key){
      const id=action.node.id,dialog=document.createElement('dialog');dialog.className='rich-answer-dialog';
      dialog.innerHTML=`<div class="rich-answer-dialog-head"><span class="rich-answer-heading">${escape(core.richString(action.node,'label'))}</span><button type="button" class="rich-answer-expand" aria-label="${t.close}" title="${t.close}">${icon('x',14)}</button></div><div class="rich-answer"></div>`;
      document.body.append(dialog);
      dialog.querySelector('button').onclick=()=>dialog.close();
      dialog.onclose=()=>dialog.remove();
      dialog.showModal();
      mount(dialog.querySelector('.rich-answer'),{...options,only:{id,values:action.values,path:key.slice(id.length)}});
    }
    const marksOf=action=>core.richMarks(core.richResolvedValues(doc,memory.get(stateKey))[core.richString(action.node,'bind',action.node.id)]);
    function commitMarks(key,marks,fresh){
      const action=actions.get(key),view=annotations.get(key);if(!action||!view)return;
      if(fresh){view.past.push(marksOf(action));if(view.past.length>50)view.past.shift();view.future=[];}
      patch({[core.richString(action.node,'bind',action.node.id)]:core.richMarksValue(marks)});
    }
    function onPointer(event){
      const canvas=event.target.closest?.('[data-a=canvas]');if(!canvas||!host.contains(canvas))return;
      const key=canvas.dataset.k,action=actions.get(key),view=annotations.get(key);if(!action||!view||!view.natural)return;
      view.shownWidth=canvas.clientWidth;
      annotate.pointer(event,canvas,view,marksOf(action),(marks,fresh)=>commitMarks(key,marks,fresh),()=>paint());
    }
    function onKey(event){
      const group=event.target.closest?.('[data-annotate]');if(!group||!host.contains(group))return;
      const key=group.dataset.annotate,action=actions.get(key),view=annotations.get(key);if(!action||!view)return;
      const name=annotate.keyAction(event,action.node);if(!name)return;
      event.preventDefault();annotate.act(name,view,marksOf(action),(marks,fresh)=>commitMarks(key,marks,fresh));paint();
    }
    function onLoad(event){
      const image=event.target,key=image.dataset?.annotateImage;if(key===undefined||!host.contains(image))return;
      const view=annotations.get(key);if(!view||(view.natural&&view.loaded===image.src))return;
      view.natural={w:image.naturalWidth||1,h:image.naturalHeight||1};view.loaded=image.src;view.shownWidth=image.clientWidth;paint();
    }
    host.addEventListener('pointerdown',onPointer);host.addEventListener('keydown',onKey);host.addEventListener('load',onLoad,true);
    function onSubmit(event){
      const form=event.target.closest('form[data-k]');if(!form||!host.contains(form))return;
      event.preventDefault();const action=fresh(form.dataset.k);if(action)patch(core.richAction(action.node,action.values));
    }
    function onToggle(event){
      const el=event.target;if(el.dataset?.a!=='details'||!host.contains(el))return;
      if(Boolean(memory.get(stateKey)[el.dataset.b])!==el.open)patch({[el.dataset.b]:el.open});
    }
    host.addEventListener('input',onInput);host.addEventListener('change',onInput);host.addEventListener('click',onClick);host.addEventListener('submit',onSubmit);host.addEventListener('toggle',onToggle,true);

    const view={host,seen:false,paint:()=>{if(host.isConnected)view.seen=true;paint();},dispose(){mounted.delete(view);observer?.disconnect();}};
    mounted.add(view);
    paint();
    if(typeof ResizeObserver!=='undefined'){
      observer=new ResizeObserver(()=>{
        if(host.isConnected)view.seen=true;
        const w=host.clientWidth||undefined;
        if(w&&w!==width){width=w;requestAnimationFrame(()=>paint());}
      });
      observer.observe(host);
    }
    return view;
  }

  function fence(src){
    const m=/^ {0,3}(`{3,}|~{3,})[ \t]*cindy-ui(?:[ \t][^\n]*)?(?:\n|$)/.exec(src);if(!m)return null;
    const close=new RegExp(`^ {0,3}${m[1][0]==='`'?'`':'~'}{${m[1].length},}[ \\t]*$`),rest=src.slice(m[0].length),lines=rest.split('\n');
    const end=lines.findIndex(line=>close.test(line));
    if(end<0)return {raw:src,body:rest,complete:false};
    const consumed=lines.slice(0,end+1).join('\n');
    return {raw:m[0]+consumed+(end+1<lines.length?'\n':''),body:lines.slice(0,end).join('\n'),complete:true};
  }
  const text=source=>core.richAnswerText(core.stripInternalWebCitations(String(source||'')));
  globalThis.CindyRichAnswer={mount,fence,text,repaint:()=>schedule()};
})();
