import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const { chromium } = createRequire(new URL('../../../apps/desktop/package.json', import.meta.url))('playwright-core');

async function launch(t,config){
  const dir=mkdtempSync(join(tmpdir(),'feige-history-connect-'));
  let context;
  t.after(async()=>{try{await context?.close();}finally{rmSync(dir,{recursive:true,force:true});}});
  const root=join(dir,'extension');
  cpSync(join(import.meta.dirname,'../plugin/extension'),root,{recursive:true});
  const manifest=JSON.parse(readFileSync(join(root,'manifest.json'),'utf8'));
  manifest.background.service_worker='test-worker.js';
  manifest.permissions=manifest.permissions.filter(name=>!['nativeMessaging','dns'].includes(name));
  manifest.content_scripts=[];
  writeFileSync(join(root,'manifest.json'),JSON.stringify(manifest));
  writeFileSync(join(root,'test-worker.js'),`
    importScripts('network-guard.js','learning-core.js','vendor/chat-quotes.js','page-reader.js','chat-service.js');
    self.configs=0;
    const answer={ok:true,locale:'zh-CN',features:['webpage-chat-v1','app-tasks-v1']},old={ok:true,locale:'zh-CN',features:['webpage-chat-v1']};
    const service=CindyChatService.create({
      chrome,config:async()=>{self.configs++;${config}},
      cancel:async()=>({ok:true}),openTask:async()=>{},
      request:async({request})=>request.text==='app-list'?{ok:true,items:[{id:'task-a',title:'年度工作总结',updated:Date.now(),project:'/work/app',projectName:'app'}],cursor:null}:{ok:true},
    });
    chrome.runtime.onConnect.addListener(port=>{if(port.name==='cindy-chat')service.connect(port);});
  `);
  context=await chromium.launchPersistentContext(join(dir,'profile'),{
    headless:true,channel:'chromium',locale:'zh-CN',ignoreDefaultArgs:['--disable-extensions'],viewport:{width:400,height:700},
    args:['--load-extension='+root,'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:10000});
  const url=await worker.evaluate(async()=>{
    await chrome.storage.local.set({cindyMenuLocale:'zh-CN'});
    const [tab]=await chrome.tabs.query({active:true});return chrome.runtime.getURL('sidepanel.html?tab='+tab.id);
  });
  const panel=await context.newPage();
  await panel.goto(url);
  await panel.locator('#history').click();
  const view=panel.locator('#history-view');
  return {panel,worker,view,tabs:()=>view.locator('.history-scope-tab:visible').allTextContents()};
}

test('history opened before Cindy answers says its tasks are coming, asks again and then shows them',async t=>{
  const {worker,view,tabs}=await launch(t,'return self.configs===1?new Promise(()=>{}):answer;');
  assert.equal(await view.locator('.history-more-state').textContent(),'正在读取 Cindy 里的任务…');
  const before=await tabs();
  assert.equal(before[0],'最近');
  await view.locator('.history-title',{hasText:'年度工作总结'}).waitFor({timeout:9000});
  assert.deepEqual(await tabs(),before);
  assert.equal(await view.locator('.history-more-state').count(),0);
  assert.equal(await worker.evaluate(()=>self.configs),2);
});

test('history says when Cindy cannot be reached and retries from there',async t=>{
  const {worker,view}=await launch(t,"if(!self.up)throw Error('CINDY_DISCONNECTED');return answer;");
  await view.locator('.history-more-error').waitFor();
  await worker.evaluate(()=>{self.up=true;});
  await view.locator('.history-more button').click();
  await view.locator('.history-title',{hasText:'年度工作总结'}).waitFor();
  assert.equal(await view.locator('.history-more-error').count(),0);
});

test('a Cindy without task history keeps the plain list of this browser',async t=>{
  const {panel,view}=await launch(t,'return old;');
  await panel.waitForFunction(()=>document.querySelector('#history-view .history-empty'));
  assert.equal(await view.locator('.history-more-state,.history-more').count(),0);
});
