import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const vendor = join(here, '../plugin/extension/vendor');
const require = createRequire(import.meta.url);
const packageDir = name => dirname(require.resolve(`${name}/package.json`));
const check = process.argv.includes('--check');

const iconNodes = {
  name: 'lucide-icon-nodes',
  setup(builder) {
    builder.onResolve({ filter: /createLucideIcon\.js$/ }, () => ({ path: 'icon-node', namespace: 'icon-node' }));
    builder.onLoad({ filter: /.*/, namespace: 'icon-node' }, () => ({ contents: 'export default (name, node) => node;' }));
  },
};

async function bundle(entry, globalName, footer) {
  const result = await build({
    entryPoints: [join(here, entry)], bundle: true, minify: true, write: false, format: 'iife', globalName,
    target: 'chrome120', platform: 'browser', legalComments: 'none', absWorkingDir: join(here, '..'), plugins: [iconNodes],
    ...(footer ? { footer: { js: footer } } : {}),
  });
  return result.outputFiles[0].text;
}

const style = name => readFileSync(join(packageDir('highlight.js'), 'styles', name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').trim();
const generated = {
  'rich-answer-core.js': await bundle('vendor-core.ts', 'CindyRichCore'),
  'chat-quotes.js': await bundle('vendor-quotes.ts', 'CindyQuotes', 'globalThis.CindyQuotes=CindyQuotes;'),
  'highlight.min.js': await bundle('vendor-highlight.mjs', 'CindyHighlight', 'CindyHighlight=CindyHighlight.default;'),
  'highlight.css': `${style('github.min.css')}\n@media(prefers-color-scheme:dark){${style('github-dark.min.css')}}\n`,
};

if (check) {
  const stale = Object.entries(generated).filter(([name, text]) => readFileSync(join(vendor, name), 'utf8') !== text).map(([name]) => name);
  if (stale.length) {
    console.error(`Stale vendor files: ${stale.join(', ')}. Run node plugins/cindy-chrome/scripts/build-vendor.mjs`);
    process.exit(1);
  }
} else {
  mkdirSync(join(vendor, 'katex/fonts'), { recursive: true });
  for (const [name, text] of Object.entries(generated)) writeFileSync(join(vendor, name), text);
  const katex = packageDir('katex');
  for (const name of ['katex.min.js', 'katex.min.css']) copyFileSync(join(katex, 'dist', name), join(vendor, 'katex', name));
  for (const font of readdirSync(join(katex, 'dist/fonts')).filter(name => name.endsWith('.woff2'))) copyFileSync(join(katex, 'dist/fonts', font), join(vendor, 'katex/fonts', font));
  copyFileSync(join(packageDir('mermaid'), 'dist/mermaid.min.js'), join(vendor, 'mermaid.min.js'));
  for (const [name, source] of [['katex-LICENSE', 'katex'], ['highlight-LICENSE', 'highlight.js'], ['mermaid-LICENSE', 'mermaid'], ['lucide-LICENSE', 'lucide-react']]) copyFileSync(join(packageDir(source), 'LICENSE'), join(vendor, name));
}
