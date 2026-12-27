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
// Since 2026-12-27 every text has a run of its own (it was: smaller groups).
//
// The source and the catalogue: the same on macOS and Windows.
// Run: npm run build:electron, then node --test on this file.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '../../../dist-electron/electron/rag');
const { EMBEDDING_MODEL_CATALOG } = await import(pathToFileURL(path.join(dist, 'embeddingModelCatalog.js')).href);

test('no ONNX model may be sent a text longer than the catalogue says it reads', () => {
  for (const m of EMBEDDING_MODEL_CATALOG.filter((m) => m.runtime === 'onnx' && m.contextLength > 512)) {
    assert.ok(m.maxInputTokens && m.maxInputTokens <= m.contextLength, `${m.id}: ${m.maxInputTokens}`);
  }
  assert.equal(EMBEDDING_MODEL_CATALOG.find((m) => m.id === 'nomic-embed-text-v1.5').maxInputTokens, 2048);
});

test('the worker runs one text at a time, so no batch is padded to its longest text', () => {
  const src = fs.readFileSync(path.resolve(here, '../providers/localEmbeddingWorker.ts'), 'utf8');
  assert.match(src, /for \(const text of texts\)/);
  assert.match(src, /await pipe\(\[text\],/);
  assert.doesNotMatch(src, /await pipe\(texts,/, 'the whole batch at once');
});
