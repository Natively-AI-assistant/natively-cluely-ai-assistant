// electron/llm/__tests__/StreamFramesAndStops2026_12_24.test.mjs
//
// Review 2026-12-24: how an answer stream is read, and how it ends.
//   - A custom endpoint that writes "data:{…}" without the space (allowed by the
//     standard) had its raw frames shown as the answer, and one that reports an
//     error inside the stream left half an answer that looked finished.
//   - Ollama's {"error": …} after some words: the same.
//   - After the last failed try the next provider waited another 1.6 s.
//   - A fast answer that was cut off for repeating itself went on at the provider.
//   - 250 empty lines in a coding answer froze the app for 0.6 s, 500 for 8 s.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => path.join(repoRoot, 'dist-electron/electron', p);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-streams-'));
const originalLoad = Module._load;
const realFetch = globalThis.fetch;
let LLMHelper;

before(() => {
  Module._load = function (request, ...rest) {
    if (request === 'electron') {
      return {
        app: { isReady: () => true, isPackaged: false, getPath: () => userData, getAppPath: () => repoRoot, getName: () => 'natively-test', getVersion: () => '0.0.0-test', on() {}, whenReady: () => Promise.resolve() },
        BrowserWindow: { getAllWindows: () => [] },
        safeStorage: { isEncryptionAvailable: () => false },
      };
    }
    return originalLoad.call(this, request, ...rest);
  };
  ({ LLMHelper } = require(dist('LLMHelper.js')));
});
after(() => {
  Module._load = originalLoad;
  globalThis.fetch = realFetch;
  fs.rmSync(userData, { recursive: true, force: true });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CURL = `curl https://example.invalid/v1/chat/completions -H "Content-Type: application/json" -d '{"model":"m","messages":[{"role":"user","content":"{{TEXT}}"}],"stream":true}'`;
const body = (chunks) => new Response(new ReadableStream({ start(c) { for (const x of chunks) c.enqueue(new TextEncoder().encode(x)); c.close(); } }), { status: 200 });
const delta = (content) => JSON.stringify({ choices: [{ delta: { content } }] });

async function ask(setup, chunks) {
  globalThis.fetch = async () => body(chunks);
  const h = new LLMHelper(undefined, false);
  h.nativelyKey = null;
  h.hasNatively = () => false;
  setup(h);
  const { stream, outcome } = h.streamChatWithOutcome('q', undefined, undefined, 'SYS', true, true);
  let text = '';
  for await (const c of stream) text += c;
  return { text, truncated: outcome.truncated };
}
const custom = (chunks) => ask((h) => h.setModel('or-1', [{ id: 'or-1', name: 'My endpoint', curlCommand: CURL, responsePath: '' }]), chunks);
const ollama = (chunks) => ask((h) => { h.useOllama = true; h.ollamaModel = 'qwen3:8b'; }, chunks);

test('custom endpoint: frames with and without the space, whole or cut anywhere, read the same', async () => {
  const words = ['Use a ', 'hash map', ' for O(1) lookups.'];
  for (const [prefix, eol] of [['data: ', '\n\n'], ['data:', '\n\n'], ['data:', '\r\n\r\n'], ['data: ', '\n']]) {
    const text = [...words.map((w) => prefix + delta(w)), `${prefix}[DONE]`].join(eol) + eol;
    for (const chunks of [[text], text.match(/[\s\S]{1,7}/g), words.map((w) => prefix + delta(w))]) {
      assert.deepEqual(await custom(chunks), { text: words.join(''), truncated: false }, JSON.stringify([prefix, eol, chunks.length]));
    }
  }
});

test('custom endpoint: an event stream without an answer is never shown as one', async () => {
  for (const opening of [': OPENROUTER PROCESSING\n\n', 'event: ping\ndata:{}\n\n', 'id: 1\n\n', 'retry: 3000\n\n']) {
    const { text } = await custom([opening, 'data: [DONE]\n\n']);
    assert.doesNotMatch(text, /PROCESSING|event:|retry:|data:|id:/, JSON.stringify(opening));
  }
});

test('custom endpoint: an error in the stream is an error, before the first word and after it', async () => {
  const failure = JSON.stringify({ error: { message: 'secret prompt text quoted by the provider', code: 502 }, choices: [{ delta: { content: '' }, finish_reason: 'error' }] });
  assert.deepEqual(await custom([`data: ${failure}\n\n`]), { text: 'Error: Custom Provider returned HTTP 502', truncated: false });
  assert.deepEqual(await custom([`data: ${delta('Use a hash ')}\n\n`, `data: ${failure}\n\n`]), { text: 'Use a hash ', truncated: true });
  // As one HTTP chunk without a line end, which some endpoints send.
  assert.deepEqual(await custom([`data: ${delta('Use a hash ')}\n\n`, `data: ${failure}`]), { text: 'Use a hash ', truncated: true });
  // Nothing wrong: fields that are there but empty.
  assert.deepEqual(await custom([`data: ${JSON.stringify({ error: null, choices: [{ delta: { content: 'Fine.' }, finish_reason: 'stop' }] })}\n\n`]), { text: 'Fine.', truncated: false });
});

test('custom endpoint: a plain JSON or plain text answer is still read', async () => {
  assert.equal((await custom([JSON.stringify({ choices: [{ message: { content: 'Whole answer.' } }] })])).text, 'Whole answer.');
  assert.equal((await custom(['Just text.'])).text, 'Just text.');
});

test('Ollama: an error after some words marks the answer cut off; before them it says why', async () => {
  const line = (content) => `${JSON.stringify({ message: { content }, done: false })}\n`;
  const failure = `${JSON.stringify({ error: 'an error was encountered while running the model' })}\n`;
  assert.deepEqual(await ollama([line('Use a hash map '), line('because'), failure]), { text: 'Use a hash map because', truncated: true });
  assert.deepEqual(await ollama([line('Use a '), failure.trim()]), { text: 'Use a ', truncated: true }, 'also as the last line without its line end');
  assert.deepEqual(await ollama([failure]), { text: 'Error: Failed to stream from Ollama (an error was encountered while running the model).', truncated: false });
  assert.deepEqual(await ollama([line('Use a hash map.'), `${JSON.stringify({ message: { content: '' }, done: true })}\n`]), { text: 'Use a hash map.', truncated: false });
});

test('the next provider is not kept waiting after the last failed try', async () => {
  const h = Object.create(LLMHelper.prototype);
  h.rateLimitCircuit = new Map();
  const tries = [];
  const t0 = Date.now();
  const err = await h.withRetry(async () => { tries.push(Date.now() - t0); throw Object.assign(new Error('503 upstream'), { status: 503 }); }).then(() => null, (e) => e);
  assert.equal(tries.length, 3, 'as many tries as before');
  assert.ok(Date.now() - t0 - tries[2] < 300, 'and no wait behind the last (it was 1.6 s)');
  assert.equal(err.message, 'Model busy, try again');
  assert.equal(err.status, 503);
  assert.match(err.cause.message, /upstream/);
});

test('a fast answer nobody reads any more is stopped at the provider', async () => {
  const h = Object.create(LLMHelper.prototype);
  h.fastPickFirstTokenBudgetMs = () => 5000;
  const ctl = new AbortController();
  let closed = false;
  const stream = (async function* () {
    try { while (true) { await sleep(1); yield 'again '; } } finally { closed = true; }
  })();
  let n = 0;
  for await (const _ of h.guardFastPick({ modelId: 'm', family: 'groq', stream }, ctl)) if (++n === 3) break;
  await sleep(10);
  assert.equal(ctl.signal.aborted, true);
  assert.equal(closed, true);

  const whole = new AbortController();
  const done = (async function* () { yield 'All of it.'; })();
  let text = '';
  for await (const t of h.guardFastPick({ modelId: 'm', family: 'groq', stream: done }, whole)) text += t;
  assert.equal(text, 'All of it.');
  assert.equal(whole.signal.aborted, false, 'an answer that ended by itself needs no stop');
});

test('empty lines in a coding answer are checked at once', () => {
  const V = require(dist('llm/AnswerValidator.js'));
  const answer = (gap) => `## Approach\nUse a hash map.\n\n## Code\n\`\`\`python\nprint(1)\n\`\`\`\n\n## Dry Run\n${gap}\n| 1 | 2 |\n\n**Complexity**\nO(n) time, O(n) space.\n`;
  const plain = JSON.stringify(V.validateCodingMarkdown(answer('')));
  for (const gap of ['\n'.repeat(400), ' \n'.repeat(400), ' '.repeat(400), '\r\n'.repeat(400)]) {
    const t0 = performance.now();
    const result = V.validateCodingMarkdown(answer(gap));
    const ms = performance.now() - t0;
    assert.ok(ms < 250, `${JSON.stringify(gap.slice(0, 2))}: ${Math.round(ms)} ms (400 empty lines took over 3 s)`);
    assert.equal(JSON.stringify({ ...result, repaired: undefined }), JSON.stringify({ ...JSON.parse(plain), repaired: undefined }));
  }
});
