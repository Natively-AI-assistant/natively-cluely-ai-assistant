// A mode with eight files or more, and a question whose answer is one section of several parts in one of them
// (2026-12-25). Every file got two of the sixteen places whatever it had, so "How do I clean the filter of the
// Aqualine?" got two of the five parts of the section about it and fourteen pieces about other machines: 0 of 16
// such questions had the whole section in the prompt, with 8 and with 10 files.
//
// Run with: npm run build:electron && node --test electron/services/__tests__/SectionOfOneFileAmongMany2026_12_25.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const load = (p) => import(pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron', p)).href);
const { spreadOverFiles } = await load('services/modes/spreadOverFiles.js').catch(() => ({}));
const { ModeHybridRetriever } = await load('services/modes/ModeHybridRetriever.js');
const { createLegacyRetrievalPort } = await load('context-intelligence/retrieval/legacy-retrieval-port.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const Database = createRequire(import.meta.url)('better-sqlite3');

/** 'a1 b1 a2' is best first: the letter is the file, the number the rank inside it. */
const spread = (ranked, places) => spreadOverFiles(ranked.split(' '), (x) => x[0], places).join(' ');

describe('the order in which pieces of several files take the places', () => {
  test('the best piece of every file goes first, whatever a large file has', () => {
    assert.equal(spread('a1 a2 a3 a4 a5 a6 b1 c1', 8), 'a1 b1 c1 a2 a3 a4 a5 a6');
  });

  test('for half of the places at most: the other half belongs to what ranks best', () => {
    const order = spread('a1 a2 a3 a4 a5 b1 c1 d1 e1 f1 g1 h1', 8).split(' ');
    assert.deepEqual(order.slice(0, 4), ['a1', 'b1', 'c1', 'd1']);
    assert.deepEqual(order.slice(4, 8), ['a2', 'a3', 'a4', 'a5']);
  });

  test('the second piece of a file has its turn before the rest of a large one', () => {
    const order = spread('a1 a2 a3 a4 a5 a6 a7 a8 b1 c1 b2 c2', 8).split(' ');
    assert.deepEqual(order.slice(0, 3), ['a1', 'b1', 'c1']);
    assert.ok(order.indexOf('b2') < 8 && order.indexOf('c2') < 8, order.join(' '));
  });

  test('one file keeps its order, and nothing is lost or doubled', () => {
    assert.equal(spread('a1 a2 a3 a4', 2), 'a1 a2 a3 a4');
    assert.deepEqual(spreadOverFiles([], () => 'x', 8), []);
    // Sixteen CVs that all have it, sixteen places: a second piece of one takes no other's place (2026-12-26).
    const cvs = 'abcdefghijklmnop';
    assert.equal(new Set(spread([...cvs].map((c) => `${c}1`).join(' ') + ' ' + [...cvs].map((c) => `${c}2`).join(' '), 16).split(' ').slice(0, 16).map((x) => x[0])).size, 16);
    let seed = 5;
    const next = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let round = 0; round < 200; round++) {
      const items = Array.from({ length: next(40) }, (_, i) => ({ i, file: next(1 + next(12)) }));
      const order = spreadOverFiles(items, (x) => String(x.file), 1 + next(20));
      assert.deepEqual([...order].sort((a, b) => a.i - b.i), items);
    }
  });
});

const MACHINES = ['Aqualine', 'Borealis', 'Cascada', 'Dynavent', 'Ecotherm', 'Fermenta', 'Glacius', 'Hydronix', 'Isobar', 'Jetstream'];
const filler = 'Loosen the left cover so that no water reaches the electronics and keep the old part for the workshop. '.repeat(9);
const manual = (name) => ({
  id: name, modeId: 'm1', fileName: `${name} service manual.md`, createdAt: '2026-12-01',
  content: `# ${name} heat pump\n\n` + ['Cleaning the filter', 'Replacing the pump', 'Checking the pressure'].map((title) => `## ${title}\n\n`
    + [1, 2, 3, 4, 5].map((p) => `Part ${p} of ${title} for the ${name}. ${filler}`).join('\n\n')).join('\n\n'),
});

/** As a multilingual model places them: the section asked about closest, the same section of other machines next. */
const vectorFor = (t) => {
  const near = t.includes('Cleaning the filter');
  const s = near && t.includes('Aqualine') ? 0.97 : near ? 0.9 : t.includes('Aqualine') ? 0.86 : 0.8;
  return [s, Math.sqrt(1 - s * s), 0, 0];
};
const retrieverFor = async (files, vec) => {
  const r = new ModeHybridRetriever(new Database(':memory:'), {}, {
    isReady: () => true, isRunningOnStandIn: () => false,
    getActiveSpaceKey: () => 'natively:voyage-4:4', getActiveProviderName: () => 'natively',
    getEmbeddingForQuery: async () => [1, 0, 0, 0], getEmbedding: async (t) => vec(t),
    getEmbeddingsWithFallback: async (texts) => ({ embeddings: texts.map(vec), space: 'natively:voyage-4:4' }),
  });
  for (const f of files) await r.indexFile(f);
  return r;
};
const parts = (texts) => [1, 2, 3, 4, 5].filter((p) => texts.some((t) => t.includes(`Part ${p} of Cleaning the filter for the Aqualine`)));

describe('a section of five parts in one of many files', () => {
  const question = 'How do I clean the filter of the Aqualine?';
  for (const count of [5, 8, 10]) {
    test(`with ${count} files the search returns all of it, and other files keep a place`, async () => {
      const files = MACHINES.slice(0, count).map(manual);
      const r = await retrieverFor(files, vectorFor);
      const { chunks } = await r.retrieve({ query: question, modeId: 'm1', files, tokenBudget: 10_000, topK: 16, forceDocumentGrounding: true });
      assert.deepEqual(parts(chunks.map((c) => c.text)), [1, 2, 3, 4, 5], chunks.map((c) => `${c.sourceId}:${c.chunkIndex}`).join(' '));
      assert.ok(new Set(chunks.map((c) => c.sourceId)).size >= Math.min(count, 8), 'other files are still looked at');
    });
  }

  test('the pieces that are taken into the prompt keep it whole', async () => {
    const decision = decide({
      requestId: 'p', requestSequence: 1, surface: 'manual_chat', modeId: 'general', scope: { userId: 'u' }, sessionId: 's',
      manualQuestion: question, hasAttachedDocuments: true, attachedSourceCount: 8, attachedCorpusTokens: 80_000,
    });
    const names = MACHINES.slice(0, 8);
    const found = [
      ...[1, 2, 3, 4, 5].map((p) => ({ sourceId: 'Aqualine', p, score: 0.97 - p * 0.001 })),
      ...names.slice(1).flatMap((name, i) => [1, 2].map((p) => ({ sourceId: name, p, score: 0.9 - i * 0.002 - p * 0.0001 }))),
    ].map(({ sourceId, p, score }) => ({ sourceId, fileName: `${sourceId}.md`, chunkIndex: p, score, text: `Part ${p} of Cleaning the filter for the ${sourceId}: loosen the cover.` }));
    const port = createLegacyRetrievalPort({
      registry: {
        sourceTypes: new Map(names.map((n) => [n, 'REFERENCE_FILE'])), activeVersions: new Map(names.map((n) => [n, 'v1'])),
        chunkVersions: new Map(names.map((n) => [n, 'v1'])), sourceScopes: new Map(names.map((n) => [n, { userId: 'u' }])),
      },
      retrieve: async () => found,
    });
    const { evidence } = await port.retrieve({ decision });
    assert.ok(evidence.length < found.length, 'there are fewer places than pieces, or this test shows nothing');
    assert.deepEqual(parts(evidence.map((e) => e.content)), [1, 2, 3, 4, 5], evidence.map((e) => `${e.sourceId}:${e.chunkIndex}`).join(' '));
  });
});

describe('a fact in one of many small files beside a large one', () => {
  test('it is found when the best piece of its file is not the one that holds it', async () => {
    const customers = ['Lindqvist', 'Okafor', 'Marchetti', 'Brandt', 'Delacroix', 'Hartmann', 'Sorensen', 'Petrenko', 'Yamada', 'Costa', 'Novak', 'Whitfield'];
    const fill = 'Both sides keep what they learn about each other to themselves, also after the end of the agreement. '.repeat(12);
    const contract = (who, i) => ({
      id: who, modeId: 'm1', fileName: `contract ${i + 1}.md`, createdAt: '2026-12-01',
      content: `# Agreement\n\nBetween the supplier and ${who} Ltd. ${fill}\n\n## Delivery\n\nGoods go to gate G${200 + i} in the early morning. ${fill}`,
    });
    const handbook = {
      id: 'handbook', modeId: 'm1', fileName: 'handbook.md', createdAt: '2026-12-01',
      content: '# Handbook\n\n' + Array.from({ length: 40 }, (_, i) => `## Chapter ${i + 1}\n\nGoods for a customer are delivered to a gate of the warehouse. ${fill}`).join('\n\n'),
    };
    const files = [handbook, ...customers.map(contract)];
    // Only the first lines of a contract name the customer, and the handbook speaks of gates everywhere: it
    // ranks above the piece with the fact.
    const vec = (t) => {
      const s = t.includes('Marchetti') ? 0.95 : t.includes('delivered to a gate') ? 0.92 : t.includes('gate G') ? 0.88 : 0.84;
      return [s, Math.sqrt(1 - s * s), 0, 0];
    };
    const { chunks } = await (await retrieverFor(files, vec)).retrieve({
      query: 'To which gate are the goods for Marchetti delivered?', modeId: 'm1', files, tokenBudget: 10_000, topK: 16, forceDocumentGrounding: true,
    });
    assert.ok(chunks.some((c) => c.text.includes('gate G202')), chunks.map((c) => `${c.sourceId}:${c.chunkIndex}`).join(' '));
  });
});
