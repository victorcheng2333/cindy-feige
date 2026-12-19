import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';

const {chromium}=createRequire(new URL('../../../apps/desktop/package.json',import.meta.url))('playwright-core');
const ext=join(import.meta.dirname,'../plugin/extension');

test('mixed-language chat, tables, code, composer and picker use the packaged desktop typefaces offline', {timeout:30000},async t=>{
  const browser=await chromium.launch({channel:'chromium',headless:true,args:['--disable-background-networking','--allow-file-access-from-files','--host-resolver-rules=MAP * ~NOTFOUND']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:380,height:720},deviceScaleFactor:2});
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.goto(pathToFileURL(join(import.meta.dirname,'sidepanel/rich.html')).href);
  await page.waitForFunction(()=>document.querySelector('#result').textContent.startsWith('DONE'));
  await page.evaluate(()=>{
    document.querySelectorAll('link[href="rich.css"]').forEach(n=>n.remove());
    document.body.innerHTML='<main id="messages"><div class="turn user"><div class="message user"><div class="user-content">请用 3 行表格核对这场夜读会的收支。</div></div></div><div class="message assistant"><div class="work">已工作 12s</div></div></main><footer><form class="composer"><textarea id="question" placeholder="继续聊一聊…"></textarea><div class="toolbar"><button class="mp-section">Claude Code</button><span class="mp-name">Opus 5.5</span></div></form></footer>';
    const text=['## 夜读会 · Reading 2026','', '共售出 **23 张票**，每位读者的茶点费是 9 元。','', '| 项目 | 核对数据 |','| --- | --- |','| 收入 | 1,014 元 |','| 成本 | 492 元 |','| 结余 | 522 元 |','', '1. 票价按实际售出的张数计算。','2. 场租和茶点从收入里扣除。','', '~~~js','const balance = 1014 - 492;','~~~'].join('\n');
    document.querySelector('.assistant').append(CindyMarkdown.render(text,{locale:'zh-CN'}));
  });
  const session=await page.context().newCDPSession(page);
  await session.send('DOM.enable');await session.send('CSS.enable');
  const {root}=await session.send('DOM.getDocument');
  const read=async selector=>{
    const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector});
    const {fonts}=await session.send('CSS.getPlatformFontsForNode',{nodeId});
    return fonts.map(({familyName,isCustomFont,glyphCount})=>[familyName,isCustomFont,glyphCount]);
  };
  await page.evaluate(async()=>{await document.fonts.ready;});
  const rendered=await read('.user-content'),code=await read('.md-code code');
  t.diagnostic('fonts '+JSON.stringify({rendered,code}));
  assert.ok(rendered.some(([name,custom])=>name.includes('Inter')&&custom));
  if(process.platform==='darwin')assert.ok(rendered.some(([name])=>name.includes('PingFang')));
  assert.ok(code.some(([name])=>!name.includes('Inter')));
  for(const [query,size,weight,line] of [
    ['.user-content',15,400,24],['.md p',15,400,24],['.md strong',15,700,24],['.md h2',18,500,28],
    ['.md th',14,500,22.4],['.md td',14,400,22.4],['.md-code code',14,400,21],['#question',15,400,22],
    ['.work',14,400,22],['.mp-name',14,500,20],
  ]){
    const style=await page.locator(query).first().evaluate(node=>{
      const c=getComputedStyle(node);
      return {size:parseFloat(c.fontSize),weight:Number(c.fontWeight),line:parseFloat(c.lineHeight),smooth:c.webkitFontSmoothing};
    });
    assert.equal(style.size,size,query);
    assert.equal(style.weight,weight,query);
    assert.ok(Math.abs(style.line-line)<0.03,query+': '+style.line);
    if(process.platform==='darwin')assert.equal(style.smooth,'antialiased',query);
  }
  for(const [width,theme] of [[320,'light'],[380,'dark'],[660,'light']]){
    await page.setViewportSize({width,height:780});
    await page.emulateMedia({colorScheme:theme});
    const colors=await page.evaluate(()=>{
      const read=selector=>getComputedStyle(document.querySelector(selector));
      return [read('body').backgroundColor,read('.message.user').backgroundColor,read('.composer').backgroundColor,
        read('#question').color,read('.md p').color,read('.md th').borderTopColor];
    });
    const [surface,elevated,primary,border]=theme==='dark'
      ?['rgb(24, 24, 24)','rgb(31, 31, 31)','rgba(255, 255, 255, 0.82)','rgba(255, 255, 255, 0.1)']
      :['rgb(242, 242, 237)','rgb(253, 253, 248)','rgba(0, 0, 0, 0.88)','rgba(0, 0, 0, 0.08)'];
    assert.deepEqual(colors,[surface,elevated,elevated,primary,primary,border]);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.querySelector('main').scrollWidth<=innerWidth),true);
    if(process.env.CINDY_PANEL_CAPTURE)await page.screenshot({path:join(process.env.CINDY_PANEL_CAPTURE,'font-'+width+'.png')});
  }
  assert.deepEqual(errors,[]);
});
