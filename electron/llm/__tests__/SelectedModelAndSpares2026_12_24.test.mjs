// electron/llm/__tests__/SelectedModelAndSpares2026_12_24.test.mjs
//
// Review 2026-12-24: which model answers, and what a failing one leaves behind.
// Every test runs the real LLMHelper with stubbed provider streams or fetch; no
// request leaves the machine, and nothing here differs between macOS and Windows.
//
//   - Natively selected: a faster spare took over for the rest of the session
//     after one failed turn, or after an answer on another model.
//   - The spare custom endpoint was installed as the selected one while a
//     Natively answer streamed: a second question went to the spare, and a model
//     picked meanwhile was put back.
//   - A failing custom endpoint or Ollama leaves a sentence instead of an answer.
//     It was kept as the last answer, as a meeting recap, as dictated text.
//   - Meeting search told a user of only a custom endpoint or a gateway that no
//     AI provider was configured.
//   - "Transcript" off for cloud providers: the Auto Answer judge's last ladder
//     sent it to Gemini.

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
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-models-'));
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
const SPARE = { id: 'or-1', name: 'My endpoint', curlCommand: CURL, responsePath: '' };
const OTHER = { id: 'x-2', name: 'Other endpoint', curlCommand: CURL, responsePath: '' };
const define = (h, name, value) => Object.defineProperty(h, name, { value, configurable: true, writable: true });
const read = async (stream) => { let t = ''; for await (const c of stream) t += c; return t; };

/** A helper with a Natively key whose provider streams are recorded. */
function helper({ natively = true } = {}) {
  const h = new LLMHelper(undefined, false);
  h.nativelyKey = natively ? 'natively_sk_test' : null;
  h.hasNatively = () => natively;
  h.calls = [];
  h.down = new Set();
  const say = (name, ms) => async function* (...args) {
    const sig = args.find((a) => a instanceof AbortSignal);
    h.calls.push(name);
    if (h.down.has(name)) throw Object.assign(new Error(`${name} HTTP 503`), { status: 503 });
    for (let i = 0; i < 3; i++) { await sleep(ms); if (sig?.aborted) return; yield `${name} `; }
  };
  h.streamWithNatively = say('natively', 30);
  h.streamWithGroq = say('groq', 3);
  h.streamWithCustom = async function* (_m, _c, _i, _s, _sig, provider) {
    yield* say(`custom:${(provider ?? h.customProvider)?.name}`, 3)();
  };
  h.ask = (q = 'What is a B-tree?') => read(h.streamChat(q, undefined, undefined, 'SYS', true, true));
  return h;
}

test('Natively selected answers again once it is back, although the spare is faster', async () => {
  const h = helper();
  define(h, 'groqClient', {});
  h.setModel('natively', []);
  await h.ask();
  h.down.add('natively');
  assert.match(await h.ask(), /^groq/, 'the spare helps out while it is down');
  assert.match(await h.ask(), /^groq/);
  assert.equal(h.calls.at(-1), 'groq', 'and leads while the breaker is open');
  h.down.clear();
  h.textHealth.get('natively').openUntil = 0; // 30 s later
  for (let i = 0; i < 3; i++) assert.match(await h.ask(), /^natively/);
});

test('coming from another model, Natively answers from its first turn on', async () => {
  const h = helper();
  h.setModel('or-1', [SPARE]);
  assert.match(await h.ask(), /^custom:My endpoint/);
  h.setModel('natively', [SPARE]);
  for (let i = 0; i < 3; i++) assert.match(await h.ask(), /^natively/);
});

test('a second question while a Natively answer streams goes to Natively too', async () => {
  const h = helper();
  h.setModel('natively', [SPARE, OTHER]);
  const first = h.ask('first');
  await sleep(40);
  assert.equal(h.customProvider, null, 'the spare is not the selected endpoint');
  assert.match(await h.ask('second'), /^natively/);
  assert.match(await first, /^natively/);
  assert.deepEqual(h.calls, ['natively', 'natively']);
});

test('a model picked while an answer streams stays picked', async () => {
  const h = helper();
  h.setModel('natively', [SPARE, OTHER]);
  const first = h.ask('first');
  await sleep(40);
  h.setModel('x-2', [SPARE, OTHER]);
  await first;
  assert.equal(h.customProvider?.name, 'Other endpoint');
  assert.match(await h.ask('second'), /^custom:Other endpoint/);
});

test('the spare still answers when Natively fails, and with its own endpoint', async () => {
  const h = helper();
  h.setModel('natively', [SPARE]);
  h.down.add('natively');
  assert.match(await h.ask(), /^custom:My endpoint/);
  assert.equal(h.customProvider, null);
});

test('a custom endpoint picked after Natively gets its own time limit, not the Natively one', () => {
  const h = helper();
  h.setModel('natively', [SPARE]);
  assert.equal(h.isUsingNativelyServerCascade(), true);
  h.setModel('or-1', [SPARE]);
  assert.equal(h.isUsingNativelyServerCascade(), false);
  assert.equal(h.isUsingUserEndpoint(), true);
  assert.equal(h.performanceIdentity(false).route, 'user_endpoint');
});

// ── what a failed answer leaves behind ─────────────────────────────────────

const failing = (setup) => {
  const h = new LLMHelper(undefined, false);
  h.nativelyKey = null;
  h.hasNatively = () => false;
  setup(h);
  return h;
};
const FAILURES = [
  ['custom endpoint, HTTP 503', (h) => h.setModel('or-1', [SPARE]), async () => new Response('busy', { status: 503 }), 'Error: Custom Provider returned HTTP 503'],
  ['custom endpoint, no connection', (h) => h.setModel('or-1', [SPARE]), async () => { throw new TypeError('fetch failed'); }, 'Error streaming from custom provider.'],
  ['Ollama stopped', (h) => { h.useOllama = true; h.ollamaModel = 'qwen3:8b'; }, async () => { throw new TypeError('fetch failed'); }, 'Error: Failed to stream from Ollama (fetch failed).'],
];

for (const [label, setup, fetchStub, sentence] of FAILURES) {
  test(`${label}: the user sees why, and it is not kept as an answer`, async () => {
    globalThis.fetch = fetchStub;
    const h = failing(setup);
    assert.equal(await h.ask?.() ?? await read(h.streamChat('q', undefined, undefined, 'SYS', true, true)), sentence);

    const { SessionTracker } = require(dist('SessionTracker.js'));
    const session = new SessionTracker();
    session.addTranscript({ speaker: 'user', text: 'What is a B-tree?', timestamp: Date.now(), final: true });
    assert.equal(session.addAssistantMessage(sentence, undefined, 'manual_chat'), false);
    session.logUsage?.('chat', 'What is a B-tree?', sentence);
    session.pushUsage({ type: 'chat', timestamp: Date.now(), question: 'What is a B-tree?', answer: sentence, source: 'manual_chat' });
    assert.equal(session.getRecentManualTurn(), null, 'and not read back into the next prompt');
    assert.doesNotMatch(session.getFormattedContext(120), /Error/);

    const { recordAnswerSummary } = require(dist('context-intelligence/question/conversation-state-store.js'));
    assert.equal(recordAnswerSummary(`failed-${label}`, sentence, undefined, 'What is a B-tree?'), null);

    const { ConversationMemoryService } = require(dist('intelligence/ConversationMemoryService.js'));
    const memory = new ConversationMemoryService();
    memory.record({ sessionId: 's', userMessage: 'What is a B-tree?', assistantAnswer: sentence, timestamp: Date.now() });
    assert.equal(memory.getLastAssistantAnswer('s'), null);

    const { acceptRepairedAnswer } = require(dist('llm/repairAcceptance.js'));
    const original = 'My last project was the billing service at Acme. I built it in Go with Postgres.';
    assert.equal(acceptRepairedAnswer({ original, repaired: sentence, stillInvalid: false }).accepted, false, 'nor put in place of a good answer');
  });

  test(`${label}: a caller that keeps the text gets an error instead`, async () => {
    globalThis.fetch = fetchStub;
    await assert.rejects(failing(setup).chat('hello', undefined, undefined, 'SYS', true, true), new RegExp(sentence.slice(0, 30)));

    const { formatDictation } = require(dist('services/dictation/dictationFormatter.js'));
    const h = failing(setup);
    const spoken = 'um please send the quarterly report to Anna by Friday and copy Tom on it as well okay';
    const typed = await formatDictation(spoken, (system, user) => h.chat(user, undefined, undefined, system, true, true));
    assert.equal(typed.text, spoken, 'the dictated words, not the error');

    const { RecapLLM } = require(dist('llm/RecapLLM.js'));
    assert.equal(await new RecapLLM(failing(setup)).generate('[THEM]: we ship on 12 January'), '', 'the recap is tried again later');
  });
}

test('a real answer about errors is kept', () => {
  const { isProviderTransportError } = require(dist('llm/answerPolish.js'));
  for (const text of [
    'Error handling in Go uses explicit returns.',
    'We returned HTTP 503 from the gateway: "Error: Custom Provider returned HTTP 503" was in the log.',
    'The custom provider returned HTTP 200 quickly.',
  ]) assert.equal(isProviderTransportError(text), false, text);
});

// ── meeting search ─────────────────────────────────────────────────────────

test('meeting search answers on the user\'s own endpoint when that is all there is', async () => {
  const h = helper({ natively: false });
  h.setModel('or-1', [SPARE]);
  assert.match(await read(h.streamChatWithGemini('What did we decide?', undefined, undefined, true)), /^custom:My endpoint/);

  const gateway = helper({ natively: false });
  gateway.streamWithOpenRouter = async function* () { yield 'openrouter answer'; };
  define(gateway, 'openrouterClient', {});
  gateway.setModel('openrouter/some/model', []);
  assert.equal(await read(gateway.streamChatWithGemini('What did we decide?', undefined, undefined, true)), 'openrouter answer');
});

test('meeting search: a key that has a place there keeps it, and an answer cut off is reported', async () => {
  const h = helper({ natively: false });
  define(h, 'groqClient', {});
  h.setModel('or-1', [SPARE]);
  assert.match(await read(h.streamChatWithGemini('q', undefined, undefined, true)), /^groq/);

  const cut = helper({ natively: false });
  cut.setModel('or-1', [SPARE]);
  cut.streamWithCustom = async function* () { yield 'We decided to '; throw new Error('socket hang up'); };
  const outcome = {};
  assert.equal(await read(cut.streamChatWithGemini('q', undefined, undefined, true, undefined, outcome)), 'We decided to ');
  assert.equal(outcome.incomplete, true);
});

test('meeting search: the own endpoint is tried again like any other, and its reason is shown when it stays down', async () => {
  let requests = 0;
  globalThis.fetch = async () => { requests++; return requests < 2 ? new Response('busy', { status: 503 }) : new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: 'We ship on Friday.' } }] })}\n\n`, { status: 200 }); };
  const asked = () => read(failing((h) => h.setModel('or-1', [SPARE])).streamChatWithGemini('q', undefined, undefined, true));
  assert.equal(await asked(), 'We ship on Friday.');
  globalThis.fetch = async () => new Response('no', { status: 401 });
  assert.equal(await asked(), 'Error: Custom Provider returned HTTP 401');
});

test('meeting search without any AI still says so', async () => {
  const h = helper({ natively: false });
  h.setModel('natively', []);
  assert.match(await read(h.streamChatWithGemini('q', undefined, undefined, true)), /^No AI provider/);
});

test('the search prompt takes the question and the transcript as they are', () => {
  const { buildRAGPrompt } = require(dist('rag/prompts.js'));
  const question = "What does $& do, and $' or $$?";
  const transcript = 'THEM: we fill in {query} and {context} by hand, it costs $$5.';
  const prompt = buildRAGPrompt(question, transcript, 'meeting');
  assert.ok(prompt.includes(`USER QUESTION: ${question}`));
  assert.ok(prompt.includes(transcript));
});

// ── the Transcript switch ──────────────────────────────────────────────────

test('"Transcript" off for cloud providers: the Auto Answer judge sends it nowhere', async () => {
  const { SettingsManager } = require(dist('services/SettingsManager.js'));
  const settings = SettingsManager.getInstance();
  const h = failing(() => {});
  const sent = [];
  define(h, 'client', { models: { generateContent: async (req) => { sent.push(JSON.stringify(req.contents)); return { text: '{"answer":true}' }; } } });
  const prompt = 'THEM: tell me about your last project\nIs this a question for the user? JSON only.';
  try {
    settings.set('providerDataScopes', { transcript: false });
    await assert.rejects(h.generateJudgeVerdict(prompt), /privacy setting/);
    assert.deepEqual(sent, []);
    settings.set('providerDataScopes', {});
    assert.equal(await h.generateJudgeVerdict(prompt), '{"answer":true}');
    assert.equal(sent.length, 1);
  } finally {
    settings.set('providerDataScopes', {});
  }
});
