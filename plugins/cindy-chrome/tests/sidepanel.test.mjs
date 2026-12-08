import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir, homedir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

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
const profile = mkdtempSync(join(tmpdir(), 'cindy-sidepanel-test-'));
try {
  const run = spawnSync(chrome, [
    '--headless', '--disable-gpu', '--no-first-run', '--allow-file-access-from-files',
    `--user-data-dir=${profile}`, '--virtual-time-budget=20000', '--dump-dom',
    pathToFileURL(join(here, 'sidepanel/harness.html')).href,
  ], {encoding: 'utf8', timeout: 60000});
  const match = /<pre id="result">([\s\S]*?)<\/pre>/.exec(run.stdout || '');
  const report = (match?.[1] || '').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
  if (!report.startsWith('DONE')) {
    console.error('Harness did not finish.', run.stderr?.slice(-2000) || '', report);
    process.exit(1);
  }
  const lines = report.split('\n').slice(1);
  lines.forEach((line, i) => console.log(`${i + 1} ${line}`));
  process.exit(lines.length && lines.every(l => l.startsWith('ok ')) ? 0 : 1);
} finally {
  rmSync(profile, {recursive: true, force: true});
}
