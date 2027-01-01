// A pause the shortened stall guard cut off must not be cut off again (2026-12-24).
//
// After five smooth answers the wait for the next piece of text goes from 8 s to
// 2.5 s. An answer with a 3 s pause then lost its end, and since a cut pause is
// not recorded as a gap, the wait stayed at 2.5 s and every later answer with
// such a pause was cut too. A model that was never used even started at 2.5 s
// when ANOTHER model of the same provider had streamed smoothly.
//
// Real hooks, real store, real race; the clock is stepped, nothing waits.
//
// Platform: pure logic on timings, identical on macOS and Windows.

import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const dist = (p) => path.join(__dirname, '../../../dist-electron/electron', p);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-guard-'));
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: { app: { isReady: () => true, getPath: () => userData, getVersion: () => '0.0.0-test' }, safeStorage: { isEncryptionAvailable: () => false } },
};

const { raceStreamWithDeadline } = require(dist('llm/liveDeadlines.js'));
const { performanceHooks } = require(dist('llm/performance/wiring.js'));
const { ProviderPerformanceStore, __setProviderPerformanceStore } = require(dist('llm/performance/ProviderPerformanceStore.js'));
const { RuntimeSignals, __setRuntimeSignals } = require(dist('llm/performance/runtimeSignals.js'));

let network;
beforeEach(() => {
  network = { id: 'home', interfaceClass: 'wifi', offline: false };
  __setProviderPerformanceStore(new ProviderPerformanceStore({ ephemeral: true }));
  __setRuntimeSignals(new RuntimeSignals({ readNetwork: () => network }));
});
afterEach(() => { mock.timers.reset(); __setProviderPerformanceStore(null); __setRuntimeSignals(null); });

const hooksFor = (modelId, providerId = 'gemini') => performanceHooks({
  llmHelper: { performanceIdentity: () => ({ providerId, modelId, route: 'default_provider' }) }, hasImages: false, inputTokens: 500,
});
const ended = (reason, gaps = [80, 90, 100]) => ({
  ttftMs: 600, totalMs: 2_000, interChunkGapsMs: gaps, chunkCount: 4, outputChars: 400, reason, firstUsefulBudgetMs: 8_000, interTokenStallMs: 8_000, speculative: false,
});
/** Finished answers of one model; the first of a session counts as a cold start, so one more than asked. */
const smooth = (modelId, answers = 5) => { for (let i = 0; i <= answers; i++) hooksFor(modelId).observe(ended('done')); };
const guard = (modelId) => hooksFor(modelId).interTokenStallMs;

/** An answer that goes quiet for `pauseMs` halfway, run under the guard the app would use now. */
async function answerWithPause(modelId, pauseMs) {
  const hooks = hooksFor(modelId);
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 });
  async function* stream() {
    await new Promise((r) => setTimeout(r, 300));
    yield 'The first half.';
    await new Promise((r) => setTimeout(r, pauseMs));
    yield ' The second half.';
  }
  let text = ''; let result;
  const race = raceStreamWithDeadline({
    stream: stream(), firstUsefulDeadlineMs: 8_000, interTokenStallMs: hooks.interTokenStallMs, observe: hooks.observe,
    isUsefulYet: () => text.length > 0, onToken: (t) => { text += t; },
  }).then((r) => { result = r; });
  for (let i = 0; i < 200 && !result; i++) { mock.timers.tick(100); await new Promise((r) => setImmediate(r)); }
  await race;
  mock.timers.reset();
  return text;
}

test('the answer after a cut one is complete again', async () => {
  smooth('model-a');
  assert.equal(guard('model-a'), 2_500);
  assert.equal(await answerWithPause('model-a', 3_200), 'The first half.');
  assert.equal(guard('model-a'), 8_000);
  assert.equal(await answerWithPause('model-a', 3_200), 'The first half. The second half.');
});

test('the wait is shortened again only after five new smooth answers', () => {
  smooth('model-b');
  hooksFor('model-b').observe(ended('stall_timeout'));
  for (let i = 0; i < 4; i++) hooksFor('model-b').observe(ended('done'));
  assert.equal(guard('model-b'), 8_000);
  hooksFor('model-b').observe(ended('done'));
  assert.equal(guard('model-b'), 2_500);
});

test('evidence from another network is forgotten too, it shortened the wait here', () => {
  smooth('model-c');
  network = { id: 'office', interfaceClass: 'wifi', offline: false };
  __setRuntimeSignals(new RuntimeSignals({ readNetwork: () => network }));
  assert.equal(guard('model-c'), 2_500);
  hooksFor('model-c').observe(ended('stall_timeout'));
  assert.equal(guard('model-c'), 8_000);
});

test('a model that was never used does not start with another model\'s short wait', () => {
  smooth('model-d');
  assert.equal(guard('model-never-used'), 8_000);
  assert.equal(guard('model-d'), 2_500, 'the model that earned it keeps it');
});

describe('unchanged', () => {
  test('a cut answer leaves other models alone', () => {
    smooth('model-e'); smooth('model-f');
    hooksFor('model-e').observe(ended('stall_timeout'));
    assert.equal(guard('model-f'), 2_500);
  });
  test('other endings leave the short wait alone', () => {
    smooth('model-g');
    for (const reason of ['done', 'aborted', 'first_useful_timeout', 'error']) hooksFor('model-g').observe(ended(reason));
    assert.equal(guard('model-g'), 2_500);
  });
  test('a pause while the laptop wakes up says nothing about the model', () => {
    smooth('model-h');
    const signals = new RuntimeSignals({ readNetwork: () => network });
    __setRuntimeSignals(signals);
    const hooks = hooksFor('model-h');
    signals.noteSystemResumed();
    hooks.observe(ended('stall_timeout'));
    __setRuntimeSignals(new RuntimeSignals({ readNetwork: () => network }));
    assert.equal(guard('model-h'), 2_500);
  });
});
