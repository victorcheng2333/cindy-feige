'use strict';
(()=>{
  const {buildWorkRhythm,clipToColumns}=globalThis.CindyStream;
  const zh={
    kinds:['思考','查看','执行','修改'],phase:(index,total)=>'第 '+index+' 段，共 '+total+' 段',
    working:'正在进行',failed:'出错的步骤',edited:files=>'修改了 '+files.join('、'),
    read:n=>'读取 '+n+' 个文件',find:n=>'搜索 '+n+' 次',
  };
  const en={
    kinds:['Thinking','Looking','Acting','Editing'],phase:(index,total)=>'Phase '+index+' of '+total,
    working:'In progress',failed:'Failed step',edited:files=>'Edited '+files.join(', '),
    read:n=>n===1?'Read 1 file':'Read '+n+' files',find:n=>n===1?'Searched once':'Searched '+n+' times',
  };
  const headline=text=>clipToColumns((text||'').trim().split('\n',1)[0].replace(/^#{1,6}\s+/,'').replace(/!?\[([^\]]*)\]\([^)]+\)/g,'$1').replace(/\*\*|`/g,'').trim(),84);
  function create({el,words,locale,looking,reveal}){
    const labels=()=>locale()==='zh-CN'?zh:en;
    const tooltip=el('div','work-rhythm-card');
    tooltip.id='work-phase-card';tooltip.setAttribute('role','tooltip');tooltip.hidden=true;
    document.body.append(tooltip);
    const data=new WeakMap();
    const deferred=new Map();
    const observer=new IntersectionObserver(entries=>{
      for(const entry of entries)if(entry.isIntersecting)revealBeats(entry.target);
    },{root:document.getElementById('messages'),rootMargin:'440px 0px'});
    function clearDeferred(button){
      if(!deferred.delete(button))return;
      observer.unobserve(button);
      button.style.removeProperty('width');
    }
    function releaseDetached(){
      for(const button of deferred.keys())if(!button.isConnected)clearDeferred(button);
      if(anchor&&!anchor.isConnected)hide();
    }
    function drawBeats(button,cluster){
      clearDeferred(button);
      while(button.childElementCount>cluster.length)button.lastElementChild.remove();
      for(const [i,{level,error}] of cluster.entries()){
        const beat=button.children[i]||el('i','work-rhythm-beat');
        if(beat.dataset.level!==String(level))beat.dataset.level=String(level);
        beat.toggleAttribute('data-error',error);
        if(!beat.parentNode)button.append(beat);
      }
    }
    function revealBeats(button){
      const cluster=deferred.get(button);
      if(cluster)drawBeats(button,cluster);
    }
    let anchor=null,timer=null;
    function hide(){
      clearTimeout(timer);
      anchor?.removeAttribute('aria-describedby');anchor=null;tooltip.hidden=true;
      tooltip.replaceChildren();
    }
    function phaseList(items){
      const groups=[];
      let title='',current=null;
      for(const [index,item] of items.entries()){
        if(item.type==='text'){current=null;title=item.text;continue;}
        if(item.type!=='step'&&item.type!=='think')continue;
        if(!current){
          current={title,start:index,failed:null,beats:[],edits:new Set(),running:false};
          groups.push(current);title='';
        }
        if(!current.title&&item.type==='think'&&item.text)current.title=item.text;
        if(item.kind==='edit'&&item.status==='done'&&item.detail)current.edits.add(item.detail);
        if(item.status==='running')current.running=true;
        const error=item.status==='failed';
        if(error&&current.failed==null)current.failed=index;
        const level=item.type==='think'?1:item.kind==='edit'?4:looking(item)?2:3;
        current.beats.push({level,error});
      }
      return groups;
    }
    function exploration(items){
      const reads=new Set();
      let searches=0;
      for(const item of items){
        if(item.type==='more')return '';
        if(item.type!=='step')continue;
        if(item.kind==='read'&&item.detail&&item.detail!=='rich-answers')reads.add(item.detail);
        else if(item.kind==='find')searches++;
        else return '';
      }
      const names=labels();
      return [reads.size?names.read(reads.size):'',searches?names.find(searches):''].filter(Boolean).join(' · ');
    }
    function merge(groups){
      return {start:groups[0]?.start||0,failed:groups.find(g=>g.failed!=null)?.failed,
        beats:groups.flatMap(g=>g.beats),running:groups.some(g=>g.running),edits:new Set(groups.flatMap(g=>[...g.edits]))};
    }
    function countNode(level,text,tag='span'){
      const node=el(tag,'work-rhythm-count'),beat=el('i','work-rhythm-beat');
      node.dataset.kind=String(level);beat.dataset.level=level==='error'?'3':String(level);
      if(level==='error')beat.dataset.error='';
      beat.setAttribute('aria-hidden','true');
      node.append(beat,document.createTextNode(text));
      return node;
    }
    function counts(parent,beats){
      const totals=[0,0,0,0];
      for(const beat of beats)totals[beat.level-1]++;
      totals.forEach((count,i)=>{
        if(count)parent.append(countNode(i+1,labels().kinds[i]+' '+count));
      });
    }
    function show(button){
      const info=data.get(button);
      if(!button.isConnected||button.getClientRects().length===0||!info)return hide();
      const {phase,position,items}=info;
      const copy=words(),names=labels(),failed=items[phase.failed];
      const heading=headline(phase.title);
      tooltip.replaceChildren();
      if(heading)tooltip.append(el('div','work-rhythm-card-title',heading));
      const stats=el('div','work-rhythm-counts');
      counts(stats,phase.beats);tooltip.append(stats);
      if(phase.edits.size)tooltip.append(el('div','work-rhythm-files',clipToColumns(names.edited([...phase.edits].slice(0,3)),84)));
      if(failed){
        const label=failed.label||[copy.verbs[failed.kind]||copy.verbs.tool,failed.detail].filter(Boolean).join(' ');
        tooltip.append(countNode('error',names.failed+' · '+clipToColumns(label,64)));
      }
      const foot=[position,phase.running?names.working:'',failed?copy.openFailedStep:copy.openPhase];
      tooltip.append(el('div','work-rhythm-card-foot',foot.filter(Boolean).join(' · ')));
      button.setAttribute('aria-describedby',tooltip.id);
      tooltip.hidden=false;
      const rect=button.getBoundingClientRect(),width=tooltip.offsetWidth,height=tooltip.offsetHeight;
      const top=rect.top>=height+14?rect.top-height-6:rect.bottom+6;
      tooltip.style.left=Math.max(8,Math.min(innerWidth-width-8,rect.left+(rect.width-width)/2))+'px';
      tooltip.style.top=Math.max(8,Math.min(innerHeight-height-8,top))+'px';
    }
    function preview(button,now){
      revealBeats(button);
      hide();anchor=button;
      if(now)show(button);
      else timer=setTimeout(()=>{if(anchor===button)show(button);},280);
    }
    function makeButton(){
      const button=el('button','work-rhythm-cluster');
      button.type='button';
      button.onpointerenter=()=>preview(button,false);
      button.onfocus=()=>{if(button.matches(':focus-visible'))preview(button,true);};
      button.onblur=button.onpointerleave=()=>{if(anchor===button)hide();};
      button.onclick=e=>{
        e.preventDefault();e.stopPropagation();hide();
        revealBeats(button);
        const {box,items,phase}=data.get(button);
        reveal(box,items,phase);
      };
      return button;
    }
    function paint(box,items,defer){
      const copy=words(),summary=box.querySelector('summary'),groups=phaseList(items);
      let bar=summary.querySelector('.work-rhythm');
      const layout=buildWorkRhythm(groups.map(g=>g.beats));
      if(!layout.length||layout.length===1&&layout[0].length<2){
        if(anchor&&bar?.contains(anchor))hide();
        bar?.remove();return;
      }
      if(!bar){
        bar=el('span','work-rhythm');bar.setAttribute('role','group');bar.setAttribute('aria-label',copy.rhythm);
        bar.dataset.chatCopyExclude='';
        bar.onkeydown=e=>{
          if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return;
          const next=e.key==='ArrowRight'?e.target.nextElementSibling:e.target.previousElementSibling;
          if(!next)return;
          e.preventDefault();e.stopPropagation();next.focus();
        };
        summary.append(bar);
      }
      while(bar.childElementCount>layout.length)bar.lastElementChild.remove();
      for(const [index,cluster] of layout.entries()){
        const combined=layout.length!==groups.length;
        const phase=combined?merge(groups):groups[index];
        const position=combined?copy.rhythm:labels().phase(index+1,layout.length);
        const button=bar.children[index]||makeButton();
        button.tabIndex=index===0?0:-1;
        button.setAttribute('aria-label',[position,headline(phase.title),phase.failed!=null?copy.openFailedStep:copy.openPhase].filter(Boolean).join(' · '));
        data.set(button,{box,items,phase,position});
        if(defer&&!button.childElementCount){
          button.style.width=(8+4*cluster.length)+'px';
          deferred.set(button,cluster);observer.observe(button);
        }else drawBeats(button,cluster);
        if(!button.parentNode)bar.append(button);
        if(anchor===button&&!tooltip.hidden)show(button);
      }
      if(anchor&&!anchor.isConnected)hide();
    }
    function overview(box,items){
      const copy=words(),total=merge(phaseList(items));
      const older=items.reduce((n,item)=>n+(item.type==='more'?item.count:0),0);
      const summary=el('div','work-overview');
      summary.append(el('span','work-total',copy.workOverview.replace('{{n}}',total.beats.length+older)));
      counts(summary,total.beats);
      if(total.failed!=null){
        const go=countNode('error',copy.workFailed.replace('{{n}}',total.beats.filter(b=>b.error).length),'button');
        go.type='button';go.classList.add('work-overview-failed');go.title=copy.openFailedStep;
        go.onclick=()=>reveal(box,items,total);
        summary.append(go);
      }
      const bar=box.querySelector('.work-rhythm');
      if(bar){
        delete bar.dataset.brush;
        for(const node of summary.querySelectorAll('[data-kind]')){
          node.onpointerenter=node.onfocus=()=>{bar.dataset.brush=node.dataset.kind;};
          node.onpointerleave=node.onblur=()=>{delete bar.dataset.brush;};
        }
      }
      return summary;
    }
    document.addEventListener('keydown',event=>{
      if(event.key!=='Escape'||tooltip.hidden)return;
      hide();event.stopImmediatePropagation();event.preventDefault();
    },true);
    document.addEventListener('scroll',()=>{if(anchor)hide();},true);
    document.addEventListener('visibilitychange',hide);
    addEventListener('resize',hide);
    return {paint,overview,hide,releaseDetached,exploration};
  }
  globalThis.CindyWorkRhythm={create};
})();
