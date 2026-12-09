// The text of a PDF, page by page, for a side panel question about it. Uses the bundled pdf.js
// (vendor/pdfjs, Apache-2.0); nothing is rendered or executed from the document.
import * as pdfjs from './vendor/pdfjs/pdf.min.mjs';

export async function pdfText(bytes,{budget=18000,workerSrc}={}){
  if(workerSrc)pdfjs.GlobalWorkerOptions.workerSrc=workerSrc;
  const task=pdfjs.getDocument({data:bytes,isEvalSupported:false,enableXfa:false,disableFontFace:true,useSystemFonts:false,stopAtErrors:false});
  const doc=await task.promise;
  try{
    let text='',truncated=false,read=0,found=false;
    for(let n=1;n<=doc.numPages;n++){
      const page=await doc.getPage(n);
      const content=await page.getTextContent();
      let line='',lines=[];
      for(const item of content.items){
        if(typeof item.str!=='string')continue;
        line+=item.str;
        if(item.hasEOL){lines.push(line);line='';}
        else if(item.str&&!/\s$/.test(item.str))line+=' ';
      }
      if(line.trim())lines.push(line);
      const body=lines.map(l=>l.replace(/[ \t]+/g,' ').trim()).filter(Boolean).join('\n');
      if(body)found=true;
      page.cleanup();
      read=n;
      const block='\n--- Page '+n+' ---\n'+body+'\n';
      if(text.length+block.length>budget){text+=block.slice(0,Math.max(0,budget-text.length));truncated=true;break;}
      text+=block;
    }
    // A scanned PDF has pages but no text layer: it reads as empty, not as page markers.
    return {text:found?text.trim():'',pages:doc.numPages,read,truncated:truncated||read<doc.numPages};
  }finally{await doc.destroy().catch(()=>{});}
}
