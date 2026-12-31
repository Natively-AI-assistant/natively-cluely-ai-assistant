// main.js starts from the V8 code cache the build saved next to it (2026-12-24).
//
// The cache may only ever save time. V8 accepts a cache for any source of the
// same LENGTH, and does not check the cache's contents, so a stale or damaged
// one would run wrong code without a word: the checksums in
// utils/mainCodeCache.ts are what these tests are mostly about. No platform
// branch in the code; the per-platform file name is checked for both systems.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { readSource, repoRoot } from './_sourceSlices.mjs';

const require = createRequire(import.meta.url);
const dist = path.join(repoRoot, 'dist-electron/electron');
const { codeCachePath, readCodeCache, runWithCodeCache, writeCodeCache } = require(path.join(dist, 'utils/mainCodeCache.js'));

function app(source) {
  // require() reports the real path, and macOS's temp folder is a link (/var -> /private/var).
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'natively cache ')));
  const file = path.join(dir, 'main.js');
  fs.writeFileSync(file, source);
  fs.writeFileSync(path.join(dir, 'side.js'), 'module.exports = "side";');
  fs.writeFileSync(path.join(dir, 'esm.mjs'), 'export default "esm";');
  globalThis.__runs = [];
  return { dir, file, done: () => { delete require.cache[file]; fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('main.js runs from the cache exactly as require() runs it', async () => {
  const a = app(`
    globalThis.__runs.push({ dir: __dirname, file: __filename, side: require('./side.js'), esm: import('./esm.mjs'),
      cached: require.cache[__filename] === module, stack: new Error('here').stack.split('\\n')[1] });
    exports.ok = 1;`);
  try {
    assert.equal(runWithCodeCache(a.file, module_()), 'plain', 'no cache: plain require');
    delete require.cache[a.file];
    writeCodeCache(a.file);
    assert.equal(globalThis.__runs.length, 1, 'writing the cache must not run the app');
    assert.equal(runWithCodeCache(a.file, module_()), 'cache');
    const [plain, cached] = globalThis.__runs;
    assert.deepEqual({ ...cached, esm: (await cached.esm).default }, { ...plain, esm: (await plain.esm).default });
    assert.equal(cached.side, 'side');
    assert.equal(cached.cached, true);
    assert.deepEqual(require(a.file), { ok: 1 }, 'a later require() gets the same module, not a second run');
    assert.equal(globalThis.__runs.length, 2);
  } finally { a.done(); }
});

test('a changed main.js of the same length never runs the old code', () => {
  const a = app('globalThis.__runs.push("old");');
  try {
    writeCodeCache(a.file);
    fs.writeFileSync(a.file, 'globalThis.__runs.push("new");');
    assert.equal(runWithCodeCache(a.file, module_()), 'plain');
    assert.deepEqual(globalThis.__runs, ['new']);
  } finally { a.done(); }
});

test('a cut-off, foreign or switched-off cache falls back; the app still starts, once', () => {
  for (const spoil of [
    (p) => fs.truncateSync(p, 10),
    (p) => fs.writeFileSync(p, 'not a cache'),
    (p) => { const b = fs.readFileSync(p); b[b.length - 5] ^= 1; fs.writeFileSync(p, b); },
    (p) => fs.renameSync(p, p.replace(process.arch, 'other')),
    () => { process.env.NATIVELY_CODE_CACHE = '0'; },
  ]) {
    const a = app('globalThis.__runs.push("ran");');
    try {
      writeCodeCache(a.file);
      spoil(codeCachePath(a.file));
      assert.notEqual(runWithCodeCache(a.file, module_()), 'cache');
      assert.deepEqual(globalThis.__runs, ['ran']);
    } finally {
      delete process.env.NATIVELY_CODE_CACHE;
      a.done();
    }
  }
});

test('an error in main.js comes out as it is, and does not run main.js a second time', () => {
  const a = app('globalThis.__runs.push("ran"); throw new Error("boot failed");');
  try {
    writeCodeCache(a.file);
    assert.throws(() => runWithCodeCache(a.file, module_()), /boot failed/);
    assert.deepEqual(globalThis.__runs, ['ran']);
  } finally { a.done(); }
});

test('each platform and CPU has its own file: bytecode is laid out per CPU', () => {
  const names = [['darwin', 'arm64'], ['darwin', 'x64'], ['win32', 'x64'], ['win32', 'arm64']]
    .map(([p, c]) => path.basename(codeCachePath(path.join('app', 'main.js'), p, c)));
  assert.deepEqual(names, ['main.darwin-arm64.v8cache', 'main.darwin-x64.v8cache', 'main.win32-x64.v8cache', 'main.win32-arm64.v8cache']);
});

test('the app starts at launch.js, and the native-arch gate is still the first import of main.ts', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.main, 'dist-electron/electron/launch.js');
  assert.ok(fs.existsSync(path.join(repoRoot, pkg.main)));
  assert.equal(/^import .*$/m.exec(readSource('electron/main.ts'))[0].trim(), "import './nativeArchGate';");
  assert.ok(pkg.build.files.includes('dist-electron/electron/main.${platform}-${arch}.v8cache'), 'the cache is packed with the app');
});

test('the cache is never read from or written to the user\'s folders', () => {
  for (const f of ['electron/launch.ts', 'electron/utils/mainCodeCache.ts']) {
    assert.doesNotMatch(readSource(f).replace(/\/\*[\s\S]*?\*\//g, ''), /getPath|homedir|tmpdir|enableCompileCache/);
  }
});

test('the build left a cache for this main.js that this Electron accepts', { skip: !process.versions.electron && 'needs Electron\'s V8' }, () => {
  const main = path.join(dist, 'main.js');
  const source = fs.readFileSync(main);
  const data = readCodeCache(fs.readFileSync(codeCachePath(main)), source);
  assert.ok(data, 'stale or missing: rebuild with npm run build:electron');
  // Compiled only, never run.
  const fn = vm.compileFunction(source.toString('utf8'), ['exports', 'require', 'module', '__filename', '__dirname'], { filename: main, cachedData: data });
  assert.equal(fn.cachedDataRejected, false);
});

function module_() {
  const Module = require('node:module');
  return new Module('launch');
}
