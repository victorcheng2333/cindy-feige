import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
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
const renderer=join(here,'../../../apps/desktop/src/renderer/styles');
const design=readFileSync(join(renderer,'generated/tokens.css'),'utf8');
const families=design.split('\n').filter(line=>/^\s*--app-(?:font-(?:ui|code)-default|code-font-size|ui-font-size):/.test(line));
const faces=readFileSync(join(renderer,'globals.css'),'utf8').match(/@font-face\s*\{\s*font-family: 'PingFang SC';[^}]*\}/g);
if(families.length!==4||faces?.length!==3)throw Error('Check desktop typography definitions');
const fonts=new Map();
const bundled=['inter','jetbrains-mono'].map(name=>{
  const root=packageDir('@fontsource-variable/'+name);
  fonts.set(name+'-LICENSE',join(root,'LICENSE'));
  return readFileSync(join(root,'index.css'),'utf8').replace(/\/\*[\s\S]*?\*\//g,'').replace(/url\(\.\/files\/([a-z-]+\.woff2)\)/g,(_,file)=>{
    fonts.set('fonts/'+file,join(root,'files',file));return 'url("./fonts/'+file+'")';
  }).trim();
});
const panelColors={
  surface:'surface',elevated:'surface-elevated',border:'border-default','border-focus':'chat-input-border-focus',
  text:'text-primary',body:'text-primary-body-strong',secondary:'text-secondary',tertiary:'text-tertiary',
  'secondary-mid':'text-secondary-mid',placeholder:'text-placeholder',hover:'surface-hover',chip:'surface-chip',
  pill:'composer-pill-bg','pill-icon':'composer-pill-icon',send:'send-btn-bg','send-icon':'send-btn-icon',
  'send-hover':'accent-hover','code-icon':'text-secondary-mid','tooltip-bg':'tooltip-bg','scroll-hover':'msg-scrollbar-hover',
  rail:'agent-actions-rail','user-surface':'msg-user-bg','composer-bg':'chat-input-bg','composer-text':'chat-input-text',
};
function panelTheme(mode){
  const source=readFileSync(join(renderer,'../themes/builtin/cindy-'+mode+'.ts'),'utf8');
  const block=source.split('const GENERATED_OVERRIDES = {')[1]?.split('} as const;')[0]||'';
  const colors=Object.fromEntries([...block.matchAll(/^\s*"([a-z0-9-]+)": "([^"]+)",?$/gm)].map(([,key,value])=>[key,value]));
  const css=Object.entries(panelColors).map(([name,key])=>{
    const value=colors[key];
    if(!/^(#[0-9a-f]{6}|rgba?\([0-9., ]+\))$/i.test(value||''))throw Error('Missing Cindy '+mode+' color '+key);
    return '  --sp-'+name+': '+value+';';
  });
  const backdrop=mode==='dark'?27:255;
  const roles=['text-primary','text-secondary-mid','text-tertiary'].map(key=>{
    const value=colors[key];
    if(value.startsWith('#'))return value;
    const [r,g,b,a=1]=value.slice(value.indexOf('(')+1,-1).split(',').map(Number);
    return '#'+[r,g,b].map(c=>Math.round(c*a+backdrop*(1-a)).toString(16).padStart(2,'0')).join('');
  });
  return [':root {',...css,'  --sp-bubble-roles: '+roles.join(' ')+';','}'].join('\n');
}
const generated = {
  'app-type.css': [':root {',...families,'}',panelTheme('light'),'@media (prefers-color-scheme: dark) {',panelTheme('dark'),'}',...faces,...bundled,''].join('\n'),
  'rich-answer-core.js': await bundle('vendor-core.ts', 'CindyRichCore'),
  'chat-stream.js': await bundle('vendor-stream.ts', 'CindyStream'),
  'chat-quotes.js': await bundle('vendor-quotes.ts', 'CindyQuotes', 'globalThis.CindyQuotes=CindyQuotes;'),
  'highlight.min.js': await bundle('vendor-highlight.mjs', 'CindyHighlight', 'CindyHighlight=CindyHighlight.default;'),
  'highlight.css': `${style('github.min.css')}\n@media(prefers-color-scheme:dark){${style('github-dark.min.css')}}\n`,
};

if (check) {
  const stale = Object.entries(generated).filter(([name, text]) => !existsSync(join(vendor,name))||readFileSync(join(vendor, name), 'utf8') !== text).map(([name]) => name);
  for(const [name,source] of fonts){
    const file=join(vendor,name);
    if(!existsSync(file)||!readFileSync(file).equals(readFileSync(source)))stale.push(name);
  }
  if (stale.length) {
    console.error(`Stale vendor files: ${stale.join(', ')}. Run node plugins/cindy-chrome/scripts/build-vendor.mjs`);
    process.exit(1);
  }
} else {
  mkdirSync(join(vendor, 'katex/fonts'), { recursive: true });
  mkdirSync(join(vendor, 'fonts'), { recursive: true });
  for(const [name,source] of fonts)copyFileSync(source,join(vendor,name));
  for (const [name, text] of Object.entries(generated)) writeFileSync(join(vendor, name), text);
  const katex = packageDir('katex');
  for (const name of ['katex.min.js', 'katex.min.css']) copyFileSync(join(katex, 'dist', name), join(vendor, 'katex', name));
  for (const font of readdirSync(join(katex, 'dist/fonts')).filter(name => name.endsWith('.woff2'))) copyFileSync(join(katex, 'dist/fonts', font), join(vendor, 'katex/fonts', font));
  copyFileSync(join(packageDir('mermaid'), 'dist/mermaid.min.js'), join(vendor, 'mermaid.min.js'));
  for (const [name, source] of [['katex-LICENSE', 'katex'], ['highlight-LICENSE', 'highlight.js'], ['mermaid-LICENSE', 'mermaid'], ['lucide-LICENSE', 'lucide-react']]) copyFileSync(join(packageDir(source), 'LICENSE'), join(vendor, name));
}
