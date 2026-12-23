import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

const {chromium}=createRequire(new URL('../../../apps/desktop/package.json',import.meta.url))('playwright-core');

function fixture(){
  importScripts('network-guard.js','learning-core.js','vendor/chat-quotes.js','page-reader.js','chat-service.js');
  self.deliveries=[];
  self.imageCount=0;
  const service=CindyChatService.create({
    chrome,
    config:async()=>({ok:true,locale:'zh-CN',features:['webpage-chat-v1','learning-image-v1','learning-images-v1','webpage-chat-upload-v1','webpage-chat-images-v1']}),
    request:async({request})=>{
      self.deliveries.push({question:request.instruction,count:request.images?.length??(request.image?1:0)});
      return {ok:true,text:'已收到。'};
    },
    cancel:async()=>({ok:true}),openTask:async()=>{},
  });
  chrome.runtime.onConnect.addListener(port=>{
    if(port.name!=='cindy-chat')return;
    service.connect({name:port.name,onDisconnect:port.onDisconnect,
      onMessage:{addListener:fn=>port.onMessage.addListener(m=>{
        if(m.type==='image'){
          self.imageCount++;
          if(self.reject)m.image=null;
        }
        fn(m);
      })},
      postMessage:m=>{
        if(m.type==='imageResult'&&self.block){
          self.resume=()=>{self.block=false;port.postMessage(m);};
        }else port.postMessage(m);
      },
    });
  });
}

async function panelFixture(t){
  const dir=mkdtempSync(join(tmpdir(),'cindy-composer-images-')),ext=join(dir,'extension');
  let context;
  t.after(async()=>{try{await context?.close();}finally{rmSync(dir,{force:true,recursive:true});}});
  cpSync(join(import.meta.dirname,'../plugin/extension'),ext,{recursive:true});
  const file=join(ext,'manifest.json'),manifest=JSON.parse(readFileSync(file,'utf8'));
  manifest.background.service_worker='fixture.js';
  manifest.permissions=manifest.permissions.filter(p=>!['nativeMessaging','dns'].includes(p));
  manifest.content_scripts=[];
  writeFileSync(file,JSON.stringify(manifest));
  writeFileSync(join(ext,'fixture.js'),'('+fixture.toString()+')()');
  context=await chromium.launchPersistentContext(join(dir,'profile'),{
    channel:'chromium',headless:true,ignoreDefaultArgs:['--disable-extensions'],
    args:['--load-extension='+ext,'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:10000});
  const tabId=await worker.evaluate(async()=>(await chrome.tabs.query({active:true}))[0].id);
  const page=await context.newPage(),errors=[];
  page.setDefaultTimeout(4500);
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewportSize({width:350,height:580});
  await page.goto(await worker.evaluate(id=>chrome.runtime.getURL('sidepanel.html?tab='+id),tabId));
  await page.locator('#attach:enabled').waitFor();
  const paste=()=>page.evaluate(async()=>{
    const canvas=new OffscreenCanvas(2000,800),ctx=canvas.getContext('2d');
    ctx.fillStyle='#279975';ctx.fillRect(0,0,2000,800);
    const source=new File([await canvas.convertToBlob({type:'image/png'})],'表格.png',{type:'image/png'});
    const original=window.createImageBitmap,gate=Promise.withResolvers();
    window.createImageBitmap=async file=>{
      await gate.promise;
      window.createImageBitmap=original;
      return original.call(window,file);
    };
    window.resumeImage=gate.resolve;
    const clipboardData=new DataTransfer();clipboardData.items.add(source);
    document.querySelector('#question').dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
    return document.querySelector('.chip.shot')?.getAttribute('aria-busy');
  });
  const resume=()=>page.evaluate(()=>window.resumeImage());
  return {page,worker,errors,paste,resume,box:page.locator('#question'),chip:page.locator('#context .chip.shot')};
}

test('a pasted image is visible before decoding and Enter waits for the background receipt exactly once',{timeout:18000},async t=>{
  const {page,worker,errors,paste,resume,box,chip}=await panelFixture(t);
  await worker.evaluate(()=>{self.block=true;});
  await box.fill('请核对这张表格');
  assert.equal(await paste(),'true');
  await box.press('Enter');await box.press('Enter');
  assert.match(await page.locator('#status').innerText(),/正在准备图片/);
  assert.equal(await box.evaluate(node=>node.value),'请核对这张表格');
  if(process.env.CINDY_PANEL_CAPTURE)await page.screenshot({path:join(process.env.CINDY_PANEL_CAPTURE,'image-preparing.png')});
  await resume();
  await page.waitForFunction(()=>document.querySelector('.chip.shot:not([aria-busy]) img')?.naturalWidth>0);
  assert.equal(await chip.count(),1);
  assert.deepEqual(await worker.evaluate(()=>self.deliveries),[]);
  await worker.evaluate(()=>self.resume());
  await page.locator('.message.assistant .md').waitFor();
  assert.deepEqual(await worker.evaluate(()=>self.deliveries),[{question:'请核对这张表格',count:1}]);
  assert.equal(await box.evaluate(node=>node.value),'');
  assert.equal(await chip.count(),0);
  assert.equal(await page.locator('.turn.user .user-shot').count(),1);
  assert.deepEqual(errors,[]);
});

test('removing a pending image or cancelling a queued send keeps the draft and never posts after cancellation',{timeout:18000},async t=>{
  const {page,worker,errors,paste,resume,box,chip}=await panelFixture(t);
  await box.fill('保留草稿');
  assert.equal(await paste(),'true');
  await box.press('Enter');
  await chip.locator('.chip-close').click();
  await resume();
  await chip.waitFor({state:'detached'});
  assert.equal(await box.evaluate(node=>node.value),'保留草稿');
  assert.equal(await paste(),'true');
  await box.press('Enter');await box.press('Escape');
  await resume();
  await page.waitForFunction(()=>document.querySelector('.chip.shot:not([aria-busy]) img')?.naturalWidth>0);
  assert.equal(await worker.evaluate(()=>self.imageCount),1);
  assert.equal(await box.evaluate(node=>node.value),'保留草稿');
  assert.deepEqual(await worker.evaluate(()=>self.deliveries),[]);
  await box.press('Enter');
  await page.locator('.message.assistant .md').waitFor();
  assert.deepEqual(await worker.evaluate(()=>self.deliveries),[{question:'保留草稿',count:1}]);
  assert.deepEqual(errors,[]);
});

test('a rejected image receipt restores the question instead of submitting a text-only turn',{timeout:18000},async t=>{
  const {page,worker,errors,paste,resume,box,chip}=await panelFixture(t);
  await worker.evaluate(()=>{self.reject=true;});
  await box.fill('等待图片确认');
  await paste();await box.press('Enter');
  await resume();
  await page.waitForFunction(()=>document.querySelector('#status').textContent.includes('未发送'));
  assert.equal(await chip.count(),0);
  assert.equal(await box.evaluate(node=>node.value),'等待图片确认');
  assert.deepEqual(await worker.evaluate(()=>self.deliveries),[]);
  assert.deepEqual(errors,[]);
});
