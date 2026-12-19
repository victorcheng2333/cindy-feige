import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const { chromium }=createRequire(new URL('../../../apps/desktop/package.json',import.meta.url))('playwright-core');

test('closing and reopening a native Chrome side panel restores the turn even when startup dimensions change', {timeout:60000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'feige-reading-'));
  const ext=join(dir,'extension');
  let context;
  t.after(async()=>{
    try{await context?.close();}finally{rmSync(dir,{recursive:true,force:true});}
  });
  cpSync(join(import.meta.dirname,'../plugin/extension'),ext,{recursive:true});
  const path=join(ext,'manifest.json');
  const manifest=JSON.parse(readFileSync(path,'utf8'));
  manifest.background.service_worker='fixture.js';
  manifest.content_scripts=[];
  manifest.permissions=manifest.permissions.filter(k=>!['dns','nativeMessaging'].includes(k));
  manifest.host_permissions=['https://fixture.test/*'];
  writeFileSync(path,JSON.stringify(manifest));
  writeFileSync(join(ext,'fixture.js'),`
    importScripts('network-guard.js','learning-core.js','vendor/chat-quotes.js','page-reader.js','chat-service.js');
    const service=CindyChatService.create({
      chrome,config:async()=>({ok:true,locale:'zh-CN',features:['webpage-chat-v1','webpage-chat-projects-v1']}),
      request:async()=>({ok:true,text:'Done'}),cancel:async()=>({ok:true}),openTask:async()=>{}
    });
    self.observations=[];
    self.notice=[];
    chrome.runtime.onConnect.addListener(port=>{if(port.name==='cindy-chat')service.connect(port);});
    chrome.runtime.onMessage.addListener((m,_sender,reply)=>{
      if(m.info){
        self.observations.push(m.info);
        if(m.info.done)self.notice.shift()?.(m.info);
      }
      reply({ok:true,projects:[]});
    });
    self.next=()=>new Promise(done=>self.notice.push(done));
    chrome.sidePanel.onOpened.addListener(event=>self.observations.push({event:'opened',tab:!!event.tabId}));
    chrome.sidePanel.onClosed.addListener(event=>self.observations.push({event:'closed',tab:!!event.tabId}));
    chrome.sidePanel.setOptions({enabled:false});
  `);
  writeFileSync(join(ext,'control.html'),'<button>Open</button><script src="control.js"></script>');
  writeFileSync(join(ext,'control.js'),`
    let tabId;chrome.tabs.getCurrent().then(t=>{tabId=t.id;document.title='Ready';});
    document.querySelector('button').onclick=async()=>{
      chrome.sidePanel.setOptions({tabId,enabled:true,path:'sidepanel.html?tab='+tabId});
      await chrome.sidePanel.open({tabId});document.title='Open';
    };
  `);
  const html=join(ext,'sidepanel.html');
  writeFileSync(html,readFileSync(html,'utf8').replace('</body>','<script defer src="probe.js"></script></body>'));
  writeFileSync(join(ext,'probe.js'),`
    chrome.runtime.sendMessage({info:{event:'attached',hidden:document.hidden}});
    const report=async()=>{
      const list=document.querySelector('#messages');
      const info=(event,done=false)=>{
        const turn=list.querySelectorAll('.turn')[2];
        return {event,done,width:list.clientWidth,height:list.clientHeight,top:list.scrollTop,max:list.scrollHeight-list.clientHeight,
          offset:turn?Math.round(turn.getBoundingClientRect().top-list.getBoundingClientRect().top):null};
      };
      const read=await chrome.storage.session.get('again');
      const init=()=>{

        if(list.querySelectorAll('.turn').length!==9)return;
        observer.disconnect();
        chrome.runtime.sendMessage({info:info('render')});
        const firstSize=document.getElementById('initial-measure');
        if(firstSize)requestAnimationFrame(()=>requestAnimationFrame(()=>firstSize.remove()));
        list.addEventListener('scroll',()=>chrome.runtime.sendMessage({info:info('scroll')}));
        let ticks=0;
        const stable=()=>{
          if(!list.clientHeight||!list.clientWidth||document.hidden||ticks++<6){requestAnimationFrame(stable);return;}
          if(!read.again){
            const target=list.querySelectorAll('.turn')[2];
            list.scrollTop+=target.getBoundingClientRect().top-list.getBoundingClientRect().top-12;
            chrome.storage.session.set({again:true});
          }
          setTimeout(()=>chrome.runtime.sendMessage({info:info(read.again?'reopened':'jumped',true)}),400);
        };
        requestAnimationFrame(stable);
      };
      const observer=new MutationObserver(init);
      observer.observe(list,{childList:true});init();
    };
    report();
  `);
  context=await chromium.launchPersistentContext(join(dir,'profile'),{
    channel:'chromium',headless:true,ignoreDefaultArgs:['--disable-extensions'],
    args:['--load-extension='+ext,'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:10000});
  const control=context.pages()[0];
  await control.goto(await worker.evaluate(()=>chrome.runtime.getURL('control.html')));
  await control.waitForFunction(()=>document.title==='Ready');
  const tabId=await worker.evaluate(async()=>{
    const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
    const id='test-reading';
    const messages=Array.from({length:9},(_,i)=>[
      {role:'user',text:'第'+i+'个提问',at:1000+i*100},
      {role:'assistant',text:'内容'.repeat(300),at:1010+i*100},
    ]).flat();
    await chrome.storage.local.set({cindyChats:[{id,url:tab.url,title:'Reader',messages,draft:'保留原草稿'}]});
    await chrome.storage.session.set({cindyChatTabs:[[tab.id,id]]});
    return tab.id;
  });
  const open=async()=>{
    await control.bringToFront();
    await control.evaluate(()=>{document.title='Ready';});
    const result=worker.evaluate(()=>self.next());
    await control.locator('button').click();
    await control.waitForFunction(()=>document.title==='Open',undefined,{timeout:3000});

    try{
      let timer;
      try {
        return await Promise.race([result,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('panel failed to reach target')),9000);})]);
      } finally { clearTimeout(timer); }
    }catch(error){
      t.diagnostic('observations '+JSON.stringify(await worker.evaluate(()=>self.observations)));
      throw error;
    }
  };
  const before=await open();
  assert.equal(before.offset,12);
  const saved=await worker.evaluate(async tabId=>{
    const closed=new Promise(resolve=>chrome.sidePanel.onClosed.addListener(info=>{if(info.tabId===tabId)resolve();}));
    await chrome.sidePanel.close({tabId});
    await closed;
    return (await chrome.storage.session.get('cindyReadingPosition:'+tabId))['cindyReadingPosition:'+tabId];
  },tabId);
  t.diagnostic('anchor '+JSON.stringify(saved));
  await control.bringToFront();
  await control.waitForFunction(async()=>!(await chrome.runtime.getContexts({contextTypes:['SIDE_PANEL']})).length,undefined,{timeout:4500});
  writeFileSync(html,readFileSync(html,'utf8').replace('</head>','<style id="initial-measure">body{width:32px;height:120px}</style></head>'));
  const after=await open();
  const seen=await worker.evaluate(()=>self.observations);
  t.diagnostic('reopened '+JSON.stringify(after));
  assert.ok(seen.some(e=>e.event==='render'&&e.width===32));
  assert.ok(Math.abs(after.offset-12)<=2,JSON.stringify(after));
});
