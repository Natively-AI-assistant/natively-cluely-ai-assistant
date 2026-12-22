// scripts/lib/premium-presence.cjs: premium/ present = full build, missing =
// core build that package-app.js must refuse to make an installer from.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  CORE_ONLY_MARKER,
  premiumPresent,
  recordCoreOnlyBuild,
  premiumPackagingProblem,
} = require('../lib/premium-presence.cjs');

function tempRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'premium presence '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('an empty premium/ folder (a clone without the submodule) counts as missing', (t) => {
  const root = tempRepo(t);
  fs.mkdirSync(path.join(root, 'premium'));
  assert.equal(premiumPresent(root), false);
  assert.match(premiumPackagingProblem(root), /premium\/ is not checked out/);
});

test('premium/electron present with no core-only marker can be packaged', (t) => {
  const root = tempRepo(t);
  fs.mkdirSync(path.join(root, 'premium', 'electron'), { recursive: true });
  assert.equal(premiumPresent(root), true);
  assert.equal(premiumPackagingProblem(root), null);
});

test('a core-only dist-electron is refused even after premium/ is checked out', (t) => {
  const root = tempRepo(t);
  const outDir = path.join(root, 'dist-electron');
  fs.mkdirSync(path.join(root, 'premium', 'electron'), { recursive: true });

  recordCoreOnlyBuild(outDir, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(outDir, CORE_ONLY_MARKER), 'utf8')), { premium: false });
  assert.match(premiumPackagingProblem(root), /dist-electron was built without premium/);

  // The next full build removes the marker.
  recordCoreOnlyBuild(outDir, false);
  assert.equal(fs.existsSync(path.join(outDir, CORE_ONLY_MARKER)), false);
  assert.equal(premiumPackagingProblem(root), null);
});

test('a full build with no marker present does not fail', (t) => {
  const root = tempRepo(t);
  assert.doesNotThrow(() => recordCoreOnlyBuild(path.join(root, 'dist-electron'), false));
});
