// The Windows graphics files that no engine of the app loads stay out of it (2026-12-27).
//
// onnxruntime-node brings DirectML.dll (its DirectML provider) and dxcompiler.dll + dxil.dll (its WebGPU
// provider). The app runs models on the processor or, for Whisper, with DirectML; it never asks for WebGPU.
// The decider's own copy runs on the processor. Behind its developer switch (NATIVELY_DECIDER_EP=dml) it finds
// the DirectML.dll that Windows brings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import { createRequire } from 'node:module';
import { shipper } from './packageFilter.mjs';

const repoRoot = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), '..', '..');
const { UNPACKED_SCRIPTS, PACKED_FILES } = createRequire(import.meta.url)('../lib/runtime-files.cjs');
const bin = (pkg, file) => `node_modules/${pkg}/bin/napi-v6/win32/x64/${file}`;

test('Windows: the WebGPU compiler and the decider\'s DirectML do not ship', () => {
  const ships = shipper('win32', 'x64');
  assert.deepEqual([
    bin('onnxruntime-node', 'dxcompiler.dll'), bin('onnxruntime-node', 'dxil.dll'),
    bin('onnxruntime-node-decider', 'dxcompiler.dll'), bin('onnxruntime-node-decider', 'dxil.dll'),
    bin('onnxruntime-node-decider', 'DirectML.dll'),
  ].filter(ships), []);
});

test('Windows: the engines themselves and Whisper\'s DirectML ship', () => {
  const ships = shipper('win32', 'x64');
  for (const file of ['onnxruntime_binding.node', 'onnxruntime.dll']) {
    assert.equal(ships(bin('onnxruntime-node', file)), true, file);
    assert.equal(ships(bin('onnxruntime-node-decider', file)), true, file);
  }
  assert.equal(ships(bin('onnxruntime-node', 'DirectML.dll')), true);
});

test('no shipped bundle asks for the WebGPU provider: it would need dxcompiler.dll back', (t) => {
  const bundles = [...PACKED_FILES, ...UNPACKED_SCRIPTS].filter((f) => f.endsWith('.js')).map((f) => path.join(repoRoot, f));
  if (!bundles.every((f) => fs.existsSync(f))) return t.skip('dist-electron is not built');
  for (const file of bundles) {
    const text = fs.readFileSync(file, 'utf8');
    const asked = text.match(/(?:executionProviders\s*:\s*\[[^\]]*|\b(?:device|name)\s*:\s*)["'`]webgpu["'`]/i);
    assert.equal(asked, null, `${path.basename(file)}: ${asked?.[0]}`);
  }
});
