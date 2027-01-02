// A package must hold every library that its own libraries ask for.
//
// THE GAP (4.0.0, 2027-01-02): the Intel Mac app shipped mammoth without
// @xmldom/xmldom, so no Word file could be read. The Apple Silicon app of the
// same build had it. A link inside node_modules that led back to node_modules
// made `npm list`, which electron-builder asks for the libraries, lose some of
// them at random, and electron-builder only warns.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { missingPackedDependencies, leftOutOnPurpose, assertDependenciesForAfterPack } = require('../lib/packed-dependencies.cjs');
const { runAfterPack } = require('../after-pack.cjs');

const manifest = (name, dependencies = {}, more = {}) => JSON.stringify({ name, dependencies, ...more });

/** An app.asar holding `files` ({ path: text }); those in `unpacked` lie beside it, as electron-builder leaves them. */
function writeAsar(t, files, { unpacked = [], layout = '' } = {}) {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'natively packed deps é-'));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  const resources = path.join(top, layout);
  fs.mkdirSync(resources, { recursive: true });
  const tree = { files: {} };
  const bodies = [];
  let offset = 0;
  for (const [rel, text] of Object.entries(files)) {
    const parts = rel.split('/');
    const name = parts.pop();
    const dir = parts.reduce((node, part) => (node.files[part] ??= { files: {} }), tree);
    const body = Buffer.from(text);
    if (unpacked.includes(rel)) {
      dir.files[name] = { size: body.length, unpacked: true };
      const file = path.join(resources, 'app.asar.unpacked', ...rel.split('/'));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
    } else {
      dir.files[name] = { size: body.length, offset: String(offset) };
      bodies.push(body);
      offset += body.length;
    }
  }
  const json = Buffer.from(JSON.stringify(tree));
  const padded = Math.ceil(json.length / 4) * 4;
  const head = Buffer.alloc(16 + padded);
  [4, padded + 8, padded + 4, json.length].forEach((n, i) => head.writeUInt32LE(n, i * 4));
  json.copy(head, 16);
  const asar = path.join(resources, 'app.asar');
  fs.writeFileSync(asar, Buffer.concat([head, ...bodies]));
  return { top, asar };
}

const WORD = {
  'package.json': manifest('natively', { mammoth: '^1' }),
  'node_modules/mammoth/package.json': manifest('mammoth', { '@xmldom/xmldom': '^0.8.6' }),
  'node_modules/@xmldom/xmldom/package.json': manifest('@xmldom/xmldom'),
};
const without = (files, ...gone) => Object.fromEntries(Object.entries(files).filter(([rel]) => !gone.includes(rel)));

test('a package with all its libraries has nothing missing', (t) => {
  assert.deepEqual(missingPackedDependencies(writeAsar(t, WORD).asar, []), []);
});

test('the 4.0.0 Intel package: the Word reader without its XML library', (t) => {
  const { asar } = writeAsar(t, without(WORD, 'node_modules/@xmldom/xmldom/package.json'));
  assert.deepEqual(missingPackedDependencies(asar, []), ['@xmldom/xmldom (needed by mammoth)']);
});

test('a library the app itself names is missed too', (t) => {
  const { asar } = writeAsar(t, without(WORD, 'node_modules/mammoth/package.json'));
  assert.deepEqual(missingPackedDependencies(asar, []), ['mammoth (needed by natively)']);
});

test('the nearest node_modules counts, and unpacked libraries are read from beside app.asar', (t) => {
  const files = {
    'package.json': manifest('natively', { a: '1' }),
    'node_modules/a/package.json': manifest('a', { b: '2' }),
    'node_modules/a/node_modules/b/package.json': manifest('b', { c: '1', d: '1' }),
    'node_modules/c/package.json': manifest('c'),
  };
  const { asar } = writeAsar(t, files, { unpacked: ['node_modules/a/node_modules/b/package.json', 'node_modules/c/package.json'] });
  assert.deepEqual(missingPackedDependencies(asar, []), ['d (needed by b)']);
});

test('optional libraries may be absent: they are for other systems', (t) => {
  const { asar } = writeAsar(t, {
    'package.json': manifest('natively', { sharp: '1' }),
    // npm writes an optional library into both lists of some packages.
    'node_modules/sharp/package.json': manifest('sharp', { '@img/sharp-linux-x64': '1' }, { optionalDependencies: { '@img/sharp-linux-x64': '1' } }),
  });
  assert.deepEqual(missingPackedDependencies(asar, []), []);
});

test('what build.files leaves out whole is not missing, what it only thins out is', (t) => {
  const rules = [
    'dist',
    '!**/node_modules/@typescript/**',
    '!**/node_modules/onnxruntime-web/**',
    '!**/node_modules/{openai,@anthropic-ai/sdk,pngjs}/**',
    '!**/node_modules/js-tiktoken/dist/{index.js,ranks/**}',
    '!**/node_modules/@node-llama-cpp/win-*-{cuda,vulkan}/**',
    '!**/node_modules/onnxruntime-node{,-decider}/bin/napi-v6/!(${platform})/**',
  ];
  const leftOut = leftOutOnPurpose(rules);
  for (const name of ['@typescript/native', 'onnxruntime-web', 'openai', '@anthropic-ai/sdk', 'pngjs']) assert.equal(leftOut(name), true, name);
  for (const name of ['js-tiktoken', 'onnxruntime-node', 'onnxruntime-node-decider', '@node-llama-cpp/win-x64', '@anthropic-ai/other', 'openai-x', 'dist']) assert.equal(leftOut(name), false, name);

  const { asar } = writeAsar(t, { 'package.json': manifest('natively', { openai: '1', 'js-tiktoken': '1' }) });
  assert.deepEqual(missingPackedDependencies(asar, rules), ['js-tiktoken (needed by natively)']);
});

test('a library whose manifest cannot be read is named, not skipped', (t) => {
  const { asar } = writeAsar(t, { ...WORD, 'node_modules/mammoth/package.json': 'cut off' });
  assert.deepEqual(missingPackedDependencies(asar, []), ['node_modules/mammoth/package.json cannot be read']);
});

for (const [electronPlatformName, layout, more] of [
  ['darwin', path.join('Natively.app', 'Contents', 'Resources'), { packager: { appInfo: { productFilename: 'Natively' } } }],
  ['win32', 'resources', {}],
]) {
  test(`${electronPlatformName}: packaging stops before signing when a library is missing`, async (t) => {
    const good = writeAsar(t, WORD, { layout });
    await assertDependenciesForAfterPack({ electronPlatformName, appOutDir: good.top, ...more });

    const bad = writeAsar(t, without(WORD, 'node_modules/@xmldom/xmldom/package.json'), { layout });
    const context = { electronPlatformName, appOutDir: bad.top, ...more };
    let signed = false;
    const nothing = async () => {};
    await assert.rejects(
      runAfterPack(context, { buildHelper: nothing, buildParakeetAne: nothing, bundleVcRuntime: nothing, flipFuses: nothing, signApp: async () => { signed = true; } }),
      /@xmldom\/xmldom \(needed by mammoth\)/,
    );
    assert.equal(signed, false);
  });
}
