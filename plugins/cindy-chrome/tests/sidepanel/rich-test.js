'use strict';
const checks=[];const check=(name,ok,detail='')=>checks.push((ok?'ok ':'FAIL ')+name+(ok?'':' :: '+String(detail).slice(0,200)));
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(test,tries=600)=>{for(let i=0;i<tries&&!test();i++)await wait(20);return test();};
const violations=[];document.addEventListener('securitypolicyviolation',event=>violations.push(event.violatedDirective+' '+event.blockedURI));
const asked=[],opened=[],sent=[],invoked=[];
const PNG='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAFklEQVR4nGNk+M/wnwEPYMInOWwUAAAdxwIOu3GVvwAAAABJRU5ErkJggg==';
CindyMarkdown.configure({openTask:()=>opened.push(true),loadMedia:async(url,progress)=>{asked.push(url);if(url.includes('gone'))return null;if(/\.(mp4|mp3)$/.test(url)){progress?.(50);return {url:URL.createObjectURL(new Blob(['x'],{type:url.endsWith('mp4')?'video/mp4':'audio/mpeg'})),mimeType:'video/mp4'};}return {url:PNG,mimeType:'image/png'};},locale:'zh-CN'});
const options=stateKey=>({locale:'zh-CN',stateKey,copyLabel:'复制',copiedLabel:'已复制',send:async text=>{sent.push(text);return true;},call:async request=>{invoked.push(request);return {ok:true,result:{ticket:'T-9'}};}});
const ops=list=>'```cindy-ui\n'+list.map((op,i)=>JSON.stringify({...(i?{}:{version:1}),seq:i+1,...op})).join('\n')+'\n```';
const make=(id,kind,parent,props)=>({op:'create',id,kind,...(parent?{parent}:{}),...(props?{props}:{})});
const show=(text,key)=>{const box=CindyMarkdown.render(text,options(key));const row=document.createElement('div');row.className='message assistant';row.append(box);document.getElementById('messages').append(row);return box;};
const set=(el,value,type='input')=>{if(el.type==='checkbox')el.checked=value;else el.value=value;el.dispatchEvent(new Event(type,{bubbles:true}));};

const testImage=new URL('/plugin/extension/icons/mark-16.png',location.origin).href;
const prose=[
  '行内公式 $E=mc^2$，价格 $5 和 $10 不是公式，另一种 \\(a+b\\)。','','$$','\\int_0^1 x^2 dx = \\frac{1}{3}','$$','',
  '```ts','const x: number = 1;','```','','```diff','- old line','+ new line',' same','```','','```mermaid','graph TD; A[开始] --> B[结束]','```','',
  '| 模块 | 状态 | 负责人 | 数量 |','|---|:---:|---|---:|','| 首页推荐 | 进行中 | 这是一段很长很长很长很长很长很长的备注说明 | 12 |','',
  '- [x] 完成','- [ ] 未完成','','脚注[^1]和来源citeturn0search1结束。','','[^1]: 脚注内容 **加粗**','',
  '![网络图](https://example.com/a.png) ![测试图片]('+testImage+') ![本机图](/Users/me/shot.png) ![丢失](cindy-media://blobs/gone.png)','',
  '[报告](/Users/me/report.html) [网页](https://example.com) [危险](javascript:alert(1))','','<img src=x onerror="window.pwned=1"><script>window.pwned=2</script>',
].join('\n');

const form=ops([
  make('main','stack'),
  make('qty','input','main',{label:'数量',type:'number',default:2}),
  make('total','stat','main',{label:'合计',value:{op:'mul',args:[{ref:'qty'},3]}}),
  make('vip','check','main',{label:'会员'}),
  make('city','select','main',{label:'城市',options:[{label:'上海',value:'sh'},{label:'北京',value:'bj'}]}),
  make('level','range','main',{label:'强度',min:0,max:10,default:4}),
  make('tabs','tabs','main',{label:'视图'}),
  make('t1','text','tabs',{label:'甲',text:'第一页内容'}),make('t2','text','tabs',{label:'乙',text:'第二页内容'}),
  make('more','details','main',{label:'更多'}),make('inside','text','more',{text:'折叠内容'}),
  make('table','table','main',{label:'清单',bind:'items',columns:[{key:'name',label:'名称',input:'text'},{key:'n',label:'个数',input:'number'},{key:'double',label:'两倍',value:{op:'mul',args:[{ref:'row.n'},2]}}]}),
  make('steps','steps','main',{items:[{label:'一',status:'done'},{label:'二',status:'running'}]}),
  make('icon','icon','main',{name:'mail',label:'邮件'}),
  make('svg','svg','main',{label:'图形',viewBox:'0 0 100 40',shapes:[{type:'rect',x:0,y:0,width:50,height:20,fill:'success'}]}),
  make('md','markdown','main',{text:'**富文本** <img src=x onerror="window.pwned=3">'}),
  make('line','chart','main',{label:'趋势',variant:'line',data:[{label:'a',value:1},{label:'b',value:5}]}),
  make('aside','grid','main',{weights:[1,3]}),make('w1','text','aside',{text:'窄'}),make('w2','text','aside',{text:'宽'}),
  make('big','chart','main',{label:'大图',expand:true,data:[{label:'a',value:1}]}),
  make('open','button','main',{label:'打开网页',open:'https://example.com/x'}),
  make('call','button','main',{label:'调用插件',call:{plugin:'p',tool:'t'}}),
  make('apply','button','main',{label:'设为五',set:{qty:5}}),
  make('send','button','main',{label:'下单',send:{op:'concat',args:['买 ',{ref:'qty'},' 个']}}),
]);

(async()=>{
  try{
    const box=show(prose,'a:1');
    check('a web picture loads with the answer, without a referrer',box.querySelector('img[src="https://example.com/a.png"]')?.referrerPolicy==='no-referrer');
    check('inline math renders, money stays text',box.querySelectorAll('.katex').length===3&&box.textContent.includes('$5 和 $10'),box.querySelectorAll('.katex').length);
    check('block math is a display formula',!!box.querySelector('.md-math .katex-display'));
    check('code is highlighted',!!box.querySelector('code[data-lang=ts] .hljs-keyword'));
    check('diff lines are marked',box.querySelectorAll('.md-diff-line.add').length===1&&box.querySelectorAll('.md-diff-line.del').length===1);
    check('mermaid draws under the extension CSP',await until(()=>box.querySelector('.md-mermaid.drawn svg')),violations.join());
    const long=box.querySelector('td[data-long]'),table=box.querySelector('table');
    check('long cells keep a readable width and short cells do not wrap',long&&long.getBoundingClientRect().width>=150&&getComputedStyle(table.querySelector('th')).whiteSpace==='nowrap',long?.getBoundingClientRect().width);
    check('table alignment is kept',getComputedStyle(table.querySelector('td:last-child')).textAlign==='right');
    check('task list has no bullet beside the box',[...box.querySelectorAll('input[type=checkbox]')].every(i=>getComputedStyle(i.closest('li')).listStyleType==='none'));
    check('footnote and its text show',!!box.querySelector('sup.md-fnref')&&box.querySelector('.md-footnote strong')?.textContent==='加粗');
    check('search citation marks are removed',!box.textContent.includes('turn0search1'));
    const image=box.querySelector('img[src="'+testImage+'"]');
    check('the browser actually fetches the test image without a Referer header',await until(()=>image?.complete)&&image.naturalWidth===16);
    check('an inaccessible remote image falls back to a link',await until(()=>box.querySelector('a[href="https://example.com/a.png"]')));
    check('pictures on Cindy\'s computer are read through it',await until(()=>box.querySelector('.md-media[data-kind=host] img.md-image'))&&asked.includes('/Users/me/shot.png'),asked.join());
    check('a picture that cannot be read offers Cindy',await until(()=>box.querySelector('.md-media[data-src$="gone.png"] [data-open-cindy]')));
    box.querySelector('.md-file').click();
    check('a local file link opens the chat in Cindy',opened.length===1);
    check('only web links navigate',[...box.querySelectorAll('a')].every(a=>/^https:/.test(a.href)));
    check('answer HTML is never run',!window.pwned&&!box.querySelector('script,[onerror]'));

    const f=show(form,'a:2'),q=s=>f.querySelector(s),qa=s=>[...f.querySelectorAll(s)];
    await wait(100);
    check('no raw component JSON',!f.textContent.includes('"op"')&&!!q('.rich-answer-stat'));
    check('a calculation shows its value',q('.rich-answer-stat output').textContent==='6',q('.rich-answer-stat output').textContent);
    const qty=q('input[data-number]');qty.focus();set(qty,'4');await wait(20);
    check('typing updates the calculation and keeps the cursor',q('.rich-answer-stat output').textContent==='12'&&document.activeElement===qty&&qty.isConnected,q('.rich-answer-stat output').textContent);
    qty.blur();
    set(q('[data-a=check]'),true,'change');set(q('select[data-b=city]'),'bj','change');set(q('input[type=range]'),'7');await wait(20);
    check('checkbox, select and slider keep their values',q('[data-a=check]').checked&&q('select[data-b=city]').value==='bj'&&q('input[type=range]').value==='7');
    qa('[role=tab]')[1].click();await wait(20);
    check('tabs switch',qa('[role=tabpanel]')[0].hidden&&!qa('[role=tabpanel]')[1].hidden);
    q('details summary').click();await wait(40);
    check('details open and stay open',q('details').open);
    q('[data-a=add]').click();await wait(20);
    set(q('[data-a=cell][data-col=n]'),'3');await wait(20);
    check('an editable table adds rows and computes columns',qa('.rich-answer-table tbody tr').length===1&&qa('.rich-answer-table tbody td')[2].textContent==='6',q('.rich-answer-table tbody')?.textContent);
    q('[data-a=remove]').click();await wait(20);
    check('a table row can be removed',qa('.rich-answer-table tbody tr').length===0);
    check('steps, icon and shapes draw',qa('.rich-answer-steps li').length===2&&!!q('.rich-answer-icon-row svg')&&!!q('.rich-answer-svg rect'));
    check('markdown inside a component is safe',q('.rich-answer-content strong')?.textContent==='富文本'&&!window.pwned);
    check('line chart uses the real width',q('.rich-answer-line')?.getAttribute('viewBox').split(' ')[2]>300,q('.rich-answer-line')?.getAttribute('viewBox'));
    const cells=qa('.rich-answer-grid')[0]?.children;
    check('a weighted grid stacks in a narrow panel, as in the app',cells&&cells[1].getBoundingClientRect().top>cells[0].getBoundingClientRect().top);
    check('an open button is a plain link',q('a.rich-answer-button')?.href==='https://example.com/x');
    q('[data-a=call]').click();await wait(80);
    check('a plugin button runs with the computed arguments and shows it ran',invoked.length===1&&invoked[0].plugin==='p'&&invoked[0].tool==='t'&&q('[data-a=call]')?.disabled===false,JSON.stringify(invoked)+q('[data-a=call]')?.textContent);
    q('[data-a=expand]').click();await wait(40);
    check('a chart opens in full view',!!document.querySelector('dialog.rich-answer-dialog[open] .rich-answer-chart'));
    document.querySelector('dialog.rich-answer-dialog').close();
    qa('[data-a=set]')[0].click();await wait(20);
    check('a set button changes the values',q('input[data-number]').value==='5'&&q('.rich-answer-stat output').textContent==='15');
    q('[data-a=send]').click();await wait(80);
    check('a send button sends the computed text once',sent.length===1&&sent[0]==='买 5 个'&&q('[data-a=send]').disabled,sent.join()+q('[data-a=send]')?.textContent);

    const media=show(['![片段](/work/clip.mp4)','','[录音](/work/note.mp3)','',ops([make('main','stack'),make('v','video','main',{src:'/work/other.mp4',alt:'演示'}),make('y','video','main',{src:'https://youtu.be/dQw4w9WgXcQ',alt:'外链'}),make('r','call','main')]).replace(/\n.*"id":"r".*(?=\n)/,''),'',ops([make('main','stack'),make('mark','annotate','main',{label:'圈出问题',src:'/work/ui.png',tools:['box','point','arrow','brush']}),make('send','button','main',{label:'提交标注',send:{op:'concat',args:['标注：',{op:'count',args:[{ref:'mark'}]}]}})])].join('\n'),'a:3');
    await wait(100);
    check('videos and sounds wait for play',media.querySelectorAll('[data-play]').length===3&&!media.querySelector('video,audio'),media.querySelectorAll('[data-play]').length);
    media.querySelector('.md-media[data-src="/work/clip.mp4"] [data-play]').click();
    check('a video plays in the panel',await until(()=>media.querySelector('.md-media[data-src="/work/clip.mp4"] video[src^="blob:"]')));
    media.querySelector('.md-media[data-src="/work/note.mp3"] [data-play]').click();
    check('a sound plays in the panel',await until(()=>media.querySelector('audio[src^="blob:"]')));
    check('a video site shows its poster',!!media.querySelector('a.rich-answer-poster img[src*="ytimg"]'));
    check('a picture to annotate is read through Cindy',await until(()=>media.querySelector('.rich-annotate svg')),media.querySelector('.rich-annotate')?.outerHTML);
    const canvas=()=>media.querySelector('[data-a=canvas]');
    const drag=(from,to)=>{const rect=canvas().querySelector('img').getBoundingClientRect();const at=(type,[x,y])=>canvas().dispatchEvent(new PointerEvent(type,{bubbles:true,button:0,pointerId:1,clientX:rect.left+rect.width*x,clientY:rect.top+rect.height*y}));at('pointerdown',from);at('pointermove',to);at('pointerup',to);};
    drag([.2,.2],[.6,.7]);await wait(40);
    check('a box can be drawn on the picture',media.querySelectorAll('rect.rich-annotate-mark').length===1&&media.querySelector('.rich-annotate-label')?.textContent==='A1');
    media.querySelector('[data-t=arrow]').click();await wait(20);drag([.1,.9],[.5,.5]);await wait(40);
    check('an arrow can be added',media.querySelectorAll('g.rich-annotate-mark').length===1);
    media.querySelector('[data-t=undo]').click();await wait(40);
    check('a mark can be undone',media.querySelectorAll('g.rich-annotate-mark').length===0&&media.querySelectorAll('rect.rich-annotate-mark').length===1);
    media.querySelector('[data-t=redo]').click();await wait(40);
    check('and redone',media.querySelectorAll('g.rich-annotate-mark').length===1);
    media.querySelector('[data-t=zoomIn]').click();await wait(40);
    check('the picture zooms',media.querySelector('.rich-annotate-toolbar output').textContent==='150%');

    const live=document.createElement('div');document.getElementById('messages').append(live);
    CindyMarkdown.update(live,'开头\n\n```cindy-ui\n{"version":1,"seq":1,"op":"create","id":"s","kind":"stat","props":{"label":"进行中","value":"1"}}\n{"seq":2,"op":"cre',options('a:live'));
    check('a half written block shows what it has',live.textContent.includes('进行中')&&!live.textContent.includes('"op"')&&!live.textContent.includes('部分内容'),live.textContent);
    CindyMarkdown.update(live,'开头\n\n```cindy-ui\n{"version":1,"seq":1,"op":"create","id":"s","kind":"stat","props":{"label":"进行中","value":"2"}}\n```\n\n结尾 $x$',options('a:live'));
    check('the finished block replaces it',live.querySelectorAll('.rich-answer-stat').length===1&&live.querySelector('output').textContent==='2'&&!!live.querySelector('.katex'));
    const previousClip=media.querySelector('video').src,revoked=[];
    const release=URL.revokeObjectURL;
    URL.revokeObjectURL=url=>{revoked.push(url);release.call(URL,url);};
    let late;
    try{
      document.getElementById('messages').replaceChildren();
      CindyMarkdown.configure({mediaScope:'one',loadMedia:()=>new Promise(resolve=>{late=resolve;})});
      check('switching away releases the previous video',revoked.includes(previousClip));
      const first=show('![old](/same.png)','old');
      await until(()=>late);
      first.remove();
      CindyMarkdown.configure({mediaScope:'two',loadMedia:async()=>null});
      const next=show('![new](/same.png)','new');
      await until(()=>next.querySelector('[data-open-cindy]'));
      late({url:PNG});
      await Promise.resolve();await Promise.resolve();await Promise.resolve();
      check('a late picture from a previous chat cannot replace the current result',!!next.querySelector('[data-open-cindy]')&&!next.querySelector('img'));
    }finally{URL.revokeObjectURL=release;}
    check('nothing was blocked by the extension CSP',!violations.length,violations.join());
  }catch(error){check('suite ran',false,error.stack||error.message);}
  document.getElementById('result').textContent='DONE\n'+checks.join('\n');
})();
