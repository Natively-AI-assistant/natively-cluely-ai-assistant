// How long a model of the user's own Ollama stays in memory because of Natively.
//
// The first request of a session said keep_alive -1, which Ollama takes as "for ever", and
// so did every request after it, also the ones to a second model that reads screenshots. Only
// choosing another model took it back. A model of 5 to 9 GB stayed in memory after the
// meeting, for as long as the app was open; with Ollama running by itself, also after
// Natively had quit. It is now held for a meeting, given back five minutes after it, and at
// once when the app quits or another model is chosen.
//
// A stand-in server on a port of its own takes the requests: no model, no real Ollama.

import { test, describe, before, after, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

const { OllamaHold } = await import('../../../dist-electron/electron/llm/ollamaHold.js');
const { LLMHelper } = await import('../../../dist-electron/electron/LLMHelper.js');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const MINUTE = 60_000;
const URL_A = 'http://127.0.0.1:1';

describe('OllamaHold', () => {
  let gone, hold;
  beforeEach(() => { mock.timers.enable({ apis: ['setTimeout', 'Date'] }); gone = []; hold = new OllamaHold(async (url, model) => { gone.push(`${url} ${model}`); }); });
  afterEach(() => mock.timers.reset());

  test('outside a meeting a model stays as long as Ollama keeps any model', () => {
    assert.equal(hold.keepAliveFor(URL_A, 'qwen3:8b'), '5m');
    assert.equal(hold.holds('qwen3:8b'), false);
  });

  test('in a meeting it stays, however long nobody asks, but never for ever', () => {
    hold.meetingStarted();
    const keep = hold.keepAliveFor(URL_A, 'qwen3:8b');
    assert.match(String(keep), /^\d+h$/);
    assert.ok(parseInt(keep) >= 3 && parseInt(keep) <= 6, 'longer than a meeting; ends by itself if the app is killed');
    assert.equal(hold.holds('qwen3:8b'), true);
    mock.timers.tick(180 * MINUTE);
    assert.deepEqual(gone, []);
  });

  test('five minutes after the meeting every held model is given back, the one for screenshots too', () => {
    hold.meetingStarted();
    hold.keepAliveFor(URL_A, 'qwen3:8b'); hold.keepAliveFor(URL_A, 'llava:7b');
    hold.meetingEnded();
    mock.timers.tick(4 * MINUTE);
    assert.deepEqual(gone, [], 'a question right after the meeting does not wait for the model');
    mock.timers.tick(2 * MINUTE);
    assert.deepEqual(gone, [`${URL_A} qwen3:8b`, `${URL_A} llava:7b`]);
    assert.equal(hold.holds('qwen3:8b'), false);
  });

  test('a model asked again after the meeting (its summary) has Ollama\'s own five minutes from then', () => {
    hold.meetingStarted(); hold.keepAliveFor(URL_A, 'qwen3:8b'); hold.meetingEnded();
    mock.timers.tick(3 * MINUTE);
    assert.equal(hold.keepAliveFor(URL_A, 'qwen3:8b'), '5m');
    mock.timers.tick(10 * MINUTE);
    assert.deepEqual(gone, [], 'not cut off in the middle of a summary');
  });

  test('the next meeting within five minutes keeps it', () => {
    hold.meetingStarted(); hold.keepAliveFor(URL_A, 'qwen3:8b'); hold.meetingEnded();
    mock.timers.tick(4 * MINUTE); hold.meetingStarted(); mock.timers.tick(30 * MINUTE);
    assert.deepEqual(gone, []);
    assert.equal(hold.holds('qwen3:8b'), true);
  });

  test('given back at once when asked, each at the address it was loaded at; a failure is no error', async () => {
    hold.meetingStarted(); hold.keepAliveFor(URL_A, 'qwen3:8b'); hold.keepAliveFor('http://127.0.0.1:2', 'llava:7b');
    await hold.releaseNow();
    assert.deepEqual(gone, [`${URL_A} qwen3:8b`, 'http://127.0.0.1:2 llava:7b']);
    await hold.releaseNow();
    assert.equal(gone.length, 2, 'nothing left');
    const broken = new OllamaHold(async () => { throw new Error('refused'); });
    broken.meetingStarted(); broken.keepAliveFor(URL_A, 'x');
    await broken.releaseNow();
  });

  test('no timer when nothing is held', () => {
    hold.meetingStarted(); hold.meetingEnded();
    assert.equal(hold.waiting, false);
  });
});

describe('the requests themselves', () => {
  let server, url; const seen = [];
  before(async () => {
    server = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { const body = JSON.parse(b || '{}'); seen.push(body); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ message: { content: 'ok' }, done: true }) + '\n'); }); });
    await new Promise((r) => server.listen(0, '127.0.0.1', r)); url = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  beforeEach(() => { seen.length = 0; });

  const helper = () => Object.assign(Object.create(LLMHelper.prototype), {
    useOllama: true, ollamaModel: 'qwen3:8b', ollamaUrl: url, currentModelId: 'x', isLocalOnlyMode: false, customProvider: null, activeCurlProvider: null, isProviderDisabled: () => false,
    _prewarmedKeys: new Set(), getPromptTier: () => 'standard', resolveLocalSystemPrompt: (p) => p, injectLanguageInstruction: (p) => p, assertOutboundScopes() {}, ensureOllamaModelSelected: async () => false, ollamaVisionCache: new Map(),
  });
  const wait = async (n) => { for (let i = 0; i < 100 && seen.length < n; i++) await new Promise((r) => setTimeout(r, 10)); };

  test('chosen outside a meeting: loaded, not held; in a meeting: held; quitting: given back', async () => {
    const h = helper();
    await h.prewarmPromptCache();
    assert.equal(seen[0].keep_alive, '5m');
    await h.meetingStarted();
    assert.match(seen[1].keep_alive, /h$/);
    await h.prewarmPromptCache();
    assert.equal(seen.length, 2, 'held: nothing to load');
    assert.equal(h.holdsOllamaModel(), true);
    await h.releaseOllamaModels();
    assert.deepEqual(seen[2], { model: 'qwen3:8b', messages: [], keep_alive: 0 });
    assert.equal(h.holdsOllamaModel(), false);
  });

  test('another model chosen in a meeting: the first one is given back', async () => {
    const h = helper();
    await h.meetingStarted();
    h.setModel('gemini-3.7-flash', []);
    await wait(2);
    assert.deepEqual(seen[1], { model: 'qwen3:8b', messages: [], keep_alive: 0 });
  });

  test('a meeting with another provider asks Ollama nothing', async () => {
    const h = helper(); h.useOllama = false;
    await h.meetingStarted(); h.meetingEnded();
    assert.equal(seen.length, 0);
    assert.equal(h.holdsOllamaModel(), false);
  });
});

describe('main.ts', () => {
  const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
  const ipc = fs.readFileSync(path.join(root, 'electron/ipcHandlers.ts'), 'utf8');

  test('tells it of the start and the end of a meeting', () => {
    assert.match(main, /getLLMHelper\(\)\??\.meetingStarted\(\)/);
    const end = main.slice(main.indexOf("this.tellSpeechPreloader('meetingEnded')"));
    assert.match(end.slice(0, 900), /getLLMHelper\(\)\??\.meetingEnded\(\)/);
  });

  test('quits after the model is given back, and at once when none is held', async () => {
    const source = main.slice(main.indexOf('let localEmbeddingQuitDrainStarted = false;'), main.indexOf('app.on("before-quit"'));
    const { code } = transformSync(source, { loader: 'ts', target: 'es2022' });
    const fakes = {
      './rag/providers/LocalEmbeddingProvider': { LocalEmbeddingProvider: { hasInFlightWorkForQuit: () => false, shutdownAllForQuit: async () => [] } },
      './utils/onnxWorkerShutdown': { liveOnnxWorkerCount: () => 0, retireAllOnnxWorkers: async () => ({ asked: 0, stillAlive: 0 }) },
      './services/StealthKeyboardManager': { StealthKeyboardManager: { getInstance: () => ({ stopForQuit() {} }) } },
    };
    for (const holds of [true, false]) {
      const order = [];
      const llm = { holdsOllamaModel: () => holds, releaseOllamaModels: async () => { await null; order.push('given back'); } };
      const defer = new Function('require', 'app', 'appState', 'console', `${code}; return deferQuitForLocalEmbeddingDrain;`)(
        (id) => fakes[id], { quit: () => order.push('quit') }, { setQuitting() {}, processingHelper: { getLLMHelper: () => llm } }, { log() {}, warn() {} });
      let prevented = 0;
      assert.equal(defer({ preventDefault: () => { prevented++; } }), holds);
      for (let i = 0; i < 20; i++) await null;
      assert.equal(prevented, holds ? 1 : 0);
      assert.deepEqual(order, holds ? ['given back', 'quit'] : []);
    }
  });

  test('no model is loaded at the start of the app or by a change of mode, only for a meeting or when chosen', () => {
    const restored = main.slice(main.indexOf("Knowledge mode restored from settings"));
    assert.match(restored.slice(0, 900), /!llmHelper\.isUsingOllama\(\)/);
    const mode = ipc.slice(ipc.indexOf('mode reference prewarm failed (non-fatal)'));
    assert.match(mode.slice(0, 500), /getIsMeetingActive\(\)/);
  });
});
