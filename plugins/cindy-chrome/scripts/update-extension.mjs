import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Script } from 'node:vm';

function validateFiles(dir, manifest) {
  const worker = manifest.background.service_worker;
  const files = new Set([
    worker, manifest.side_panel.default_path, manifest.options_ui.page, 'pdf-reader.html', 'file-view.html', ...(manifest.sandbox?.pages || []),
    'vendor/katex/katex.min.js', 'vendor/katex/katex.min.css', 'vendor/highlight.min.js', 'vendor/highlight.css', 'vendor/mermaid.min.js',
    ...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon),
    ...manifest.content_scripts.flatMap(rule => [...rule.js, ...(rule.css ?? [])]),
  ]);
  const read = file => readFileSync(join(dir, file), 'utf8');
  for(const [,file] of read('vendor/app-type.css').matchAll(/url\("\.\/fonts\/([a-z-]+\.woff2)"\)/g))files.add('vendor/fonts/'+file);
  files.add('vendor/inter-LICENSE');files.add('vendor/jetbrains-mono-LICENSE');
  for (const [, args] of read(worker).matchAll(/\bimportScripts\(([^)]*)\)/g)) {
    for (const [, src] of args.matchAll(/['"]([^'"]+)['"]/g)) files.add(src);
  }
  for (const file of readdirSync(dir)) {
    if (file.endsWith('.html')) {
      for (const [, src] of read(file).matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)=["']([^"']+)["']/gi)) files.add(src);
    }
    if (!file.endsWith('.js')) continue;
    const js = read(file);
    if (/^(?:import |export )/m.test(js)) {
      const check = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: js, encoding: 'utf8' });
      if (check.status !== 0) throw Error(file + '\n' + (check.stderr || check.error));
      for (const [, src] of js.matchAll(/\bfrom\s+['"]\.\/([^'"]+)['"]/g)) files.add(src);
    } else {
      new Script(js, { filename: file });
    }
  }
  for (const file of files) {
    const info = statSync(join(dir, file));
    if (!info.isFile() || !info.size) throw Error('缺少扩展资源 ' + file);
  }
}

export function updateExtension(dir, { checkOnly = false } = {}) {
  const file = join(dir, 'manifest.json');
  const original = readFileSync(file, 'utf8');
  const manifest = JSON.parse(original);
  const id = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex')
    .slice(0, 32).replace(/./g, digit => String.fromCharCode(97 + parseInt(digit, 16)));
  if (id !== 'knfakggmjekikpoimajlfaklaghmmdnd' || manifest.manifest_version !== 3 || 'update_url' in manifest) {
    throw Error('请选择 Feige 开发版扩展');
  }
  const parts = manifest.version.split('.').map(Number);
  if (parts.length !== 3 || parts.join('.') !== manifest.version ||
      parts.some(n => !Number.isInteger(n) || n < 0 || n > 65535) || parts[2] === 65535) {
    throw Error('请检查扩展版本号 ' + manifest.version);
  }
  validateFiles(dir, manifest);
  if (checkOnly) return manifest.version;
  parts[2]++;
  manifest.version = parts.join('.');
  const temp = join(dir, 'manifest-' + randomUUID() + '.tmp');
  try {
    writeFileSync(temp, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
    if (readFileSync(file, 'utf8') !== original) throw Error('检查期间 manifest.json 有变动，请重试');
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  return manifest.version;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== '--check')) throw Error('用法 node scripts/update-extension.mjs [--check]');
  const checkOnly = args[0] === '--check';
  const dir = join(import.meta.dirname, '../plugin/extension');
  const version = updateExtension(dir, { checkOnly });
  console.log('Cindy for Chrome · Feige v' + version + (checkOnly ? ' 检查通过' : ' 已就绪，已加载此目录的 Chrome 将在空闲时检查更新。'));
  console.log(dir);
}
