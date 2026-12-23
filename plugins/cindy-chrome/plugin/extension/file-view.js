// One file an answer handed over, shown over the side panel or in a tab of its own. The panel has the
// file and gives it to whoever knows its id. A web report runs in a sandboxed page (html-view.html) with
// an origin of its own: nothing in it can reach the extension, Cindy or the user's sites.
const TEXT={
  zh:{lost:'这个文件已经不在内存里了，请回到侧边栏重新打开。',failed:'没能显示这个文件，可以下载后打开。',locked:'这份 PDF 有密码，请下载后打开。',cut:'文件较长，这里只显示前面一部分，完整内容请下载查看。'},
  en:{lost:'This file is no longer in memory. Open it again from the side panel.',failed:'This file could not be shown. Download it to open it.',locked:'This PDF has a password. Download it to open it.',cut:'This is a long file: only the first part is shown. Download it to see everything.'},
};
const words=TEXT[/^zh/i.test(chrome.i18n?.getUILanguage?.()||navigator.language)?'zh':'en'];
const TEXT_MAX=1_000_000,ROWS_MAX=1000,COLUMNS_MAX=60;
const root=document.getElementById('file');
const node=(name,className,text)=>{const n=document.createElement(name);if(className)n.className=className;if(text!==undefined)n.textContent=text;return n;};
const say=text=>root.replaceChildren(node('p','file-view-note',text));

async function textOf(blob){
  const bytes=await blob.arrayBuffer();
  try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
  catch{const mark=new Uint8Array(bytes,0,Math.min(2,bytes.byteLength));return new TextDecoder(mark[0]===0xff&&mark[1]===0xfe?'utf-16le':'gb18030').decode(bytes);}
}
function rowsOf(text,separator){
  const rows=[];let row=[],cell='',quoted=false;
  for(let i=0;i<text.length&&rows.length<=ROWS_MAX;i++){
    const c=text[i];
    if(quoted){if(c!=='"')cell+=c;else if(text[i+1]==='"'){cell+='"';i++;}else quoted=false;}
    else if(c==='"'&&!cell)quoted=true;
    else if(c===separator){row.push(cell);cell='';}
    else if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell);cell='';if(row.length>1||row[0])rows.push(row);row=[];}
    else cell+=c;
  }
  if(cell||row.length){row.push(cell);rows.push(row);}
  return rows;
}

async function showPdf(blob){
  const pdfjs=await import('./vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc=chrome.runtime.getURL('vendor/pdfjs/pdf.worker.min.mjs');
  const doc=await pdfjs.getDocument({data:new Uint8Array(await blob.arrayBuffer()),isEvalSupported:false,enableXfa:false}).promise;
  const list=node('div','file-view-pages'),pages=new Map(),first=(await doc.getPage(1)).getViewport({scale:1});
  async function draw(box){
    const state=pages.get(box);if(state.busy||!state.near)return;
    const width=Math.round(box.clientWidth*Math.min(devicePixelRatio||1,2));if(!width||state.width===width)return;
    state.busy=true;
    try{
      const page=await doc.getPage(state.number),plain=page.getViewport({scale:1}),viewport=page.getViewport({scale:width/plain.width});
      box.style.aspectRatio=plain.width+' / '+plain.height;
      const canvas=node('canvas');canvas.width=Math.round(viewport.width);canvas.height=Math.round(viewport.height);
      await page.render({canvas,canvasContext:canvas.getContext('2d'),viewport}).promise;
      state.width=width;box.replaceChildren(canvas);page.cleanup();
    }finally{state.busy=false;}
    if(!state.near){state.width=0;box.replaceChildren();}
  }
  // Only the pages around the view are kept drawn: a long document would not fit in memory.
  const near=new IntersectionObserver(entries=>{for(const entry of entries){
    const state=pages.get(entry.target);state.near=entry.isIntersecting;
    if(state.near)draw(entry.target).catch(()=>{});else if(!state.busy){state.width=0;entry.target.replaceChildren();}
  }},{rootMargin:'800px 0px'});
  for(let number=1;number<=doc.numPages;number++){
    const box=node('div','file-view-page');box.style.aspectRatio=first.width+' / '+first.height;
    box.setAttribute('role','img');box.setAttribute('aria-label',number+' / '+doc.numPages);
    pages.set(box,{number,near:false,busy:false,width:0});list.append(box);
  }
  root.replaceChildren(list);
  for(const box of pages.keys())near.observe(box);
  let settle;new ResizeObserver(()=>{clearTimeout(settle);settle=setTimeout(()=>{for(const box of pages.keys())draw(box).catch(()=>{});},150);}).observe(list);
}
function showHtml(text){
  const frame=node('iframe','file-view-html');frame.title=document.title;frame.src='html-view.html';
  frame.addEventListener('load',()=>frame.contentWindow.postMessage({html:text},'*'),{once:true});
  root.replaceChildren(frame);
}
async function show({kind,name,title,blob}){
  document.title=title||name;
  if(kind==='pdf')return showPdf(blob);
  if(kind==='picture'||kind==='image'){
    const image=node('img','file-view-image');image.alt=title||name;
    image.src=URL.createObjectURL(/\.svg$/i.test(name)?new Blob([blob],{type:'image/svg+xml'}):blob);
    await image.decode();root.replaceChildren(image);return;
  }
  const full=await textOf(blob);
  if(kind==='html')return showHtml(full);
  let text=full.slice(0,TEXT_MAX),cut=full.length>TEXT_MAX;
  if(kind==='table'){
    const rows=rowsOf(text,/\.tsv$/i.test(name)?'\t':','),box=node('div','file-view-table'),table=node('table');
    cut||=rows.length>ROWS_MAX||rows.some(row=>row.length>COLUMNS_MAX);
    rows.slice(0,ROWS_MAX).forEach((cells,i)=>{const row=node('tr');row.append(...cells.slice(0,COLUMNS_MAX).map(cell=>node(i?'td':'th','',cell)));table.append(row);});
    box.append(table);root.replaceChildren(box);
  }else if(kind==='markdown'){
    const body=globalThis.CindyMarkdown.render(text,{locale:navigator.language});body.classList.add('file-view-words');root.replaceChildren(body);
  }else root.replaceChildren(node('pre','file-view-text',text));
  if(cut)root.prepend(node('p','file-view-note',words.cut));
}

const id=location.hash.slice(1),channel=new BroadcastChannel('cindy-file-view');
let given=false;
const lost=setTimeout(()=>{if(!given)say(words.lost);},4000);
channel.onmessage=({data})=>{
  if(given||data?.id!==id||!(data.blob instanceof Blob))return;
  given=true;clearTimeout(lost);
  show(data).catch(error=>say(error?.name==='PasswordException'?words.locked:words.failed));
};
channel.postMessage({want:id});
