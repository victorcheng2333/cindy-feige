import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createServer as createViteServer } from 'vite';

const { chromium } = createRequire(new URL('../../../apps/desktop/package.json', import.meta.url))('playwright-core');
const extensionSource = join(import.meta.dirname, '../plugin/extension');

async function loadDesktopModules(dir) {
  const server = await createViteServer({
    root: join(import.meta.dirname, '../../..'),
    configFile: false,
    envFile: false,
    cacheDir: join(dir, 'vite'),
    logLevel: 'error',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
    ssr: { noExternal: [/^@cindy\//] },
  });
  try {
    const main = '/apps/desktop/src/main/';
    const [{ presentPluginTaskMessages }, { sidePanelProgress }] = await Promise.all([
      server.ssrLoadModule(main + 'maker-ipc/pluginTaskWorkPresentation.ts'),
      server.ssrLoadModule(main + 'browser-extension/side-panel-relay.ts'),
    ]);
    return { presentPluginTaskMessages, sidePanelProgress };
  } finally {
    await server.close();
  }
}

test('desktop work presentation flows end-to-end through plugin, relay validation and real Chrome sidepanel', { timeout: 45000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'feige-work-e2e-'));
  let context;
  const pageServer = createHttpServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>Example Docs</title></head><body><h1>Example Docs</h1><p>Unified step projection test page.</p></body></html>');
  });
  await new Promise((resolve, reject) => pageServer.once('error', reject).listen(0, '127.0.0.1', resolve));
  const pageUrl = `http://127.0.0.1:${pageServer.address().port}/guide`;

  const relayState = { ops: [], progress: [], result: null };
  const { presentPluginTaskMessages, sidePanelProgress } = await loadDesktopModules(dir);
  await import('../plugin/extension/learning-core.js');
  const { createTranslationTask } = await import('../plugin/translation-task.js');
  const { createLearningService } = await import('../plugin/learning-service.js');

  const baseAt = 1_766_000_000_000;
  let savedState = null;
  let runStatus = 'running';
  const rawMessages = [
    { id: 'u1', role: 'user', content: '检查步骤文案', createdAt: baseAt },
    { id: 'th1', role: 'thinking', content: { text: '**检查插件步骤文案**\n先读取桌面端投影文件再跑测试。', durationMs: 2200 }, createdAt: baseAt + 500 },
    { id: 'c1', role: 'tool_use', toolUseId: 'call-read', content: { toolName: 'Read', input: { file_path: '/repo/src/WorkGroupBlock.tsx' } }, createdAt: baseAt + 1200 },
    { id: 'r1', role: 'tool_result', toolUseId: 'call-read', content: 'export function WorkGroupBlock() {}', createdAt: baseAt + 1800 },
    { id: 'note', role: 'assistant', content: '第一步已完成，接着核对搜索和执行结果。', createdAt: baseAt + 2000 },
    { id: 'c2', role: 'tool_use', toolUseId: 'call-grep', content: { toolName: 'Grep', input: { pattern: 'nonexistent' } }, createdAt: baseAt + 2100 },
    { id: 'r2', role: 'tool_result', toolUseId: 'call-grep', content: '   ', createdAt: baseAt + 2400 },
    { id: 'c3', role: 'tool_use', toolUseId: 'call-cmd', content: { toolName: 'Bash', input: { command: 'SECRET_TOKEN=topsecret pnpm test', description: 'Run the unit tests' } }, createdAt: baseAt + 3000 },
    { id: 'r3', role: 'tool_result', toolUseId: 'call-cmd', content: 'all passed', createdAt: baseAt + 7500 },
    { id: 'c4', role: 'tool_use', toolUseId: 'call-browse', content: { toolName: 'mcp__cindy_browser__call_tool', input: { name: 'browser', args: { action: 'snapshot', targetId: '1' } } }, createdAt: baseAt + 8000 },
    { id: 'r4', role: 'tool_result', toolUseId: 'call-browse', content: { ok: true, action: 'snapshot', data: { title: 'Example Docs' } }, createdAt: baseAt + 9200 },
    { id: 'a1', role: 'assistant', content: '已完成端到端校验，所有步骤与耗时一致。' + '\n\n补充说明。'.repeat(24), createdAt: baseAt + 12_000 },
  ];

  const hostTasks = {
    capabilities: async () => ({
      operations: ['create', 'get', 'send', 'getRun', 'readMessages', 'cancel', 'setModel'],
      messageContext: true,
    }),
    create: async () => ({ taskId: 'task-e2e', revision: 1, status: 'active', permissionMode: 'auto' }),
    get: async () => ({ taskId: 'task-e2e', revision: 1, status: 'active', permissionMode: 'auto' }),
    setModel: async () => ({ task: { taskId: 'task-e2e', revision: 2, status: 'active', permissionMode: 'auto' } }),
    send: async () => ({ runId: 'run-e2e', taskId: 'task-e2e', status: 'running', inputMessageId: 'u1', acceptedAt: baseAt }),
    getRun: async () => {
      const current = runStatus;
      runStatus = 'completed';
      return {
        runId: 'run-e2e',
        taskId: 'task-e2e',
        status: current,
        inputMessageId: 'u1',
        acceptedAt: baseAt,
        acceptedConfig: { model: 'Claude Sonnet 4.5' },
        ...(current === 'completed' ? { outputMessageId: 'a1' } : {}),
      };
    },
    readMessages: async () => ({
      items: presentPluginTaskMessages(runStatus === 'completed' ? rawMessages : rawMessages.slice(0, 7)),
      nextCursor: null,
    }),
    cancel: async () => ({ runId: 'run-e2e', status: 'cancelled' }),
  };

  const taskRunner = createTranslationTask({
    tasks: hostTasks,
    load: async () => savedState,
    save: async next => { savedState = next; },
    locale: () => 'zh-CN',
    interval: 40,
    stepEvery: 10,
  });

  const learningService = createLearningService({
    model: taskRunner,
    core: globalThis.CindyLearning,
    locale: () => 'zh-CN',
    library: async () => ({ ok: true }),
    models: async () => ({ ok: true, models: [], favorites: [], recents: [], preferences: 'ok' }),
  });

  const relayServer = createHttpServer(async (req, res) => {
    try {
      const body = await new Promise(resolve => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      });
      const payload = body ? JSON.parse(body) : {};
      relayState.ops.push(payload.op);
      const progressEvents = [];
      const result = await learningService.handle(
        '00000000-0000-4000-8000-000000000001',
        payload,
        async () => true,
        async progress => {
          const validated = sidePanelProgress(progress);
          const item = { stage: progress.stage, ...validated };
          relayState.progress.push(item);
          progressEvents.push(item);
        },
      );
      if (payload.op === 'conversation') relayState.result = result;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ result, progressEvents }));
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ result: { ok: false, error: error?.message || String(error) }, progressEvents: [] }));
    }
  });
  await new Promise((resolve, reject) => relayServer.once('error', reject).listen(0, '127.0.0.1', resolve));
  const relayUrl = `http://127.0.0.1:${relayServer.address().port}/relay`;

  t.after(async () => {
    try { await context?.close(); }
    finally {
      pageServer.close();
      relayServer.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const extension = join(dir, 'extension');
  cpSync(extensionSource, extension, { recursive: true });
  const manifestPath = join(extension, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.permissions = manifest.permissions.filter(name => !['nativeMessaging', 'dns'].includes(name));
  manifest.host_permissions = ['http://127.0.0.1/*'];
  manifest.content_scripts = [{ ...manifest.content_scripts[0], matches: ['http://127.0.0.1/*'] }];
  manifest.background.service_worker = 'fixture.js';
  writeFileSync(manifestPath, JSON.stringify(manifest));
  writeFileSync(join(extension, 'fixture.js'), [
    'importScripts("network-guard.js", "learning-core.js", "vendor/chat-quotes.js", "page-reader.js", "chat-service.js");',
    `const RELAY_URL = ${JSON.stringify(relayUrl)};`,
    'async function callRelay(req, onProgress) {',
    '  const r = await fetch(RELAY_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req) });',
    '  const { result, progressEvents } = await r.json();',
    '  if (typeof onProgress === "function") for (const p of progressEvents || []) onProgress(p);',
    '  return result;',
    '}',
    'const chatService = CindyChatService.create({',
    '  chrome,',
    '  config: () => callRelay({ op: "config", source: { url: "", title: "" } }),',
    '  request: async (message) => callRelay(message.request, message.onProgress),',
    '  cancel: () => ({ ok: true }),',
    '  openTask: async () => {},',
    '});',
    'chrome.runtime.onConnect.addListener(port => { if (port.name === "cindy-chat") chatService.connect(port); });',
    'chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {',
    '  if (message?.type === "cindy-learning" && message.request) {',
    '    callRelay(message.request).then(sendResponse, err => sendResponse({ ok: false, error: err.message }));',
    '    return true;',
    '  }',
    '});',
  ].join('\n'));

  context = await chromium.launchPersistentContext(join(dir, 'profile'), {
    channel: 'chromium',
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--load-extension=' + extension, '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });

  const webPage = context.pages()[0];
  await webPage.goto(pageUrl);
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 10000 });
  const { panelUrl, tabId } = await worker.evaluate(async url => {
    const [tab] = await chrome.tabs.query({ url });
    return { panelUrl: chrome.runtime.getURL('sidepanel.html'), tabId: tab.id };
  }, pageUrl);

  const panel = await context.newPage();
  await panel.setViewportSize({ width: 380, height: 720 });
  await panel.goto(`${panelUrl}?tab=${tabId}`);
  await panel.waitForFunction(
    () => {
      const q = document.getElementById('question');
      return !!q && q.placeholder.includes('问');
    },
    undefined,
    { timeout: 6000 },
  );
  const question = '帮我核对步骤文案与工作时长。请看 https://example.org/wiki/A_(B)。' + '这里是要对照的内容。'.repeat(28);
  assert.ok(question.length < 600);
  await panel.fill('#question', question);
  await panel.locator('#send').click();

  await panel.waitForFunction(
    () => document.body.innerText.includes('已完成端到端校验，所有步骤与耗时一致。'),
    undefined,
    { timeout: 10000 },
  );

  const list = panel.locator('#messages');
  const bubble = panel.locator('.turn.user');
  const toggle = bubble.locator('.show-more');
  await panel.setViewportSize({width:320,height:520});
  await panel.waitForFunction(() => {
    const root = document.getElementById('messages');
    return root.scrollHeight - root.scrollTop - root.clientHeight < 2;
  });
  await list.hover();
  await panel.mouse.wheel(0,-120);
  const previous = panel.locator('.to-previous');
  await previous.waitFor({state:'visible',timeout:3000});
  assert.match(await previous.getAttribute('aria-label'),/帮我核对步骤文案/);
  const corner = await previous.boundingBox();
  assert.ok(corner.x+corner.width>=300,'the previous question control sits in the right corner');
  await previous.click();
  await panel.waitForFunction(() => Math.abs(document.querySelector('.turn.user').getBoundingClientRect().top -
    document.getElementById('messages').getBoundingClientRect().top - 8) < 2,undefined,{timeout:3000});
  assert.equal(await previous.isVisible(),false);
  const link = bubble.locator('.user-text a');
  assert.equal(await link.innerText(),'https://example.org/wiki/A_(B)');
  assert.equal(await link.getAttribute('target'),'_blank');
  assert.equal(await link.getAttribute('rel'),'noopener noreferrer');
  await toggle.waitFor({state:'visible'});
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  const height = () => bubble.locator('.user-text').evaluate(node => node.clientHeight);
  assert.equal(await height(),240);
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-expanded'),'true');
  assert.ok(await height()>336);
  await toggle.click();
  assert.equal(await height(),240);
  await panel.setViewportSize({width:760,height:720});
  await toggle.waitFor({state:'hidden',timeout:3000});
  await panel.setViewportSize({width:380,height:720});
  await toggle.waitFor({state:'visible',timeout:3000});
  await bubble.hover();
  await bubble.locator('.turn-action').click();
  const edit = panel.locator('.turn-edit textarea');
  assert.equal(await edit.inputValue(),question);
  await edit.fill('修改草稿');
  await edit.press('Escape');
  assert.equal(await edit.count(),0);
  assert.equal(await bubble.locator('.user-text').textContent(),question);
  await list.hover();
  await panel.mouse.wheel(0,40);
  await panel.locator('#to-bottom').click();
  await panel.waitForFunction(() => {
    const root = document.getElementById('messages');
    return root.scrollHeight - root.scrollTop - root.clientHeight < 2;
  },undefined,{timeout:3000});

  const workSummary = await panel.locator('details.work summary').first().innerText();
  assert.match(workSummary, /已工作 12s/, `expected Cindy-timestamp duration 12s, got: ${workSummary}`);

  await panel.locator('details.work summary').first().click();
  const phases=panel.locator('details.work .work-phase > details');
  assert.deepEqual(await phases.locator('summary .work-label').allTextContents(),['已工作 2s','已工作 10s']);
  assert.equal(await panel.locator('details.work .work-note').count(),1);
  assert.equal(await panel.locator('details.work[open] .work-step').count(),0);
  await phases.first().locator('summary').click();
  assert.equal(await phases.first().locator('.work-step').count(),2);
  await panel.locator('details.work .work-rhythm-cluster').last().click();
  assert.equal(await phases.last().evaluate(n=>n.open),true);
  assert.equal(await phases.last().locator('.work-step').first().evaluate(n=>n===document.activeElement),true);
  await panel.waitForSelector('details.work[open] .work-step', { timeout: 5000 });

  const steps = await panel.evaluate(() =>
    [...document.querySelectorAll('details.work[open] .work-step')].map(node => ({
      cls: node.className,
      kind: node.dataset.kind || '',
      status: node.dataset.status || '',
      empty: node.dataset.empty || '',
      text: node.innerText.trim(),
      hasVerb: !!node.querySelector('.work-verb'),
      workText: node.querySelector('.work-text')?.textContent || '',
    })),
  );

  assert.equal(steps[0].cls.includes('work-think'), true);
  assert.match(steps[0].text, /检查插件步骤文案/, 'renders Cindy thinking phase title');
  assert.equal(steps[1].workText, '读取 WorkGroupBlock.tsx');
  assert.equal(steps[1].hasVerb, false, 'uses unified host label directly');
  assert.equal(steps[2].workText, '搜索 nonexistent');
  assert.equal(steps[2].empty, '1', 'empty tool result marked with data-empty=1');
  assert.equal(steps[3].workText, 'Run the unit tests');
  assert.equal(steps[3].hasVerb, false, 'command description renders without duplicate verb prefix');
  assert.equal(steps[4].kind, 'page', 'browser step preserves fine-grained page kind');
  assert.match(steps[4].text, /读取页面\s+Example Docs/, 'browser step keeps fine-grained wording');

  const streaming = await panel.evaluate(async () => {
    const host = document.createElement('div');
    const target = document.createElement('div');
    host.append(target);
    document.body.append(host);
    const samples = [];
    const text = '核对 🔎 这是一段足够长的中文预览。'.repeat(16) + '\n\n|项目|状态|\n|---|---|\n|第一组|完成|';
    let resolve;
    const finished = new Promise(done => { resolve = done; });
    const painter = CindyStream.createReveal(target, (value, decorateStream) => {
      CindyMarkdown.update(target, value, { decorateStream });
      samples.push({ words:target.querySelectorAll('.stream-word').length, value });
      if (value === text) resolve();
    });
    painter.update('核对');
    painter.update(text);
    await finished;
    const output = {
      partial: samples.some(sample => sample.value.length > 8 && sample.value.length < text.length),
      complete: samples.at(-1).value === text,
      monotone: samples.every((sample,i) => sample.value.startsWith(samples[i-1]?.value ?? '') && !/[\uD800-\uDBFF]$/.test(sample.value)),
      faded: samples.some(sample => sample.words > 0),
      table: target.querySelector('td')?.textContent,
    };
    painter.cancel();
    host.remove();
    return output;
  });
  assert.deepEqual(streaming,{partial:true,complete:true,monotone:true,faded:true,table:'第一组'});
  await panel.emulateMedia({reducedMotion:'reduce'});
  const reduced = await panel.evaluate(() => {
    const target=document.createElement('div');
    document.body.append(target);
    const text='减弱动效时直接显示完整内容。'.repeat(50);
    const painter=CindyStream.createReveal(target,(value,decorateStream)=>CindyMarkdown.update(target,value,{decorateStream}));
    painter.update(text);
    const result=target.textContent.trim()===text&&!target.querySelector('.stream-word');
    painter.cancel();target.remove();
    return result;
  });
  assert.equal(reduced,true);

  const fullDom = await panel.content();
  assert.ok(!fullDom.includes('SECRET_TOKEN'), 'raw command line never leaks into sidepanel DOM');
  assert.ok(relayState.progress.some(p => p.timeline?.some(item => item.type === 'step' && item.label === '读取 WorkGroupBlock.tsx')));
  assert.equal(relayState.result?.worked, 12_000);
  await phases.first().locator('summary').click();
  await panel.waitForFunction(async()=>{
    const key='cindyReadingPosition:'+new URLSearchParams(location.search).get('tab');
    return (await chrome.storage.session.get(key))[key]?.some(v=>v.phases?.some(([,indices])=>indices.length===1&&indices[0]===3));
  },undefined,{timeout:3500});
  await panel.reload();
  await phases.last().locator('.work-step').first().waitFor({state:'visible',timeout:5000});
  assert.deepEqual(await phases.evaluateAll(nodes=>nodes.map(n=>n.open)),[false,true]);
  assert.equal(await phases.last().locator('.work-step').count(),3);
  assert.equal(await panel.locator('details.work .work-note').count(),1);
});
