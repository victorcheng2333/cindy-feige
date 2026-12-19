import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';

const {chromium}=createRequire(new URL('../../../apps/desktop/package.json',import.meta.url))('playwright-core');
const ext=join(import.meta.dirname,'../plugin/extension');

test('a transient script or stylesheet failure recovers the visible answer without another message',async t=>{
  const browser=await chromium.launch({headless:true,channel:'chromium',args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const counts=new Map(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://render.example/**',route=>{
    const file=new URL(route.request().url()).pathname.slice(1);
    if(!file)return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><main></main>'});
    if(!file.endsWith('.js')&&!file.endsWith('.css'))return route.abort();
    const n=(counts.get(file)||0)+1;
    counts.set(file,n);
    if(n===1&&['vendor/highlight.min.js','vendor/katex/katex.min.css'].includes(file))return route.abort();
    return route.fulfill({path:join(ext,file)});
  });
  await page.goto('https://render.example/');
  for(const file of ['vendor/marked.umd.js','vendor/rich-answer-core.js','vendor/chat-quotes.js','rich-answer.js','markdown.js']){
    await page.addScriptTag({url:'https://render.example/'+file});
  }
  assert.deepEqual(errors,[]);
  await page.evaluate(()=>{
    const main=document.querySelector('main');
    for(let i=0;i<2;i++)main.append(CindyMarkdown.render('~~~js\nconst value = 12;\n~~~\n\n$x^2$'));
  });
  await page.waitForFunction(()=>document.querySelectorAll('.hljs-keyword').length===2&&document.querySelectorAll('.katex').length===2,null,{timeout:4000});
  assert.equal(counts.get('vendor/highlight.min.js'),2);
  assert.equal(counts.get('vendor/highlight.css'),1);
  assert.equal(counts.get('vendor/katex/katex.min.css'),2);
  assert.equal(counts.get('vendor/katex/katex.min.js'),1);
  assert.deepEqual(errors,[]);
});

test('long replies preserve completed paragraphs, resolve late links and avoid reparsing prior sections', {timeout:60000},async t=>{
  const browser=await chromium.launch({headless:true,channel:'chromium',args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:360,height:680}});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.setContent('<main id="messages"></main>');
  for(const file of ['vendor/marked.umd.js','vendor/katex/katex.min.js','vendor/highlight.min.js','vendor/rich-answer-core.js','vendor/chat-quotes.js','rich-answer.js']){
    await page.addScriptTag({path:join(ext,file)});
  }
  await page.evaluate(()=>{
    const lex=marked.Marked.prototype.lexer;
    window.measure={chars:0,calls:0};
    marked.Marked.prototype.lexer=function(value,...options){
      measure.chars+=value.length;
      measure.calls++;
      return lex.call(this,value,...options);
    };
  });
  await page.route('https://render.example/markdown.js',route=>route.fulfill({path:join(ext,'markdown.js'),contentType:'text/javascript'}));
  await page.addScriptTag({url:'https://render.example/markdown.js'});
  const summary=await page.evaluate(()=>{
    const box=document.createElement('div');document.querySelector('#messages').append(box);
    const samples=[];
    const lines=Array.from({length:120},(_,i)=>'### 第 '+i+' 章\n\n'+'这一章介绍**核心内容**，把关键字写成 `code`，并且加一段说明。'.repeat(4)+'\n\n');
    let text='',retained=null;
    for(const line of lines){
      text+=line;
      const start=performance.now();
      CindyMarkdown.update(box,text);
      samples.push(performance.now()-start);
      retained??=box.firstElementChild;
    }
    const result={...measure,source:text.length,retained:retained===box.firstElementChild,count:box.querySelectorAll('h3').length,
      total:Math.round(samples.reduce((x,y)=>x+y,0)),tailMs:Math.round(samples.slice(-20).reduce((x,y)=>x+y,0)*10)/10};
    const pairs=[
      ['See [docs][ref].\n\nTesting.\n\n','[ref]: https://example.org/guide\n'],
      ['A short intro.\n\n> quote\n\n','> second quote\n\nMore'],
      ['标题\n\n- one\n- two\n\n','  More on two.\n\n结束'],
      ['Heading\n\n| A | B |\n|:---|---:|\n|1|2|\n','|3|4|\n\n结果'],
      ['Plain text\n\n~~~js\nconst x = 1;\n\n','const y = 3;\n~~~\n\n尾段'],
      ['开始\n\n成本 24 元，\n\n','$$\nx^2\n$$\n\n结束'],
      ['This draft is old.\n\nold','new text',true],
      ['你好\r\n\r\n这是第一段。\r\n\r\n','这是第二段。'],
      ['注意：\n\n**粗体**正文。\n\n','<script>escape()<\/script>\n\n新段落'],
      ['开头\n\n链接 [x](https://example.org/a)\n\n','![no](javascript:alert(1))'],
    ];
    const compare=(text,box)=>{
      const normal=CindyMarkdown.render(text);
      const visible=node=>node.textContent.replace(/\s+/g,' ').trim();
      const links=node=>Array.from(node.querySelectorAll('a'),a=>a.href);
      return visible(normal)===visible(box)&&JSON.stringify(links(normal))===JSON.stringify(links(box));
    };
    const cases=[];
    for(const [first,second,replace] of pairs){
      const stream=document.createElement('div');
      CindyMarkdown.update(stream,first);
      const value=replace?second:first+second;
      CindyMarkdown.update(stream,value);
      cases.push(compare(value,stream));
    }
    const variants=[
      '开始\n\n> 引用\n> 内容\n\n1. 第一步\n\n2. 第二步\n   - 子项\n\n结尾',
      '数学\n\n$$\n x^2\n\n+y^2\n$$\n\nDone',
      'Heading\r\n\r\n# A\r\n\r\nTesting ~~txt~~ and **b** \r\n\r\n尾段',
      '## Table\n\n|A|B|\n|---|---|\n|1|2|\n\nAfter\n\n[docs][1]\n\n[1]: https://example.org/docs',
      '开头\n\n~~~js\n\nlet a = 5;\n\n~~~\n\n说明\n\n终点',
      'First[^1]\n\nAnother\n\n[^1]: A footnote.\n  More\n\nNext',
      'Intro\n\n    code one\n\n    code two\n\nText',
      'Intro\n\n[link]\n\n## Extra\n\n[link]: https://example.com/x',
      'Intro\n\n<!-- hidden\n\ncomment -->\n\nend',
      '开头\n\n独立段落。\n\n$$\na = b \\times c\n\n + d\n$$\n\n末尾',
      '开头\n\n$$x+y$$\n\n## 章节\n\n$$\na = 7\n$$\n\n结束',
      '一条说明\n\n\\[\nx^2\n\\]\n\n末尾',
      '## 周末书店\n\n📖 一起读书。\n\n下一步：**选择**路线 🏔️。\n\n---\n\n结束',
    ];
    const mismatches=[];
    let tested=0;
    const signature=node=>Array.from(node.children).map(row=>row.innerHTML).join('');
    for(const [index,variant] of variants.entries()){
      for(const step of [1,3,7,16]){
        const current=document.createElement('div');
        for(let pos=step;pos<variant.length+step;pos+=step){
          const latest=variant.slice(0,pos),expected=document.createElement('div');
          CindyMarkdown.update(current,latest);
          CindyMarkdown.update(expected,latest);
          tested++;
          if(signature(current)!==signature(expected)){
            mismatches.push([index,step,pos]);break;
          }
        }
      }
    }
    return {...result,cases,complete:compare(text,box),tested,mismatches};
  });
  t.diagnostic(JSON.stringify(summary));
  assert.deepEqual(summary.mismatches,[]);
  assert.equal(summary.count,120);
  assert.equal(summary.retained,true);
  assert.equal(summary.complete,true);
  assert.deepEqual(summary.cases,Array(10).fill(true));
  assert.ok(summary.calls>=120);
  assert.ok(summary.chars<summary.source*5,'long structured text should be parsed incrementally');
  assert.deepEqual(errors,[]);
});
