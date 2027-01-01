// What a person picks under Settings > Retrieval is what is used.
//
//  1. "Test" on the reranker wrote back the settings it had read at its start, so
//     a choice made while it ran was undone: "on this computer" went back to the
//     hosted provider.
//  2. The 9Router embedding models were listed, but choosing one was always
//     refused ("no endpoint set"), and its Test always answered "No usable
//     ninerouter provider": the address was read and then left out of the config.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { loadHandlers, compiled, sleep, stub } from './ipcHandlersHarness.mjs';

const BASE = 'http://127.0.0.1:20128';
const json = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });
let answer = async () => { throw new Error('no network in this test'); };
const asked = [];
const llm = stub({ isUsingOllama: () => false, isOllamaReachable: async () => false });
const given = [];
const rag = stub({ getEmbeddingPipeline: () => undefined, initializeEmbeddings: async (config) => { given.push(config); } });
const h = loadHandlers({
  fetch: async (target, init) => { const url = String(target?.url || target); asked.push(url); return answer(url, init); },
  appState: { getIntelligenceManager: () => stub({ getContextEpoch: () => 0 }), processingHelper: { getLLMHelper: () => llm }, getRAGManager: () => rag },
});
h.start();
const { CredentialsManager } = h.require(compiled('services/CredentialsManager.js'));
const cm = CredentialsManager.getInstance();
const win = h.windowOf(71);
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });
beforeEach(() => { asked.length = 0; given.length = 0; });

const chosenReranker = async () => { const s = await win.invoke('reranker:get-status'); return s.provider; };

test('a reranker picked while a test runs stays picked, whether the test passes or fails', async (t) => {
  cm.setOpenrouterApiKey('sk-or-made-up-for-this-test');
  await cm.whenHostedRetrievalSettled?.();
  const scores = (n) => ({ results: Array.from({ length: n }, (_, index) => ({ index, relevance_score: 1 - index / 100 })) });
  for (const [name, reply] of [
    ['it fails', async () => { await sleep(80); throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' }); }],
    ['it passes', async (_url, init) => { await sleep(80); return json(scores(JSON.parse(init?.body ?? '{}').documents?.length ?? 1)); }],
  ]) {
    await t.test(name, async () => {
      answer = reply;
      await win.invoke('reranker:set-config', { provider: 'openrouter', openrouterModel: 'cohere/rerank-v3.5' });
      const running = win.invoke('reranker:test', {});
      await sleep(20);
      await win.invoke('reranker:set-config', { provider: 'local' });
      await running;
      assert.equal(await chosenReranker(), 'local', 'nothing goes back to the hosted provider');
    });
  }
});

test('a 9Router embedding model can be tested and chosen', async () => {
  answer = async (url, init) => {
    if (!url.startsWith(BASE)) throw new Error('no network in this test');
    if (/\/models\/embedding$/.test(url)) return json({ data: [{ id: 'gemini/gemini-embedding-001', owned_by: 'gemini' }] });
    const { input } = JSON.parse(init.body);
    const vector = new Array(768).fill(0.1);
    return json({ data: (Array.isArray(input) ? input : [input]).map((_, index) => ({ index, embedding: vector })) });
  };
  await win.invoke('set-ninerouter-config', { apiKey: '', baseURL: BASE });
  const catalog = await win.invoke('embedding:get-catalog');
  assert.equal(catalog.providers.find((p) => p.id === 'ninerouter').available, true, 'it is offered');

  const tested = await win.invoke('embedding:test', { provider: 'ninerouter', model: 'gemini/gemini-embedding-001' });
  assert.equal(tested.ok, true, tested.message);
  assert.deepEqual([tested.provider, tested.dimensions], ['ninerouter', 768]);

  const chosen = await win.invoke('embedding:set-config', { mode: 'manual', provider: 'ninerouter', model: 'gemini/gemini-embedding-001' });
  assert.equal(chosen.success, true, chosen.message);
  const config = given.at(-1);
  assert.deepEqual(
    [config.embeddingProvider, config.ninerouterBaseUrl, config.ninerouterEmbeddingModel, config.ninerouterEmbeddingDims],
    ['ninerouter', BASE, 'gemini/gemini-embedding-001', 768],
    'and the search engine is given all of it',
  );
});

test('a 9Router model whose account is dead is refused with the reason, and nothing is stored', async () => {
  answer = async (url) => (/\/embeddings$/.test(url) ? json({ error: { message: '[gemini/text-embedding-004] [401]: disabled' } }, 401) : json({ data: [] }));
  const r = await win.invoke('embedding:set-config', { mode: 'manual', provider: 'ninerouter', model: 'gemini/text-embedding-004' });
  assert.equal(r.success, false);
  assert.match(r.message, /^Could not get an embedding from "gemini\/text-embedding-004" via 9Router\./);
  assert.equal(given.length, 0);
});

test('a width 9Router did not return is refused', async () => {
  answer = async () => json({ data: [{ index: 0, embedding: new Array(3072).fill(0.1) }] });
  const r = await win.invoke('embedding:set-config', { mode: 'manual', provider: 'ninerouter', model: 'gemini/gemini-embedding-001', dimensions: 768 });
  assert.equal(r.success, false);
  assert.match(r.message, /returned 3072 dimensions when asked for 768/);
});
