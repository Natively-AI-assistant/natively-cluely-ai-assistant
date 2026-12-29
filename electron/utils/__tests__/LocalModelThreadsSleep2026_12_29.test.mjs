// onnxruntime's threads spin while they wait for work: a processor core each, for nothing. Off for
// every workload that was measured, and the word-by-word part of Cohere Nano, too small to share
// out, runs on one thread: 3.6 to 3.9 s of processor time for a 13 s clip became 2.3 to 2.4 s, the
// wait and the words stayed the same (Apple M4, 2026-12-29). The options are the same on macOS and
// Windows; not measured on a Windows PC.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const { getBoundedOnnxSessionOptions } = await import(pathToFileURL(path.join(dist, 'utils/onnxThreadConfig.js')).href);
const { cohereSessionOptions } = await import(pathToFileURL(path.join(dist, 'audio/whisper/cohere/cohereTranscribeEngine.js')).href);
const NANO = 'onnx-community/cohere-transcribe-2.0-nano-ONNX', LARGE = 'onnx-community/cohere-transcribe-2.0-ONNX';
const spins = (options) => options.extra?.session?.intra_op?.allow_spinning;

function withEnv(name, value, fn) {
  const before = process.env[name]; process.env[name] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[name]; else process.env[name] = before; }
}

test('threads that wait sleep', () => {
  for (const workload of ['default', 'whisper-encode', 'cohere-transcribe', 'cohere-nano-decode']) assert.equal(spins(getBoundedOnnxSessionOptions(workload)), '0', workload);
});

test('Nemotron and Parakeet keep theirs: thousands of tiny runs a second, and not measured', () => {
  assert.equal(getBoundedOnnxSessionOptions('rnnt-decode').extra, undefined);
});

test('every caller gets options of its own', () => {
  const a = getBoundedOnnxSessionOptions(), b = getBoundedOnnxSessionOptions();
  assert.notEqual(a.extra, b.extra); assert.notEqual(a.extra.session, b.extra.session);
});

test('NATIVELY_ONNX_ALLOW_SPINNING=1 brings the old behaviour back', () => {
  withEnv('NATIVELY_ONNX_ALLOW_SPINNING', '1', () => assert.equal(getBoundedOnnxSessionOptions('cohere-transcribe').extra, undefined));
});

test('Cohere Nano: the decoder runs on one thread, the encoder on as many as before', () => {
  const { encoder, decoder } = cohereSessionOptions(NANO);
  assert.equal(decoder.intraOpNumThreads, 1);
  assert.equal(encoder.intraOpNumThreads, getBoundedOnnxSessionOptions('cohere-transcribe').intraOpNumThreads);
  for (const options of [encoder, decoder]) { assert.deepEqual(options.executionProviders, ['cpu']); assert.equal(spins(options), '0'); assert.equal(options.enableCpuMemArena, false); }
});

test('the 2B model keeps its threads for both parts: its decoder is larger, and not measured', () => {
  const { encoder, decoder } = cohereSessionOptions(LARGE);
  assert.equal(decoder.intraOpNumThreads, encoder.intraOpNumThreads);
});

test('NATIVELY_ONNX_INTRA_OP_THREADS still sets every one', () => {
  withEnv('NATIVELY_ONNX_INTRA_OP_THREADS', '3', () => { const { encoder, decoder } = cohereSessionOptions(NANO); assert.equal(encoder.intraOpNumThreads, 3); assert.equal(decoder.intraOpNumThreads, 3); });
});
