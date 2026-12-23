import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const { chromium } = createRequire(new URL('../../../apps/desktop/package.json', import.meta.url))('playwright-core');


const picture=readFileSync(join(import.meta.dirname,'../plugin/extension/icons/mark-128.png'));
function pdf(){
  const parts=['%PDF-1.4\n'],at=[];
  const add=text=>{at.push(parts.join('').length);parts.push(at.length+' 0 obj\n'+text+'\nendobj\n');};
  const draw='0.8 0.1 0.1 rg 40 40 220 300 re f';
  add('<</Type/Catalog/Pages 2 0 R>>');
  add('<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>');
  for(let i=0;i<2;i++)add('<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]/Contents 5 0 R/Resources<<>>>>');
  add('<</Length '+draw.length+'>>\nstream\n'+draw+'\nendstream');
  const start=parts.join('').length;
  parts.push('xref\n0 '+(at.length+1)+'\n0000000000 65535 f \n'+at.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<</Size '+(at.length+1)+'/Root 1 0 R>>\nstartxref\n'+start+'\n%%EOF');
  return Buffer.from(parts.join(''),'latin1');
}
const REPORT=`<!doctype html><html><head><meta charset="utf-8"><title>r</title></head><body><h1 id="top">周报</h1><p id="state">静态</p>
<a href="https://example.com/more">更多</a><script>
  localStorage.setItem('theme','dark');
  let reach='none';try{reach=String(!!(window.chrome&&chrome.runtime&&chrome.runtime.id));}catch{}
  let above='open';try{void parent.document.body;}catch{above='closed';}
  document.getElementById('state').textContent='脚本已运行 '+localStorage.getItem('theme')+' '+reach+' '+above+' '+origin;
</script></body></html>`;
const FILES={
  'report.html':Buffer.from(REPORT),'paper.pdf':pdf(),'shot.png':picture,'notes.md':Buffer.from('# 标题\n\n- 第一条\n- **第二条**'),
  'data.csv':Buffer.from('名称,数量\n"苹果, 红",3\n"多行\n内容",4\n'),'gbk.txt':Buffer.from([0xd6,0xd0,0xce,0xc4]),'sheet.xlsx':Buffer.from('PK-binary'),'clip.mp4':Buffer.from('not really a video'),
};

async function launch(t,{features=[],turns}){
  const dir=mkdtempSync(join(tmpdir(),'feige-answer-files-'));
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
    self.opened=[];self.read=[];
    const turns=${JSON.stringify(turns)},files=${JSON.stringify(Object.fromEntries(Object.entries(FILES).map(([name,data])=>[name,data.toString('base64')])))};
    const service=CindyChatService.create({
      chrome,config:async()=>({ok:true,locale:'zh-CN',features:['webpage-chat-v1','app-tasks-v1',...${JSON.stringify(features)}]}),
      cancel:async()=>({ok:true}),openTask:async id=>{self.opened.push(id);},
      request:async({request})=>{
        if(request.text==='app-list')return {ok:true,items:[{id:'task-a',title:'年度报告',updated:Date.now()}],cursor:null};
        if(request.text==='app-sync')return {ok:true,turns:self.done?turns.map(({running,...turn})=>turn):turns,cursor:'1',busy:!self.done};
        if(request.text==='app-media'){
          const {url,offset=0,file=false}=JSON.parse(request.context),name=decodeURIComponent(url).split('/').at(-1),data=atob(files[name]||'');
          self.read.push([name,offset,file]);
          if(!data)return {ok:false,error:'TARGET_UNAVAILABLE'};
          if(!file)return /png$/.test(name)?{ok:true,mimeType:'image/png',data:files[name],size:data.length}:{ok:true,mimeType:'video/mp4',data:files[name],size:data.length};
          const middle=offset?data.length:Math.ceil(data.length/2);
          return {ok:true,mimeType:'application/octet-stream',data:btoa(data.slice(offset,middle)),size:data.length,...(offset?{}:{nextOffset:middle})};
        }
        return {ok:true};
      },
    });
    chrome.runtime.onConnect.addListener(port=>{if(port.name==='cindy-chat')service.connect(port);});
  `);
  context=await chromium.launchPersistentContext(join(dir,'profile'),{
    headless:true,channel:'chromium',ignoreDefaultArgs:['--disable-extensions'],viewport:{width:340,height:900},deviceScaleFactor:2,acceptDownloads:true,
    args:['--load-extension='+root,'--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:10000});
  const url=await worker.evaluate(async()=>{const [tab]=await chrome.tabs.query({active:true});return chrome.runtime.getURL('sidepanel.html?tab='+tab.id);});
  const panel=await context.newPage();
  const errors=[];panel.on('pageerror',error=>errors.push(error.message));
  await panel.goto(url);
  await panel.locator('#history').click();
  await panel.locator('.history-open',{hasText:'年度报告'}).click();
  await panel.locator('.answer-files').first().waitFor();
  return {context,worker,panel,errors};
}
const old=Date.now()-60000;
const given=(name,extra={})=>({name,title:name,size:FILES[name]?.length||900,url:'xdt-file://open?path='+encodeURIComponent('/r/'+name),delivered:true,...extra});

test('without a Cindy that hands files over, a card opens the task that made the file',async t=>{
  const {worker,panel,errors}=await launch(t,{turns:[
    {id:'q1',question:'导出数据',answer:'都在这里。',at:old,answeredAt:old+5000,files:Array.from({length:8},(_,i)=>({name:'part-'+i+'.csv',title:'part-'+i+'.csv',size:900}))},
    {id:'q2',question:'出一份报告',answer:'报告做好了，重点有三条。',at:old+10000,answeredAt:old+20000,files:[
      given('report.html',{title:'TapTap 极速版 Top100 游戏留存报告（12-09 ~ 12-22）',size:153920}),
      given('sheet.xlsx',{name:'<b>raw</b>.xlsx',title:'<b>原始数据</b>',size:2202010}),given('shot.png'),{name:'README',title:'README'}]},
    {id:'q3',question:'再改一版',answer:'改着呢',at:old+30000,answeredAt:0,running:true,files:[given('report.html')]},
  ]});
  const groups=panel.locator('.answer-files');
  assert.equal(await groups.count(),2);
  assert.deepEqual(await panel.locator('.answer-files-title').allTextContents(),['本条消息生成的文件','本次成果']);
  const cards=groups.nth(1).locator('.answer-file');
  assert.deepEqual(await cards.locator('.answer-file-name').allTextContents(),['TapTap 极速版 Top100 游戏留存报告（12-09 ~ 12-22）','<b>原始数据</b>','shot.png','README']);
  assert.deepEqual((await cards.locator('.answer-file-kind').allTextContents()).slice(0,2),['HTML · 150 KB','XLSX · 2.1 MB']);
  assert.equal(await panel.locator('.answer-file-save,.answer-file-media').count(),0);
  assert.ok(await cards.evaluateAll(all=>all.every(card=>card.scrollWidth<=card.clientWidth&&card.getBoundingClientRect().right<=innerWidth)));
  const many=groups.nth(0);
  assert.equal(await many.locator('.answer-file').count(),6);
  await many.locator('.answer-files-more').click();
  assert.equal(await many.locator('.answer-file').count(),8);
  await cards.first().locator('.answer-file-open').click();
  await panel.waitForTimeout(200);
  assert.deepEqual(await worker.evaluate(()=>self.opened),['task-a']);
  await worker.evaluate(()=>{self.done=true;});
  await panel.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await groups.nth(2).waitFor({timeout:15000});
  assert.deepEqual(errors,[]);
});

test('pictures show in place, documents open over the panel or in a tab, and files are saved whole',{timeout:90000},async t=>{
  const names=['shot.png','clip.mp4','report.html','paper.pdf','notes.md'],more=['data.csv','gbk.txt','sheet.xlsx','missing.pdf'];
  const {context,worker,panel,errors}=await launch(t,{features:['task-files-v1'],turns:[
    {id:'q1',question:'都给我',answer:'好了。',at:old,answeredAt:old+5000,files:names.map(name=>given(name))},
    {id:'q2',question:'还有呢',answer:'在这。',at:old+6000,answeredAt:old+7000,files:more.map(name=>given(name))},
  ]});
  const card=name=>panel.locator('.answer-file',{has:panel.locator('.answer-file-name',{hasText:name})}),viewer=panel.locator('.file-viewer'),view=panel.frameLocator('.file-viewer-frame');
  const open=async name=>{await card(name).locator('.answer-file-open').click();await panel.locator('.file-viewer-frame').waitFor();};
  const close=async()=>{await panel.keyboard.press('Escape');await viewer.waitFor({state:'detached'});};

  await panel.waitForFunction(()=>document.querySelector('.answer-file-media img.md-image')?.naturalWidth>0);
  assert.equal(await card('clip.mp4').locator('[data-play]').count(),1);
  if(process.env.SHOT)await panel.screenshot({path:process.env.SHOT+'-cards.png'});

  await open('report.html');
  const report=view.frameLocator('.file-view-html');
  await report.locator('#state',{hasText:'脚本已运行'}).waitFor();
  assert.equal(await report.locator('#state').textContent(),'脚本已运行 dark false closed null');
  if(process.env.SHOT)await panel.screenshot({path:process.env.SHOT+'-report.png'});
  const [tab]=await Promise.all([context.waitForEvent('page'),viewer.locator('button').first().click()]);
  await tab.frameLocator('.file-view-html').locator('#state',{hasText:'脚本已运行'}).waitFor();
  assert.equal(await tab.title(),'report.html');
  await tab.reload();
  await tab.frameLocator('.file-view-html').locator('#state',{hasText:'脚本已运行'}).waitFor();
  await tab.close();await panel.bringToFront();await viewer.waitFor({state:'detached'});

  await open('paper.pdf');
  await view.locator('.file-view-page canvas').first().waitFor({timeout:15000});
  assert.equal(await view.locator('.file-view-page').count(),2);
  const ink=await view.locator('.file-view-page canvas').first().evaluate(c=>[...c.getContext('2d').getImageData(c.width/2,c.height/2,1,1).data]);
  assert.ok(ink[0]>180&&ink[1]<60,String(ink));
  if(process.env.SHOT)await panel.screenshot({path:process.env.SHOT+'-pdf.png'});
  await close();

  await open('notes.md');
  await view.locator('h1',{hasText:'标题'}).waitFor();
  assert.equal(await view.locator('strong').textContent(),'第二条');
  await close();
  await open('data.csv');
  await view.locator('td').first().waitFor();
  assert.deepEqual(await view.locator('tr').evaluateAll(rows=>rows.map(row=>[...row.cells].map(cell=>cell.textContent))),[['名称','数量'],['苹果, 红','3'],['多行\n内容','4']]);
  await close();
  await open('gbk.txt');
  assert.equal(await view.locator('pre').textContent(),'中文');
  await close();

  const [download]=await Promise.all([panel.waitForEvent('download'),card('sheet.xlsx').locator('.answer-file-save').click()]);
  assert.equal(download.suggestedFilename(),'sheet.xlsx');
  assert.deepEqual(readFileSync(await download.path()),FILES['sheet.xlsx']);
  await card('missing.pdf').locator('.answer-file-open').click();
  await viewer.locator('.file-viewer-wait',{hasText:'没能读取这个文件'}).waitFor();
  await viewer.locator('.waiting-action').click();
  await panel.waitForTimeout(200);
  assert.deepEqual(await worker.evaluate(()=>self.opened),['task-a']);
  const read=await worker.evaluate(()=>self.read);
  assert.deepEqual(read.filter(([name])=>name==='shot.png'),[['shot.png',0,false]]);
  assert.deepEqual(read.filter(([name])=>name==='sheet.xlsx'),[['sheet.xlsx',0,true],['sheet.xlsx',Math.ceil(FILES['sheet.xlsx'].length/2),true]]);
  assert.deepEqual(errors,[]);
});
