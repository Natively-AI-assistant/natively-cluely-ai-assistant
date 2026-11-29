// The Gemini text cascade answers with the Gemini model the user picked
// (2026-11-29).
//
// Live: gemini-3.5-flash-lite selected, Direct Assist off, a typed question.
// The answer came from gemini-3.1-flash-lite. The cascade only knew its three
// fixed rungs, so any other Gemini model fell through to the full ladder and
// the selection was silently ignored. These run the REAL cascade with stubbed
// model streams.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { LLMHelper, GEMINI_TEXT_TTFT_MS } = require(path.resolve(__dirname, '../../../dist-electron/electron/LLMHelper.js'));

const LITE = 'gemini-3.1-flash-lite';
const FLASH = 'gemini-3.8-flash';
const PRO = 'gemini-3.1-pro-preview';
const PICKED = 'gemini-3.5-flash-lite';

/** `fail` lists models whose stream throws before any word. */
function cascadeHelper(currentModelId, { fail = [], health = new Map() } = {}) {
  const h = Object.create(LLMHelper.prototype);
  const calls = [];
  Object.assign(h, {
    client: {}, currentModelId, textHealth: health,
    async *streamWithGeminiModel(_msg, model) {
      calls.push(model);
      if (fail.includes(model)) throw Object.assign(new Error('got status: UNAVAILABLE.'), { status: 503 });
      yield `answer from ${model}`;
    },
  });
  return { h, calls };
}

async function collect(gen) { let out = ''; for await (const c of gen) out += c; return out; }

test('a Gemini model outside the fixed rungs answers first', async () => {
  const { h, calls } = cascadeHelper(PICKED);
  const out = await collect(h.streamGeminiTextCascade('q', undefined, 'sys', undefined));
  assert.equal(out, `answer from ${PICKED}`);
  assert.deepEqual(calls, [PICKED]);
});

test('when the picked model fails before its first word, the full ladder is behind it', async () => {
  const { h, calls } = cascadeHelper(PICKED, { fail: [PICKED] });
  const out = await collect(h.streamGeminiTextCascade('q', undefined, 'sys', undefined));
  assert.equal(out, `answer from ${LITE}`);
  assert.equal(calls[0], PICKED);
  assert.ok(calls.includes(LITE));
});

test('a faster measured ladder rung does not jump ahead of the pick', async () => {
  const health = new Map([
    [`gemini_selected:${PICKED}`, { ttftEma: 4000, openUntil: 0 }],
    ['gemini_flash_lite', { ttftEma: 300, openUntil: 0 }],
  ]);
  const { h, calls } = cascadeHelper(PICKED, { health });
  await collect(h.streamGeminiTextCascade('q', undefined, 'sys', undefined));
  assert.equal(calls[0], PICKED);
});

test('a pick whose breaker is open goes to the back, so a dead model is not retried first', async () => {
  const health = new Map([[`gemini_selected:${PICKED}`, { openUntil: Date.now() + 60_000 }]]);
  const { h, calls } = cascadeHelper(PICKED, { health });
  const out = await collect(h.streamGeminiTextCascade('q', undefined, 'sys', undefined));
  assert.equal(out, `answer from ${LITE}`);
  assert.deepEqual(calls, [LITE]);
});

test('the three fixed rungs keep their old order', async () => {
  for (const [selected, first] of [[LITE, LITE], [FLASH, FLASH], [PRO, PRO]]) {
    const { h, calls } = cascadeHelper(selected);
    await collect(h.streamGeminiTextCascade('q', undefined, 'sys', undefined));
    assert.deepEqual(calls, [first], selected);
  }
});

test('a non-Gemini selection that fell through to Gemini still starts at flash-lite', async () => {
  for (const selected of ['claude-sonnet-5-5', 'litellm/claude-sonnet-4-6', 'openrouter/google/gemini-3.5-flash', 'ninerouter/gemini/gemini-3.6-flash', '']) {
    const { h, calls } = cascadeHelper(selected);
    await collect(h.streamGeminiTextCascade('q', undefined, 'sys', undefined));
    assert.deepEqual(calls, [LITE], selected || '(none)');
  }
});

test('a picked lite model gets the flash first-token budget, not flash-lite\'s 2.5 s', async () => {
  // Live: gemini-3.5-flash-lite took 2.2 s to its headers; at 2.5 s its first
  // try was aborted. A pick that answers at 3 s is used, with no retry.
  const h = Object.create(LLMHelper.prototype);
  const calls = [];
  Object.assign(h, {
    client: {}, currentModelId: PICKED, textHealth: new Map(),
    async *streamWithGeminiModel(_msg, model, _imgs, _sys, signal) {
      calls.push(model);
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, 3000);
        signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }, { once: true });
      });
      yield `answer from ${model}`;
    },
  });
  assert.ok(GEMINI_TEXT_TTFT_MS.flash > 3000);
  const out = await collect(h.streamGeminiTextCascade('q', undefined, 'sys', undefined));
  assert.equal(out, `answer from ${PICKED}`);
  assert.deepEqual(calls, [PICKED]);
});
