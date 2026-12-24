// The Intel Mac app is built on Apple silicon, where build-electron.js only makes
// main.js's code cache for Apple silicon. scripts/code-cache-for-target.cjs makes
// the other one while packaging, with the Electron that goes into the package.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const afterExtract = require('../code-cache-for-target.cjs');
const { Arch } = require('builder-util');
const appOutDir = path.join(root, 'nowhere', 'mac');

async function ran(host, target, run) {
  const calls = [];
  await afterExtract(
    { appOutDir, electronPlatformName: target.platform, arch: Arch[target.arch] },
    { host, run: (file, args, options) => { calls.push({ file, args, options }); run?.(); } },
  );
  return calls;
}
const quietly = async (t, fn) => {
  const warned = [];
  t.mock.method(console, 'warn', (line) => warned.push(line));
  await fn();
  return warned;
};

test('the Intel app built on Apple silicon: its own Electron makes the cache, as plain Node', async () => {
  const [call, ...more] = await ran({ platform: 'darwin', arch: 'arm64' }, { platform: 'darwin', arch: 'x64' });
  assert.equal(more.length, 0);
  assert.equal(call.file, path.join(appOutDir, 'Electron.app', 'Contents', 'MacOS', 'Electron'));
  assert.deepEqual(call.args, [path.join(root, 'scripts', 'make-main-code-cache.cjs'), path.join(root, 'dist-electron', 'electron', 'main.js')]);
  assert.equal(call.options.env.ELECTRON_RUN_AS_NODE, '1');
  assert.ok(!('NODE_OPTIONS' in call.options.env));
  assert.ok(fs.existsSync(call.args[0]));
});

test('Windows for another CPU: the same, with electron.exe', async () => {
  const [call] = await ran({ platform: 'win32', arch: 'arm64' }, { platform: 'win32', arch: 'x64' });
  assert.equal(call.file, path.join(appOutDir, 'electron.exe'));
});

test('nothing runs for this computer\'s own CPU, or for another system', async () => {
  for (const [host, target] of [
    [{ platform: 'darwin', arch: 'arm64' }, { platform: 'darwin', arch: 'arm64' }],
    [{ platform: 'win32', arch: 'x64' }, { platform: 'win32', arch: 'x64' }],
    [{ platform: 'darwin', arch: 'arm64' }, { platform: 'win32', arch: 'x64' }],
  ]) assert.deepEqual(await ran(host, target), []);
});

test('a failure is reported and never stops the build', async (t) => {
  const warned = await quietly(t, () => ran({ platform: 'darwin', arch: 'arm64' }, { platform: 'darwin', arch: 'x64' }, () => { throw new Error('Bad CPU type in executable'); }));
  assert.equal(warned.length, 1);
  assert.match(warned[0], /darwin-x64.*Bad CPU type/);
});

test('both the plain and the signed build run it', () => {
  const { build } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(build.afterExtract, './scripts/code-cache-for-target.cjs');
  assert.match(fs.readFileSync(path.join(root, 'electron-builder.signed.cjs'), 'utf8'), /module\.exports = \{\s*\.\.\.base,/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'electron-builder.signed.cjs'), 'utf8'), /^\s*afterExtract/m);
});
