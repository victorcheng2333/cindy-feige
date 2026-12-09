'use strict';
// Decides whether a page step the side panel's agent wants to take may run without the user. Runs in
// the page's isolated world, injected before a guarded job. It allows only what is known to be safe:
// following a plain link that stays on this site, expanding or switching sections, searching this site,
// scrolling, hovering, typing into an empty ordinary field, and buttons that only page or reveal (next,
// more, filter, sort). Everything else, including any step it cannot place, is left to the user.
// Page markup can shadow form properties (an input named "action" replaces form.action), so forms are
// read through the DOM prototypes.
(()=>{
  const attr=(el,name)=>Element.prototype.getAttribute.call(el,name);
  const has=(el,name)=>Element.prototype.hasAttribute.call(el,name);
  const closest=(el,sel)=>Element.prototype.closest.call(el,sel);
  const all=(el,sel)=>[...Element.prototype.querySelectorAll.call(el,sel)];
  const siteOf=url=>{
    try{
      const host=new URL(url,location.href).hostname.toLowerCase().replace(/\.$/,''),labels=host.split('.');
      return labels.length>2&&['www','m','mobile'].includes(labels[0])?labels.slice(1).join('.'):host;
    }catch{return null;}
  };
  const here=()=>siteOf(location.href);
  const tokens=text=>String(text||'').replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const SECRET=new Set(['password','passwd','pwd','pass','passcode','passphrase','otp','otc','totp','pin','cvv','cvc','csc','ssn','mfa','2fa','tfa','cardnumber','ccnumber','ccnum','cardnum','creditcard']);
  const CODE_CONTEXT=new Set(['verification','verify','security','auth','authentication','sms','digit','confirmation','one','login','access','otp','mfa','2fa']);
  const secretCjk=/验证码|驗證碼|校验码|口令|密码|密碼|パスワード|暗証|認証コード|인증|비밀번호/;
  const secretField=node=>{
    if(!(node instanceof HTMLInputElement))return false;
    if(node.type==='password'||/one-time-code|cc-|password/.test(node.autocomplete||''))return true;
    const text=[attr(node,'name'),node.id,attr(node,'aria-label'),attr(node,'placeholder')].filter(Boolean).join(' ');
    if(secretCjk.test(text))return true;
    const words=tokens(text);
    if(words.some(w=>SECRET.has(w)))return true;
    if(words.includes('card')&&words.some(w=>['number','num','no'].includes(w)))return true;
    return words.includes('code')&&!words.some(w=>['zip','postal','post','promo','coupon','discount','area','country','referral','invite'].includes(w))&&(words.some(w=>CODE_CONTEXT.has(w))||node.inputMode==='numeric');
  };
  // Words that make a button consequential anywhere in its label, and social or adding words that do so
  // when the label starts with them (so "Sort order" or "5 star reviews" are not actions).
  const consequential=/\b(send|submit|publish|reply|forward|buy|purchase|pay|checkout|check out|place (your )?order|delete|remove|trash|archive|unsubscribe|cancel|close account|confirm|approve|accept|allow|authori[sz]e|grant|agree|merge|save|apply|continue|sign ?in|log ?in|log ?out|sign ?out|sign ?up|register|transfer|book|reserve|subscribe|install|upgrade|report|block|mute|senden|löschen|kaufen|bestätigen|envoyer|supprimer|acheter|enviar|eliminar|comprar|отправить|удалить|купить)\b|发送|发出|提交|发布|回复|转发|分享|购买|購買|支付|付款|结算|結帳|下单|删除|刪除|移除|退订|取消|确认|確認|确定|確定|同意|授权|授權|允许|允許|保存|储存|儲存|登录|登入|登出|退出|注销|注册|註冊|转账|轉帳|预订|預訂|订阅|訂閱|合并|点赞|點讚|关注|關注|收藏|投票|举报|檢舉|拉黑|加入购物车|送信|購入|支払|削除|ログイン|承認|いいね|フォロー|구매|결제|삭제|전송|로그인|승인|좋아요|팔로우/i;
  const leading=/^(post|share|order|like|unlike|upvote|downvote|vote|follow|unfollow|star|unstar|favou?rite|unfavou?rite|bookmark|react|join|rsvp|invite|retweet|repost|add)(?![a-z0-9])/i;
  // A link counts as an action when what it says is one, or when its address ends in an action verb or
  // carries a credential or an action command; words inside a content slug do not count.
  const linkVerbs=/^(log ?out|sign ?out|sign ?in|log ?in|unsubscribe|delete|remove|pay( now)?|buy( (it )?now)?|add to (cart|bag|basket|order)|check ?out|place( your)? order|order now|subscribe|upvote|downvote|vote( up| down)?|like|unlike|follow|unfollow|confirm|approve|accept|decline|reject|cancel|book now|reserve( now)?|install|退出登录|登出|退订|删除|刪除|支付|付款|立即购买|购买|加入购物车|下单|结算|关注|点赞|投票)(?![a-z0-9])/i;
  const PATH_VERBS=new Set(['logout','log-out','log_out','signout','sign-out','sign_out','unsubscribe','delete','destroy','remove','vote','upvote','downvote','pay','checkout','purchase','buy','subscribe','confirm','approve','accept','activate','revoke','cancel','add','add-to-cart','addtocart','like','follow','reserve','book','install','submit']);
  const CREDENTIAL_PARAMS=new Set(['auth','token','csrf','_token','csrf_token','authenticity_token','nonce','sig','signature','_method']);
  const COMMAND_PARAMS=new Set(['action','do','op','cmd','method']);
  const actionAddress=url=>{
    try{
      const parsed=new URL(url),segments=parsed.pathname.split('/').filter(Boolean);
      if(segments.length&&PATH_VERBS.has(decodeURIComponent(segments.at(-1)).toLowerCase()))return true;
      for(const [name,value] of parsed.searchParams){
        const key=name.toLowerCase();
        if(CREDENTIAL_PARAMS.has(key))return true;
        if(COMMAND_PARAMS.has(key)&&PATH_VERBS.has(value.toLowerCase()))return true;
      }
      return false;
    }catch{return true;}
  };
  const revealing=/\b(next|previous|prev|more|show|expand|collapse|see more|read more|load more|view|details|filter|sort|search|menu|zoom|page \d+)\b|下一页|下一頁|上一页|上一頁|更多|展开|展開|收起|查看|详情|詳情|加载更多|載入更多|筛选|篩選|排序|搜索|搜尋|菜单|選單|放大|缩小|次へ|前へ|もっと見る|다음|이전|더보기/i;
  const activated=node=>{
    let target=node.closest?.('a,button,input,select,textarea,label,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=switch],[role=checkbox],[role=radio],[role=option],[role=slider],[contenteditable=""],[contenteditable=true]')||node;
    if(target instanceof HTMLLabelElement&&target.control)target=target.control;
    return target;
  };
  const visibleWords=node=>[attr(node,'aria-label'),node instanceof HTMLInputElement&&['button','submit','reset'].includes(node.type)?node.value:'',node.textContent].filter(Boolean).join(' ').replace(/\s+/g,' ').trim();
  const iconWords=node=>[attr(node,'title'),...all(node,'[title],[aria-label],img[alt]').slice(0,8).map(n=>attr(n,'title')||attr(n,'aria-label')||attr(n,'alt'))].filter(Boolean).join(' ').replace(/\s+/g,' ').trim();
  // Links that a script turns into a request (htmx, Rails UJS, Turbo) are not plain navigation.
  const scripted=node=>[...node.attributes].some(a=>/^(data-)?hx-(post|put|patch|delete|get)$|^data-(method|turbo-method|confirm|turbo-confirm|remote|turbo-stream)$/i.test(a.name));
  const plainLink=node=>{
    if(!(node instanceof HTMLAnchorElement))return false;
    const href=(attr(node,'href')||'').trim();
    if(!href||href.startsWith('#')||/^javascript:/i.test(href)||has(node,'download')||has(node,'ping')||scripted(node))return false;
    try{return /^https?:$/.test(new URL(node.href).protocol);}catch{return false;}
  };
  // A link to a section of this same page (#id, and that element is here) only scrolls, like a table
  // of contents. A bare # or an app route after # is not one: pages hang actions on those.
  // Framework click bindings stay in the markup (Angular, Alpine, Vue, Stimulus), so such a link is a
  // script, whatever its href; so is one that shows only a number or a symbol (a like count, an ×).
  const bound=node=>[...node.attributes].some(a=>/^(onclick|ng-click|data-ng-click|x-on:click|@click|v-on:click|data-action)$/i.test(a.name));
  const inPageAnchor=node=>{
    if(!(node instanceof HTMLAnchorElement)||scripted(node)||bound(node))return false;
    if(!/\p{L}/u.test(visibleWords(node)))return false;
    const href=(attr(node,'href')||'').trim();
    if(!/^#[^\s#\/!]/.test(href))return false;
    let id;try{id=decodeURIComponent(href.slice(1));}catch{return false;}
    return !!(document.getElementById(id)||[...document.getElementsByName(id)].some(n=>n instanceof HTMLAnchorElement));
  };
  const ordinaryField=node=>(node instanceof HTMLInputElement&&['text','search','email','url','number','tel'].includes(node.type))||node instanceof HTMLTextAreaElement;
  // A search here: a GET form that stays on this site and is marked as a search, or a search region
  // without a form (a script runs it). The field itself must be the search box, not any field in it.
  const searchForm=form=>{
    if(!(form instanceof HTMLFormElement))return false;
    if((attr(form,'method')||'get').toLowerCase()!=='get')return false;
    if(siteOf(attr(form,'action')||location.href)!==here())return false;
    return attr(form,'role')==='search'||!!closest(form,'[role=search]')||all(form,'input[type=search],[role=searchbox]').length>0;
  };
  // Submitting sends every field of the form: only when nothing else in it was changed from the page's own
  // defaults (a bulk action picked in a list's search form would go along).
  const untouched=form=>all(form,'select,input[type=checkbox],input[type=radio]').every(control=>{
    if(control instanceof HTMLSelectElement){
      if(control.multiple)return [...control.options].every(o=>o.selected===o.defaultSelected);
      const initial=[...control.options].findIndex(o=>o.defaultSelected);
      return control.selectedIndex===(initial<0?0:initial);
    }
    return control.checked===control.defaultChecked;
  });
  const searchBox=node=>{
    if(!(node instanceof HTMLInputElement&&['text','search'].includes(node.type))||secretField(node))return false;
    const named=node.type==='search'||attr(node,'role')==='searchbox'||/^(q|query|search|s|keywords?|kw|wd|term|search_query)$/i.test(attr(node,'name')||'')||/search|搜索|搜尋|検索|검색/i.test([attr(node,'aria-label'),attr(node,'placeholder'),node.id].filter(Boolean).join(' '));
    if(!named)return false;
    return node.form?searchForm(node.form):!!closest(node,'[role=search]');
  };
  const submitsSearch=node=>searchBox(node)&&(!node.form||untouched(node.form));
  const viewSelect=node=>{
    const words=tokens([attr(node,'name'),node.id,attr(node,'aria-label')].filter(Boolean).join(' '));
    const view=words.includes('sort')||words.includes('orderby')||(words.includes('order')&&words.includes('by'))||words.includes('perpage')||(words.includes('per')&&words.includes('page'))||words.includes('pagesize')||(words.includes('page')&&words.includes('size'))||['scope','category','lang','language'].some(w=>words.includes(w));
    return view&&(!node.form||(attr(node.form,'method')||'get').toLowerCase()==='get');
  };
  const widget=node=>node.closest?.('[role=slider],[role=spinbutton],[role=radiogroup],[role=radio],[role=listbox],[role=option],[role=switch],[role=checkbox],[role=menuitemradio],[role=menuitemcheckbox],[role=tree],[role=grid],input[type=range],input[type=radio],input[type=checkbox],input[type=number],input[type=date],input[type=time],select');
  function classify(node,kind,args={}){
    const risk=(type,label)=>({kind:type,label:String(label||'').slice(0,80)});
    if(kind==='upload')return risk('upload','file upload');
    if(kind==='drag')return risk('drag','drag and drop');
    if(kind==='hover'||kind==='scroll'||kind==='focus')return null;
    if(!node||node.nodeType!==1)return risk('unknown','an element it could not identify');
    const target=activated(node),shown=visibleWords(target),label=(shown||iconWords(target)).slice(0,80);
    const named=()=>attr(target,'aria-label')||attr(target,'name')||'';
    if(kind==='type'){
      if(secretField(target))return risk('secret','a password or security code field');
      if(!ordinaryField(target))return risk('edit',attr(target,'aria-label')||'an editable area');
      if(args.submit===true&&!submitsSearch(target))return risk('submit',named()||'a form');
      if(!searchBox(target)&&target.value)return risk('edit',named()||'a field that already has text');
      return null;
    }
    if(kind==='press'){
      const key=String(args.key||''),held=(args.modifiers||[]).filter(mod=>mod!=='Shift');
      if(key==='Enter')return submitsSearch(target)&&!(args.modifiers||[]).length?null:risk('submit',label||'Enter');
      if(held.length)return risk('action','a keyboard shortcut');
      if(/^(Tab|Escape|Esc)$/.test(key))return null;
      if(/^(Arrow(Up|Down|Left|Right)|Page(Up|Down)|Home|End)$/.test(key))return widget(target)?risk('action',label||'a control'):null;
      if(key===' '||key==='Space')return ordinaryField(target)?null:classify(node,'click',args);
      if((key.length===1||key==='Backspace'||key==='Delete')&&ordinaryField(target)&&!secretField(target))return searchBox(target)||!target.value?null:risk('edit',named()||'a field that already has text');
      return risk('action','the '+(key||'unknown')+' key');
    }
    if(kind==='select')return viewSelect(target)?null:risk('choose',named()||'a choice');
    if(kind==='click'||kind==='clickCoords'){
      if(inPageAnchor(target))return consequential.test(label)||leading.test(shown||label)?risk('action',label):null;
      if(plainLink(target)){
        if(siteOf(target.href)!==here())return risk('leave','a link to another site');
        return linkVerbs.test(label)||actionAddress(target.href)?risk('action',label||'this link'):null;
      }
      const isSubmit=(target.tagName==='BUTTON'&&(attr(target,'type')||'submit').toLowerCase()==='submit'&&!!target.form)||(target instanceof HTMLInputElement&&['submit','image'].includes(target.type));
      if(isSubmit){
        const overridden=has(target,'formaction')||has(target,'formmethod');
        const searchLike=shown.length<=2||revealing.test(shown)||/\b(go|find)\b|查找|検索|검색/i.test(shown);
        return !overridden&&searchForm(target.form)&&untouched(target.form)&&!consequential.test(label)&&!leading.test(shown)&&searchLike?null:risk('submit',label||'a form');
      }
      if(widget(target))return risk('action',label||'a control');
      if(target.tagName==='SUMMARY'||attr(target,'aria-expanded')!=null||attr(target,'role')==='tab')return consequential.test(shown)&&!revealing.test(shown)?risk('action',label):null;
      if(consequential.test(label)||leading.test(shown||label))return risk('action',label);
      const plain=target.tagName==='BUTTON'||target.tagName==='A'||attr(target,'role')==='button'||attr(target,'role')==='link'||(target instanceof HTMLInputElement&&target.type==='button');
      if(plain&&shown&&revealing.test(shown))return null;
      return risk('action',label||'this control');
    }
    return risk('unknown',label);
  }
  // The user may allow one refused step from the side panel. A refusal is remembered in this isolated
  // world (the page cannot reach it) with the element, the action, its arguments and the address, under
  // a token. The extension hands the user's allowance for that token back before the next step, and it
  // passes only that same step on that same document; a navigation drops it. Secrets, uploads, leaving
  // the site and unknown steps never qualify.
  const APPROVABLE=new Set(['submit','action','edit','choose']);
  const stepKey=(action,args={})=>JSON.stringify([action,args.text??null,args.key??null,args.values??null,args.submit??null,args.modifiers??null,args.button??null,args.doubleClick??null]);
  function remember(risk,node,action,args){
    if(!risk||!APPROVABLE.has(risk.kind)||!node)return null;
    const token=[...crypto.getRandomValues(new Uint8Array(12))].map(b=>b.toString(16).padStart(2,'0')).join('');
    globalThis.__cindyRefused={token,node,kind:risk.kind,key:stepKey(action,args),url:location.href};
    return token;
  }
  function allowOnce(risk,node,action,args){
    const granted=globalThis.__cindyAllowed,refused=globalThis.__cindyRefused;
    if(!granted||!refused||!risk||!APPROVABLE.has(risk.kind))return false;
    if(granted.token!==refused.token||refused.node!==node||refused.kind!==risk.kind||refused.key!==stepKey(action,args)||refused.url!==location.href)return false;
    globalThis.__cindyAllowed=null;globalThis.__cindyRefused=null;
    return true;
  }
  globalThis.CindyPageRisk={classify,siteOf,remember,allowOnce};
})();
