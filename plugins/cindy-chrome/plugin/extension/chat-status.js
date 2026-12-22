'use strict';
(()=>{
  const zh={
    newChat:'新对话',usage:'对话统计',capacity:'上下文窗口',close:'关闭',
    quota:'账号额度',leftLabel:'剩余',reset:'后重置',stale:'上次记录',unlimited:'不限额',task:'本任务',updated:'记录于',expired:'等待刷新',
    units:{day:'天',hour:'小时',minute:'分钟',second:'秒'},weekly:'每周',scoped:'模型专用',
    questions:n=>n+' 轮',questionCount:'可见提问',totalTurns:'提问轮次',statsShort:'统计',steps:'执行步骤',time:'已记录用时',tokens:'累计 Token',
    cost:'本对话费用',reference:'参考费用',mixed:'综合费用',model:'当前模型',used:'已占用',left:'剩余容量',window:'窗口容量',
    paid:'按量费用',value:'订阅价值',taskValue:'本任务价值',separate:'多币种',recorded:'仅汇总已记录的费用。订阅价值为估算，不会额外扣费。',unpriced:'暂时没有已记录的费用。',
    active:'当前网页',tabs:'附加网页',quotes:'引用',pictures:'图片',none:'未关联网页',
    usageNote:'累计用量包含历次请求，和当前上下文占用不同。',
    unknown:'Cindy 尚未返回当前上下文占用。',estimated:'费用为估算值，实际金额以服务商账单为准。',
    detail:'在 Cindy 中查看',contextNote:'接近上限时，模型可能会压缩较早的内容。',
  };
  const en={
    newChat:'New chat',usage:'Chat statistics',capacity:'Context window',close:'Close',
    quota:'Account limits',leftLabel:'left',reset:'until reset',stale:'Last reported',unlimited:'Unlimited',task:'Task',updated:'As of',expired:'Awaiting refresh',
    units:{day:'d',hour:'h',minute:'m',second:'s'},weekly:'Weekly',scoped:'Model-specific',
    questions:n=>n+(n===1?' turn':' turns'),questionCount:'Visible questions',totalTurns:'Total turns',statsShort:'Stats',steps:'Steps',time:'Recorded work',tokens:'Total tokens',
    cost:'Chat cost',reference:'Reference cost',mixed:'Combined cost',model:'Current model',used:'Used',left:'Remaining',window:'Capacity',
    paid:'Metered cost',value:'Subscription value',taskValue:'Task value',separate:'Currencies',recorded:'Recorded costs only. Subscription values are estimates and do not represent extra charges.',unpriced:'No recorded costs yet.',
    active:'Current page',tabs:'Added tabs',quotes:'Quotes',pictures:'Pictures',none:'No page attached',
    usageNote:'Total usage includes previous requests. Context usage measures the current window.',
    unknown:'Cindy has not reported current context usage yet.',estimated:'Estimated cost. Check your provider for the final amount.',
    detail:'View in Cindy',contextNote:'Earlier context may be compacted as the window fills up.',
  };
  function short(n){
    if(n<1000)return String(n);
    const million=n>=1000000,value=n/(million?1000000:1000);
    return (Number.isInteger(value)?String(value):value.toFixed(1))+(million?'M':'K');
  }
  function money({currency,amount}){
    const symbol=currency==='CNY'?'¥':'$';
    return amount>0&&amount<0.01?'<'+symbol+'0.01':symbol+amount.toFixed(2);
  }
  function taskPrice(info,t){
    const costs=info?.recordedCosts;
    if(costs?.total)return (costs.total.approximate&&!costs.estimated.length?'≈':'')+money(costs.total);
    if(costs){
      const byCurrency=new Map();
      for(const item of [...costs.actual,...costs.estimated]){
        const prev=byCurrency.get(item.currency);
        if(prev){prev.amount+=item.amount;prev.approximate=prev.approximate||item.approximate;}
        else byCurrency.set(item.currency,{currency:item.currency,amount:item.amount,approximate:item.approximate,estimated:!costs.actual.includes(item)});
      }
      const parts=[...byCurrency.values()].map(item=>(item.approximate&&!item.estimated?'≈':'')+money(item));
      return parts.join(' + ');
    }
    return info?.costUSD==null?'':(info.approximate||info.costBasis!=='actual'?'≈':'')+money({currency:'USD',amount:info.costUSD});
  }
  function create({el,icon,duration,refresh,openTask}){
    const $=id=>document.getElementById(id);
    const row=$('project-row'),composer=$('composer'),title=$('conversation-title');
    const stats=el('div','chat-stats');
    const usage=el('button','session-usage'),context=el('button','session-context');
    const amount=el('span','session-tokens'),account=el('span','session-account'),compactAccount=el('span','session-account-short');
    const priceLabel=el('span','session-price'),pricePrefix=el('span','price-label'),priceValue=el('span');
    const pct=el('span'),capacityLabel=el('span','session-capacity');
    priceLabel.append(pricePrefix,priceValue);
    const ns='http://www.w3.org/2000/svg',ring=document.createElementNS(ns,'svg');
    ring.setAttribute('viewBox','0 0 20 20');ring.setAttribute('width','20');ring.setAttribute('height','20');ring.setAttribute('aria-hidden','true');
    function circle(stroke){
      const c=document.createElementNS(ns,'circle');
      for(const [key,value] of Object.entries({cx:10,cy:10,r:8.75,'stroke-width':2.5,fill:'none',stroke,pathLength:100}))c.setAttribute(key,String(value));
      ring.append(c);return c;
    }
    circle('var(--sp-border)');
    const fill=circle('currentColor');
    fill.setAttribute('stroke-linecap','round');fill.setAttribute('transform','rotate(-90 10 10)');
    usage.append(icon('stats',15),account,compactAccount,amount,priceLabel);context.append(ring,pct,capacityLabel);
    stats.append(usage,context);row.append(stats);
    const popup=el('section','chat-stat-panel');
    popup.id='session-details';popup.hidden=true;popup.setAttribute('role','dialog');
    const heading=el('div','stat-heading'),name=el('strong'),close=el('button','icon-button');
    close.type='button';close.append(icon('x',14));heading.append(name,close);
    const body=el('div','stat-body'),link=el('button','stat-link');
    link.type='button';link.append(icon('external',13));
    popup.append(heading,body,link);document.body.append(popup);
    const {STATUS_CARD_HOVER_OPEN_DELAY_MS:openDelay,STATUS_CARD_HOVER_CLOSE_GRACE_MS:closeDelay,formatCompactTimeUntilReset}=globalThis.CindyStream;
    let state=null,current=null,pinned=false,timer=null,returning=false,pulse=null,lastRefresh=null,mouseDown=false,hovered=null;
    function hide(focus=false){
      clearTimeout(timer);pinned=false;popup.hidden=true;
      current?.setAttribute('aria-expanded','false');
      returning=true;
      if(focus&&current?.isConnected)current.focus({preventScroll:true});
      returning=false;current=null;
    }
    function accountLines(info,t){
      if(!info)return [];
      const now=Date.now(),translate=key=>t.units[key.split('.').at(-1)];
      if(info.status==='unlimited')return [{name:t.quota,value:t.unlimited,short:t.unlimited}];
      const lines=info.windows.map(w=>{
        const name=w.scoped?t.scoped:w.windowMinutes===10080?t.weekly:w.windowMinutes===300?'5h':
          (w.windowMinutes%60===0?w.windowMinutes/60+t.units.hour:w.windowMinutes+t.units.minute);
        const until=formatCompactTimeUntilReset(w.resetsAt?w.resetsAt/1000:null,now,translate,w.windowMinutes);
        const expired=!!w.resetsAt&&w.resetsAt<=now;
        const stale=info.status==='stale'||!!info.updatedAt&&now-info.updatedAt>=180000;
        const remaining=Math.round(w.remainingPercent)+'%';
        const value=t===zh?t.leftLabel+' '+remaining:remaining+' '+t.leftLabel;
        const reset=until?until+(t===zh?'':' ')+t.reset:'';
        const summary=w.windowMinutes===10080&&!w.scoped?(t===zh?'周':'7d'):name;
        return {name,stale,summary:summary+' '+remaining,value:expired?t.expired:value,percent:expired?null:w.remainingPercent,
          note:expired?'':[stale?t.stale:'',reset].filter(Boolean).join(' · '),
          short:expired||stale&&!until?'':[(until||name),value].join(' ')};
      });
      if(info.balance){
        const b=info.balance,value=b.remaining.toLocaleString(state.locale)+' '+b.unit;
        const stale=info.status==='stale'||!!b.resetsAt&&b.resetsAt<=now;
        lines.push({name:t.quota,value,note:stale?t.stale:'',short:stale?'':value});
      }
      return lines;
    }
    function renderUsage(){
      clearTimeout(pulse);
      const {chat,t,total,price}=state,info=chat.usage;
      const compact=accountLines(chat.quota,t).filter(l=>l.short).slice(0,2);
      const lines=compact.map(l=>l.short);
      const old=compact.some(l=>l.stale);
      const status=(old?t.stale+' · ':'')+lines.join('  |  ');
      if(account.textContent!==status)account.textContent=status;
      const shortStatus=(old?(t===zh?'上次 ':'Last '):'')+compact.map(l=>l.summary||l.short).join(' · ');
      if(compactAccount.textContent!==shortStatus)compactAccount.textContent=shortStatus;
      usage.classList.toggle('with-account',!!status);
      amount.textContent=info?.tokens!=null?short(info.tokens)+' Token'+(t===zh||info.tokens===1?'':'s'):chat.appTask&&info?.userTurns==null?t.statsShort:t.questions(total);
      const valueOnly=info?.recordedCosts&&!info.recordedCosts.actual.length&&info.recordedCosts.estimated.length;
      priceLabel.hidden=!price;pricePrefix.textContent=price?(valueOnly?t.taskValue:t.task)+' ':'';priceValue.textContent=price;
      usage.setAttribute('aria-label',[t.usage,status,amount.textContent,price].filter(Boolean).join(' · '));
      if(status&&!document.hidden&&!stats.hidden){
        const soon=chat.quota.windows.some(w=>w.resetsAt&&w.resetsAt>Date.now()&&w.resetsAt-Date.now()<=60000);
        pulse=setTimeout(()=>{if(state){renderUsage();if(current===usage)draw();}},soon?1000:30000);
      }
    }
    function draw(){
      const {t,chat,total,capacity,percent,price,model,page}=state;
      const active=current===usage;
      const format=n=>Number.isFinite(n)?n.toLocaleString(state.locale):'—';
      name.textContent=active?t.usage:t.capacity;
      popup.setAttribute('aria-label',name.textContent);close.setAttribute('aria-label',t.close);
      const add=(label,value)=>{
        const line=el('div','stat-line');
        line.append(el('span',null,label),el('span',null,String(value)));body.append(line);
      };
      body.replaceChildren();
      const details=chat.usage;
      if(active){
        const lines=accountLines(chat.quota,t);
        if(lines.length){
          const block=el('div','stat-account');
          const head=el('div','stat-section');
          head.append(el('span',null,t.quota));
          if(chat.quota.updatedAt){
            const at=new Date(chat.quota.updatedAt);
            const date=at.toLocaleTimeString(state.locale,{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
            const currentDay=at.toDateString()===new Date().toDateString();
            head.append(el('span',null,t.updated+' '+(currentDay?'':at.toLocaleDateString(state.locale)+' ')+date));
          }
          block.append(head);
          for(const line of lines){
            const item=el('div','stat-window');
            const header=el('div','stat-line');
            header.append(el('span',null,line.name),el('strong',null,line.value));
            item.append(header);
            if(Number.isFinite(line.percent)){
              const track=el('div','context-track'),bar=el('div','context-fill');
              track.dataset.level=line.percent<10?'high':line.percent<25?'medium':'normal';
              bar.style.width=line.percent+'%';track.append(bar);item.append(track);
            }
            if(line.note)item.append(el('small',null,line.note));
            block.append(item);
          }
          body.append(block);
        }
        let count=0,time=0;
        for(const m of chat.messages){
          if(m.role!=='assistant')continue;
          count+=m.timeline?.length?m.timeline.reduce((n,i)=>n+(i.type==='step'?1:i.type==='more'?i.count:0),0):m.steps?.length||0;
          if(Number.isFinite(m.worked))time+=m.worked;
        }
        add(details?.userTurns!=null?t.totalTurns:t.questionCount,total);add(t.steps,count);
        if(time)add(t.time,duration(time));
        add(t.tokens,format(details?.tokens));
        if(details?.recordedCosts){
          const {actual,estimated,total}=details.recordedCosts;
          if(total&&actual.length&&estimated.length)add(t.mixed,price);
          if(actual.length)add(t.paid,actual.map(m=>(m.approximate?'≈':'')+money(m)).join(' + '));
          if(estimated.length)add(t.value,estimated.map(money).join(' + '));
          const approximate=actual.some(m=>m.approximate)||total?.approximate;
          body.append(el('p','stat-note',!price?t.unpriced:estimated.length?t.recorded:approximate?t.estimated:t.usageNote));
        }else{
          if(price)add(details.costBasis==='reference'?t.reference:details.costBasis==='mixed'?t.mixed:t.cost,price);
          body.append(el('p','stat-note',price&&details.approximate?t.estimated:t.usageNote));
        }
      }else{
        if(model)add(t.model,model);
        const progress=el('div','context-track'),bar=el('div','context-fill');
        bar.style.width=(percent??0)+'%';progress.append(bar);
        progress.dataset.level=context.dataset.level;
        body.append(progress);
        add(t.used,percent==null?'—':format(details.contextTokens)+' · '+percent+'%');
        add(t.window,format(capacity));
        if(percent!=null)add(t.left,format(Math.max(0,capacity-details.contextTokens)));
        body.append(el('p','stat-note',percent==null?t.unknown:t.contextNote));
        add(t.active,page||t.none);
        if(chat.tabs?.length)add(t.tabs,chat.tabs.length);
        if(chat.quotes?.length||chat.live)add(t.quotes,(chat.quotes?.length||0)+(chat.live?1:0));
        if(chat.shots?.length)add(t.pictures,chat.shots.length);
      }
      link.hidden=!chat.canContinue;link.replaceChildren(icon('external',13),t.detail);
      popup.style.bottom=Math.max(8,innerHeight-current.getBoundingClientRect().top+6)+'px';
    }
    function show(button,pin){
      if(!state||stats.hidden||row.closest('[hidden]'))return;
      hide();current=button;pinned=pin;popup.hidden=false;
      button.setAttribute('aria-expanded','true');draw();
      const id=state.chat.id;
      if(!state.chat.pending&&state.chat.inCindy&&(lastRefresh?.id!==id||Date.now()-lastRefresh.at>15000)){
        lastRefresh={id,at:Date.now()};
        refresh(id);
      }
    }
    function leave(){
      clearTimeout(timer);
      if(!pinned)timer=setTimeout(()=>hide(),closeDelay);
    }
    for(const b of [usage,context]){
      b.type='button';b.setAttribute('aria-haspopup','dialog');b.setAttribute('aria-expanded','false');b.setAttribute('aria-controls',popup.id);
      b.onpointermove=e=>{
        if(e.pointerType==='touch'||e.buttons||hovered===b||pinned&&popup.contains(document.activeElement))return;
        hovered=b;
        clearTimeout(timer);
        if(current&&current!==b)hide();
        if(current!==b)timer=setTimeout(()=>show(b,false),openDelay);
      };
      b.onpointerleave=()=>{hovered=null;leave();};
      b.onpointerdown=()=>{mouseDown=true;};
      b.onpointercancel=b.onpointerup=()=>{mouseDown=false;};
      b.onfocus=()=>{if(!returning&&!mouseDown&&b.matches(':focus-visible'))show(b,true);};
      b.onclick=e=>{
        const keyboard=!e.detail,touch=e.pointerType==='touch';
        if(current===b&&touch&&pinned){hide();return;}
        show(b,keyboard||touch);if(keyboard)close.focus({preventScroll:true});
      };
    }
    popup.onpointerenter=()=>clearTimeout(timer);popup.onpointerleave=leave;
    close.onclick=()=>hide(true);
    link.onclick=()=>{hide();openTask();};
    document.addEventListener('pointerdown',e=>{if(current&&!popup.contains(e.target)&&!stats.contains(e.target))hide();},true);
    document.addEventListener('keydown',e=>{
      if(!current)return;
      if(e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();hide(pinned);}
      else if(!pinned)hide();
    },true);
    document.addEventListener('focusin',e=>{
      if(!current)return;
      if(popup.contains(e.target)){pinned=true;clearTimeout(timer);}
      else if(!stats.contains(e.target))hide();
    });
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden){hide();clearTimeout(pulse);}
      else if(state)renderUsage();
    });
    addEventListener('resize',()=>{if(current)draw();});
    function update({chat,locale,projects,model,modelWindow,page,visible}){
      const t=locale==='zh-CN'?zh:en;
      const started=!!chat&&(!!chat.messages.length||!!chat.pending);
      if(!visible||!started||state?.chat.id!==chat?.id)hide();
      if(started&&row.nextElementSibling===composer)composer.after(row);
      else if(!started&&row.previousElementSibling===composer)composer.before(row);
      row.classList.toggle('below',started);row.hidden=!started&&!projects;
      stats.hidden=!started;title.hidden=!started||!visible;
      if(!started){clearTimeout(pulse);state=null;document.title=t.newChat;title.textContent='';return;}
      const first=chat.messages.find(m=>m.role==='user');
      const subject=chat.chatTitle||globalThis.CindyLearning.chatPreview(first)||chat.title||t.newChat;
      if(title.textContent!==subject){title.textContent=subject;title.title=subject;document.title=subject;}
      const info=chat.usage;
      const total=info?.userTurns!=null?info.userTurns:chat.messages.filter(m=>m.role==='user').length;
      const price=taskPrice(info,t);
      const capacity=info?.contextWindow||modelWindow||null;
      const percent=info?.contextTokens>0&&capacity?Math.min(100,Math.round(100*info.contextTokens/capacity)):null;
      pct.textContent=percent==null?'—':percent+'%';
      capacityLabel.hidden=percent!=null||!capacity;
      capacityLabel.textContent=capacity&&!capacityLabel.hidden?'/ '+short(capacity):'';
      context.dataset.level=percent>90?'high':percent>70?'medium':'normal';
      fill.setAttribute('stroke-dasharray',(percent||0)+' 100');
      fill.style.visibility=percent?'visible':'hidden';
      context.setAttribute('aria-label',t.capacity+' · '+(percent==null?(capacity?short(capacity):t.unknown):pct.textContent));
      state={chat,locale,t,total,capacity,percent,price,model,page};
      renderUsage();
      if(current)draw();
    }
    return {update,hide};
  }
  globalThis.CindyChatStatus={create};
})();
