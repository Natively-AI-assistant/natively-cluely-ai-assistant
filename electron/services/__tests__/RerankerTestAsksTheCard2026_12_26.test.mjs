// Settings > Retrieval > Reranker > Custom Endpoint: "Test Connection" asks the server on the card, whatever
// reranker is in use, and a failure names who failed. It asked the one in use: OpenRouter for most people, and
// Natively's service said "works" for a server that was not running (2026-12-26).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { loadHandlers } from './ipcHandlersHarness.mjs';

const calls = [];
let up = true;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const h = loadHandlers({ fetch: async (url, init) => {
  const u = String(url?.url ?? url);
  calls.push({ url: u, key: new Headers(init?.headers).get('authorization') ?? '' });
  if (!u.startsWith('http://localhost:80')) return json({ error: { message: 'No endpoints found' } }, 404);
  if (!up) throw new TypeError('fetch failed');
  const body = init?.body ? JSON.parse(init.body) : null;
  return /rerank$/.test(u) ? json({ results: body.documents.map((_, index) => ({ index, relevance_score: 1 / (index + 1) })) }) : json({ data: [{ id: 'bge' }] });
} });
h.start();
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });
const w = h.windowOf(1);
const ask = async (choice) => { calls.length = 0; const r = await w.invoke('reranker:test', choice); return { r, to: [...new Set(calls.map((c) => new URL(c.url).origin))] }; };

test('the card names its server: that one is asked, with OpenRouter, the built-in or Natively in use', async () => {
  await w.invoke('reranker:set-custom-endpoint', { url: 'http://localhost:8080' });
  await w.invoke('reranker:set-openrouter-key', 'sk-or-v1-test0123456789');
  for (const provider of ['local', 'openrouter', 'natively']) {
    await w.invoke('reranker:set-config', { provider });
    const { r, to } = await ask({ provider: 'custom', endpoint: 'http://localhost:8080', model: 'bge' });
    assert.equal(r.success, true, `${provider} in use: ${r.message ?? ''}`);
    assert.deepEqual(to, ['http://localhost:8080']);
  }
});

test('an address and a key typed there and not saved yet are the ones tried', async () => {
  const { r, to } = await ask({ provider: 'custom', endpoint: 'http://localhost:8090', model: 'bge', apiKey: 'typed-key' });
  assert.equal(r.success, true);
  assert.deepEqual(to, ['http://localhost:8090']);
  assert.match(calls[0].key, /typed-key/);
});

test('the saved key goes to the saved server alone, not to an address typed and not saved yet', async () => {
  await w.invoke('reranker:set-custom-endpoint', { url: 'http://localhost:8080', apiKey: 'saved-secret' });
  const keyFor = async (endpoint, apiKey) => { const { to } = await ask({ provider: 'custom', endpoint, model: 'bge', apiKey }); return [to.join(), calls.map((c) => c.key).join()]; };
  assert.deepEqual((await keyFor('http://localhost:8080'))[0], 'http://localhost:8080');
  assert.match((await keyFor('http://localhost:8080/'))[1], /saved-secret/, 'the saved address, a slash more');
  assert.match((await keyFor(''))[1], /saved-secret/, 'no address typed: the saved one');
  assert.match((await keyFor('http://localhost:8080/v1'))[1], /saved-secret/, 'another path on the saved server');
  for (const other of ['https://other.example', 'http://localhost:8090', 'https://localhost:8080', 'http://localhost.evil.example:8080', 'http://127.0.0.2:8080']) assert.doesNotMatch((await keyFor(other))[1], /saved-secret/, other);
  assert.match((await keyFor('https://other.example', 'typed-key'))[1], /typed-key/, 'a key typed for it is used');
});

test('a server that is not running is said, by name, and OpenRouter is not blamed', async () => {
  up = false;
  const { r } = await ask({ provider: 'custom', endpoint: 'http://localhost:8080', model: 'bge' });
  up = true;
  assert.equal(r.success, false);
  assert.match(r.message, /^Your server could not be reached/);
});

test('without a choice the reranker in use is tested, as before', async () => {
  await w.invoke('reranker:set-config', { provider: 'openrouter', openrouterModel: 'cohere/rerank-v3.5' });
  const { r, to } = await ask({});
  assert.deepEqual(to, ['https://openrouter.ai']);
  assert.match(r.message, /OpenRouter/);
});
