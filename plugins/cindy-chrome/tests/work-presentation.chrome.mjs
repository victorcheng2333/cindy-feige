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
    { id: 'c2', role: 'tool_use', toolUseId: 'call-grep', content: { toolName: 'Grep', input: { pattern: 'nonexistent' } }, createdAt: baseAt + 2100 },
    { id: 'r2', role: 'tool_result', toolUseId: 'call-grep', content: '   ', createdAt: baseAt + 2400 },
    { id: 'c3', role: 'tool_use', toolUseId: 'call-cmd', content: { toolName: 'Bash', input: { command: 'SECRET_TOKEN=topsecret pnpm test', description: 'Run the unit tests' } }, createdAt: baseAt + 3000 },
    { id: 'r3', role: 'tool_result', toolUseId: 'call-cmd', content: 'all passed', createdAt: baseAt + 7500 },
    { id: 'c4', role: 'tool_use', toolUseId: 'call-browse', content: { toolName: 'mcp__cindy_browser__call_tool', input: { name: 'browser', args: { action: 'snapshot', targetId: '1' } } }, createdAt: baseAt + 8000 },
    { id: 'r4', role: 'tool_result', toolUseId: 'call-browse', content: { ok: true, action: 'snapshot', data: { title: 'Example Docs' } }, createdAt: baseAt + 9200 },
    { id: 'a1', role: 'assistant', content: '已完成端到端校验，所有步骤与耗时一致。', createdAt: baseAt + 12_000 },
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
    'importScripts("learning-core.js", "vendor/chat-quotes.js", "chat-service.js");',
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
  await panel.fill('#question', '帮我核对步骤文案与工作时长');
  await panel.locator('#send').click();

  await panel.waitForFunction(
    () => document.body.innerText.includes('已完成端到端校验，所有步骤与耗时一致。'),
    undefined,
    { timeout: 10000 },
  );

  const workSummary = await panel.locator('details.work summary').first().innerText();
  assert.match(workSummary, /已工作 12 秒/, `expected Cindy-timestamp duration 12s, got: ${workSummary}`);

  await panel.locator('details.work summary').first().click();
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

  const fullDom = await panel.content();
  assert.ok(!fullDom.includes('SECRET_TOKEN'), 'raw command line never leaks into sidepanel DOM');
  assert.ok(relayState.progress.some(p => p.timeline?.some(item => item.type === 'step' && item.label === '读取 WorkGroupBlock.tsx')));
  assert.equal(relayState.result?.worked, 12_000);
});
