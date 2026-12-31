// Two servers on the user's own computer were misread (2026-12-25).
// Ollama answers a download with status 200 and says in the stream that the disk is full; a stream
// can also just end. Both were announced as "Local AI memory ready".
// LM Studio names a model by `key` in GET /api/v1/models (lmstudio.ai/docs, `id` belongs to a loaded
// instance). The app looked for `id` and said that no embedding models were found there.
//
// Run under Electron's Node (better-sqlite3).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { removeProfile } from '../../db/__tests__/_closeDatabases.mjs';

const require = createRequire(import.meta.url);
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/rag');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'local-servers-'));
const oldData = process.env.NATIVELY_TEST_USERDATA;
process.env.NATIVELY_TEST_USERDATA = tmp;
for (const k of ['log', 'warn', 'error']) console[k] = () => {};
const { OllamaBootstrap } = require(path.join(dist, 'OllamaBootstrap.js'));
const { listCustomEmbeddingModels } = require(path.join(dist, 'customEmbeddingModels.js'));
const { listCustomRerankModels } = require(path.join(dist, 'customRerankModels.js'));

let server, origin, answer;
before(async () => {
  server = http.createServer((q, r) => { q.resume(); answer(q.url, r); });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close(); server.closeAllConnections();
  if (oldData === undefined) delete process.env.NATIVELY_TEST_USERDATA; else process.env.NATIVELY_TEST_USERDATA = oldData;
  removeProfile(tmp);
});

describe('the download of the Ollama search model', () => {
  /** `rest`: what comes after 44 % of the file. */
  const pull = async (rest) => {
    let there = false;
    answer = (url, r) => {
      if (url === '/api/tags') return r.end(JSON.stringify({ models: there ? [{ name: 'nomic-embed-text:latest' }] : [] }));
      r.writeHead(200, { 'content-type': 'application/x-ndjson' });
      r.write('{"status":"pulling manifest"}\n{"status":"pulling 970a","total":274290656,"compl');
      setTimeout(() => r.write('eted":120687888}\n'), 20);
      setTimeout(() => { there = rest(r) === true; }, 40);
    };
    const shown = [];
    const result = await new OllamaBootstrap(origin).bootstrap('nomic-embed-text', (status, percent) => shown.push(`${status} ${percent}%`));
    return { result, shown };
  };
  for (const [name, rest] of [
    ['an error in the stream', (r) => { r.end('{"error":"write: no space left on device"}\n'); }],
    ['an error without a line end', (r) => { r.end('{"error":"max retries exceeded"}'); }],
    ['a stream that ends early', (r) => { r.end(); }],
    ['a broken connection', (r) => { r.destroy(); }],
  ]) {
    test(`${name} is a failure, never "ready"`, async () => {
      const { result, shown } = await pull(rest);
      assert.equal(result, 'failed');
      assert.ok(!shown.some((s) => s.startsWith('ready')), shown.join(', '));
    });
  }
  test('a complete one is ready, and a line cut in two still counts', async () => {
    const { result, shown } = await pull((r) => { r.end('{"status":"verifying"}\n{"status":"success"}\n'); return true; });
    assert.equal(result, 'pulled');
    assert.ok(shown.includes('pulling 970a 44%'), shown.join(', '));
    assert.equal(shown.at(-1), 'ready 100%');
  });
});

describe('the models of LM Studio', () => {
  const studio = (models) => { answer = (url, r) => {
    r.setHeader('content-type', 'application/json');
    r.end(JSON.stringify(url === '/api/v1/models' ? { models } : { data: [{ id: 'plain-list' }] }));
  }; };
  const now = [
    { type: 'llm', publisher: 'google', key: 'google/gemma-4', display_name: 'Gemma 4', loaded_instances: [] },
    { type: 'embedding', publisher: 'nomic-ai', key: 'text-embedding-nomic-embed-text-v1.5', display_name: 'Nomic Embed Text v1.5', loaded_instances: [{ id: 'nomic:2' }] },
  ];
  test('its embedding models are found by their key', async () => {
    studio(now);
    assert.deepEqual(await listCustomEmbeddingModels(`${origin}/v1`), [{ id: 'text-embedding-nomic-embed-text-v1.5', capabilityKnown: true }]);
  });
  test('the reranker list shows them with their names', async () => {
    studio(now);
    assert.deepEqual((await listCustomRerankModels(`${origin}/v1`)).map((m) => [m.id, m.label]), [
      ['google/gemma-4', 'Gemma 4'], ['text-embedding-nomic-embed-text-v1.5', 'Nomic Embed Text v1.5']]);
  });
  test('a server that gives `id` is read as before; a list without names leads to the plain one', async () => {
    studio([{ id: 'bge-m3', type: 'embedding' }]);
    assert.deepEqual((await listCustomEmbeddingModels(`${origin}/v1`)).map((m) => m.id), ['bge-m3']);
    studio([{ type: 'llm' }]);
    assert.deepEqual((await listCustomRerankModels(`${origin}/v1`)).map((m) => m.id), ['plain-list']);
  });
});
