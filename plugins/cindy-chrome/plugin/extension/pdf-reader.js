// Offscreen document that reads a PDF's text for the side panel (a service worker cannot run pdf.js's
// worker). It answers only the extension's own background, only for http(s) addresses, never follows a
// redirect, and reads up to 30 MB of PDF.
import {pdfText} from './pdf-text.js';

const MAX_BYTES=30*1024*1024;

async function read(url,budget){
  const address=new URL(url);
  if(address.protocol!=='https:'&&address.protocol!=='http:')return {ok:false,error:'PDF_UNSUPPORTED'};
  // The tab already shows this address: a redirect here means the server answers the extension with
  // something else than the user sees, so it is not followed (the agent then gets only the address).
  const response=await fetch(address.href,{credentials:'include',redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!response.ok)return {ok:false,error:'PDF_UNAVAILABLE'};
  const declared=Number(response.headers.get('content-length')||0);
  if(declared>MAX_BYTES)return {ok:false,error:'PDF_TOO_LARGE'};
  const reader=response.body.getReader(),parts=[];let size=0;
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>MAX_BYTES){await reader.cancel().catch(()=>{});return {ok:false,error:'PDF_TOO_LARGE'};}parts.push(value);}
  const bytes=new Uint8Array(size);let at=0;for(const part of parts){bytes.set(part,at);at+=part.length;}
  if(!new TextDecoder('latin1').decode(bytes.slice(0,1024)).includes('%PDF-'))return {ok:false,error:'PDF_UNAVAILABLE'};
  const result=await pdfText(bytes,{budget,workerSrc:chrome.runtime.getURL('vendor/pdfjs/pdf.worker.min.mjs')});
  return {ok:true,...result};
}

chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(message?.target!=='cindy-pdf-reader'||sender.id!==chrome.runtime.id||sender.tab||(sender.url&&!sender.url.endsWith('/background.js')))return;
  read(String(message.url||''),Math.min(Math.max(Number(message.budget)||18000,1000),19000)).then(reply,error=>reply({ok:false,error:error?.name==='PasswordException'?'PDF_LOCKED':'PDF_UNREADABLE'}));
  return true;
});
