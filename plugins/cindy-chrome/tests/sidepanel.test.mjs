import {spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir, homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
if (spawnSync(process.execPath, [join(here, '../scripts/build-vendor.mjs'), '--check'], {stdio: 'inherit'}).status !== 0) process.exit(1);

function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = join(homedir(), 'Library/Caches/ms-playwright');
  if (existsSync(cache)) {
    for (const dir of readdirSync(cache).filter(d => d.startsWith('chromium_headless_shell')).sort().reverse()) {
      const bin = join(cache, dir, 'chrome-headless-shell-mac-arm64/chrome-headless-shell');
      if (existsSync(bin)) return bin;
    }
  }
  const stable = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  return existsSync(stable) ? stable : null;
}

const chrome = findChrome();
if (!chrome) {
  console.error('No Chrome found. Set CHROME_BIN to a Chrome or chrome-headless-shell binary.');
  process.exit(1);
}
// The page risk check compares sites, which a file:// page does not have: it is served over http.
const pluginRoot = join(here, '..');
const server = spawn(process.execPath, ['-e', `
  const http = require('http'), fs = require('fs'), path = require('path'), root = process.argv[1];
  http.createServer((req, res) => {
    const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://local').pathname));
    if (!file.startsWith(root + path.sep)) { res.writeHead(403); res.end(); return; }
    if (req.url === '/plugin/extension/icons/mark-16.png' && req.headers.referer) { res.writeHead(403); res.end(); return; }
    fs.readFile(file, (error, body) => {
      if (error) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, {'content-type': file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.css') ? 'text/css' : file.endsWith('.woff2') ? 'font/woff2' : file.endsWith('.png') ? 'image/png' : 'text/javascript'});
      res.end(body);
    });
  }).listen(0, '127.0.0.1', function () { console.log(this.address().port); });
`, pluginRoot], {stdio: ['ignore', 'pipe', 'inherit']});
const port = await new Promise(resolve => server.stdout.once('data', data => resolve(Number(String(data).trim()))));
const address = page => page.startsWith('http:')
  ? `http://127.0.0.1:${port}/tests/sidepanel/${page.slice(5)}`
  : pathToFileURL(join(here, 'sidepanel', page.split('?')[0])).href + (page.includes('?') ? '?' + page.split('?')[1] : '');
const pages = [['chat', 'harness.html'], ['plugin setup', 'http:settings.html'], ['picker', 'picker.html'], ['picker, remote selected', 'picker.html?sel=remote'], ['picker, with Agy', 'picker.html?agy=1'], ['page reader', 'reader.html'], ['content lifecycle', 'http:content.html'], ['page risk', 'http:page-risk.html'], ['page actions', 'http:page-ops.html'], ['pdf text', 'http:pdf-text.html'], ['rich answers', 'http:rich.html']];
let n = 0, failed = false;
for (const [name, page] of pages) {
  const profile = mkdtempSync(join(tmpdir(), 'cindy-sidepanel-test-'));
  try {
    const run = spawnSync(chrome, [
      '--headless', '--disable-gpu', '--no-first-run', '--allow-file-access-from-files', '--window-size=420,760',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      `--user-data-dir=${profile}`, name==='chat'?'--virtual-time-budget=360000':'--virtual-time-budget=260000', '--dump-dom',
      address(page),
    ], {encoding: 'utf8', timeout: 120000});
    const match = /<pre id="result"[^>]*>([\s\S]*?)<\/pre>/.exec(run.stdout || '');
    const report = (match?.[1] || '').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
    if (!report.startsWith('DONE')) {
      console.error(`[${name}] harness did not finish.`, run.stderr?.slice(-2000) || '', report);
      failed = true;
      continue;
    }
    const lines = report.split('\n').slice(1);
    if (!lines.length) failed = true;
    for (const line of lines) {
      console.log(`${++n} [${name}] ${line}`);
      if (!line.startsWith('ok ')) failed = true;
    }
  } finally {
    rmSync(profile, {recursive: true, force: true});
  }
}
server.kill();
process.exit(failed ? 1 : 0);
