// Code with "# comments" in an uploaded Markdown file (2026-12-25).
//
// Such a line reads as a heading, so the code was cut at each comment, and each
// piece carried the comment as the name of its section. In notes for a coding
// interview (180 tasks with Python, 35,000 tokens) 0 of 30 questions of the kind
// "What was my code to merge the intervals?" had the whole code in the prompt.
// The last piece also held the closing "```", which opened a "block" there: all
// prose up to the next real heading counted as code.
//
// The chunker, the index and the way into the prompt are the compiled ones; only
// the embedder is a stand-in. No platform branch.
//
// Run: npm run build:electron && node --test electron/services/__tests__/CodeWithCommentsStaysWhole2026_12_25.test.mjs

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const dist = (p) => require(path.resolve(__dirname, '../../../dist-electron/electron', p));
const { semanticChunks, chunkerVersionOf, CHUNKER_VERSION } = dist('services/modes/semanticChunker.js');
const { ModeHybridRetriever } = dist('services/modes/ModeHybridRetriever.js');
const { orchestrate } = dist('context-intelligence/orchestration/orchestrator.js');
const { MODE_POLICIES } = dist('context-intelligence/policies/mode-policy-registry.js');
const { createModeRetrievalPort, referenceCorpusTokens, WHOLE_PACK_MAX_TOKENS } = dist('context-intelligence/retrieval/mode-retrieval-port.js');
const { packContext } = dist('context-intelligence/generation/context-packer.js');

const python = (fn, limit) => ['```python', '# time O(n log n), space O(n)', `def ${fn}(items, limit=${limit}):`, '    # sort first, so that neighbours can be compared',
  '    items = sorted(items)', '    result = []', '# walk once', '    for item in items:', '        # keep what still overlaps', '        result.append(item)', `    return result[:${limit}]`, '```'].join('\n');
const section = (title, code) => `## ${title}\n\nThe idea: sort, then walk once.\n\n${code}\n\nEdge cases: an empty input and one element.`;
const holding = (chunks, text) => chunks.filter((c) => c.includes(text));

describe('a code block in a Markdown file', () => {
  test('that a list item opens itself ("1. ```bash") ends where it ends, and the sections after it stay apart (2026-12-26)', () => {
    for (const [mark, fence] of [['1.', '```'], ['-', '```'], ['2)', '~~~'], ['* 1.', '````']]) for (const eol of ['\n', '\r\n']) {
      const text = `# Handbook\n\n## Install\n\n${mark} ${fence}bash\n   # get it\n   git clone gateway\n   ${fence}\n\nStart the service.\n\n## Backups\n\nEvery night at two.\n\n## Access\n\nAsk the platform team.\n`.replaceAll('\n', eol);
      const chunks = semanticChunks(text);
      assert.equal(chunks.length, 4, `${mark} ${fence}`);
      assert.match(chunks[2], /## Backups\s+Every night at two\.$/);
      assert.match(chunks[1], /# get it[^]*git clone gateway[^]*Start the service/);
      assert.equal(chunkerVersionOf(text), `${CHUNKER_VERSION}fl`, 'indexed anew, once');
    }
    assert.equal(chunkerVersionOf("1. ```inline``` and more\n\n- text"), String(CHUNKER_VERSION));
  });

  test('stays in one piece with its comments, under the heading it stands in', () => {
    const code = python('merge_intervals', 41);
    const chunks = semanticChunks(`# Coding notes\n\n${section('How to merge the intervals', code)}\n\n${section('How to rotate the matrix', python('rotate_matrix', 42))}\n`);
    const [piece, ...more] = holding(chunks, 'def merge_intervals');
    assert.equal(more.length, 0);
    assert.ok(piece.includes(code), piece);
    assert.ok(piece.includes('How to merge the intervals') && piece.includes('The idea: sort') && piece.includes('Edge cases'), piece);
    for (const c of chunks) assert.doesNotMatch(c, /\[context: [^\]]*(?:walk once|sort first|time O)/, 'a comment is no section');
  });

  test('other marks, lines of output that begin with a number, and Windows line endings', () => {
    for (const [open, close] of [['```', '```'], ['~~~sh', '~~~'], ['````md', '````'], ['  ```bash', '  ```'], ['```sh', '```  ']]) {
      const code = `${open}\n# ask the server\ncurl -i localhost\n200 OK\n3 rows in set\n\n## then stop it\nkill 7\n${close}`;
      const text = `# Runbook\n\n${section('Restart the server', code)}\n\n## Afterwards\n\nTell the team.\n`;
      for (const [what, t] of [['\\n', text], ['\\r\\n', text.replaceAll('\n', '\r\n')]]) {
        const chunks = semanticChunks(t);
        assert.equal(holding(chunks, code.trim()).length + holding(chunks, code).length > 0, true, `${open} ${what}: ${JSON.stringify(chunks)}`);
        assert.equal(holding(chunks, 'ask the server').length, 1);
      }
    }
  });

  test('a block shown inside a longer one belongs to it', () => {
    const code = '````md\n# Title\n```python\n# comment\n```\n## Next\n````';
    const chunks = semanticChunks(`# How to write notes\n\n${section('The form', code)}\n\n## Afterwards\n\nTell the team.\n`);
    assert.ok(!chunks.some((c) => /\[context: [^\]]*(?:Title|comment|Next)/.test(c)), JSON.stringify(chunks));
    assert.equal(holding(chunks, 'Tell the team.').length, 1);
  });

  test('the text after it is text again', () => {
    const prose = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} says something about the matter, in a sentence of the usual length.`);
    const chunks = semanticChunks(`# Notes\n\n${python('f', 1)}\n\n${prose.join('\n\n')}\n`);
    for (const c of chunks) assert.doesNotMatch(c.replace(python('f', 1), ''), /```/, 'prose is not fenced as code');
    for (const p of prose) assert.equal(holding(chunks, p).length, 1);
  });

  test('a text file whose only "#" lines are comments keeps its own headings', () => {
    const body = 'We looked at the logs of the whole week and found the cause in the retry of the queue worker.';
    const chunks = semanticChunks(`Project Drift\n\n${body}\n\n${python('drift', 5)}\n\nProject Harbor\n\n${body} It took two days.\n`);
    assert.ok(holding(chunks, 'It took two days.')[0].startsWith('Project Harbor') || /\[context: [^\]]*Project Harbor/.test(holding(chunks, 'It took two days.')[0]), JSON.stringify(chunks));
    assert.equal(holding(chunks, 'It took two days.')[0].includes('def drift'), false);
  });

  test('when an end is missing, headings stay headings', () => {
    const named = `# Notes\n\n## One\n\n\`\`\`python\nx = 1\n\n## Two\n\nText of two.\n\n\`\`\`js\n// y\n\`\`\`\n\n## Three\n\nText of three.\n`;
    const bare = `# Notes\n\n## One\n\n\`\`\`\nx = 1\n\n## Two\n\nText of two.\n\n\`\`\`\ny = 2\n\`\`\`\n\n## Three\n\nText of three.\n`;
    for (const text of [named, bare]) {
      assert.match(holding(semanticChunks(text), 'Text of two.')[0], /Two/);
      assert.match(holding(semanticChunks(text), 'Text of three.')[0], /Three/);
      assert.equal(chunkerVersionOf(text), String(CHUNKER_VERSION), 'nothing changes for it');
    }
  });
});

describe('the index', () => {
  test('only a file with such lines is indexed again', () => {
    const same = String(CHUNKER_VERSION);
    const plain = '```js\nconst a = 1; // no heading\n```';
    for (const [what, text] of [
      ['no code', '# A\n\nText.\n\n## B\n\nMore.'], ['code without comments', `# A\n\n${plain}\n\n## B\n\nMore.`],
      ['"# x" outside of code', `# A\n\n${plain}\n\n# x\n\nMore.`], ['inline code', '# A\n\n```x``` is code.\n\n# x\n\nMore.'],
    ]) assert.equal(chunkerVersionOf(text), same, what);
    for (const text of [`# A\n\n${python('f', 1)}\n`, '# A\n\n```\n200 OK\n```\n']) {
      assert.notEqual(chunkerVersionOf(text), same);
      assert.equal(chunkerVersionOf(text.replaceAll('\n', '\r\n')), chunkerVersionOf(text), 'written on Windows');
    }
  });

  test('an odd line does not stop the file', () => {
    for (const line of ['```\u2028x', '`'.repeat(50_000) + 'x`', ' '.repeat(50_000) + '```', '~~~`x`']) {
      const started = Date.now();
      assert.ok(semanticChunks(`# A\n\n${line}\n\ntext\n\n${line}\n`).length > 0);
      chunkerVersionOf(`# A\n\n${line}\n\ntext`);
      assert.ok(Date.now() - started < 1_000, `${Date.now() - started} ms`);
    }
  });
});

describe('a question about my code', () => {
  const DIM = 256, SPACE = 'natively:test:256';
  const hash = (w) => { let x = 2166136261; for (const c of w) x = Math.imul(x ^ c.charCodeAt(0), 16777619) >>> 0; return x; };
  const vector = (text) => { const v = new Array(DIM).fill(0); for (const w of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) v[hash(w) % DIM] += 1; const n = Math.hypot(...v) || 1; return v.map((x) => x / n); };
  const pipeline = {
    isReady: () => true, isRunningOnStandIn: () => false, getActiveProviderName: () => 'natively', getActiveSpaceKey: () => SPACE, getActiveProviderMaxBatch: () => 100,
    getEmbeddingForQuery: async (t) => vector(t), getEmbedding: async (t) => vector(t),
    getEmbeddingsWithFallback: async (texts) => ({ embeddings: texts.map(vector), space: SPACE }),
  };

  test('is answered with the whole of it', async () => {
    const verbs = ['merge', 'rotate', 'flatten', 'reverse', 'partition', 'compress', 'balance', 'shuffle', 'split', 'match'], things = ['intervals', 'matrix', 'tree', 'list', 'grid', 'ladder', 'rooms', 'brackets', 'prices', 'courses', 'islands', 'words', 'stones', 'coins', 'cards'];
    const tasks = verbs.flatMap((v, a) => things.map((t, b) => ({ title: `How to ${v} the ${t}`, ask: `What was my code to ${v} the ${t}?`, code: python(`${v}_${t}`, 100 + a * 15 + b) })));
    const file = { id: 'ref_1', modeId: 'm', fileName: 'coding-notes.md', createdAt: '2026-12-01', content: `# Coding notes\n\n${tasks.map((t) => section(t.title, t.code + '\n\nI was asked this in a phone screen. The follow-up was about memory when the input does not fit, and what changes when the items arrive one by one. '.repeat(3))).join('\n\n')}\n` };
    assert.ok(referenceCorpusTokens([file]) > WHOLE_PACK_MAX_TOKENS, 'large enough to be searched');
    const hybrid = new ModeHybridRetriever(new Database(':memory:'), { searchSimilar: async () => [], hasEmbeddings: () => false }, pipeline);
    await hybrid.indexFile(file);
    const policy = MODE_POLICIES.general;
    const cut = [];
    for (let i = 0; i < tasks.length; i += 15) {
      const port = createModeRetrievalPort({
        modesManager: { retrieveHybridRaw: async (_mode, files, options) => hybrid.retrieve({ ...options, modeId: 'm', files, allowRerank: false }) },
        modeInfo: { id: 'm', name: 'Coding', templateType: 'general' }, files: [file], tokenBudget: policy.contextBudget.evidenceTokens, userId: 'local', allowedSourceTypes: policy.allowedSourceTypes,
      });
      const { decision, evidence } = await orchestrate({
        requestId: `r${i}`, requestSequence: i + 1, surface: 'manual-chat', modeId: 'general', scope: { userId: 'local' }, sessionId: `s${i}`,
        manualQuestion: tasks[i].ask, hasAttachedDocuments: true, attachedSourceCount: 1, attachedFileNames: [file.fileName], attachedCorpusTokens: referenceCorpusTokens([file]),
      }, port);
      const { evidenceBlock } = packContext(decision, evidence, { evidenceTokens: decision.retrievalPlan.evidenceTokens ?? policy.contextBudget.evidenceTokens });
      if (!evidenceBlock.includes(tasks[i].code.split('\n').slice(1, -1).join('\n'))) cut.push(tasks[i].title);
    }
    assert.deepEqual(cut, [], 'code the prompt does not hold in one piece');
  });
});
