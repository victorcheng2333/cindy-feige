'use strict';
(()=>{
  const NS='http://www.w3.org/2000/svg',MARKS=()=>globalThis.CindyModelMarks||{};
  const PANEL_HEIGHT=408;
  const EFFORT_ORDER=['none','minimal','low','medium','high','xhigh','max','ultra','persistent'];
  const TIER={none:'#a3a3a3',minimal:'#2AAE5B',low:'#2AAE5B',medium:'#14B8A6',high:'#3B82F6',xhigh:'#4F46E5',max:'#8B5CF6',ultra:'#8B5CF6',persistent:'#8B5CF6'};
  const ENGINE={cc:{label:'Claude',title:'Claude Code',color:'#d97757'},codex:{label:'Codex',title:'Codex',color:'#7a9dff'},pi:{label:'Pi',title:'Pi',color:'#607f71'},antigravity:{label:'Agy',title:'Agy',color:'#4f8df5'},acp:{label:'Plugin',title:'Plugin Engine',color:'#111111'}};
  const HIDDEN_ENGINES=new Set();
  const GROK_CUBE_PATH='M457.43,125.94L244.42,2.96c-6.84-3.95-15.28-3.95-22.12,0L9.3,125.94c-5.75,3.32-9.3,9.46-9.3,16.11v247.99c0,6.65,3.55,12.79,9.3,16.11l213.01,122.98c6.84,3.95,15.28,3.95,22.12,0l213.01-122.98c5.75-3.32,9.3-9.46,9.3-16.11v-247.99c0-6.65-3.55-12.79-9.3-16.11h-.01ZM444.05,151.99l-205.63,356.16c-1.39,2.4-5.06,1.42-5.06-1.36v-233.21c0-4.66-2.49-8.97-6.53-11.31L24.87,145.67c-2.4-1.39-1.42-5.06,1.36-5.06h411.26c5.84,0,9.49,6.33,6.57,11.39h-.01Z';
  const COPY={
    en:{effort:'Reasoning effort',engine:'Engine',noEngineModels:'No models for this engine yet.',back:'Back',recent:'Recent',favorites:'Favorites',all:'All',list:'Model list',noFavorites:'No favorites yet — hover a model and hit ☆ to pin it here',noRecent:'No recent models yet — pick a model and it will show up here',loading:'Loading models…',failed:'Could not load models.',retry:'Retry',configure:'Configure models',save:'Save to favorites',unsave:'Remove from favorites',customize:'Customize',context:'context',faster:'Faster',smarter:'Smarter',recommended:'Recommended',fast:'Fast · priority speed · uses more quota',recommendedSetup:'Recommended setup',customized:'Customized',reset:'Reset to recommended',savedSetup:'Saved setup',prefsDenied:'Allow Cindy Chrome to read your model favorites in Cindy to see favorites and recent models here.',prefsUnsupported:'Update Cindy to see your favorites and recent models here.',prefsUnavailable:'Open Cindy to load your favorites and recent models.',updateCindy:'Update Cindy to choose models here.',favoriteFailed:'Could not update favorites.',
      efforts:{none:'Off',minimal:'Minimal',low:'Low',medium:'Medium',high:'High',xhigh:'Extra High',max:'Maximum',ultra:'Ultra',persistent:'Persistent'},compact:{xhigh:'Extra',max:'Max'}},
    'zh-CN':{effort:'推理强度',engine:'引擎',noEngineModels:'这个引擎下还没有可用的模型。',back:'返回',recent:'最近使用',favorites:'收藏',all:'全部',list:'模型列表',noFavorites:'还没有收藏——把鼠标停到模型行上，点 ☆ 存到这里',noRecent:'还没有最近使用——选一个模型后，它会出现在这里',loading:'正在读取模型…',failed:'读取模型失败。',retry:'重试',configure:'配置模型',save:'存为收藏',unsave:'取消收藏',customize:'自定义',context:'上下文',faster:'更快',smarter:'更智能',recommended:'推荐',fast:'快速 · 优先加速 · 消耗更多配额',recommendedSetup:'推荐配置',customized:'已自定义',reset:'恢复推荐',savedSetup:'收藏配置',prefsDenied:'在 Cindy 中允许 Cindy Chrome 读取模型收藏后，这里会显示你的收藏和最近使用。',prefsUnsupported:'更新 Cindy 后，这里会显示你的收藏和最近使用。',prefsUnavailable:'打开 Cindy 后即可读取你的收藏和最近使用。',updateCindy:'更新 Cindy 后即可在这里选择模型。',favoriteFailed:'收藏没有改成功。',
      efforts:{none:'关闭',minimal:'最小',low:'低',medium:'中',high:'高',xhigh:'超高',max:'最高',ultra:'极致',persistent:'持久'},compact:{}},
  };
  const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  function svg(size,viewBox='0 0 24 24'){const s=document.createElementNS(NS,'svg');s.setAttribute('viewBox',viewBox);s.setAttribute('width',size);s.setAttribute('height',size);s.setAttribute('aria-hidden','true');return s;}
  function path(parent,d,attrs={}){const p=document.createElementNS(NS,'path');p.setAttribute('d',d);for(const [k,v] of Object.entries({fill:'currentColor',...attrs}))p.setAttribute(k,v);parent.append(p);return p;}
  const LUCIDE={back:['m15 18-6-6 6-6'],history:['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8','M3 3v5h5','M12 7v5l4 2'],star:['M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z'],grid:['M3 3h7v7H3z','M14 3h7v7h-7z','M14 14h7v7h-7z','M3 14h7v7H3z'],sliders:['M10 5H3','M12 19H3','M14 3v4','M16 17v4','M21 12h-9','M21 19h-5','M21 5h-7','M8 10v4','M8 12H3'],plus:['M5 12h14','M12 5v14'],check:['M20 6 9 17l-5-5'],down:['m6 9 6 6 6-6'],zap:['M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z']};
  function lucide(name,size,{fill=false,stroke=2}={}){const s=svg(size);for(const d of LUCIDE[name])path(s,d,{fill:fill?'currentColor':'none',stroke:'currentColor','stroke-width':stroke,'stroke-linecap':'round','stroke-linejoin':'round'});return s;}

  // ---- Brand and engine marks (same data and rules as the app's ModelIconMark/ProviderMark) ----
  function providerMark(model,size=13){
    const base=String(model.providerId||'').startsWith('remote~')?String(model.providerId).split('~').slice(2).join('~'):model.providerId;
    const m=MARKS(),kind=(m.logos?.[model.logoKind]||['anthropic','openai','openai-spectrum','cindy','xd'].includes(model.logoKind))?model.logoKind:(m.byId?.[model.providerId]||m.byId?.[base]);
    if(kind==='anthropic')return single(m.anthropic,size);
    if(kind==='openai'||kind==='openai-spectrum')return single(m.openai,size);
    if(kind==='cindy')return cindyMark(size);
    if(kind==='xd'){const s=svg(size,m.xd.viewBox);s.setAttribute('width',15);s.setAttribute('height',9);for(const d of m.xd.paths)path(s,d);return s;}
    if(kind&&m.logos?.[kind])return single(m.logos[kind],size);
    const name=(model.remote?.provider||model.provider||base||'').trim();if(!name)return el('span');
    return el('span','monogram',Array.from(name)[0].toUpperCase());
  }
  function modelMark(model,size=13){
    const icon=(model.icon||'').toLowerCase();
    const id=String(model.modelId||model.route?.model||'').toLowerCase();
    const grp=String(model.group||'').toLowerCase();
    if(/claude|anthropic/.test(icon)||id.startsWith('claude-')||grp==='claude')return single(MARKS().anthropic,size);
    if(/codex|openai|gpt/.test(icon)||id.startsWith('gpt-')||grp==='openai')return single(MARKS().openai,size);
    if(/cindy|xd/.test(icon))return cindyMark(size);
    if(/gemini/.test(icon)||id.startsWith('gemini-')||grp==='gemini')return engineMark('antigravity',size);
    if(/grok|composer/.test(icon)||id.startsWith('grok')||id.startsWith('composer')||grp==='grok'||grp==='composer'||String(model.providerId||'').toLowerCase().includes('grok'))return grokMark(size);
    return providerMark(model,size);
  }
  function single(d,size){const s=svg(size);if(d)path(s,d);return s;}
  function grokMark(size){const s=single(GROK_CUBE_PATH,size);s.setAttribute('viewBox','0 0 466.73 532.09');return s;}
  function cindyMark(size){const m=MARKS().cindy||{},s=svg(size),g=document.createElementNS(NS,'g');g.setAttribute('transform',m.transform||'');path(g,m.path||'');path(g,m.earring||'',{fill:m.earringColor||'#F70121'});s.append(g);return s;}
  function acpEngineMeta(list){
    const acpRows=(list||[]).filter(r=>r.visible&&r.engines.some(e=>e.agent==='acp'));
    const names=[...new Set(acpRows.map(r=>(r.harnessName||r.remote?.provider||r.provider||'').trim()).filter(Boolean))];
    const label=names.length===1?names[0]:'Plugin';
    const isGrok=label.toLowerCase().includes('grok')||acpRows.some(r=>String(r.providerId||'').toLowerCase().includes('grok'));
    return {label,title:label,isGrok};
  }
  function engineMark(agent,size=12,meta=null){
    const m=MARKS(),s=svg(size);
    if(agent==='cc')path(s,m.claudeCode||'',{'fill-rule':'evenodd'});
    else if(agent==='codex'){const g=document.createElementNS(NS,'g');g.setAttribute('transform','translate(12 12) scale(1.1) translate(-12 -12)');path(g,(m.codexOutline||'')+'z',{fill:'none',stroke:'currentColor','stroke-width':2,'stroke-linejoin':'round'});path(g,m.codexGlyphs||'',{stroke:'currentColor','stroke-width':.5,'stroke-linejoin':'round'});s.append(g);}
    else if(agent==='pi')path(s,'M3 7h18M9 7 7 20M16 7v10q0 3 4 2',{fill:'none',stroke:'currentColor','stroke-width':2.5,'stroke-linecap':'round'});
    else if(agent==='antigravity'){
      s.setAttribute('viewBox','14 14 152 152');
      path(s,'M144.248 149.062C151.748 154.688 162.998 150.938 152.685 140.625C121.748 110.625 128.31 28.125 89.8727 28.125C51.4352 28.125 57.9977 110.625 27.0602 140.625C15.8102 151.875 27.9977 154.688 35.4977 149.062C64.5602 129.375 62.6852 94.6875 89.8727 94.6875C117.06 94.6875 115.185 129.375 144.248 149.062Z');
    }
    else if(agent==='acp'){
      if(meta?.isGrok)return grokMark(size);
      else path(s,'M12 3 4 7.5v9L12 21l8-4.5v-9L12 3ZM12 12 20 7.5M12 12v9M12 12 4 7.5',{fill:'none',stroke:'currentColor','stroke-width':1.9,'stroke-linecap':'round','stroke-linejoin':'round'});
    }
    else{const c=document.createElementNS(NS,'circle');c.setAttribute('cx','12');c.setAttribute('cy','12');c.setAttribute('r','4');c.setAttribute('fill','currentColor');s.append(c);}
    return s;
  }
  // Remote models arrive as providerId remote~<device>~<provider> and provider "<name> · <computer>".
  function placeOf(providerId,label){
    if(!String(providerId).startsWith('remote~'))return null;
    const rest=providerId.slice(7),cut=rest.indexOf('~'),deviceId=cut>0?rest.slice(0,cut):rest,text=label||'',i=text.lastIndexOf(' · ');
    return {deviceId,device:i>=0?text.slice(i+3):deviceId.slice(0,12),provider:i>=0?text.slice(0,i):(text||rest.slice(cut+1))};
  }
  const formatContext=t=>t>=1e6?`${Number.isInteger(t/1e6)?t/1e6:Number((t/1e6).toFixed(1))}M`:t>=1000?`${Number.isInteger(t/1000)?t/1000:Number((t/1000).toFixed(0))}K`:String(t);

  // ---- Catalog: one row per provider+model, engines as candidates ----
  function displayName(model){
    const id=model.route.model,name=model.name||id;
    if(model.route.agentKind!=='antigravity'||name!==id)return name;
    if(id==='gemini-4-neon')return 'Gemini Neon';
    if(id==='gemini-helium')return 'Gemini Helium';
    if(id==='gemini-pro-orchestrator-neon')return 'Orchestrator (Neon)';
    if(id==='gemini-pro-orchestrator')return 'Orchestrator';
    const claude=/^claude-(opus|sonnet|haiku)-(\d+)-(\d+)$/.exec(id);
    if(claude)return 'Claude '+claude[1][0].toUpperCase()+claude[1].slice(1)+' '+claude[2]+'.'+claude[3];
    return name;
  }
  function catalog(list){
    const rows=new Map();
    for(const m of list||[]){
      const key=m.route.providerId+'\n'+m.route.model;
      let row=rows.get(key);
      if(!row){row={key,providerId:m.route.providerId,modelId:m.route.model,name:displayName(m),provider:m.provider,harnessName:m.harnessName,group:m.group,remote:placeOf(m.route.providerId,m.provider),description:m.description,icon:m.icon,logoKind:m.logoKind,contextWindow:m.contextWindow,visible:m.visible!==false,engines:[]};rows.set(key,row);}
      row.visible||=m.visible!==false;
      if(HIDDEN_ENGINES.has(m.route.agentKind))continue;
      row.engines.push({agent:m.route.agentKind,efforts:(m.efforts||[]).filter(e=>EFFORT_ORDER.includes(e)).sort((a,b)=>EFFORT_ORDER.indexOf(a)-EFFORT_ORDER.indexOf(b)),defaultEffort:m.defaultEffort||m.route.effort||'',supportsFastMode:m.supportsFastMode===true,route:m.route});
    }
    return [...rows.values()].filter(r=>r.engines.length);
  }
  const sameConfig=(a,b)=>!!a&&!!b&&a.providerId===b.providerId&&a.modelId===b.modelId&&a.agent===b.agent&&(a.effort||'')===(b.effort||'')&&(a.fast||false)===(b.fast||false);
  const configOf=c=>({providerId:c.providerId,modelId:c.modelId,agent:c.agent,...(c.effort?{effort:c.effort}:{}),...(c.fast?{fast:c.fast}:{})});

  // Engines in the order the app's engine bar shows them.
  const ENGINE_ORDER=['cc','codex','pi','antigravity','acp'];
  function create({trigger,locale:getLocale,data,selected,select,favorite,memory,configure,status,subscriptions}){
    let copy=COPY.en,host=null,panel=null,inner=null,list=null,bar=null,footer=null,flyout=null,engine='cc',rows=[];
    const access=new Map();
    let expandedSources=false;
    const sourceToggle=el('button','mp-sources');
    sourceToggle.type='button';
    sourceToggle.onclick=()=>{
      expandedSources=!expandedSources;
      closeFlyout();draw();place(false);
      sourceToggle.focus({preventScroll:true});
      list.scrollTop=0;
    };
    const providerByRow=new WeakMap();
    function showSubscriptions(){
      if(!subscriptions)return;
      const current=list,agent=engine;
      const ids=Array.from(list.querySelectorAll('.mp-row'),row=>providerByRow.get(row));
      if(!ids.length)return;
      const key=JSON.stringify([agent,...new Set(ids)]);
      if(!access.has(key))access.set(key,subscriptions(agent).catch(()=>[]));
      access.get(key).then(providers=>{
        if(current!==list||agent!==engine||!Array.isArray(providers))return;
        const confirmed=new Set(providers);
        for(const row of list.querySelectorAll('.mp-row')){
          const badge=row.querySelector('.mp-subscription');
          if(!badge)continue;
          const subscribed=confirmed.has(providerByRow.get(row));
          badge.hidden=!subscribed;
          row.setAttribute('aria-label',row.dataset.description+(subscribed?' · '+badge.textContent:''));
        }
      });
    }
    const engineOf=(row,cfg)=>row.engines.find(e=>e.agent===cfg?.agent)||row.engines[0];
    const engines=()=>{const all=new Set(rows.filter(r=>r.visible).flatMap(r=>r.engines.map(e=>e.agent)));return [...ENGINE_ORDER.filter(a=>all.has(a)),...[...all].filter(a=>!ENGINE_ORDER.includes(a))];};
    const isPicked=(row,sel=selected())=>!!sel&&sel.agent===engine&&sel.providerId===row.providerId&&sel.modelId===row.modelId;
    // A row runs on the engine chosen in the bar: the live selection, then the row's memory for that engine, then recommended.
    function rowConfig(row){
      const sel=selected();if(isPicked(row,sel))return configOf(sel);
      const e=row.engines.find(x=>x.agent===engine)||row.engines[0],mem=memory.get(row.key),own=mem&&mem.agent===e.agent?mem:null;
      return configOf({providerId:row.providerId,modelId:row.modelId,agent:e.agent,effort:own&&e.efforts.includes(own.effort)?own.effort:undefined,fast:own&&e.supportsFastMode?own.fast:undefined});
    }
    const resolve=cfg=>{const row=rows.find(r=>r.providerId===cfg.providerId&&r.modelId===cfg.modelId);return row&&row.engines.some(e=>e.agent===cfg.agent)?row:null;};
    const label=(cfg,row)=>{const e=engineOf(row,cfg);const effort=cfg.effort||e.defaultEffort;return {engine:e,effort};};
    const effortText=effort=>getLocale()==='zh-CN'?copy.efforts[effort]||effort:(copy.compact[effort]||copy.efforts[effort]||effort);

    // ---- Trigger: engine, model, computer, effort, Fast ----
    function paintTrigger(){
      copy=COPY[getLocale()]||COPY.en;const sel=selected(),row=sel&&resolve(sel);
      const box=trigger;box.replaceChildren();
      if(sel&&row){
        const {engine:e,effort}=label(sel,row);
        const acpMeta=e.agent==='acp'?{label:row.harnessName||row.remote?.provider||row.provider||'Plugin',title:row.harnessName||row.remote?.provider||row.provider||'Plugin',isGrok:String(row.providerId||'').toLowerCase().includes('grok')||String(row.provider||'').toLowerCase().includes('grok')}:null;
        const em=el('span','trigger-engine');em.style.color=e.agent==='acp'?'':(ENGINE[e.agent]?.color||'');em.append(engineMark(e.agent,12,acpMeta));box.append(em,el('span','trigger-name',row.name));
        if(effort)box.append(el('span','trigger-effort',effortText(effort)));
        if(sel.fast){const z=el('span','trigger-bolt');z.append(lucide('zap',13,{fill:true,stroke:1.5}));box.append(z);}
        box.title=[acpMeta?.title||ENGINE[e.agent]?.title,row.name,row.remote?.device,effort&&effortText(effort),sel.fast&&copy.fast].filter(Boolean).join(' · ');
      }else{
        box.title=sel?.label||status.defaultLabel();
        box.append(el('span','trigger-name',box.title));
      }
      box.setAttribute('aria-label',box.title);
      box.setAttribute('aria-haspopup','dialog');
      const chev=el('span','trigger-chevron');chev.append(lucide('down',14));box.append(chev);
      box.setAttribute('aria-expanded',String(!!host));
    }

    function open(keyboard=false){
      if(host||trigger.disabled)return;copy=COPY[getLocale()]||COPY.en;rows=catalog(data().models);
      const sel=selected(),available=engines();engine=sel&&available.includes(sel.agent)?sel.agent:(available.includes('cc')?'cc':available[0]||'cc');
      host=el('div','mp-host'+(keyboard?' mp-kb':''));host.setAttribute('role','dialog');host.setAttribute('aria-label',copy.list);panel=el('div','mp-panel');inner=el('div','mp-inner');
      host.addEventListener('pointerdown',()=>host?.classList.remove('mp-kb'),true);
      bar=el('div','mp-engines');bar.setAttribute('role','tablist');bar.setAttribute('aria-label',copy.engine);
      list=el('div','mp-list');list.setAttribute('role','listbox');list.setAttribute('aria-label',copy.list);
      footer=el('div','mp-footer');const cfg=el('button','mp-configure');cfg.type='button';cfg.append(lucide('plus',14),el('span',undefined,copy.configure));cfg.onclick=()=>{close();configure();};footer.append(cfg);
      expandedSources=false;
      inner.append(bar,list,footer);panel.append(inner);host.append(panel);document.body.append(host);
      paintTrigger();draw();place(true);
      document.addEventListener('pointerdown',outside,true);document.addEventListener('focusin',outside,true);document.addEventListener('keydown',keys,true);window.addEventListener('resize',close);
    }
    function place(initial){
      const t=trigger.getBoundingClientRect(),vw=innerWidth,edge=(trigger.closest('form')||trigger).getBoundingClientRect().right;
      const width=Math.max(Math.min(Math.max(300,Math.min(420,vw-24)),vw-16,edge-8),t.width);
      const right=Math.max(8,vw-edge);
      panel.style.width=width+'px';const height=fit();
      host.style.right=right+'px';
      if(!initial||matchMedia('(prefers-reduced-motion: reduce)').matches){Object.assign(panel.style,{width:width+'px',height:height+'px'});panel.classList.add('settled');settle();return;}
      const p=panel;
      Object.assign(p.style,{width:t.width+'px',height:t.height+'px',borderRadius:t.height/2+'px',transform:`translateY(${t.height+6}px)`});
      requestAnimationFrame(()=>requestAnimationFrame(()=>{if(panel!==p)return;p.classList.add('open');Object.assign(p.style,{width:width+'px',height:height+'px',borderRadius:'12px',transform:'none'});setTimeout(()=>{if(panel!==p)return;p.classList.add('settled');settle();},220);}));
    }
    function fit(){
      const t=trigger.getBoundingClientRect();
      const above=t.top-14,below=innerHeight-t.bottom-14;
      const height=Math.max(0,Math.min(PANEL_HEIGHT,Math.max(above,below)));
      host.style.bottom=(above>=height?innerHeight-t.top+6:below-height+8)+'px';
      return height;
    }
    function settle(){
      if(host.contains(document.activeElement))return;
      (list.querySelector('.mp-row.selected')||bar.querySelector('.mp-engine-tab.active')||list.querySelector('button')||footer.querySelector('button'))?.focus({preventScroll:true});
      scrollToSelected();
    }
    function close(){
      if(!host)return;closeFlyout();
      document.removeEventListener('pointerdown',outside,true);document.removeEventListener('focusin',outside,true);document.removeEventListener('keydown',keys,true);window.removeEventListener('resize',close);
      const h=host,p=panel,t=trigger.getBoundingClientRect();
      h.inert=true;h.style.pointerEvents='none';
      host=panel=inner=list=bar=footer=glide=glideRow=null;access.clear();
      p.classList.remove('settled');p.classList.add('closing');Object.assign(p.style,{width:t.width+'px',height:t.height+'px',borderRadius:t.height/2+'px',transform:`translateY(${t.height+6}px)`});
      setTimeout(()=>{h.remove();},matchMedia('(prefers-reduced-motion: reduce)').matches?0:240);
      paintTrigger();
    }
    function outside(e){if(!host)return;if(host.contains(e.target)||trigger.contains(e.target)||flyout?.contains(e.target))return;close();}
    function keys(e){
      if(e.isComposing||e.keyCode===229)return;
      if(e.key==='Escape'){
        e.preventDefault();e.stopPropagation();
        if(flyout){const row=flyout.row;closeFlyout();row?.focus();}
        else{close();trigger.focus();}
        return;
      }
      if(flyout||e.metaKey||e.ctrlKey||e.altKey)return;
      const tab=e.target.closest?.('.mp-engine-tab');
      const row=e.target.closest?.('.mp-row');
      if(!tab&&(!row||e.target!==row))return;
      if(tab&&e.key==='ArrowDown'){
        e.preventDefault();(list.querySelector('.mp-row.selected')||list.querySelector('.mp-row'))?.focus();return;
      }
      const forward=tab?'ArrowRight':'ArrowDown',backward=tab?'ArrowLeft':'ArrowUp';
      if([forward,backward,'Home','End'].includes(e.key)){
        e.preventDefault();
        host?.classList.add('mp-kb');
        const options=Array.from(tab?bar.children:list.querySelectorAll('.mp-row'));
        const at=options.indexOf(tab||row),step=e.key===forward?1:-1;
        const index=e.key==='Home'?0:e.key==='End'?options.length-1:(at+step+options.length)%options.length;
        if(tab)options[index].click();else options[index].focus();
        return;
      }
      if(!row)return;
      if(e.key==='Enter'||e.key===' '){e.preventDefault();row.click();}
      else if(e.key==='ArrowLeft'){e.preventDefault();row.querySelector('.mp-customize')?.click();}
    }

    // ---- Engine bar (the app's VendorSegmentedSwitcher) ----
    function drawBar(){
      bar.replaceChildren();
      const acpMeta=acpEngineMeta(rows);
      for(const a of engines()){
        const on=a===engine,b=el('button','mp-engine-tab'+(on?' active':''));b.type='button';b.setAttribute('role','tab');b.tabIndex=on?0:-1;b.setAttribute('aria-selected',String(on));
        const info=a==='acp'?acpMeta:ENGINE[a];
        b.title=info?.title||a;
        const m=el('span','mp-engine-mark');m.append(engineMark(a,13,a==='acp'?acpMeta:null));b.append(m,el('span','mp-engine-label',info?.label||a));
        b.onclick=()=>{if(engine===a)return;engine=a;closeFlyout();draw();panel.style.height=fit()+'px';list.scrollTop=0;scrollToSelected();bar.querySelector('.active')?.focus({preventScroll:true});};bar.append(b);
      }
    }

    // ---- List ----
    function draw(){
      if(!host)return;
      const focus=document.activeElement,anchor=focus.closest('.mp-row')?.dataset.anchor;
      const onTab=bar.contains(focus),onList=list.contains(focus);
      const d=data(),available=engines();
      if(!available.includes(engine))engine=available[0]||'cc';
      drawBar();list.replaceChildren();glide=glideRow=null;sourceToggle.hidden=true;
      if(d.state==='loading'){const n=el('div','mp-empty');n.append(el('span','mp-spinner'),el('span',undefined,copy.loading));list.append(n);return;}
      if(d.state==='failed'&&d.error==='INVALID_OPERATION'){list.append(el('div','mp-empty',copy.updateCindy));return;}
      if(d.state==='failed'){const n=el('div','mp-empty',copy.failed+' '),b=el('button','mp-link',copy.retry);b.type='button';b.onclick=()=>status.reload();n.append(b);list.append(n);return;}
      const shown=rows.filter(r=>r.visible&&r.engines.some(e=>e.agent===engine));
      const favItems=(d.favorites||[]).filter(f=>f.agent===engine).map(f=>{const r=resolve(f);return r&&r.visible?{fav:f,row:r}:null;}).filter(Boolean);
      const favConfigs=favItems.map(x=>configOf(x.fav));
      const recentItems=(d.recents||[]).filter(r=>r.agent===engine).map(r=>{const row=resolve(r);return row&&row.visible?{rec:r,row}:null;}).filter(Boolean)
        .filter(x=>!favConfigs.some(fc=>fc.providerId===x.row.providerId&&fc.modelId===x.row.modelId&&fc.agent===x.rec.agent)).slice(0,3);
      if(favItems.length){
        const h=el('div','mp-section');h.append(el('span','mp-section-title',copy.favorites));
        list.append(h);
        for(const {fav,row} of favItems)list.append(rowEl(row,{kind:'favorite',cfg:configOf(fav),uid:fav.uid,anchor:'fav:'+fav.uid}));
      }
      if(recentItems.length){
        if(list.querySelector('.mp-row'))list.append(el('div','mp-divider'));
        const h=el('div','mp-section');h.append(el('span','mp-section-title',copy.recent));
        list.append(h);
        for(const {rec,row} of recentItems)list.append(rowEl(row,{kind:'recent',cfg:configOf(rec),anchor:'recent:'+row.key}));
      }
      const byProvider=items=>{const m=new Map();for(const r of items){if(!m.has(r.providerId))m.set(r.providerId,[]);m.get(r.providerId).push(r);}return [...m.values()];};
      // Like the Mac picker: no separate computer heading, each group names its provider and, on the right, its computer.
      const group=(items,title,switcher=false)=>{
        if(list.querySelector('.mp-row'))list.append(el('div','mp-divider'));
        const first=items[0],h=el('div','mp-section');
        const name=el('span','mp-section-title',title||(first.remote?first.remote.provider:(first.provider||first.providerId)));
        if(switcher){
          sourceToggle.replaceChildren(name,lucide('down',13));
          sourceToggle.hidden=false;
          sourceToggle.setAttribute('aria-expanded',String(expandedSources));
          sourceToggle.title=expandedSources?(getLocale()==='zh-CN'?'只看当前账号':'Show current account'):(getLocale()==='zh-CN'?'查看其他账号':'Show other accounts');
          h.append(sourceToggle);
        }else h.append(name);
        if(first.remote)h.append(el('span','mp-section-device',first.remote.device));
        list.append(h);for(const row of items)list.append(rowEl(row));
      };
      const local=shown.filter(r=>!r.remote);
      const builtin=engine==='antigravity'?local.filter(r=>/^antigravity(?:-[a-z0-9]{8})?$/.test(r.providerId)):[];
      if(builtin.length){
        const sources=byProvider(builtin),zh=getLocale()==='zh-CN';
        const current=sources.find(items=>items.some(row=>isPicked(row)))||
          sources.find(items=>items[0].providerId==='antigravity')||sources[0];
        const title=items=>{
          const {providerId,provider}=items[0];
          if(provider&&provider!==providerId&&provider!=='Agy')return provider.startsWith('Agy · ')?provider:'Agy · '+provider;
          if(sources.length===1)return 'Agy';
          if(providerId==='antigravity')return zh?'Agy · 默认账号':'Agy · Default account';
          return (zh?'Agy · 账号 ':'Agy · Account ')+(sources.indexOf(items)+1);
        };
        group(current,title(current),sources.length>1);
        if(expandedSources)for(const items of sources)if(items!==current)group(items,title(items));
      }
      const nonBuiltinLocal=byProvider(local.filter(r=>!builtin.includes(r)));
      if(engine==='acp'&&nonBuiltinLocal.length===1&&nonBuiltinLocal[0].some(r=>r.group)){
        const byGroup=new Map();
        for(const r of nonBuiltinLocal[0]){
          const g=r.group||(r.provider||r.providerId);
          if(!byGroup.has(g))byGroup.set(g,[]);
          byGroup.get(g).push(r);
        }
        for(const [g,items] of byGroup)group(items,g);
      }else nonBuiltinLocal.forEach(items=>group(items));
      byProvider(shown.filter(r=>r.remote)).forEach(items=>group(items));
      if(d.partial||d.moreUnavailable){
        const zh=getLocale()==='zh-CN';
        const note=el('div','mp-more');note.setAttribute('role','status');
        if(d.partial)note.append(el('span','mp-spinner'),zh?'正在读取其他电脑的模型…':'Loading models on other computers…');
        else{
          const retry=el('button','mp-link',copy.retry);retry.type='button';
          retry.onclick=()=>status.reload();
          note.append(zh?'其他电脑的模型暂时不可用。':'Other computers are unavailable.',retry);
        }
        list.append(note);
      }else if(!shown.length)list.append(el('div','mp-empty',copy.noEngineModels));
      const hl=el('span','mp-glide');list.prepend(hl);glide=hl;
      const choices=Array.from(list.querySelectorAll('.mp-row'));
      showSubscriptions();
      const active=choices.find(r=>r.dataset.anchor===anchor)||list.querySelector('.mp-row.selected')||choices[0];
      if(active)active.tabIndex=0;
      if(flyout?.anchor){
        flyout.row=choices.find(r=>r.dataset.anchor===flyout.anchor);
        if(flyout.row)moveGlide(flyout.row);else closeFlyout();
      }
      list.onpointerover=e=>moveGlide(e.target.closest('.mp-row')||flyout?.row||null);
      list.onpointerleave=()=>moveGlide(flyout?.row||null);
      list.onfocusin=e=>{
        const r=e.target.closest('.mp-row');if(!r)return;
        const current=list.querySelector('.mp-row[tabindex="0"]');
        if(current!==r){if(current)current.tabIndex=-1;r.tabIndex=0;}
        if(host?.classList.contains('mp-kb'))moveGlide(r);
      };
      if(onList&&active)active.focus({preventScroll:true});
      else if(onTab||onList)bar.querySelector('.active')?.focus({preventScroll:true});
    }
    let glide=null,glideRow=null;
    function moveGlide(row){
      if(!glide||glideRow===row)return;
      glideRow?.classList.remove('glided');glideRow=row;
      if(!row){glide.classList.remove('on');return;}
      row.classList.add('glided');glide.style.transform=`translateY(${row.offsetTop}px)`;glide.style.height=row.offsetHeight+'px';glide.style.left=row.offsetLeft+'px';glide.style.width=row.offsetWidth+'px';glide.classList.add('on');
    }
    function scrollToSelected(){const r=list?.querySelector('.mp-row.selected');if(r)list.scrollTop=Math.max(0,r.offsetTop+r.offsetHeight/2-list.clientHeight*.35);}

    function favoriteButton(row,cfg,uid,refresh){
      const d=data();
      if(d.preferences!=='ok'||row.remote||!['cc','codex','pi'].includes(cfg.agent))return null;
      const saved=(d.favorites||[]).find(f=>uid?f.uid===uid:sameConfig(configOf(f),cfg));
      const star=el('button','mp-star'+(saved?' filled':''));
      star.type='button';star.title=saved?copy.unsave:copy.save;
      star.setAttribute('aria-label',star.title);star.setAttribute('aria-pressed',String(!!saved));
      star.append(lucide('star',14,{fill:!!saved}));
      star.onclick=async event=>{
        event.stopPropagation();
        if(star.disabled)return;
        star.disabled=true;
        try{
          await favorite(saved?{kind:'remove',expected:saved}:{kind:'add',item:cfg});
          if(star.isConnected)refresh?.();
          draw();
        }catch{status.error(copy.favoriteFailed);}
        finally{star.disabled=false;}
      };
      return star;
    }
    function rowEl(row,opts={}){
      const kind=opts.kind||'model',uid=opts.uid;
      const cfg=opts.cfg||rowConfig(row),sel=selected();
      const picked=kind==='favorite'?(!!sel&&sel.favoriteUid===uid):kind==='recent'?false:isPicked(row,sel);
      const e=engineOf(row,cfg),effort=cfg.effort||e.defaultEffort;
      const r=el('div','mp-row'+(picked?' selected':''));r.tabIndex=-1;r.setAttribute('role','option');r.setAttribute('aria-selected',String(picked));r.dataset.anchor=opts.anchor||row.key;
      if(e.agent==='antigravity')r.classList.add('mp-agy');
      r.setAttribute('aria-label',[row.name,row.remote?.device||row.provider,effort&&effortText(effort)].filter(Boolean).join(' · '));
      r.dataset.description=r.getAttribute('aria-label');providerByRow.set(r,row.providerId);
      const line=el('div','mp-line'),icon=el('span','mp-icon');icon.append(modelMark(row,13));
      const name=el('span','mp-name',row.name);name.title=row.name;line.append(icon,name);
      if(e.agent==='antigravity'&&(/\borchestrator\b/i.test(row.modelId)||/\borchestrator\b/i.test(row.name)))
        line.append(el('span','mp-orch','Orch'));
      if(kind!=='model'&&row.remote)line.append(el('span','mp-row-device',row.remote.device));
      if(effort){const t=el('span','mp-effort',effortText(effort));t.title=copy.efforts[effort]||effort;line.append(t);}
      if(cfg.fast){const z=el('span','mp-fast');z.append(lucide('zap',12,{fill:true,stroke:1.5}));line.append(z);}
      line.append(el('span','mp-fill'));
      const controls=el('span','mp-access');
      if(subscriptions){
        const badge=el('span','mp-subscription',getLocale()==='zh-CN'?'订阅':'Subscription');badge.hidden=true;
        controls.append(badge);
      }
      if(e.efforts.length>=2||e.supportsFastMode){const c=el('button','mp-customize');c.type='button';c.title=copy.customize;r.setAttribute('aria-keyshortcuts','ArrowLeft');c.setAttribute('aria-label',copy.customize);c.append(lucide('sliders',14));c.onclick=ev=>{ev.stopPropagation();openFlyout(r,{kind:kind==='favorite'?'favorite':'model',cfg,row,uid});};controls.append(c);}
      if(controls.childElementCount)line.append(controls);
      const star=favoriteButton(row,cfg,uid);
      if(star)line.append(star);
      if(picked)line.append(lucide('check',15));
      r.append(line);
      r.onclick=()=>{select({...cfg,...(kind==='favorite'?{favoriteUid:uid}:{})});close();status.done();};
      r.oncontextmenu=ev=>{ev.preventDefault();openFlyout(r,{kind:kind==='favorite'?'favorite':'model',cfg,row,uid});};
      return r;
    }

    // ---- Configuration card (the app's flyout; overlaid inside the narrow side panel) ----
    function closeFlyout(){flyout?.remove();flyout=null;}
    function openFlyout(rowNode,item){
      closeFlyout();const {kind,row,uid}=item;let cfg={...item.cfg};
      const card=el('div','mp-flyout');card.setAttribute('role','dialog');card.setAttribute('aria-label',row.name);card.row=rowNode;card.anchor=rowNode.dataset.anchor;flyout=card;
      const apply=async next=>{
        const prev=cfg;cfg=configOf(next);
        if(kind==='favorite'){const d=data(),expected=(d.favorites||[]).find(f=>f.uid===uid);try{if(expected)await favorite({kind:'update',expected,item:cfg});}catch{cfg=prev;status.error(copy.favoriteFailed);}}
        else memory.set(row.key,{agent:cfg.agent,effort:cfg.effort,fast:cfg.fast});
        const sel=selected();
        if(sel&&((kind==='favorite'&&sel.favoriteUid===uid)||(kind==='model'&&!sel.favoriteUid&&sel.providerId===row.providerId&&sel.modelId===row.modelId)))select({...cfg,...(kind==='favorite'?{favoriteUid:uid}:{})});
        paint();draw();paintTrigger();
      };
      function paint(){
        card.replaceChildren();const engine=engineOf(row,cfg);
        const head=el('div','mf-head');
        const back=el('button','mf-back');back.type='button';back.title=copy.back;back.setAttribute('aria-label',copy.back);back.append(lucide('back',15));
        back.onclick=()=>{const target=card.row;closeFlyout();target?.focus();};
        head.append(back,el('div','mf-name',row.name));
        const star=favoriteButton(row,cfg,uid,()=>kind==='favorite'?closeFlyout():paint());
        if(star)head.append(star);
        card.append(head);
        card.append(el('div','mf-meta',[row.provider,row.contextWindow?formatContext(row.contextWindow)+(getLocale()==='zh-CN'?' ':' ')+copy.context:''].filter(Boolean).join(' · ')));
        const controls=el('div','mf-controls');
        if(engine.efforts.length>=2)controls.append(slider(engine,cfg.effort||engine.defaultEffort,v=>apply({...cfg,effort:v===engine.defaultEffort?undefined:v})));
        else controls.append(el('div','mf-spacer'));
        if(engine.supportsFastMode){const f=el('button','mf-fast'+(cfg.fast?' on':''));f.type='button';f.title=copy.fast;f.setAttribute('aria-label',copy.fast);f.setAttribute('aria-pressed',String(!!cfg.fast));f.append(lucide('zap',14,{fill:!!cfg.fast,stroke:1.75}));f.onclick=()=>apply({...cfg,fast:cfg.fast?undefined:true});controls.append(f);}
        card.append(controls);
        const bar=el('div','mf-status');
        const recommended=!cfg.effort&&!cfg.fast;
        if(kind==='favorite'){bar.append(el('span',undefined,copy.savedSetup+' · '));const a=el('button','mp-link',copy.unsave);a.type='button';a.onclick=async()=>{if(a.disabled)return;a.disabled=true;const f=(data().favorites||[]).find(f=>f.uid===uid);try{if(f)await favorite({kind:'remove',expected:f});}catch{status.error(copy.favoriteFailed);}finally{a.disabled=false;}closeFlyout();draw();};bar.append(a);}
        else if(recommended)bar.append(el('span',undefined,copy.recommendedSetup));
        else{bar.append(el('span',undefined,copy.customized+' · '));const a=el('button','mp-link',copy.reset);a.type='button';a.onclick=()=>{memory.delete(row.key);apply({providerId:row.providerId,modelId:row.modelId,agent:cfg.agent});memory.delete(row.key);};bar.append(a);}
        card.append(bar);
        if(card.isConnected)focusControl();
      }
      const focusControl=()=> (card.querySelector('.mf-thumb')||card.querySelector('.mf-fast')||card.querySelector('button'))?.focus({preventScroll:true});
      paint();host.append(card);
      const p=panel.getBoundingClientRect(),r=rowNode.getBoundingClientRect(),narrow=p.width<360,w=narrow?Math.max(220,p.width-16):Math.min(280,p.width-16);
      card.classList.toggle('narrow',narrow);
      card.style.width=w+'px';card.style.left=Math.max(8,p.left+(p.width-w)/2)+'px';
      card.style.top=Math.min(Math.max(p.top+8,r.top-12),Math.max(8,p.bottom-card.offsetHeight-8))+'px';
      moveGlide(rowNode);focusControl();
    }
    function slider(engine,value,onCommit){
      const levels=engine.efforts,box=el('div','mf-slider'),track=el('div','mf-track'),fill=el('div','mf-fill'),thumb=el('div','mf-thumb'),bubble=el('div','mf-bubble');
      thumb.tabIndex=0;thumb.setAttribute('role','slider');thumb.setAttribute('aria-label',copy.effort);thumb.setAttribute('aria-valuemin','0');thumb.setAttribute('aria-valuemax',String(levels.length-1));
      let index=Math.max(0,levels.indexOf(value));
      const ends=el('div','mf-ends');ends.append(el('span',undefined,copy.faster),el('span',undefined,copy.smarter));
      for(let i=1;i<levels.length-1;i++){const dot=el('span','mf-dot');dot.style.left=`calc(${i/(levels.length-1)*100}% )`;track.append(dot);}
      track.append(fill);box.append(bubble,track,thumb,ends);
      const paint=()=>{const pct=index/(levels.length-1)*100,lv=levels[index],c=TIER[lv]||'#3B82F6';fill.style.width=`calc(${pct}% + 6px)`;fill.style.background=c;thumb.style.left=pct+'%';thumb.style.setProperty('--tier',c);thumb.setAttribute('aria-valuenow',String(index));thumb.setAttribute('aria-valuetext',copy.efforts[lv]||lv);
        bubble.replaceChildren();const dot=el('span','mf-bubble-dot');dot.style.background=c;bubble.append(dot,el('span',undefined,(copy.efforts[lv]||lv)+(lv===engine.defaultEffort?' · '+copy.recommended:'')));bubble.style.left=pct+'%';};
      const commit=()=>onCommit(levels[index]);
      const fromX=x=>{const r=track.getBoundingClientRect();index=Math.round(Math.min(1,Math.max(0,(x-r.left)/r.width))*(levels.length-1));paint();};
      box.addEventListener('pointerdown',e=>{if(e.button)return;box.setPointerCapture(e.pointerId);box.classList.add('dragging');fromX(e.clientX);const move=ev=>fromX(ev.clientX),up=()=>{box.classList.remove('dragging');box.removeEventListener('pointermove',move);box.removeEventListener('pointerup',up);box.removeEventListener('pointercancel',up);commit();};box.addEventListener('pointermove',move);box.addEventListener('pointerup',up);box.addEventListener('pointercancel',up);});
      thumb.addEventListener('keydown',e=>{const k={ArrowLeft:-1,ArrowDown:-1,ArrowRight:1,ArrowUp:1}[e.key];if(k!==undefined||e.key==='Home'||e.key==='End'){e.preventDefault();e.stopPropagation();index=e.key==='Home'?0:e.key==='End'?levels.length-1:Math.min(levels.length-1,Math.max(0,index+k));paint();commit();}});
      paint();return box;
    }
    trigger.addEventListener('mousedown',e=>e.preventDefault());
    trigger.addEventListener('click',e=>host?close():open(e.detail===0));
    function refresh(){
      rows=catalog(data().models);paintTrigger();
      if(!host)return;
      const wasEmpty=!list.querySelector('.mp-row'),top=list.scrollTop;
      draw();
      if(panel.classList.contains('settled')){
        panel.style.height=fit()+'px';
        if(wasEmpty)settle();else list.scrollTop=top;
      }
    }
    return {open,close,refresh,paintTrigger,get isOpen(){return !!host;},resolveName(cfg){const row=cfg&&resolve(cfg);return row?.name;},catalog:()=>rows};
  }
  globalThis.CindyModelPicker={create,catalog};
})();
