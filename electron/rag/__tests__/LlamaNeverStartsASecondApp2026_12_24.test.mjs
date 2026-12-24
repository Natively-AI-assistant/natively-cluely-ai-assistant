// Review 2026-12-24 (Windows). node-llama-cpp tries a CUDA or Vulkan build in a
// child process, child_process.fork(process.execPath). In the packaged app
// (runAsNode fuse off) that child is a second Natively, so each GGUF model load
// brought the app's window up and took the focus, twice, and then used the CPU
// build anyway. Both workers now ask for the CPU build on Windows.
// The platform is a parameter; nothing here depends on the machine it runs on.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const { llamaCppOptions } = require(path.join(root, 'dist-electron/electron/rag/llamaCppOptions.js'));

test('Windows asks for the CPU build; macOS keeps the library\'s own choice (Metal)', () => {
  assert.deepEqual(llamaCppOptions('win32'), { build: 'never', logLevel: 'error', gpu: false });
  assert.deepEqual(llamaCppOptions('darwin'), { build: 'never', logLevel: 'error' });
});

test('with these options node-llama-cpp starts no child process on either system (its own rule)', () => {
  const src = fs.readFileSync(path.join(root, 'node_modules/node-llama-cpp/dist/bindings/getLlama.js'), 'utf8');
  const from = src.indexOf('function getShouldTestBinaryBeforeLoading(');
  assert.ok(from > 0, 'the rule moved: read again when node-llama-cpp starts a test process');
  const startsChild = new Function(`${src.slice(from, src.indexOf('\n}', from) + 2)}; return getShouldTestBinaryBeforeLoading;`)();
  const ask = (platform, gpu) => startsChild({ isPrebuiltBinary: true, platform, platformInfo: { name: platform }, buildMetadata: { buildOptions: { gpu, platformInfo: { name: platform } } } });
  assert.equal(ask('win', 'cuda'), true, 'what the packaged app must not run into');
  assert.equal(ask('win', 'vulkan'), true);
  assert.equal(ask('win', llamaCppOptions('win32').gpu), false);
  assert.equal(ask('mac', 'metal'), false);
  assert.equal(ask('mac', false), false, 'Intel Macs');
});

test('every getLlama call in the app goes through these options', () => {
  const calls = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== '__tests__' && e.name !== 'node_modules') walk(p); }
      else if (/\.ts$/.test(e.name)) for (const m of fs.readFileSync(p, 'utf8').matchAll(/\bgetLlama\(([^)]*\)?)\)/g)) calls.push([path.basename(p), m[1]]);
    }
  };
  walk(path.join(root, 'electron'));
  assert.deepEqual(calls.sort(), [['ggufRerankerWorker.ts', 'llamaCppOptions()'], ['localEmbeddingWorker.ts', 'llamaCppOptions()']]);
});
