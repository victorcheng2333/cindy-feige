'use strict';
(()=>{
  const distance=list=>list.scrollHeight-list.scrollTop-list.clientHeight;
  const atBottom=list=>distance(list)<=globalThis.CindyStream.REPIN_AT_BOTTOM_PX;
  const nearBottom=48;
  const canFollow=list=>list.hidden||distance(list)<nearBottom;
  function followIntent(list,get,set,onScroll){
    const {resolveNearBottomOnScroll,shouldRepinOnWheel,shouldUnpinOnWheel}=globalThis.CindyStream;
    let previous=0;
    const nested=(target,up)=>{
      for(let node=target;node&&node!==list;node=node.parentElement){
        if(node.scrollHeight-node.clientHeight<=1||!(up?node.scrollTop>1:distance(node)>1))continue;
        if(['auto','scroll','overlay'].includes(getComputedStyle(node).overflowY))return true;
      }
      return false;
    };
    list.addEventListener('wheel',e=>{
      const {deltaX,deltaY}=e;
      if(e.ctrlKey||e.metaKey||!deltaY||Math.abs(deltaY)<Math.abs(deltaX)||nested(e.target,deltaY<0))return;
      if(shouldUnpinOnWheel({deltaX,deltaY,scrollHeight:list.scrollHeight,clientHeight:list.clientHeight}))set(false);
      else if(shouldRepinOnWheel({deltaX,deltaY,distanceFromBottom:distance(list)}))set(true);
    },{passive:true});
    list.addEventListener('scroll',()=>{
      const top=list.scrollTop,delta=top-previous,gap=distance(list);
      previous=top;
      if(!list.hidden){
        const following=gap<=1||resolveNearBottomOnScroll({
          wasNearBottom:get()&&delta>=-1,distanceFromBottom:gap,scrollDelta:delta,thresholdPx:nearBottom,directionDeadZonePx:1,
        });
        set(following);
      }
      onScroll();
    },{passive:true});
  }
  function create(list,session,{key,read}){
    const positions=new Map();
    let timer=null,pending=null;
    const usable=()=>!list.hidden&&!document.hidden&&list.clientWidth>=150&&list.clientHeight>=64;
    const cancel=()=>{pending=null;};
    for(const event of ['wheel','pointerdown','touchstart','keydown'])list.addEventListener(event,cancel,{passive:true});
    const ready=read.then(saved=>{
      if(!key||!Array.isArray(saved[key]))return;
      for(const entry of saved[key].slice(-8)){
        if(typeof entry?.id!=='string')continue;
        const expanded=Array.isArray(entry.expanded)?entry.expanded.filter(Number.isFinite).slice(-40):[];
        const phases=Array.isArray(entry.phases)?entry.phases.slice(-40).filter(pair=>Array.isArray(pair)&&
          expanded.includes(pair[0])&&Array.isArray(pair[1])&&pair[1].length<=80&&pair[1].every(Number.isSafeInteger)):[];
        if(!Number.isFinite(entry.at)||!Number.isFinite(entry.offset)){
          if(expanded.length)positions.set(entry.id,{id:entry.id,expanded,phases});
        }else positions.set(entry.id,{...entry,expanded,phases});
      }
    }).catch(()=>{});
    function save(id){
      clearTimeout(timer);
      if(!id||list.hidden||list.clientWidth<150||list.clientHeight<64||pending===id)return;
      let next=null;
      if(!atBottom(list)){
        const top=list.getBoundingClientRect().top;
        const rows=list.querySelectorAll(':scope > [data-turn-at]');
        const anchor=Array.from(rows).find(row=>row.getBoundingClientRect().bottom>=top);
        if(anchor)next={
          id,at:Number(anchor.dataset.turnAt),user:anchor.classList.contains('user'),
          offset:Math.round(anchor.getBoundingClientRect().top-top),
          width:list.clientWidth,height:anchor.offsetHeight,
          open:!!anchor.querySelector('details.work[open]'),
        };
      }
      const expanded=[],phases=[];
      for(const work of [...list.querySelectorAll(':scope > [data-turn-at] > details.work[open]')].slice(-40)){
        const at=Number(work.parentElement.dataset.turnAt);
        if(!Number.isFinite(at))continue;
        expanded.push(at);
        const sections=[...work.querySelectorAll('.work-phase')];
        if(sections.length)phases.push([at,sections.filter(node=>node.firstElementChild.open).map(node=>Number(node.dataset.start))]);
      }
      if(expanded.length)next={id,...next,expanded,phases};
      if(!next&&!positions.has(id)||JSON.stringify(next)===JSON.stringify(positions.get(id)))return;
      positions.delete(id);
      if(next)positions.set(id,next);
      if(positions.size>8)positions.delete(positions.keys().next().value);
      if(session&&key)session.set({[key]:[...positions.values()]}).catch(()=>{});
    }
    function schedule(id,disclosure=false){
      if(!usable()||pending===id||!disclosure&&!positions.has(id)&&atBottom(list))return;
      clearTimeout(timer);
      timer=setTimeout(()=>save(id),200);
    }
    function restore(id){
      const position=positions.get(id);
      pending=null;
      if(!position)return false;
      if(!usable()){pending=id;return true;}
      const rows=Array.from(list.querySelectorAll(':scope > [data-turn-at]'));
      const expanded=new Set(position.expanded);
      const phases=new Map(position.phases);
      for(const row of rows){
        const at=Number(row.dataset.turnAt);
        if(!expanded.has(at))continue;
        row.querySelector(':scope > details.work:not([open]) > summary')?.click();
        const open=phases.get(at);
        if(open)for(const node of row.querySelectorAll('.work-phase')){
          if(node.firstElementChild.open!==open.includes(Number(node.dataset.start)))node.querySelector('summary')?.click();
        }
      }
      if(!Number.isFinite(position.at)){list.scrollTop=list.scrollHeight;return true;}
      const anchor=rows.find(row=>
        Number(row.dataset.turnAt)===position.at&&row.classList.contains('user')===position.user);
      if(!anchor)return false;
      const work=anchor.querySelector('details.work');
      if(work&&position.open&&!work.open)work.querySelector(':scope > summary')?.click();
      const ratio=position.offset<0&&position.width!==list.clientWidth&&position.height>0?anchor.offsetHeight/position.height:1;
      const offset=Math.max(1-anchor.offsetHeight,position.offset*ratio);
      list.scrollTop+=anchor.getBoundingClientRect().top-list.getBoundingClientRect().top-offset;
      return true;
    }
    function resume(id){
      if(!pending||pending!==id||!usable())return false;
      return restore(id);
    }
    return {ready,restore,resume,save,schedule,cancel,get pending(){return !!pending;}};
  }
  globalThis.CindyReadingPosition={create,atBottom,canFollow,followIntent};
})();
