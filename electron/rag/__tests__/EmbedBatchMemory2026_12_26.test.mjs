// electron/rag/__tests__/EmbedBatchMemory2026_12_26.test.mjs
//
// 3.3.3, one Windows PC, twice in 16 minutes: the whole app ended (abort) on the
// search model's thread with 4.6 and 5.1 GB in use. A text model's working
// memory grows with the number of texts times the SQUARE of the longest, and
// only the number was limited: four table rows of 2,400 tokens, one batch of
// Nomic Embed, are 5.5 times the largest batch the limits were measured with
// (16 texts of 512). Nomic was also the one long-context model with no length
// cap: its tokenizer lets 8,192 tokens through, the catalogue says 2,048.
//
// Pure planning and the catalogue: the same on macOS and Windows.
// Run: npm run build:electron, then node --test on this file.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '../../../dist-electron/electron/rag');
const { planEmbedGroups } = await import(pathToFileURL(path.join(dist, 'providers/embedBatchPlan.js')).href);
const { EMBEDDING_MODEL_CATALOG } = await import(pathToFileURL(path.join(dist, 'embeddingModelCatalog.js')).href);

const MEASURED = 16 * 512 * 512;

test('a batch the limits were measured with stays one run', () => {
  assert.deepEqual(planEmbedGroups(Array(16).fill(512)), [16]);
  assert.deepEqual(planEmbedGroups([350, 340, 360, 12]), [4]);
  assert.deepEqual(planEmbedGroups([7]), [1]);
  assert.deepEqual(planEmbedGroups([]), []);
});

test('long texts are run in smaller groups, in order, none above what was measured', () => {
  assert.deepEqual(planEmbedGroups([2048, 2048, 2048, 2048]), [1, 1, 1, 1]);
  assert.deepEqual(planEmbedGroups([1024, 1024, 1024, 1024, 1024]), [4, 1]);
  // One long text among short ones is not padded onto all of them.
  assert.deepEqual(planEmbedGroups([200, 200, 2000, 200, 200]), [2, 1, 2]);
  const counts = Array.from({ length: 60 }, (_, i) => (i * 397) % 2049);
  let at = 0;
  for (const n of planEmbedGroups(counts)) { const g = counts.slice(at, at + n); at += n; assert.ok(n === 1 || n * Math.max(...g) ** 2 <= MEASURED); }
  assert.equal(at, counts.length, 'every text once');
});

test('no ONNX model may be sent a text longer than the catalogue says it reads', () => {
  for (const m of EMBEDDING_MODEL_CATALOG.filter((m) => m.runtime === 'onnx' && m.contextLength > 512)) {
    assert.ok(m.maxInputTokens && m.maxInputTokens <= m.contextLength, `${m.id}: ${m.maxInputTokens}`);
  }
  assert.equal(EMBEDDING_MODEL_CATALOG.find((m) => m.id === 'nomic-embed-text-v1.5').maxInputTokens, 2048);
});

test('the worker runs its batches by that plan', () => {
  const src = fs.readFileSync(path.resolve(here, '../providers/localEmbeddingWorker.ts'), 'utf8');
  assert.match(src, /for \(const size of planEmbedGroups\(/);
  assert.doesNotMatch(src, /await pipe\(texts,/, 'the whole batch at once');
});
