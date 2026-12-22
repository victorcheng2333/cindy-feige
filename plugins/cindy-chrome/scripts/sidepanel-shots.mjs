#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, resolve } from 'node:path';

const ALL_CASES = [
  'new-page',
  'new-pageless',
  'new-disconnected',
  'running-steps',
  'running-waiting',
  'running-question',
  'running-queued',
  'chat-edit',
  'chat-long',
  'chat-collapsed',
  'chat-expanded',
  'menu-permission',
  'menu-project',
  'menu-model',
  'view-history',
  'view-history-app',
  'view-history-error',
  'view-app-task',
  'view-settings',
  'compare-work',
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

function parseArgs(argv) {
  const opts = {
    out: resolve(import.meta.dirname, '../.shots'),
    cases: ALL_CASES,
    widths: [320, 380],
    themes: ['light', 'dark'],
    locale: 'zh-CN',
    withApp: true,
    height: 720,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) opts.out = resolve(argv[++i]);
    else if (arg === '--cases' && argv[i + 1]) opts.cases = argv[++i].split(',').map(s => s.trim()).filter(Boolean);
    else if (arg === '--widths' && argv[i + 1]) opts.widths = argv[++i].split(',').map(Number).filter(n => n > 100);
    else if (arg === '--themes' && argv[i + 1]) opts.themes = argv[++i].split(',').filter(t => t === 'light' || t === 'dark');
    else if (arg === '--locale' && argv[i + 1]) opts.locale = argv[++i];
    else if (arg === '--height' && argv[i + 1]) opts.height = Number(argv[++i]) || 720;
    else if (arg === '--no-app') opts.withApp = false;
    else if (arg === '--with-app') opts.withApp = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/sidepanel-shots.mjs [--out <dir>] [--cases a,b] [--widths 320,380] [--themes light,dark] [--locale zh-CN] [--no-app]');
      process.exit(0);
    }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const pluginRoot = resolve(import.meta.dirname, '..');
const repoRoot = resolve(pluginRoot, '../..');
const { chromium } = createRequire(new URL('../../../apps/desktop/package.json', import.meta.url))('playwright-core');

mkdirSync(opts.out, { recursive: true });

const server = createServer((req, res) => {
  let pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  if (pathname.startsWith('/tests/sidepanel/icons/')) {
    pathname = '/plugin/extension/icons/' + pathname.slice('/tests/sidepanel/icons/'.length);
  }
  const file = resolve(pluginRoot, '.' + pathname);
  if (!file.startsWith(pluginRoot + '/') || !existsSync(file)) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
  res.end(readFileSync(file));
});

await new Promise((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ headless: true }).catch(error => {
  if (!error.message.includes("Executable doesn't exist") || !existsSync(chromium.executablePath())) throw error;
  return chromium.launch({ headless: true, channel: 'chromium' });
});
const captured = [];

try {
  for (const theme of opts.themes) {
    for (const width of opts.widths) {
      const context = await browser.newContext({
        viewport: { width, height: opts.height },
        deviceScaleFactor: 2,
        colorScheme: theme,
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      for (const name of opts.cases) {
        const url = `${baseUrl}/tests/sidepanel/shots.html?case=${encodeURIComponent(name)}&locale=${encodeURIComponent(opts.locale)}`;
        await page.goto(url, { waitUntil: 'load' });
        await page.waitForFunction(() => window.__SHOT_READY === true, { timeout: 15000 });
        await page.evaluate(() => document.fonts?.ready);
        const file = `${name}-${theme}-${width}.png`;
        await page.screenshot({ path: join(opts.out, file), fullPage: false });
        captured.push({ name, theme, width, file });
        process.stdout.write(`shot ${file}\n`);
      }
      await context.close();
    }
  }

  for (const theme of opts.themes) {
    for (const width of opts.widths) {
      const subset = captured.filter(c => c.theme === theme && c.width === width);
      if (!subset.length) continue;
      const cols = Math.min(5, subset.length);
      const rows = Math.ceil(subset.length / cols);
      const cellW = width + 24;
      const cellH = opts.height + 44;
      const pageW = cols * cellW + 24;
      const pageH = rows * cellH + 56;
      const bg = theme === 'dark' ? '#141413' : '#ecece9';
      const fg = theme === 'dark' ? '#e5e5e0' : '#262626';
      const cards = subset.map(c => {
        const b64 = readFileSync(join(opts.out, c.file)).toString('base64');
        return `<figure style="margin:0;width:${width}px"><figcaption style="font:600 13px/24px -apple-system,sans-serif;color:${fg};margin-bottom:6px">${c.name}</figcaption><img src="data:image/png;base64,${b64}" style="width:${width}px;height:${opts.height}px;display:block;border-radius:10px;box-shadow:0 2px 12px rgba(0,0,0,.18)"></figure>`;
      }).join('');
      const html = `<!doctype html><html><body style="margin:0;padding:16px;background:${bg};color:${fg};font-family:-apple-system,sans-serif"><div style="font:600 15px/28px -apple-system,sans-serif;margin-bottom:10px">Cindy Chrome Sidepanel · ${theme} · ${width}px (${subset.length} cases)</div><div style="display:grid;grid-template-columns:repeat(${cols},${width}px);gap:24px">${cards}</div></body></html>`;
      const sheetPage = await browser.newPage({ viewport: { width: pageW, height: pageH }, deviceScaleFactor: 1 });
      await sheetPage.setContent(html, { waitUntil: 'load' });
      const sheetFile = `sheet-${theme}-${width}.png`;
      await sheetPage.screenshot({ path: join(opts.out, sheetFile), fullPage: true });
      await sheetPage.close();
      process.stdout.write(`sheet ${sheetFile}\n`);
    }
  }

  let appCompareFile = null;
  if (opts.withApp && opts.cases.includes('compare-work')) {
    const appOut = join(opts.out, 'app-work-timeline');
    rmSync(appOut, { recursive: true, force: true });
    mkdirSync(appOut, { recursive: true });
    const run = spawnSync('pnpm', [
      'ui:check', '--page', 'work-timeline', '--case', 'serial-tool',
      '--theme', opts.themes.length === 2 ? 'all' : opts.themes[0],
      '--locale', opts.locale, '--output', appOut, '--json',
    ], { cwd: repoRoot, encoding: 'utf8', timeout: 120000 });
    if (run.status === 0) {
      let summary = null;
      try { summary = JSON.parse(run.stdout); } catch {}
      if (!summary) {
        const sub = readdirSync(appOut).find(d => existsSync(join(appOut, d, 'summary.json')));
        if (sub) summary = JSON.parse(readFileSync(join(appOut, sub, 'summary.json'), 'utf8'));
      }
      if (summary?.evidence) {
        const pairs = [];
        for (const theme of opts.themes) {
          const variant = (summary.variants || []).find(v => v.theme === theme && v.role === 'after');
          const relShot = variant?.screenshots?.[0];
          const shot = relShot ? join(summary.evidence, relShot) : null;
          const spWidth = opts.widths.includes(380) ? 380 : opts.widths[0];
          const spFile = join(opts.out, `compare-work-${theme}-${spWidth}.png`);
          if (shot && existsSync(shot) && existsSync(spFile)) {
            pairs.push({ theme, appPath: shot, spPath: spFile, spWidth });
          }
        }
        if (pairs.length) {
          const rowsHtml = pairs.map(p => {
            const appB64 = readFileSync(p.appPath).toString('base64');
            const spB64 = readFileSync(p.spPath).toString('base64');
            const bg = p.theme === 'dark' ? '#141413' : '#ecece9';
            const fg = p.theme === 'dark' ? '#e5e5e0' : '#262626';
            return `<div style="background:${bg};color:${fg};padding:16px;border-radius:12px;margin-bottom:16px"><div style="font:600 14px/22px -apple-system,sans-serif;margin-bottom:10px">App vs Sidepanel (${p.theme})</div><div style="display:flex;gap:20px;align-items:flex-start"><div><div style="font:500 12px/18px -apple-system,sans-serif;margin-bottom:6px;opacity:.75">Cindy Desktop (work-timeline)</div><img src="data:image/png;base64,${appB64}" style="width:560px;display:block;border-radius:8px"></div><div><div style="font:500 12px/18px -apple-system,sans-serif;margin-bottom:6px;opacity:.75">Chrome Sidepanel (${p.spWidth}px)</div><img src="data:image/png;base64,${spB64}" style="width:${p.spWidth}px;display:block;border-radius:8px"></div></div></div>`;
          }).join('');
          const cmpPage = await browser.newPage({ viewport: { width: 1020, height: 800 }, deviceScaleFactor: 1 });
          await cmpPage.setContent(`<!doctype html><html><body style="margin:0;padding:16px;background:#888884;font-family:-apple-system,sans-serif">${rowsHtml}</body></html>`, { waitUntil: 'load' });
          appCompareFile = 'compare-app-vs-sidepanel.png';
          await cmpPage.screenshot({ path: join(opts.out, appCompareFile), fullPage: true });
          await cmpPage.close();
          process.stdout.write(`compare ${appCompareFile}\n`);
        }
      }
    } else {
      process.stderr.write(`[warn] app ui:check failed (exit ${run.status}), skipped side-by-side app comparison\n`);
    }
  }

  const gallery = [
    '<!doctype html><meta charset="utf-8"><title>Cindy Chrome Sidepanel Shots</title>',
    '<style>body{font:14px/1.5 -apple-system,sans-serif;margin:20px;background:#f4f4f1;color:#222}h2{margin:24px 0 8px}img{max-width:100%;border-radius:8px;box-shadow:0 2px 10px rgba(0,0,0,.12)}</style>',
    '<h1>Cindy Chrome Sidepanel Visual Check</h1>',
    ...(appCompareFile ? [`<h2>App vs Sidepanel</h2><img src="${appCompareFile}">`] : []),
    ...opts.themes.flatMap(t => opts.widths.map(w => `<h2>${t} · ${w}px</h2><img src="sheet-${t}-${w}.png">`)),
  ].join('\n');
  writeFileSync(join(opts.out, 'index.html'), gallery);
  process.stdout.write(`done -> ${opts.out}\n`);
} finally {
  await browser.close();
  server.close();
}
