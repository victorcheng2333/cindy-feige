'use strict';
(()=>{
  const CSS=`.cta{--group-fill:#a8dab5;--group-text:#133b24;--group-line:#27804a;border:1px solid #d7d7d4;border-radius:10px;overflow:hidden;background:#fff;color:#262626;font:500 11px/1 -apple-system,BlinkMacSystemFont,'PingFang SC','Segoe UI',sans-serif;max-width:100%}
.cta.compact{font-size:12.5px}
.cta-strip{display:flex;align-items:flex-end;gap:6px;padding:8px 8px 0;background:#efefec;white-space:nowrap;overflow:hidden}
.cta-tab{display:inline-flex;align-items:center;gap:6px;flex:none;padding:7px 11px 8px;border-radius:7px 7px 0 0;background:#fff}
.cta-group{display:flex;align-items:center;gap:5px;min-width:0;padding:0 0 4px;border-bottom:2px solid var(--group-line);margin-bottom:2px}
.cta-chip{flex:none;padding:3px 9px;border-radius:999px;background:var(--group-fill);color:var(--group-text);font-weight:600}
.cta-cindy{display:inline-flex;align-items:center;gap:6px;min-width:0;padding:4px 10px;border-radius:6px;background:#e3e3df;color:#555552;overflow:hidden;text-overflow:ellipsis}
.cta-dot{flex:none;width:7px;height:7px;border-radius:50%;background:#737373}.cta-group .cta-dot{background:var(--group-line)}
.cta-page{padding:12px 16px 14px}.cta-page i{display:block;height:7px;margin-bottom:7px;border-radius:4px;background:#e5e5e5;width:55%}.cta-page i+i{width:80%;margin:0}
@media (prefers-color-scheme:dark){.cta{--group-fill:#81c995;--group-text:#0d301c;--group-line:var(--group-fill);border-color:#3c3c3a;background:#2c2c2a;color:#d4d4d4}.cta-strip{background:#1f1f1e}.cta-tab{background:#2c2c2a}.cta-cindy{background:#3c3c3a;color:#bcbcb8}.cta-dot{background:#a3a3a3}.cta-page i{background:#3c3c3a}}`;
  const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  function art(zh,{compact=false}={}){
    if(!document.getElementById('cta-style')){const s=el('style');s.id='cta-style';s.textContent=CSS;document.head.append(s);}
    const t=zh?{yours:'你的标签页',page:'后台页面'}:{yours:'Your tab',page:'Background tab'};
    const box=el('div','cta'+(compact?' compact':''));box.setAttribute('role','img');
    box.setAttribute('aria-label',zh?'你的标签页保持原样，侧栏打开的页面进入绿色的「Cindy」分组':'Your tab stays put. Sidebar tabs go into a green “Cindy” group.');
    const strip=el('div','cta-strip'),own=el('span','cta-tab');own.append(el('i','cta-dot'),el('span',undefined,t.yours));
    const group=el('span','cta-group');group.append(el('span','cta-chip','Cindy'));
    for(let i=0;i<(compact?1:2);i++){const tab=el('span','cta-cindy');tab.append(el('i','cta-dot'),el('span',undefined,t.page));group.append(tab);}
    strip.append(own,group);const page=el('div','cta-page');page.append(el('i'),el('i'));
    for(const n of [strip,page])n.setAttribute('aria-hidden','true');
    box.append(strip,page);
    return box;
  }
  globalThis.CindyTabGroupArt=art;
})();
