import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { it, expect } from 'vitest';
import { copyRuntimeDependencyTrees } from '../forge-runtime-deps';
import { prunePackagedMigrationSnapshots } from '../forge-prune-runtime';
import { stageBetaRecoveryMetadata } from '../forge-beta-recovery';
import { createMigrationRuntimeManifest } from '../src/main/localDb/migrationRunner';

it('ships the DOM parser required by bundled browser recipes outside the workspace', () => {
  const config = fs.readFileSync(path.resolve('forge.config.ts'), 'utf8');
  const deps = config.match(/const NATIVE_RUNTIME_DEPS = \[([\s\S]*?)\];/)?.[1];
  expect(deps).toContain("'@mixmark-io/domino'");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-recipe-runtime-'));
  try {
    const sourceRequire = createRequire(path.resolve('package.json'));
    copyRuntimeDependencyTrees(['@mixmark-io/domino'], path.join(root, 'node_modules'),
      (name) => path.dirname(sourceRequire.resolve(`${name}/package.json`)));
    const isolatedRequire = createRequire(path.join(root, 'browser-recipes.cjs'));
    const document = isolatedRequire('@mixmark-io/domino').createDocument('<p>Recipe content</p>');
    expect(document.querySelector('p').textContent).toBe('Recipe content');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('reuses exact visible packages, preserves shadowed versions and terminates cycles', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-dependency-layout-'));
  try {
    const sources = path.join(root, 'sources');
    const make = (id, name, dependencies, code) => {
      const dir = path.join(sources, id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify({ name, main: 'index.js', dependencies }),
      );
      fs.writeFileSync(path.join(dir, 'index.js'), code);
      return fs.realpathSync(dir);
    };
    const common1 = make('common1', 'common', {}, "module.exports = 'v1'");
    const common2 = make('common2', 'common', {}, "module.exports = 'v2'");
    const child = make(
      'child',
      'child',
      { common: '*', leaf: '*' },
      "module.exports = [require('common'), require('leaf')]",
    );
    const leaf = make(
      'leaf',
      'leaf',
      { common: '*', parent: '*' },
      "module.exports = require('common')",
    );
    const parent = make(
      'parent',
      'parent',
      { common: '*', child: '*' },
      "module.exports = [require('common'), require('child')]",
    );
    const resolve = (name, from) => {
      if (name === 'common') return from?.[0] === child ? common2 : common1;
      return { parent, child, leaf }[name];
    };
    const modules = path.join(root, 'output', 'node_modules');
    copyRuntimeDependencyTrees(['parent', 'common'], modules, resolve);
    const require = createRequire(path.join(root, 'output', 'probe.cjs'));
    expect(require('parent')).toEqual(['v1', ['v2', 'v1']]);
    expect(fs.existsSync(path.join(modules, 'parent', 'node_modules', 'common'))).toBe(false);
    const childModules = path.join(modules, 'parent', 'node_modules', 'child', 'node_modules');
    expect(fs.existsSync(path.join(childModules, 'common'))).toBe(true);
    expect(fs.existsSync(path.join(childModules, 'leaf', 'node_modules', 'common'))).toBe(true);
    expect(fs.existsSync(path.join(childModules, 'leaf', 'node_modules', 'parent'))).toBe(false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('removes only generated snapshots from the packaged migration metadata', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-migration-package-'));
  try {
    const source = path.resolve('drizzle');
    const target = path.join(root, 'drizzle');
    fs.cpSync(source, target, { recursive: true });
    const original = new Map();
    function collect(dir, relative = '') {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const key = path.join(relative, entry.name);
        if (entry.isDirectory()) collect(path.join(dir, entry.name), key);
        else original.set(key, fs.readFileSync(path.join(dir, entry.name)));
      }
    }
    collect(source);
    prunePackagedMigrationSnapshots(root);
    prunePackagedMigrationSnapshots(root);
    let removed = 0;
    for (const [relative, bytes] of original) {
      if (
        path.dirname(relative) === 'meta' &&
        /^\d{4}_snapshot\.json$/.test(path.basename(relative))
      ) {
        expect(fs.existsSync(path.join(target, relative))).toBe(false);
        removed++;
      } else expect(fs.readFileSync(path.join(target, relative)).equals(bytes)).toBe(true);
      expect(fs.readFileSync(path.join(source, relative)).equals(bytes)).toBe(true);
    }
    expect(removed).toBeGreaterThan(0);
    expect(createMigrationRuntimeManifest(target)).toEqual(createMigrationRuntimeManifest(source));
    stageBetaRecoveryMetadata(root);
    expect(JSON.parse(fs.readFileSync(path.join(root, 'beta-recovery.json'), 'utf8'))).toEqual({
      protocol: 1, schema: createMigrationRuntimeManifest(target).migrations.at(-1).seq,
    });
    fs.writeFileSync(path.join(target, 'meta', '_journal.json'), '{"entries":[]}');
    expect(() => stageBetaRecoveryMetadata(root)).toThrow('Packaged migration journal');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('matches required native dynamic libraries and helpers in forge.config.ts asar.unpack', () => {
  const config = fs.readFileSync(path.resolve('forge.config.ts'), 'utf8');
  const unpack = config.match(/asar:\s*\{\s*unpack:\s*'([^']+)'/)?.[1];
  expect(unpack).toBeTruthy();
  const rootRequire = createRequire(path.resolve('package.json'));
  const asarRequire = createRequire(rootRequire.resolve('@electron/asar/package.json'));
  const minimatch = asarRequire('minimatch');
  const required = [
    '/node_modules/@img/sharp-libvips-darwin-arm64/lib/libvips-cpp.8.18.3.dylib',
    '/node_modules/@img/sharp-win32-x64/lib/sharp-win32-x64.node',
    '/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper',
    '/node_modules/sherpa-onnx-darwin-arm64/libonnxruntime.dylib',
    '/node_modules/loudness/build/Release/loudness',
    '/node_modules/native/sqlite-vec/vec0.dylib',
  ];
  for (const entry of required) {
    expect(minimatch(entry, unpack, { matchBase: true }), `expected ${entry} to match ${unpack}`).toBe(true);
  }
});
