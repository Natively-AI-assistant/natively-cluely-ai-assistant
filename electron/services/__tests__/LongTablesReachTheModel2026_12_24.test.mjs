// A table or code block no prompt has room for (2026-12-24).
//
// Tables and fenced code were never split, whatever their size. A price list of
// 2,000 rows in a Markdown file was one piece of 38,000 tokens, and a question
// about any row from the middle on was answered without it: the prompt held the
// first rows only. The same list as a CSV file worked.
//
// The chunker, the index and the way into the prompt are the compiled ones; only
// the embedder is a stand-in. No platform branch.
//
// Run: npm run build:electron && node --test electron/services/__tests__/LongTablesReachTheModel2026_12_24.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const dist = (p) => require(path.resolve(__dirname, '../../../dist-electron/electron', p));
const chunker = dist('services/modes/semanticChunker.js');
const { semanticChunks, approxTokens, DEFAULT_CHUNK_OPTIONS, CHUNKER_VERSION } = chunker;
const { ModeHybridRetriever } = dist('services/modes/ModeHybridRetriever.js');
const { orchestrate } = dist('context-intelligence/orchestration/orchestrator.js');
const { MODE_POLICIES } = dist('context-intelligence/policies/mode-policy-registry.js');
const { createModeRetrievalPort, referenceCorpusTokens, LARGE_PACK_EVIDENCE_TOKENS } = dist('context-intelligence/retrieval/mode-retrieval-port.js');
const { packContext } = dist('context-intelligence/generation/context-packer.js');

const HEAD = '| SKU | Product | Price | Region |\n|---|:---|---:|---|';
const row = (i) => `| SKU-${10_000 + i} | ${['Amber', 'Birch', 'Cedar', 'Dune', 'Elm'][i % 5]} ${['lamp', 'desk', 'shelf', 'chair'][i % 4]} number ${i} | ${(37 + i * 1.13).toFixed(2)} EUR | ${['north', 'south', 'east', 'west'][i % 4]} |`;
const table = (rows) => `${HEAD}\n${Array.from({ length: rows }, (_, i) => row(i)).join('\n')}`;
const priceList = (rows) => `# Price list\n\nAll prices without tax.\n\n${table(rows)}\n\nPrices are valid until June.\n`;
const code = (lines) => Array.from({ length: lines }, (_, i) => (i % 12 === 11 ? '' : `  const line_${i} = compute(${i}, 'some value');`)).join('\n');

describe('splitting', () => {
  test('a long table becomes small tables with the header: every row once, in order', () => {
    const chunks = semanticChunks(priceList(2000));
    const tables = chunks.filter((c) => /SKU-\d/.test(c));
    assert.ok(tables.length > 50, `${tables.length} pieces`);
    for (const c of tables) {
      assert.ok(c.includes(HEAD), 'the columns have names');
      assert.ok(approxTokens(c) <= DEFAULT_CHUNK_OPTIONS.maxTokens, `${approxTokens(c)} tokens`);
    }
    assert.deepEqual(chunks.flatMap((c) => c.match(/^\| SKU-\d.*$/gm) ?? []), Array.from({ length: 2000 }, (_, i) => row(i)));
    assert.ok(chunks.some((c) => c.includes('All prices without tax.')) && chunks.some((c) => c.includes('valid until June')));
  });

  test('long code becomes fenced pieces, cut at blank lines: every line once, in order', () => {
    for (const end of ['\n```\n\nAfter the code.\n', '\n']) { // with its closing fence, and without
      const chunks = semanticChunks(`# Notes\n\n\`\`\`ts\n${code(3000)}${end}`);
      const pieces = chunks.filter((c) => c.includes('compute('));
      assert.ok(pieces.length > 10);
      for (const c of pieces) {
        assert.equal((c.match(/^```/gm) ?? []).length, 2, 'opened and closed');
        assert.ok(c.includes('```ts\n'));
        assert.ok(approxTokens(c) <= DEFAULT_CHUNK_OPTIONS.maxTokens * 1.1);
      }
      for (const c of pieces.slice(0, -1)) assert.match(c, /\n\n```$/, 'between two blocks of code, not inside one');
      assert.deepEqual(pieces.join('\n').match(/line_\d+/g), code(3000).match(/line_\d+/g));
    }
  });

  test('what fits a prompt stays whole, as before', () => {
    assert.ok(DEFAULT_CHUNK_OPTIONS.maxBlockTokens < LARGE_PACK_EVIDENCE_TOKENS, 'whole means it fits');
    const whole = semanticChunks(priceList(400));
    assert.equal(whole.filter((c) => c.includes(HEAD)).length, 1);
    assert.ok(whole.find((c) => c.includes(HEAD)).includes(table(400)));
    assert.equal(semanticChunks(`# N\n\n\`\`\`ts\n${code(700)}\n\`\`\`\n`).filter((c) => c.includes('compute(')).length, 1);
  });

  test('a very wide header does not multiply the text', () => {
    const wide = `| ${Array.from({ length: 60 }, (_, i) => `A long column title, number ${i}, with its unit`).join(' | ')} |\n|${'---|'.repeat(60)}`;
    const rows = Array.from({ length: 800 }, (_, i) => `| SKU-${10_000 + i} | ${'7.25 | '.repeat(58)}x |`);
    const text = `# T\n\n${wide}\n${rows.join('\n')}\n`;
    const chunks = semanticChunks(text);
    assert.equal(chunks.flatMap((c) => c.match(/^\| SKU-/gm) ?? []).length, 800);
    assert.ok(chunks.join('').length < 2.2 * text.length, `${(chunks.join('').length / text.length).toFixed(1)} times the text`);
  });

  test('odd ones: no line under the header, one enormous row', () => {
    const bare = semanticChunks(`# T\n\n${Array.from({ length: 2000 }, (_, i) => row(i)).join('\n')}\n`);
    assert.deepEqual(bare.flatMap((c) => c.match(/^\| SKU-\d.*$/gm) ?? []).length, 2000, 'no row is taken for a header and repeated');
    const giant = `| SKU-1 | ${'word '.repeat(12_000)}|`;
    const odd = semanticChunks(`# T\n\n${HEAD}\n${row(1)}\n${giant}\n${row(2)}\n`);
    for (const r of [row(1), giant, row(2)]) assert.equal(odd.filter((c) => c.includes(r)).length, 1);
  });
});

describe('the index', () => {
  test('only a file whose pieces changed is indexed again', () => {
    const { chunkerVersionOf } = chunker;
    const old = String(CHUNKER_VERSION);
    const prose = '## Part\n\nA sentence about the shop. '.repeat(3000);
    for (const [what, text] of [['a short file', 'Hello'], ['a table that fits', priceList(400)], ['long prose', prose], ['long prose after some code', `# A\n\n\`\`\`sh\nnpm i\n\`\`\`\n\n${prose}`]]) {
      assert.equal(chunkerVersionOf(text), old, what);
    }
    for (const text of [priceList(2000), `# N\n\n\`\`\`ts\n${code(3000)}\n`]) {
      assert.notEqual(chunkerVersionOf(text), old);
      assert.equal(chunkerVersionOf(text.replaceAll('\n', '\r\n')), chunkerVersionOf(text), 'written on Windows');
    }
  });
});

describe('a question about one row', () => {
  const DIM = 128, SPACE = 'natively:test:128';
  const hash = (w) => { let x = 2166136261; for (const c of w) x = Math.imul(x ^ c.charCodeAt(0), 16777619) >>> 0; return x; };
  const vector = (text) => { const v = new Array(DIM).fill(0); for (const w of text.toLowerCase().match(/[a-z0-9-]+/g) ?? []) v[hash(w) % DIM] += 1; const n = Math.hypot(...v) || 1; return v.map((x) => x / n); };
  const pipeline = {
    isReady: () => true, getActiveProviderName: () => 'natively', getActiveSpaceKey: () => SPACE, getActiveProviderMaxBatch: () => 100,
    getEmbeddingForQuery: async (t) => vector(t), getEmbedding: async (t) => vector(t),
    getEmbeddingsWithFallback: async (texts) => ({ embeddings: texts.map(vector), space: SPACE }),
  };

  test('is answered from the file, wherever the row is', async () => {
    const hybrid = new ModeHybridRetriever(new Database(':memory:'), { searchSimilar: async () => [], hasEmbeddings: () => false }, pipeline);
    const file = { id: 'ref_1', modeId: 'm', fileName: 'price-list.md', content: priceList(2000), createdAt: new Date().toISOString() };
    await hybrid.indexFile(file);
    const policy = MODE_POLICIES.general;
    const missing = [];
    for (const i of [20, 500, 1000, 1500, 1980]) {
      const port = createModeRetrievalPort({
        modesManager: { retrieveHybridRaw: async (_mode, files, options) => hybrid.retrieve({ ...options, modeId: 'm', files, allowRerank: false }) },
        modeInfo: { id: 'm', name: 'Shop', templateType: 'general' }, files: [file], tokenBudget: policy.contextBudget.evidenceTokens, userId: 'local', allowedSourceTypes: policy.allowedSourceTypes,
      });
      const { decision, evidence } = await orchestrate({
        requestId: `r${i}`, requestSequence: i, surface: 'manual-chat', modeId: 'general', scope: { userId: 'local' }, sessionId: `s${i}`,
        manualQuestion: `What is the price of SKU-${10_000 + i}?`, hasAttachedDocuments: true, attachedSourceCount: 1, attachedFileNames: [file.fileName], attachedCorpusTokens: referenceCorpusTokens([file]),
      }, port);
      const { evidenceBlock } = packContext(decision, evidence, { evidenceTokens: decision.retrievalPlan.evidenceTokens ?? policy.contextBudget.evidenceTokens });
      if (!evidenceBlock.includes(`${(37 + i * 1.13).toFixed(2)} EUR`)) missing.push(i);
    }
    assert.deepEqual(missing, [], 'rows the prompt does not hold');
  });
});
