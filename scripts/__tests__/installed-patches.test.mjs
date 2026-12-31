import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// `npm install` puts the changes in patches/ into node_modules. After a plain
// `git pull` they are missing, everything still builds, and the package ships
// without them (found on 2026-12-28, before the 3.3.4 build).

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { missingPatches } = require('../lib/installed-patches.cjs');

const PATCH = [
  'diff --git a/node_modules/lib/index.js b/node_modules/lib/index.js',
  'index 1..2 100644',
  '--- a/node_modules/lib/index.js',
  '+++ b/node_modules/lib/index.js',
  '@@ -1,3 +1,3 @@',
  ' const a = 1;',
  '-const b = 2;',
  '+const b = 3;',
  ' module.exports = a + b;',
  '\\ No newline at end of file',
  '',
].join('\n');

function folder(t, installed, patch = PATCH) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'installed patches '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'patches'));
  fs.mkdirSync(path.join(dir, 'node_modules', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'patches', 'lib+1.0.0.patch'), patch);
  fs.writeFileSync(path.join(dir, 'patches', 'README.md'), 'not a patch');
  if (installed !== null) fs.writeFileSync(path.join(dir, 'node_modules', 'lib', 'index.js'), installed);
  return dir;
}

test('an installed patch is not reported', (t) => {
  assert.deepEqual(missingPatches(folder(t, 'const a = 1;\nconst b = 3;\nmodule.exports = a + b;')), []);
});

test('a patch that is not installed is named with its file', (t) => {
  assert.deepEqual(missingPatches(folder(t, 'const a = 1;\nconst b = 2;\nmodule.exports = a + b;')),
    [{ patch: 'lib+1.0.0.patch', file: 'node_modules/lib/index.js' }]);
});

test('a library that is not there counts as missing', (t) => {
  assert.equal(missingPatches(folder(t, null)).length, 1);
});

test('Windows line ends make no difference, in the patch or in the library', (t) => {
  const crlf = (s) => s.replace(/\n/g, '\r\n');
  const done = 'const a = 1;\nconst b = 3;\nmodule.exports = a + b;';
  assert.deepEqual(missingPatches(folder(t, crlf(done), crlf(PATCH))), []);
  assert.equal(missingPatches(folder(t, crlf(done.replace('3', '2')), crlf(PATCH))).length, 1);
});

test('no patches folder: nothing to report', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'no patches '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(missingPatches(dir), []);
});

test('the real patches are read, and the check runs before every package', () => {
  const real = fs.readdirSync(path.join(repoRoot, 'patches')).filter((f) => f.endsWith('.patch'));
  assert.ok(real.length >= 3);
  assert.deepEqual(missingPatches(repoRoot), [], 'run `npm install`');
  const gate = fs.readFileSync(path.join(repoRoot, 'scripts', 'verify-packaged-local-assets.mjs'), 'utf8');
  assert.match(gate, /missingPatches\(repoRoot\)/);
  const { scripts } = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  for (const name of ['app:build', 'app:build:signed']) assert.match(scripts[name], /verify:packaged-local-assets/, name);
});
