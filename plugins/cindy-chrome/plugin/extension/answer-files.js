'use strict';
// The files an answer came with, as cards under it. Pictures show and sound and video play right there;
// PDFs, web reports and text open over the panel or in a tab, and any file can be saved. A Cindy that
// cannot hand files over yet leaves one thing to do with a card: open the task that made the file.
(()=>{
  const SHOWN=6,PREVIEW_MAX=50*1048576,KEPT=4;
  const KINDS=[
    ['image',/\.(png|jpe?g|gif|webp)$/i],['video',/\.(mp4|m4v|mov|webm)$/i],['audio',/\.(mp3|m4a|wav|ogg|oga|flac|aac)$/i],
    ['pdf',/\.pdf$/i],['html',/\.(html?|xhtml)$/i],['picture',/\.(svg|avif|bmp)$/i],['markdown',/\.(md|markdown)$/i],['table',/\.(csv|tsv)$/i],
    ['text',/\.(txt|log|json|jsonl|ya?ml|xml|toml|ini|sql|js|mjs|ts|tsx|jsx|css|py|sh|rb|go|rs|java|kt|swift|c|h|cpp|diff|patch|srt|vtt)$/i],
  ];
  const INLINE=new Set(['image','video','audio']);
  const kindOf=name=>KINDS.find(([,pattern])=>pattern.test(name))?.[0]||'';
  const sizeText=n=>n<1024?n+' B':n<1048576?Math.round(n/1024)+' KB':(n/1048576).toFixed(n<10485760?1:0)+' MB';

  function create({el,icon,iconButton,words,canRead,scope,readPiece,openTask,openTab}){
    // What a viewer asks for by its id; a tab may ask again when it is reloaded.
    const held=new Map(),channel=new BroadcastChannel('cindy-file-view');
    channel.onmessage=({data})=>{const file=held.get(data?.want);if(file)channel.postMessage(file);};
    function hold(file,blob){
      const id=crypto.randomUUID();held.set(id,{id,name:file.name,title:file.title,kind:kindOf(file.name),blob});
      while(held.size>KEPT)held.delete(held.keys().next().value);
      return id;
    }
    let viewer=null;

    // The whole file, piece by piece; null when nobody waits for it any more.
    async function read(file,{progress,live=()=>true}={}){
      const chat=scope(),pieces=[];let offset=0,lost=0;
      for(;;){
        const piece=await readPiece(file.url,offset,chat,true);
        if(scope()!==chat||!live())return null;
        if(!piece?.data){
          if(piece&&!piece.again||++lost>3)throw Error('FILE_UNAVAILABLE');
          await new Promise(resolve=>setTimeout(resolve,lost*1000));continue;
        }
        lost=0;pieces.push(Uint8Array.from(atob(piece.data),c=>c.charCodeAt(0)));
        if(piece.nextOffset===undefined)return new Blob(pieces);
        offset=piece.nextOffset;progress?.(Math.min(99,Math.round(offset/(piece.size||file.size||offset)*100)));
      }
    }
    const reading=percent=>words().fileReading.replace('{{percent}}',percent);
    function save(blob,name){
      const link=el('a'),url=URL.createObjectURL(blob);
      link.href=url;link.download=name.replace(/[\\/:*?"<>|\p{Cc}]/gu,'_');link.click();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
    }

    function open(file){
      viewer?.close();
      const t=words(),box=el('dialog','file-viewer'),bar=el('header','file-viewer-bar'),body=el('div','file-viewer-body'),wait=el('p','file-viewer-wait',reading(0));
      const inTab=iconButton('icon-button','external',t.fileTab),download=iconButton('icon-button','download',t.fileDownload),close=iconButton('icon-button','x',t.closePreview);
      inTab.disabled=download.disabled=true;wait.setAttribute('role','status');
      bar.append(el('span','file-viewer-title',file.title),inTab,download,close);body.append(wait);box.append(bar,body);box.setAttribute('aria-label',file.title);
      close.onclick=()=>box.close();
      box.onclose=()=>{box.remove();if(viewer===box)viewer=null;};
      viewer=box;document.body.append(box);box.showModal();
      read(file,{live:()=>viewer===box,progress:percent=>{wait.textContent=reading(percent);}}).then(blob=>{
        if(!blob||viewer!==box)return;
        const frame=el('iframe','file-viewer-frame');frame.title=file.title;frame.src='file-view.html#'+hold(file,blob);
        inTab.disabled=download.disabled=false;
        inTab.onclick=()=>{openTab('file-view.html#'+hold(file,blob));box.close();};
        download.onclick=()=>save(blob,file.name);
        body.replaceChildren(frame);
      }).catch(()=>{
        if(viewer!==box)return;
        const go=el('button','waiting-action primary',t.openCindy);go.type='button';go.onclick=()=>{box.close();openTask();};
        body.replaceChildren(el('p','file-viewer-wait',t.fileFailed),go);
      });
    }

    function card(file){
      const t=words(),kind=kindOf(file.name),given=!!file.url&&canRead(),preview=given&&kind&&!INLINE.has(kind)&&!(file.size>PREVIEW_MAX);
      const box=el('div','answer-file'),row=el('div','answer-file-row'),main=el('button','answer-file-open'),label=el('span','answer-file-words');
      if(given&&INLINE.has(kind)){
        const media=el('div','answer-file-media'),show=globalThis.CindyMarkdown;
        media.append(kind==='image'?show.picture(file.url,file.title):show.player(file.url,file.title,kind));box.append(media);
      }
      const extension=/\.([a-z0-9]{1,8})$/i.exec(file.name)?.[1].toUpperCase();
      label.append(el('span','answer-file-name',file.title),el('span','answer-file-kind',[extension,file.size&&sizeText(file.size)].filter(Boolean).join(' · ')));
      main.type='button';main.title=(preview?t.filePreview:t.fileOpen).replace('{{name}}',()=>file.name);
      main.append(icon('doc',18),label);main.onclick=()=>preview?open(file):openTask();
      row.append(main);
      if(given){
        const download=iconButton('icon-button answer-file-save','download',t.fileDownload+' · '+file.name),note=el('span','answer-file-note');
        note.setAttribute('role','status');
        download.onclick=async()=>{
          download.disabled=true;note.textContent=reading(0);
          try{const blob=await read(file,{progress:percent=>{note.textContent=reading(percent);}});if(blob)save(blob,file.name);note.textContent='';}
          catch{note.textContent=t.fileFailed;}
          download.disabled=false;
        };
        row.append(download);label.append(note);
      }
      box.append(row);
      return box;
    }

    function cards(files){
      const t=words(),box=el('section','answer-files'),list=el('div','answer-files-list');
      box.dataset.chatCopyExclude='';
      box.append(el('div','answer-files-title',files.some(f=>f.delivered)?t.filesDelivered:t.filesMade),list);
      list.append(...files.slice(0,SHOWN).map(card));
      if(files.length>SHOWN){
        const more=el('button','answer-files-more',t.filesMore.replace('{{n}}',files.length-SHOWN));more.type='button';
        more.onclick=()=>{const rest=files.slice(SHOWN).map(card);more.replaceWith(...rest);rest[0].querySelector('button').focus();};
        list.append(more);
      }
      return box;
    }
    return {cards,close:()=>viewer?.close()};
  }
  globalThis.CindyAnswerFiles={create,kindOf};
})();
