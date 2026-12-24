// A text over the embedding model's input limit (2026-12-24).
//
// OpenAI takes 8,192 tokens per text and answers a batch with one longer text in
// it with 400. The same batch was sent again four times, by the upload and by
// every question that needed the file (5.4 s of waiting before each answer), the
// file never got a vector, and five such batches in a row moved every file of the
// user to the on-device model.
//
// Ollama (0.40.13, asked on a real one) answers 500 "the input length exceeds the
// context length". With a model that reads 512 tokens that meets the longer
// paragraphs of any file, and none of the file was indexed.
//
// The real pipeline and the real providers against a stand-in for each API that
// refuses as described. No platform branch.
//
// Run: npm run build:electron && node --test electron/rag/__tests__/EmbeddingInputTooLong2026_12_24.test.mjs

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const dist = (p) => require(path.resolve(__dirname, '../../../dist-electron/electron/rag', p));
const { EmbeddingPipeline } = dist('EmbeddingPipeline.js');
const { OpenAIEmbeddingProvider } = dist('providers/OpenAIEmbeddingProvider.js');
const { OllamaEmbeddingProvider } = dist('providers/OllamaEmbeddingProvider.js');
const { CustomEmbeddingProvider } = dist('providers/CustomEmbeddingProvider.js');

const realFetch = globalThis.fetch;
const realWarn = console.warn;
let requests;
/** The API: a vector per text, or a refusal of the whole request. */
let refuses;
before(() => { console.warn = () => {}; });
after(() => { globalThis.fetch = realFetch; console.warn = realWarn; });
beforeEach(() => {
  requests = [];
  globalThis.fetch = async (_url, init) => {
    const texts = [].concat(JSON.parse(init.body).input);
    requests.push(texts);
    const status = refuses(texts);
    if (status) return new Response(JSON.stringify({ error: { message: "This model's maximum context length is 8192 tokens" } }), { status });
    return new Response(JSON.stringify({ data: texts.map((t, index) => ({ index, embedding: Array.from({ length: 1536 }, (_, i) => (i === 0 ? t.length : 0)) })) }), { status: 200 });
  };
});

function pipeline(provider = new OpenAIEmbeddingProvider('test-key')) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT)');
  const p = new EmbeddingPipeline(db, {});
  p.queryRetryBackoffMs = [1, 1, 1];
  p.provider = provider;
  p.fallbackProvider = { name: 'local', model: 'on-device', dimensions: 4, space: 'local:on-device:4', isLoaded: () => true, embedBatch: async (texts) => texts.map(() => [1, 0, 0, 0]) };
  return p;
}
const overTheLimit = (texts) => (texts.some((t) => t.length / 4 > 8192) ? 400 : 0);

describe('one text over the limit', () => {
  test('its batch gets its vectors, the long text from its beginning', async () => {
    refuses = overTheLimit;
    const p = pipeline();
    const long = 'Price list. '.repeat(10_000);
    const { embeddings, space } = await p.getEmbeddingsWithFallback(['short', long, 'also short']);
    assert.equal(embeddings.length, 3);
    assert.match(space, /^openai:/);
    assert.equal(requests.length, 2, 'refused once, then sent to fit');
    assert.deepEqual([requests[1][0], requests[1][2]], ['short', 'also short'], 'the others are sent as they are');
    assert.ok(requests[1][1].length <= 8_000 && long.startsWith(requests[1][1]));
  });

  test('many such files do not move the others to the on-device model', async () => {
    refuses = overTheLimit;
    const p = pipeline();
    for (let i = 0; i < 8; i++) await p.getEmbeddingsWithFallback([`file ${i} ${'x'.repeat(40_000)}`]).catch(() => {});
    assert.equal(p.getActiveProviderName(), 'openai');
  });

  test('a model with a small window (512 tokens) gets what it takes', async () => {
    refuses = (texts) => (texts.some((t) => t.length / 4 > 512) ? 413 : 0);
    const { embeddings } = await pipeline().getEmbeddingsWithFallback(['short', 'a normal piece of a file. '.repeat(140)]);
    assert.equal(embeddings.length, 2);
    assert.deepEqual(requests.map((r) => r[1].length <= 2_000), [false, true]);
  });

  test('a character of two halves is not cut in two', async () => {
    refuses = overTheLimit;
    await pipeline().getEmbeddingsWithFallback([`x${'😀'.repeat(20_000)}`]);
    assert.ok(requests[1][0].isWellFormed());
  });
});

describe('a question over the limit (a long text pasted into the chat)', () => {
  test('is searched with its beginning, and does not count as an outage', async () => {
    refuses = overTheLimit;
    const p = pipeline();
    for (let i = 0; i < 6; i++) {
      const question = `Question ${i}: what does this log say? ${'line of the log '.repeat(4_000)}`;
      requests.length = 0;
      assert.equal((await p.getEmbeddingForQuery(question)).length, 1536);
      assert.equal(requests.length, 2);
      assert.ok(question.startsWith(requests[1][0]));
    }
    assert.equal(p.getActiveProviderName(), 'openai');
  });
});

describe('servers that call it a server error', () => {
  const api = (status, message) => {
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(init.body);
      const texts = [].concat(body.prompt ?? body.input);
      requests.push(texts);
      if (texts.some((t) => t.length / 4 > 512)) return new Response(JSON.stringify({ error: message }), { status, statusText: 'Internal Server Error' });
      return new Response(JSON.stringify({ embedding: [1, 2, 3], data: texts.map((_, index) => ({ index, embedding: [1, 2, 3] })) }), { status: 200 });
    };
  };
  const texts = ['short', 'a long paragraph of an ordinary file. '.repeat(100), 'also short'];

  test('Ollama: only the long text is sent again, with the prefix of the model', async () => {
    api(500, 'the input length exceeds the context length');
    const p = pipeline(new OllamaEmbeddingProvider('http://ollama.test', 'nomic-embed-text', 3));
    const { embeddings } = await p.getEmbeddingsWithFallback(texts);
    assert.deepEqual(embeddings, texts.map(() => [1, 2, 3]));
    assert.equal(requests.filter(([t]) => t === 'search_document: short').length, 1);
    const long = requests.map(([t]) => t).filter((t) => t.includes('paragraph'));
    assert.deepEqual(long.map((t) => t.length <= 'search_document: '.length + 2_000), [false, true]);
    assert.ok(long.every((t) => t.startsWith('search_document: a long')));
    assert.equal((await p.getEmbeddingForQuery(texts[1])).length, 3);
  });

  test('a custom endpoint (llama.cpp)', async () => {
    api(500, 'input is too large to process. increase the physical batch size');
    const p = pipeline(new CustomEmbeddingProvider({ baseUrl: 'http://custom.test/v1', model: 'm', dimensions: 3 }));
    assert.equal((await p.getEmbeddingsWithFallback(texts)).embeddings.length, 3);
  });

  test('any other server error keeps the text whole', async () => {
    api(500, 'model runner has unexpectedly stopped');
    const p = pipeline(new OllamaEmbeddingProvider('http://ollama.test', 'nomic-embed-text', 3));
    await assert.rejects(() => p.getEmbeddingsWithFallback([texts[1]]), /Ollama embedding failed: Internal Server Error/);
    assert.ok(requests.every(([t]) => t === `search_document: ${texts[1]}`));
  });
});

describe('everything else is as it was', () => {
  test('texts that fit: one request, unchanged', async () => {
    refuses = overTheLimit;
    const texts = ['one', 'two '.repeat(5_000)];
    await pipeline().getEmbeddingsWithFallback(texts);
    assert.deepEqual(requests, [texts]);
  });

  test('a refusal that has nothing to do with length is not sent again shorter', async () => {
    refuses = () => 400;
    await assert.rejects(() => pipeline().getEmbeddingsWithFallback(['one', 'two']), /400/);
    assert.ok(requests.every((r) => r.join() === 'one,two'));
    assert.equal(requests.length, 1 + 2, 'the retries there were before');
  });

  test('a server error is left to the retries', async () => {
    let n = 0;
    refuses = () => (n++ === 0 ? 503 : 0);
    const text = 'z'.repeat(20_000);
    await pipeline().getEmbeddingsWithFallback([text]);
    assert.deepEqual(requests, [[text], [text]]);
  });
});
