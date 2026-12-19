import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { updateExtension } from '../scripts/update-extension.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'feige-extension-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(join(import.meta.dirname, '../plugin/extension'), dir, { recursive: true });
  const manifest = join(dir, 'manifest.json');
  const read = () => JSON.parse(readFileSync(manifest, 'utf8'));
  const write = patch => writeFileSync(manifest, JSON.stringify({ ...read(), ...patch }));
  write({ version: '0.4.184' });
  return { dir, read, write };
}

test('checking the release is read-only and a release only changes the extension version', t => {
  const { dir, read } = fixture(t);
  const original = read();
  assert.equal(original.name, 'Cindy for Chrome · Feige');
  assert.equal(original.short_name, 'Cindy');
  assert.equal(original.action.default_title, original.name);
  assert.equal(updateExtension(dir, { checkOnly: true }), '0.4.184');
  assert.deepEqual(read(), original);
  assert.equal(updateExtension(dir), '0.4.185');
  assert.deepEqual(read(), { ...original, version: '0.4.185' });
  assert.deepEqual(readdirSync(dir).filter(name => name.endsWith('.tmp')), []);
});

test('a broken worker, panel, content script or module cannot publish a version', t => {
  const { dir, read } = fixture(t);
  for (const file of ['vendor/katex/katex.min.js','vendor/highlight.min.js','vendor/mermaid.min.js','vendor/app-type.css','vendor/fonts/inter-latin-wght-normal.woff2']) {
    const path = join(dir,file);
    const original = readFileSync(path);
    rmSync(path);
    assert.throws(() => updateExtension(dir), { code: 'ENOENT' }, file);
    writeFileSync(path,original);
    assert.equal(read().version,'0.4.184');
  }
  for (const file of ['extension-update.js', 'chat-view.js', 'content.js', 'pdf-text.js', 'icons/mark-16.png']) {
    const path = join(dir, file);
    const original = readFileSync(path);
    rmSync(path);
    assert.throws(() => updateExtension(dir), { code: 'ENOENT' }, file);
    if (file.endsWith('.js')) {
      writeFileSync(path, 'const unfinished = ;');
      assert.throws(() => updateExtension(dir), /SyntaxError|Unexpected token/, file);
    }
    writeFileSync(path, original);
    assert.equal(read().version, '0.4.184');
  }
});

test('the release command rejects another identity, a store build or an invalid version', t => {
  const { dir, read, write } = fixture(t);
  const original = read();
  for (const patch of [{ version: '0.4.65535' }, { version: '0.4.01' }, { version: 'v1.2.3' }, { key: 'other' }, { update_url: 'https://example.org/update' }]) {
    write({ ...original, ...patch });
    assert.throws(() => updateExtension(dir));
    assert.deepEqual(read(), { ...original, ...patch });
  }
});
