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
  // What a control is called on the page. Shown to the user: what they can see first (the text it is
  // labelled by, its <label>), then its hidden name, title or value. Checked for risk: every one of them
  // at once, so a harmless hidden name cannot cover a visible "I agree" or "Delete".
  const clean=text=>String(text||'').replace(/\s+/g,' ').trim();
  // A label's own words, without the options of a list or the text of a field inside it.
  const ownText=root=>{
    const parts=[],walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,{acceptNode:t=>t.parentElement?.closest('select,textarea,option,script,style')?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_ACCEPT});
    for(let t=walker.nextNode();t;t=walker.nextNode())parts.push(t.nodeValue);
    return parts.join(' ');
  };
  const nameSources=node=>{
    const by=(attr(node,'aria-labelledby')||'').split(/\s+/).filter(Boolean).map(id=>{const n=document.getElementById(id);return n?ownText(n):'';}).join(' ');
    const labels=node instanceof HTMLInputElement||node instanceof HTMLSelectElement||node instanceof HTMLTextAreaElement?[...(node.labels||[])].map(ownText).join(' '):'';
    const legend=closest(node,'fieldset')?.querySelector(':scope > legend')?.textContent||'';
    return {by,labels,legend,hidden:attr(node,'aria-label'),title:attr(node,'title'),value:node instanceof HTMLInputElement&&['radio','checkbox'].includes(node.type)?attr(node,'value'):'',field:attr(node,'name')};
  };
  const controlName=node=>{
    const n=nameSources(node),name=[n.by,n.labels,n.hidden,n.title,n.value].map(clean).find(Boolean)||'';
    // A choice in a group is named with the group's question ("Pizza Size · Medium").
    const legend=node instanceof HTMLInputElement&&['radio','checkbox'].includes(node.type)?clean(n.legend).slice(0,60):'';
    return legend&&name&&legend!==name?`${legend} · ${name}`:name;
  };
  // Machine words count as words: "delete_account" reads as "delete account".
  const words=text=>clean(String(text||'').replace(/[_-]+/g,' '));
  const allNames=node=>{const n=nameSources(node);return words([n.by,n.labels,n.legend,n.hidden,n.title,n.value,n.field].join(' '));};
  // Choosing in an ordinary form (a radio button, a tick box, an option of a native list) changes nothing
  // until the form is sent, and sending still asks. Toggles that act at once (a switch, a box outside a
  // form, a control with its own change handler in the markup) still ask, and so does a choice worded as
  // an action (a list's "Move to Trash"), since some pages act on it as soon as it is picked.
  // Ticking these is a promise or makes something visible to others, whatever the form does next.
  const commitment=/\b(consent|terms|polic(y|ies)|privacy|public|publicly|visible|everyone|anyone|newsletter|marketing|promotional|renew|recurring|opt[- ]?in|share|permanent(ly)?|irreversible|overwrite|billing|charge|agreement|waiver|liability)\b|公开|公開|条款|條款|协议|協議|免责|免責|隐私|隱私|续费|續費|自动扣款|扣费|扣費|开通|開通|永久|清空|覆盖|覆蓋|不可撤销|不可撤銷|营销|行銷|推广|对所有人|所有人可见/i;
  // A form fills first and is sent with its own button; one that sends itself when a choice changes is
  // not. Its send button must be one a person can see and press, worded as more than an icon or "×",
  // and the form must send to this site.
  const sendsItself=node=>[...node.attributes].some(a=>/^(on(change|input|click)|ng-change|data-ng-change|(x-on:|@|v-on:)(change|input|click)|data-action|data-remote|data-turbo(-.+)?|data-(auto)?submit|hx-.+)$/i.test(a.name));
  const shown=node=>!node.disabled&&!node.hidden&&node.getClientRects().length>0&&getComputedStyle(node).visibility!=='hidden';
  const sendButton=node=>shown(node)&&(node instanceof HTMLInputElement||(attr(node,'type')||'').toLowerCase()==='submit'||/\p{L}{2,}/u.test(visibleWords(node))&&!/^(×|x|\?|close|help|more|menu|toggle|expand|collapse|关闭|帮助|更多|展开|收起)$/i.test(visibleWords(node)));
  const filledThenSent=form=>!sendsItself(form)&&!scripted(form)&&siteOf(attr(form,'action')||location.href)===here()
    &&all(form,'button:not([type]),button[type=submit],input[type=submit],input[type=image]').some(sendButton);
  const chosenWords=(node,values)=>node instanceof HTMLSelectElement?[...node.options].filter(o=>(values||[]).includes(o.value)).map(o=>`${o.textContent} ${o.value}`).join(' '):'';
  const formChoice=(node,values)=>((node instanceof HTMLInputElement&&['radio','checkbox'].includes(node.type))||node instanceof HTMLSelectElement)
    &&node.form instanceof HTMLFormElement&&filledThenSent(node.form)&&attr(node,'role')!=='switch'&&!bound(node)&&!sendsItself(node)&&!scripted(node)&&!node.disabled
    &&!leading.test(words(chosenWords(node,values)))&&[words(chosenWords(node,values)),allNames(node)].every(said=>!consequential.test(said)&&!commitment.test(said));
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
  // Date and time pickers: their fields, the calendar they open, its presets ("Last 30 days") and its OK
  // only choose which dates to look at. A picker is told by the markup common picker libraries use and
  // by dates in it (a day grid, a year and month, "start date"); a picker of people, colours or files is
  // not one, so its OK and its fields are judged as any other control.
  const PICKER=/picker|calendar|date-?(editor|table|panel|range|cell|grid)/i,NOT_DATES=/colou?r|emoji|member|user|people|person|contact|file|font|icon|avatar|city|region|address/i;
  const DATES=/\d{4}\s*[-/.年]\s*\d{1,2}|\d{1,2}\s*月|日期|时间|時間|日历|日曆|开始|结束|結束|今天|今日|星期|周[一二三四五六日]|\b(date|time|calendar|start|end|today|week|month|year|mon|tue|wed|thu|fri|sat|sun)\b/i;
  const classOf=n=>typeof n.className==='string'?n.className:n.getAttribute?.('class')||'';
  const inPicker=node=>{
    let picker=null;
    for(let n=node,depth=0;n&&n.nodeType===1&&depth<12;n=n.parentElement,depth++){
      if(['grid','gridcell'].includes(attr(n,'role'))&&/date|calendar|日期|日历|日曆/i.test(attr(n,'aria-label')||''))return true;
      const c=classOf(n);
      if(PICKER.test(c)){if(NOT_DATES.test(c))return false;picker=n;}
    }
    if(!picker)return false;
    const fields=[...picker.querySelectorAll('input,[title],[aria-label]')].slice(0,40).flatMap(x=>[attr(x,'placeholder'),x instanceof HTMLInputElement?x.value:'',attr(x,'title'),attr(x,'aria-label')]);
    return DATES.test([attr(picker,'aria-label'),...fields,(picker.textContent||'').slice(0,800)].filter(Boolean).join(' '));
  };
  const pickerField=node=>node instanceof HTMLInputElement&&(['date','time','month','week','datetime-local'].includes(node.type)||(['text','search'].includes(node.type)&&inPicker(node)));
  const PICKER_OK=/^(ok|apply|done|today|now|clear|确定|确认|應用|应用|完成|今天|此刻|现在|清除|清空|適用|今日|확인|오늘)$/i;
  // Choices of what period or slice of data to show: a list option worded like this only changes the view.
  const VIEW_CHOICE=/^(all|today|yesterday|this (week|month|quarter|year)|last (week|month|quarter|year)|(last|past) \d+ (days|weeks|months)|custom( range)?|全部|今天|今日|昨天|昨日|本周|本週|上周|上週|本月|上月|本季度|今年|去年|近\s*\d+\s*(天|日|周|週|个月|個月|月)|最近\s*\d+\s*(天|日|周|週|个月|個月)|过去\s*\d+\s*(天|日)|自定义|自訂|自定義|カスタム|사용자 지정|전체|오늘|어제)$/i;
  const optionLike=node=>!!node.closest?.('[role=option],[role=menuitemradio],[class*="select-item"],[class*="select-option"],[class*="dropdown-item"],[class*="option-item"]');
  const widget=node=>node.closest?.('[role=slider],[role=spinbutton],[role=radiogroup],[role=radio],[role=listbox],[role=option],[role=switch],[role=checkbox],[role=menuitemradio],[role=menuitemcheckbox],[role=tree],[role=grid],input[type=range],input[type=radio],input[type=checkbox],input[type=number],input[type=date],input[type=time],select');
  // Money and closing an account, in every language the words above cover: these steps keep asking even
  // in auto mode. Words in scripts without word boundaries stand alone.
  const MONEY=/\b(pay|payment|buy|purchase|checkout|check out|place (your )?order|order now|subscribe|upgrade|donate|transfer|top ?up|(delete|close|deactivate) (my |your |the )?account|kaufen|bezahlen|zahlungspflichtig|bestellen|abonnieren|acheter|payer|commander|s'abonner|comprar|pagar|suscribirse|realizar pedido)\b|купить|оплатить|оплата|заказать|перевести|支付|付款|购买|購買|结算|結算|结账|結帳|下单|下單|订阅|訂閱|转账|轉帳|充值|打赏|捐赠|捐款|注销账号|註銷帳號|删除账号|刪除帳號|注销帐号|購入|支払|決済|注文|お支払|購読|送金|チャージ|退会|구매|결제|주문|송금|충전|구독|탈퇴/i;
  function classify(node,kind,args={}){
    // A step that spends money or closes an account says so, whatever its kind.
    const risk=(type,label)=>{const text=String(label||'').slice(0,80);return {kind:type,label:text,...(MONEY.test(text)?{money:true}:{})};};
    if(kind==='upload')return risk('upload','file upload');
    if(kind==='drag')return risk('drag','drag and drop');
    if(kind==='hover'||kind==='scroll'||kind==='focus')return null;
    if(!node||node.nodeType!==1)return risk('unknown','an element it could not identify');
    // A form control is named the way the user reads it (its label), not by a hidden name.
    const target=activated(node),field=target instanceof HTMLSelectElement||target instanceof HTMLTextAreaElement||(target instanceof HTMLInputElement&&!['button','submit','reset','image'].includes(target.type));
    const fieldName=field?controlName(target):'',shown=visibleWords(target),label=(fieldName||shown||controlName(target)||iconWords(target)).slice(0,80);
    const named=()=>attr(target,'aria-label')||attr(target,'name')||'';
    if(kind==='type'){
      if(secretField(target))return risk('secret','a password or security code field');
      if(pickerField(target)&&args.submit!==true)return null;
      if(!ordinaryField(target))return risk('edit',attr(target,'aria-label')||'an editable area');
      if(args.submit===true&&!submitsSearch(target))return risk('submit',named()||'a form');
      if(!searchBox(target)&&target.value)return risk('edit',named()||'a field that already has text');
      return null;
    }
    if(kind==='press'){
      const key=String(args.key||''),held=(args.modifiers||[]).filter(mod=>mod!=='Shift');
      if(key==='Enter')return (submitsSearch(target)||pickerField(target)&&!target.form)&&!(args.modifiers||[]).length?null:risk('submit',label||'Enter');
      if(held.length)return risk('action','a keyboard shortcut');
      if(/^(Tab|Escape|Esc)$/.test(key))return null;
      if(/^(Arrow(Up|Down|Left|Right)|Page(Up|Down)|Home|End)$/.test(key))return widget(target)?risk('action',label||'a control'):null;
      if(key===' '||key==='Space')return ordinaryField(target)?null:classify(node,'click',args);
      if((key.length===1||key==='Backspace'||key==='Delete')&&ordinaryField(target)&&!secretField(target))return searchBox(target)||!target.value?null:risk('edit',named()||'a field that already has text');
      return risk('action','the '+(key||'unknown')+' key');
    }
    if(kind==='select')return viewSelect(target)||formChoice(target,args.values)?null:risk('choose',controlName(target)||named()||'a choice');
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
      if(formChoice(target))return null;
      // Clicking into a text or date field only puts the cursor there or opens its picker; typing is judged
      // on its own.
      if(field&&!(target instanceof HTMLSelectElement)&&(ordinaryField(target)||pickerField(target))&&!secretField(target)&&!target.disabled)return null;
      const said=(shown||label).trim(),plainWords=said&&!commitment.test(said)&&!MONEY.test(said);
      // In a date picker, a click on its calendar itself (between or around the days) only picks or moves
      // between dates, however many words the calendar holds.
      const panelSpot=target===node&&!closest(node,'a,button,input,select,textarea,[role=button],[role=link],[role=menuitem],[role=option]');
      if(inPicker(node)&&plainWords&&(said.length<=24||panelSpot)&&(!consequential.test(said)||PICKER_OK.test(said)))return null;
      if(optionLike(node)&&plainWords&&(VIEW_CHOICE.test(said)||revealing.test(said))&&!consequential.test(said))return null;
      if(widget(target))return risk('action',label||'a control');
      if(target.tagName==='SUMMARY'||attr(target,'aria-expanded')!=null||attr(target,'role')==='tab')return consequential.test(shown)&&!revealing.test(shown)?risk('action',label):null;
      if(consequential.test(label)||leading.test(shown||label))return risk('action',label);
      const plain=target.tagName==='BUTTON'||target.tagName==='A'||attr(target,'role')==='button'||attr(target,'role')==='link'||(target instanceof HTMLInputElement&&target.type==='button');
      if(plain&&shown&&revealing.test(shown))return null;
      // A spot with no control of its own may still run a script the page attached to it (a handler set from
      // script, a delegated listener), so it is judged like any control: under auto-review Cindy reviews it,
      // with full access it runs. A spot that holds other controls is named as such, not by all their words.
      if(!plain&&target===node&&node.querySelector?.('a,button,input,select,textarea,[role=button],[role=tab],[role=link]'))return risk('action','a spot between controls');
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
    globalThis.__cindyRefused={token,node,kind:risk.kind,label:risk.label,key:stepKey(action,args),url:location.href};
    return token;
  }
  // An allowance is looked at (spend false) before the step's pointer glide and checked again and spent
  // (spend true) right before the step, against what the element says then: allowing "Delete" never
  // passes an element that has meanwhile become "Pay".
  function allowOnce(risk,node,action,args,spend=true){
    const granted=globalThis.__cindyAllowed,refused=globalThis.__cindyRefused;
    if(!granted||!refused||!risk||!APPROVABLE.has(risk.kind))return false;
    if(granted.token!==refused.token||refused.node!==node||refused.kind!==risk.kind||refused.label!==risk.label||refused.key!==stepKey(action,args)||refused.url!==location.href)return false;
    if(spend){globalThis.__cindyAllowed=null;globalThis.__cindyRefused=null;}
    return true;
  }
  // What the user always does on the page themselves, in either mode: passwords and one-time codes, and
  // uploads. Leaving the site is held back too, except with full access in a tab the agent opened itself.
  // Money and closing an account follow the task's permission like any other step, as in Cindy itself
  // (2026-12-10, decision from the user): reviewed under auto-review, run with full access.
  const alwaysAsks=risk=>!!risk&&['secret','leave','upload'].includes(risk.kind);
  // With auto-review, any other step with consequences goes to Cindy's review instead of the side panel.
  // The refusal carries a one-time challenge: a readable account of the step for the review, and a
  // random token kept in this isolated world (the page cannot reach it) with the element, the action
  // and its arguments, the address and a deadline. The agent repeats the step with it; the call carrying
  // it is reviewed by Cindy, and the step runs only for that same element, arguments and document,
  // once. The readable part is never what grants it.
  const REVIEW_MS=10*60_000,REVIEWS_MAX=20;
  const reviewable=risk=>!!risk&&APPROVABLE.has(risk.kind)&&!alwaysAsks(risk);
  const describe=risk=>(risk.kind+': '+risk.label).replace(/[\u0000-\u001f\u007f\u2028\u2029#]/g,' ').replace(/\s+/g,' ').trim().slice(0,200);
  function challenge(risk,node,action,args){
    if(!reviewable(risk)||!node)return null;
    const pending=globalThis.__cindyReviews instanceof Map?globalThis.__cindyReviews:(globalThis.__cindyReviews=new Map());
    for(const [token,held] of pending)if(held.until<Date.now())pending.delete(token);
    while(pending.size>=REVIEWS_MAX)pending.delete(pending.keys().next().value);
    const token=[...crypto.getRandomValues(new Uint8Array(12))].map(b=>b.toString(16).padStart(2,'0')).join('');
    pending.set(token,{node,kind:risk.kind,label:risk.label,key:stepKey(action,args),url:location.href,until:Date.now()+REVIEW_MS});
    return describe(risk)+' #'+token;
  }
  function redeem(risk,node,action,args,spend=true){
    const token=/#([0-9a-f]{24})$/.exec(typeof args?.confirm==='string'?args.confirm:'')?.[1];
    const pending=globalThis.__cindyReviews,held=token&&pending instanceof Map?pending.get(token):null;
    if(!held||!reviewable(risk)||held.until<Date.now()||held.node!==node||held.kind!==risk.kind||held.label!==risk.label||held.key!==stepKey(action,args)||held.url!==location.href)return false;
    if(spend)pending.delete(token);
    return true;
  }
  globalThis.CindyPageRisk={classify,siteOf,remember,allowOnce,alwaysAsks,reviewable,challenge,redeem};
})();
