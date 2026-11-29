// A Gemini stream that stopped partway (2026-11-29).
//
// A Windows 3.2.0 user on gemini-3.5-flash-lite: "the gemini response was
// cutting off, it kept saying json segment". @google/genai throws a bare
// "Incomplete JSON segment at the end" when the SSE body ends cleanly inside an
// event, and a bare "terminated" when the connection drops, and every answer
// surface printed those words as the reason. These tests pin, with the REAL
// SDK against a local SSE server:
//   - which endings produce which error (a body ended mid-event, a mid-stream
//     503 split across two reads that the SDK cannot recognise, a dropped
//     socket);
//   - that streamWithGeminiModel, fed by the real SDK, turns them into
//     GeminiStreamCutError;
//   - that Direct Assist says "Gemini stopped before finishing" with no SDK
//     words under it, the chat paths show our sentence, and the fallback
//     engine retries it before the first token.
//
// Run under the Electron ABI:
//   ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron --test <file>

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const dist = (p) => pathToFileURL(path.resolve(root, 'dist-electron/electron', p)).href;
const src = (p) => pathToFileURL(path.resolve(root, 'src/lib', p)).href;

const cut = await import(dist('llm/geminiStreamCut.js'));
const { LLMHelper } = await import(dist('LLMHelper.js'));
const directAssist = await import(dist('direct-assist/index.js'));
const { classifyStreamError } = await import(dist('llm/streamFallbackEngine.js'));
const { chatFailureFromError } = await import(src('chatFailure.mjs'));
const { directAssistNoticeView } = await import(src('directAssistFailure.mjs'));
const { GoogleGenAI } = createRequire(path.join(root, 'package.json'))('@google/genai');

// ── the real SDK against a local SSE server ─────────────────────────────────

const event = (text) => `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text }] } }] })}\r\n\r\n`;

// Each step goes out in its own network read: the SDK's error detection
// depends on read boundaries, so the gaps are generous for slow CI runners.
const GAP_MS = 60;

/** A real GoogleGenAI client against a local server that sends two whole
 *  events and then `ending(res)`. */
async function fakeGemini(ending) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(event('Hello '));
    res.write(event('world, '));
    setTimeout(() => ending(res), GAP_MS);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const client = new GoogleGenAI({
    apiKey: 'test-key',
    httpOptions: { apiVersion: 'v1alpha', baseUrl: `http://127.0.0.1:${server.address().port}` },
  });
  return { client, close: () => server.close() };
}

/** What the SDK itself throws for `ending`. */
async function sdkAgainst(ending) {
  const { client, close } = await fakeGemini(ending);
  let text = '';
  try {
    const stream = await client.models.generateContentStream({ model: 'gemini-3.5-flash-lite', contents: [{ text: 'hi' }] });
    for await (const chunk of stream) text += chunk.text ?? '';
    return { text, error: null };
  } catch (error) {
    return { text, error };
  } finally {
    close();
  }
}

const endsMidEvent = (res) => {
  res.write('data: {"candidates": [{"content": {"parts": [{"text": "par');
  res.end();
};

test('a body that ends cleanly inside an event: the SDK throws its bare parser error', async () => {
  const { text, error } = await sdkAgainst(endsMidEvent);
  assert.equal(text, 'Hello world, ', 'the words before the cut were delivered');
  assert.equal(error?.message, 'Incomplete JSON segment at the end');
  assert.equal(cut.isGeminiSdkStreamCut(error), true);
});

test('a mid-stream 503 split across two reads comes out as the same parser error', async () => {
  const { error } = await sdkAgainst((res) => {
    res.write('{"error": {"code": 503, "message": "overl');
    setTimeout(() => res.end('oaded", "status": "UNAVAILABLE"}}\n'), GAP_MS);
  });
  assert.equal(error?.message, 'Incomplete JSON segment at the end');
  assert.equal(error?.status, undefined, 'the SDK has lost the status');
  assert.equal(cut.isGeminiSdkStreamCut(error), true);
});

test('a mid-stream 503 in one read stays a real ApiError and is not treated as a cut', async () => {
  const { error } = await sdkAgainst((res) => {
    res.end('{"error": {"code": 503, "message": "overloaded", "status": "UNAVAILABLE"}}\n');
  });
  assert.equal(error?.name, 'ApiError');
  assert.equal(error?.status, 503);
  assert.equal(cut.isGeminiSdkStreamCut(error), false);
});

test('a dropped connection: the SDK throws a bare "terminated", also a cut', async () => {
  const { text, error } = await sdkAgainst((res) => {
    res.write('data: {"candidates": [{"content": {"parts": [{"text": "par');
    setTimeout(() => res.destroy(), GAP_MS);
  });
  assert.equal(text, 'Hello world, ');
  assert.equal(error?.name, 'TypeError');
  assert.equal(error?.message, 'terminated');
  assert.equal(cut.isGeminiSdkStreamCut(error), true);
});

test('only the bare SDK errors are a cut', () => {
  assert.equal(cut.isGeminiSdkStreamCut(new Error('Incomplete JSON segment at the end')), true);
  assert.equal(cut.isGeminiSdkStreamCut(new TypeError('terminated')), true);
  assert.equal(cut.isGeminiSdkStreamCut(new TypeError('Cannot read properties of undefined')), false);
  assert.equal(cut.isGeminiSdkStreamCut(new Error('terminated')), false);
  assert.equal(cut.isGeminiSdkStreamCut(Object.assign(new Error('Incomplete JSON segment at the end'), { name: 'ApiError' })), false);
  assert.equal(cut.isGeminiSdkStreamCut(new Error('fetch failed')), false);
  assert.equal(cut.isGeminiSdkStreamCut('Incomplete JSON segment at the end'), false);
  assert.equal(cut.isGeminiSdkStreamCut(null), false);
});

// ── streamWithGeminiModel ───────────────────────────────────────────────────

// Same minimal `this` as GeminiAbortPropagation.test.mjs: the real compiled
// method body runs, with only the fields it reads.
function geminiStream(streamFactory) {
  return geminiStreamWith({ models: { generateContentStream: async () => streamFactory() } });
}

function geminiStreamWith(client) {
  const ctx = {
    isLocalOnlyMode: false,
    client,
    assertOutboundScopes: () => {},
    rateLimiters: { gemini: { acquire: async () => {} } },
    geminiPromptCache: { getCachedOrWarmInBackground: () => null, invalidate: () => {} },
    processImage: async () => ({ mimeType: 'image/png', data: '' }),
  };
  return LLMHelper.prototype.streamWithGeminiModel.apply(ctx, ['hi', 'gemini-3.5-flash-lite', undefined, undefined, undefined, 0]);
}

async function drain(generator) {
  const out = [];
  try {
    for await (const t of generator) out.push(t);
    return { out, error: null };
  } catch (error) {
    return { out, error };
  }
}

test('streamWithGeminiModel turns the SDK cut into GeminiStreamCutError after the words it had', async () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    const { out, error } = await drain(geminiStream(async function* () {
      yield { text: 'Hello ' };
      yield { text: 'world' };
      throw new Error('Incomplete JSON segment at the end');
    }));
    assert.deepEqual(out, ['Hello ', 'world']);
    assert.equal(error?.name, 'GeminiStreamCutError');
    assert.equal(error?.message, cut.GEMINI_STREAM_CUT_MESSAGE);
    assert.equal(error?.retryable, true);
    assert.doesNotMatch(error.message, /json|segment/i);
  } finally {
    console.warn = originalWarn;
  }
  assert.ok(
    warnings.some((line) => line.includes('[LLMHelper] Gemini stream cut partway (model=gemini-3.5-flash-lite, chunks=2)')),
    `logged: ${warnings.join(' | ')}`,
  );
});

test('streamWithGeminiModel passes every other stream error through unchanged', async () => {
  const apiError = Object.assign(new Error('got status: UNAVAILABLE.'), { name: 'ApiError', status: 503 });
  const { error } = await drain(geminiStream(async function* () {
    yield { text: 'Hello' };
    throw apiError;
  }));
  assert.equal(error, apiError);
});

test('the real SDK through streamWithGeminiModel: the answer so far, then GeminiStreamCutError', async () => {
  for (const [label, ending] of [
    ['ended mid-event', endsMidEvent],
    ['socket dropped', (res) => { res.write('data: {"candidates": [{"content": {"parts'); setTimeout(() => res.destroy(), GAP_MS); }],
  ]) {
    const { client, close } = await fakeGemini(ending);
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      const { out, error } = await drain(geminiStreamWith(client));
      assert.equal(out.join(''), 'Hello world, ', label);
      assert.equal(error?.name, 'GeminiStreamCutError', `${label}: ${error?.message}`);
    } finally {
      console.warn = originalWarn;
      close();
    }
  }
});

// ── what each surface makes of it ───────────────────────────────────────────

test('before the first token the fallback engine retries the cut, then moves on', () => {
  // The engine backs off and retries every class except these four, which
  // demote the provider instead (streamFallbackEngine, pre-commit branch).
  const cls = classifyStreamError(new cut.GeminiStreamCutError(), false);
  assert.ok(!['auth', 'model_gone', 'no_vision', 'payload'].includes(cls), `classified as ${cls}`);
});

test('Direct Assist sorts the cut as INCOMPLETE_STREAM and adds no SDK words', () => {
  const normalized = directAssist.normalizeDirectAssistError(new cut.GeminiStreamCutError());
  assert.equal(normalized.code, 'INCOMPLETE_STREAM');
  assert.equal(normalized.retryable, true);
  assert.deepEqual({ ...directAssist.describeDirectAssistFailure(new cut.GeminiStreamCutError()) }, {});
});

test('a Direct Assist answer that breaks off ends as a partial INCOMPLETE_STREAM, words kept', async () => {
  const transport = {
    async *streamDirectAssist() {
      yield 'The first half of the answer';
      throw new cut.GeminiStreamCutError();
    },
  };
  const service = new directAssist.DirectAssistService(transport, {
    timerScheduler: { set: () => ({}), clear: () => {} },
    sleep: async () => {},
  });
  const events = [];
  for await (const e of service.stream({
    requestId: 'gemini-cut-1',
    source: 'typed',
    selection: { provider: 'gemini', model: 'gemini-3.5-flash-lite' },
    currentRequest: 'What should I say next?',
  })) events.push(e);
  assert.deepEqual(events.filter((e) => e.type === 'delta').map((e) => e.text), ['The first half of the answer']);
  const terminal = events.at(-1);
  assert.equal(terminal.type, 'error');
  assert.equal(terminal.partial, true);
  assert.equal(terminal.error.code, 'INCOMPLETE_STREAM');
  assert.equal('detail' in terminal.error, false);
});

test('a Direct Assist rung cut before its first word moves on, and the hop shows no SDK words', async () => {
  const transport = {
    listDirectAssistRungs: () => ([
      { provider: 'gemini', model: 'gemini-3.5-flash-lite', priority: 0, isFallback: false },
      { provider: 'openai', model: 'gpt-6', priority: 1, isFallback: true },
    ]),
    async *streamDirectAssist(_request, _signal, rung) {
      if (rung.priority === 0) throw new cut.GeminiStreamCutError();
      yield 'answer from the fallback';
    },
  };
  const service = new directAssist.DirectAssistService(transport, {
    timerScheduler: { set: () => ({}), clear: () => {} },
    sleep: async () => {},
  });
  const events = [];
  for await (const e of service.stream({
    requestId: 'gemini-cut-2',
    source: 'typed',
    selection: { provider: 'gemini', model: 'gemini-3.5-flash-lite' },
    currentRequest: 'What should I say next?',
  })) events.push(e);
  const [hop] = events.filter((e) => e.type === 'provider_switch');
  assert.ok(hop, 'the ladder moved on');
  assert.equal(hop.reason, 'INCOMPLETE_STREAM');
  assert.equal('detail' in hop, false);
  assert.doesNotMatch(JSON.stringify(events), /json|segment|terminated/i);
  assert.equal(events.at(-1).type, 'done');
});

test('the overlay says "Answer cut off / Gemini stopped before finishing" for that failure', () => {
  const view = directAssistNoticeView({
    failure: { provider: 'Gemini', code: 'INCOMPLETE_STREAM', partial: true },
    ended: true,
  });
  assert.equal(view.tone, 'cutoff');
  assert.equal(view.headline, 'Answer cut off');
  assert.deepEqual(view.rows, [{ text: 'Gemini stopped before finishing' }]);
  assert.doesNotMatch(JSON.stringify(view), /json|segment/i);
});

test('the chat and What to Answer paths show our sentence, not the SDK one', () => {
  const before = chatFailureFromError(new Error('Incomplete JSON segment at the end'), { provider: 'Gemini' });
  assert.equal(before.message, 'Incomplete JSON segment at the end.', 'what users saw before this fix');

  const after = chatFailureFromError(new cut.GeminiStreamCutError(), { provider: 'Gemini' });
  assert.equal(after.code, 'CHAT_ERROR');
  assert.equal(after.message, cut.GEMINI_STREAM_CUT_MESSAGE);
});
