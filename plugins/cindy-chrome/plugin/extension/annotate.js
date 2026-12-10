'use strict';
(()=>{
  const core=globalThis.CindyRichCore;
  const TEXT={
    zh:{select:'选择',pan:'移动画面',point:'打点',box:'框选',brush:'画笔',arrow:'箭头',undo:'撤销',redo:'重做',remove:'删除标注',zoomIn:'放大',zoomOut:'缩小',fit:'适应宽度',imageUnavailable:'这张图片无法显示。',loading:'正在读取图片…'},
    en:{select:'Select',pan:'Move view',point:'Point',box:'Box',brush:'Brush',arrow:'Arrow',undo:'Undo',redo:'Redo',remove:'Delete mark',zoomIn:'Zoom in',zoomOut:'Zoom out',fit:'Fit to width',imageUnavailable:"This image isn't available.",loading:'Loading picture…'},
  };
  const GLYPH={
    select:'<path d="m4 4 7.07 17 2.51-7.39L21 11.07z"/>',
    pan:'<path d="M18 11V6a2 2 0 0 0-4 0v5"/><path d="M14 10V4a2 2 0 0 0-4 0v6"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.3l-3.6-3.6a2 2 0 0 1 2.8-2.8L7 15"/>',
    point:'<circle cx="12" cy="12" r="10"/><path d="M22 12h-4M6 12H2M12 6V2M12 22v-4"/>',
    box:'<rect width="18" height="18" x="3" y="3" rx="2"/>',
    brush:'<path d="M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z"/>',
    arrow:'<path d="M7 7h10v10"/><path d="M7 17 17 7"/>',
    undo:'<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-15-6.7L3 13"/>',
    redo:'<path d="M21 7v6h-6"/><path d="M3 17a9 9 0 0 1 15-6.7l3 2.7"/>',
    remove:'<path d="M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
    zoomOut:'<path d="M5 12h14"/>',zoomIn:'<path d="M5 12h14M12 5v14"/>',
    fit:'<path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"/>',
  };
  const ZOOM=[1,1.5,2,3,4];
  const escape=text=>String(text??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const glyph=name=>`<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${GLYPH[name]}</svg>`;
  const clamp=n=>Math.min(1,Math.max(0,n));
  const words=locale=>TEXT[locale==='zh-CN'?'zh':'en'];

  function shape(mark,natural,scale,selected,halo){
    const {w,h}=natural,common=`class="${halo?'rich-annotate-halo':'rich-annotate-mark'}" data-mark="${escape(mark.id)}"${selected?' data-selected':''} vector-effect="non-scaling-stroke"`;
    if(mark.type==='point')return `<circle ${common} cx="${mark.x*w}" cy="${mark.y*h}" r="${(halo?7:5)/scale}"/>`;
    if(mark.type==='box'){const bw=mark.w||0,bh=mark.h||0;return `<rect ${common} fill="none" x="${(bw<0?mark.x+bw:mark.x)*w}" y="${(bh<0?mark.y+bh:mark.y)*h}" width="${Math.abs(bw)*w}" height="${Math.abs(bh)*h}"/>`;}
    if(mark.type==='brush')return `<polyline ${common} fill="none" points="${(mark.points||[]).map(([x,y])=>`${x*w},${y*h}`).join(' ')}"/>`;
    const x1=mark.x*w,y1=mark.y*h,x2=(mark.x2??mark.x)*w,y2=(mark.y2??mark.y)*h,angle=Math.atan2(y2-y1,x2-x1),head=12/scale;
    const wing=side=>`${x2-head*Math.cos(angle-side*.45)},${y2-head*Math.sin(angle-side*.45)}`;
    return `<g ${common}><line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" vector-effect="non-scaling-stroke"/><polyline fill="none" points="${wing(1)} ${x2},${y2} ${wing(-1)}" vector-effect="non-scaling-stroke"/></g>`;
  }
  const overlay=(marks,view)=>{
    const scale=view.natural&&view.shownWidth?view.shownWidth/view.natural.w:1;
    return marks.map(m=>shape(m,view.natural,scale,m.id===view.selected,true)).join('')+marks.map(m=>shape(m,view.natural,scale,m.id===view.selected,false)).join('');
  };

  const create=(node)=>({tool:core.richMarkTools(node)[0],zoom:1,selected:null,past:[],future:[],draft:null,natural:null,shownWidth:0,url:''});

  function html({node,view,marks,key,image,locale}){
    const t=words(locale),label=core.richString(node,'label',core.richString(node,'alt'));
    if(image===null)return `<p class="rich-answer-caption" role="status">${t.imageUnavailable}</p>`;
    if(!image)return `<p class="rich-answer-caption" role="status">${t.loading}</p>`;
    view.url=image;
    const button=(name,pressed,disabled)=>`<button type="button" data-a="annotate" data-k="${key}" data-t="${name}" aria-label="${t[name]}" title="${t[name]}"${pressed===undefined?'':` aria-pressed="${pressed}"`}${disabled?' disabled':''}>${glyph(name)}</button>`;
    const shown=view.draft?[...marks,view.draft]:marks,tools=['select','pan',...core.richMarkTools(node)];
    return `<div class="rich-annotate" role="group" tabindex="0" data-annotate="${key}" aria-label="${escape(label)}">`+
      `<div class="rich-annotate-toolbar"><span>${button('undo',undefined,!view.past.length)}${button('redo',undefined,!view.future.length)}</span>`+
      `<span>${tools.map(name=>button(name,view.tool===name)).join('')}${button('remove',undefined,!view.selected)}</span>`+
      `<span>${button('zoomOut',undefined,view.zoom<=ZOOM[0])}<output>${Math.round(view.zoom*100)}%</output>${button('zoomIn',undefined,view.zoom>=ZOOM.at(-1))}${button('fit')}</span></div>`+
      `<div class="rich-annotate-stage" data-tool="${view.tool}"><div class="rich-annotate-image" data-a="canvas" data-k="${key}" style="width:${view.zoom*100}%">`+
      `<img src="${escape(image)}" alt="${escape(core.richString(node,'alt'))}" draggable="false" data-annotate-image="${key}">`+
      (view.natural?`<svg viewBox="0 0 ${view.natural.w} ${view.natural.h}" preserveAspectRatio="none" aria-hidden="true">${overlay(shown,view)}</svg>`+
        shown.map(m=>`<span class="rich-annotate-label" data-mark="${escape(m.id)}"${m.id===view.selected?' data-selected':''} style="left:${m.x*100}%;top:${m.y*100}%">${escape(m.id)}</span>`).join(''):'')+
      `</div></div>${label?`<div class="rich-answer-caption">${escape(label)}</div>`:''}</div>`;
  }

  function act(name,view,marks,commit){
    if(name==='undo'&&view.past.length){view.future.unshift(marks);commit(view.past.pop(),false);}
    else if(name==='redo'&&view.future.length){view.past.push(marks);commit(view.future.shift(),false);}
    else if(name==='remove'&&view.selected){const left=marks.filter(m=>m.id!==view.selected);view.selected=null;commit(left,true);}
    else if(name==='zoomIn')view.zoom=ZOOM.find(z=>z>view.zoom)||view.zoom;
    else if(name==='zoomOut')view.zoom=[...ZOOM].reverse().find(z=>z<view.zoom)||view.zoom;
    else if(name==='fit')view.zoom=1;
    else if(['select','pan','point','box','brush','arrow'].includes(name))view.tool=name;
  }

  const KEYS={v:'select',h:'pan',p:'point',r:'box',b:'brush',a:'arrow',delete:'remove',backspace:'remove','+':'zoomIn','=':'zoomIn','-':'zoomOut','0':'fit'};
  function keyAction(event,node){
    const key=event.key.toLowerCase(),mod=event.metaKey||event.ctrlKey;
    if(mod)return key==='z'?(event.shiftKey?'redo':'undo'):key==='y'?'redo':null;
    const name=KEYS[key];
    return name&&(!['point','box','brush','arrow'].includes(name)||core.richMarkTools(node).includes(name))?name:null;
  }

  function pointer(event,canvas,view,marks,commit,repaint){
    if(event.button!==0)return;
    const stage=canvas.closest('.rich-annotate-stage');
    const markId=event.target.closest?.('[data-mark]')?.getAttribute('data-mark');
    if(view.tool==='select'){view.selected=markId??null;repaint();return;}
    event.preventDefault();
    const at=e=>{const rect=canvas.querySelector('img').getBoundingClientRect();return rect.width&&rect.height?{x:clamp((e.clientX-rect.left)/rect.width),y:clamp((e.clientY-rect.top)/rect.height)}:null;};
    const start=at(event);if(!start)return;
    try{canvas.setPointerCapture(event.pointerId);}catch{}
    const drag={x:event.clientX,y:event.clientY,left:stage.scrollLeft,top:stage.scrollTop},id=core.richNextMarkId(marks);
    if(view.tool==='point'){view.selected=id;commit([...marks,{id,type:'point',...start}],true);return;}
    if(view.tool==='box')view.draft={id,type:'box',...start,w:0,h:0};
    if(view.tool==='arrow')view.draft={id,type:'arrow',...start,x2:start.x,y2:start.y};
    if(view.tool==='brush')view.draft={id,type:'brush',...start,points:[[start.x,start.y]]};
    const move=e=>{
      if(view.tool==='pan'){stage.scrollLeft=drag.left-(e.clientX-drag.x);stage.scrollTop=drag.top-(e.clientY-drag.y);return;}
      const point=at(e),draft=view.draft;if(!point||!draft)return;
      if(draft.type==='box'){draft.w=point.x-draft.x;draft.h=point.y-draft.y;}
      if(draft.type==='arrow'){draft.x2=point.x;draft.y2=point.y;}
      if(draft.type==='brush'){const last=draft.points.at(-1);if(Math.hypot(point.x-last[0],point.y-last[1])>.004&&draft.points.length<400)draft.points.push([point.x,point.y]);}
      const svg=canvas.querySelector('svg');if(svg)svg.innerHTML=overlay([...marks,draft],view);
    };
    const up=()=>{
      canvas.removeEventListener('pointermove',move);canvas.removeEventListener('pointerup',up);canvas.removeEventListener('pointercancel',up);
      let mark=view.draft;view.draft=null;if(!mark)return;
      if(mark.type==='box'){const w=mark.w||0,h=mark.h||0;mark=Math.abs(w)>.005&&Math.abs(h)>.005?{...mark,x:w<0?mark.x+w:mark.x,y:h<0?mark.y+h:mark.y,w:Math.abs(w),h:Math.abs(h)}:null;}
      else if(mark.type==='arrow'&&Math.hypot(mark.x2-mark.x,mark.y2-mark.y)<.01)mark=null;
      else if(mark.type==='brush'&&mark.points.length<2)mark=null;
      if(mark){view.selected=mark.id;commit([...marks,mark],true);}else repaint();
    };
    canvas.addEventListener('pointermove',move);canvas.addEventListener('pointerup',up);canvas.addEventListener('pointercancel',up);
  }
  globalThis.CindyAnnotate={create,html,act,keyAction,pointer};
})();
