// One bad day must not mark a model unreliable for good (2026-12-24).
//
// Measurements count for 30 days. But the first answer after that was added to
// the old counts and made all of them fresh again, so a model with five good
// and four failed answers on one day stayed last in Fast Response's Auto order.
//
// Platform: pure arithmetic on stored numbers, identical on macOS and Windows.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const base = path.resolve(process.cwd(), 'dist-electron/electron/llm/performance');
const load = (p) => import(pathToFileURL(path.join(base, p)).href);
const { ProviderPerformanceStore } = await load('ProviderPerformanceStore.js');
const { autoFastEvidence, orderAutoFastCandidates } = await load('autoFastRanking.js');
const { isStale } = await load('types.js');

const DAY = 24 * 60 * 60 * 1000;
const NET = 'home';

function setup() {
  let now = Date.UTC(2026, 8, 1);
  const store = new ProviderPerformanceStore({ ephemeral: true, now: () => now });
  const file = (sampleClass) => store.record({
    providerId: 'gemini', modelId: 'quick', networkProfileId: NET, route: 'default_provider', workload: 'small', sampleClass,
    ttftMs: sampleClass === 'normal' ? 500 : null, totalMs: sampleClass === 'normal' ? 2_000 : null,
    maxGapMs: null, p50GapMs: null, inputTokens: 900, outputTokens: 100, generationRateTps: null, retryCount: 0,
  });
  for (let i = 0; i < 5; i++) file('normal');
  for (let i = 0; i < 4; i++) file('server_error');
  store.recordConnect('gemini', 'quick', NET, 'default_provider', 1_200);
  store.setCapabilities('gemini', 'quick', NET, { streaming: true, vision: 'supported', tools: 'unknown', structuredOutput: 'unknown', contextWindowTokens: 32_000, source: 'registry' });
  const profile = () => store.getExact('gemini', 'quick', NET);
  const order = () => {
    const p = profile();
    return orderAutoFastCandidates([{ id: 'quick', evidence: autoFastEvidence([isStale(p, now) ? null : p]) }, { id: 'other', evidence: null }]).map((c) => c.id);
  };
  return { file, order, profile, later: (days) => { now += days * DAY; } };
}

test('a model that failed on one day a month ago is back in its place after its next good answer', () => {
  const m = setup();
  assert.deepEqual(m.order(), ['other', 'quick'], 'unreliable today: last');
  m.later(31);
  m.file('normal');
  assert.deepEqual(m.order(), ['quick', 'other']);
  assert.equal(m.profile().sampleCount, 1, 'the old answers no longer count');
});

test('what does not age with the answers is kept', () => {
  const m = setup();
  m.later(31);
  m.file('normal');
  assert.equal(m.profile().capability.contextWindowTokens, 32_000);
  assert.equal(m.profile().connect.maxMs, 1_200);
});

test('within the 30 days the bad day still counts, as before', () => {
  const m = setup();
  m.later(29);
  m.file('normal');
  assert.deepEqual(m.order(), ['other', 'quick']);
  assert.equal(m.profile().sampleCount, 6);
});
