import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const { chromium } = createRequire(new URL('../../../apps/desktop/package.json', import.meta.url))('playwright-core');
const ANSWER=[
  '参考 [年度总结 \\[草稿\\]](cindy://session/task-a?device=mac-1)，还有 cindy://session/task-b。',
  '','原话在 [这一条](cindy://session/task-a?message=m-9)；未知的 cindy://session/gone',
  '','| 任务 | 状态 |','|---|---|','| [表格里的](cindy://session/task-c) | 完成 |',
  '','`cindy://session/in-code` 和 [网页](https://example.com/) 以及 [报告](/tmp/report.html)',
].join('\n');

async function launch(t){
  const dir=mkdtempSync(join(tmpdir(),'feige-session-links-'));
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
    self.opened=[];self.asked=[];
    const service=CindyChatService.create({
      chrome,config:async()=>({ok:true,locale:'zh-CN',features:['webpage-chat-v1']}),
      cancel:async()=>({ok:true}),openTask:async(id,tab,at)=>{self.opened.push([id,at?.device||null,at?.message||null]);},
      request:async({request})=>{
        if(request.text==='app-title'){const {task,device}=JSON.parse(request.context);self.asked.push([task,device||null]);return task==='task-b'?{ok:true,title:'排查 <b>慢</b> 查询'}:{ok:false,error:'NOT_FOUND'};}
        if(request.op!=='conversation')return {ok:true};
        self.sent=request.instruction;
        return {ok:true,text:${JSON.stringify(ANSWER)}};
      }
    });
    chrome.runtime.onConnect.addListener(port=>{if(port.name==='cindy-chat')service.connect(port);});
  `);
  context=await chromium.launchPersistentContext(join(dir,'profile'),{
    headless:true,channel:'chromium',ignoreDefaultArgs:['--disable-extensions'],viewport:{width:400,height:900},deviceScaleFactor:2,
    args:['--load-extension='+root,'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:10000});
  const url=await worker.evaluate(async()=>{const [tab]=await chrome.tabs.query({active:true});return chrome.runtime.getURL('sidepanel.html?tab='+tab.id);});
  const panel=await context.newPage();
  const errors=[];panel.on('pageerror',error=>errors.push(error.message));
  await panel.goto(url);
  return {panel,worker,errors};
}

test('task links in questions and answers show as titled pills that open the task they name',async t=>{
  const {panel,worker,errors}=await launch(t);
  const question='对比 [年度工作总结](cindy://session/task-a)，和 cindy://session/task-b 看看 https://example.com/x';
  await panel.locator('#question').evaluate((node,text)=>{node.value=text;node.dispatchEvent(new Event('input',{bubbles:true}));},question);
  await panel.locator('#send').click();
  const mine=panel.locator('.message.user .session-link'),theirs=panel.locator('.message.assistant .session-link');
  await theirs.nth(4).waitFor();
  assert.equal(await worker.evaluate(()=>self.sent),question);

  await panel.waitForFunction(()=>!!document.querySelector('.message.user .session-link:nth-of-type(2)')?.textContent.includes('慢'));
  assert.deepEqual(await mine.allTextContents(),['年度工作总结','排查 <b>慢</b> 查询']);
  assert.equal(await panel.locator('.message.user .user-content').textContent(),'对比 年度工作总结，和 排查 <b>慢</b> 查询 看看 https://example.com/x');
  assert.equal(await panel.locator('.message.user a').getAttribute('href'),'https://example.com/x');
  assert.deepEqual(await theirs.allTextContents(),['年度总结 [草稿]','排查 <b>慢</b> 查询','这一条','某个任务','表格里的']);
  assert.equal(await panel.locator('.message.assistant code').first().textContent(),'cindy://session/in-code');
  assert.equal(await panel.locator('.message.assistant .md-file').textContent(),'报告');
  assert.equal(await panel.locator('.session-link b').count(),0);
  assert.equal((await worker.evaluate(()=>self.asked.filter(([id])=>id==='task-b'))).length,1);

  await theirs.nth(0).click();
  await theirs.nth(2).click();
  await mine.nth(0).focus();
  await panel.keyboard.press('Enter');
  await panel.waitForTimeout(200);
  assert.deepEqual(await worker.evaluate(()=>self.opened),[['task-a','mac-1',null],['task-a',null,'m-9'],['task-a',null,null]]);
  const fits=await panel.locator('.session-link').evaluateAll(links=>links.every(link=>{const box=link.getBoundingClientRect(),row=link.closest('.message').getBoundingClientRect();return box.right<=row.right+1&&box.height<=24;}));
  assert.ok(fits);
  if(process.env.SHOT)await panel.screenshot({path:process.env.SHOT});
  assert.deepEqual(errors,[]);
});
