// When a Gemini prompt is worth a paid cache.
//
// Every prompt got one at first sight, for an hour. Keeping a prompt for an hour costs as
// much as sending it 1.33 times (Flash) or 2.25 times (3.1 Pro). In two recorded sessions of
// 20 questions 7 and 5 were made and 4 and 3 of them never read: with caches the session on
// 3.1 Pro cost more than without any. Google itself keeps a repeated prompt at no charge, so
// the paid one is for a prompt that did come back, and only for as long as it is in use.

import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

const { GeminiPromptCache } = await import('../../../dist-electron/electron/llm/GeminiPromptCache.js');

const PROMPT = 'x'.repeat(22_000);
const MINUTE = 60_000;
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

function setup(fail = {}) {
  const made = [], extended = [];
  const client = { caches: {
    create: async (r) => { made.push(r); if (fail.create) throw new Error('400'); return { name: `cachedContents/${made.length}` }; },
    update: async (r) => { extended.push(r); if (fail.update) throw new Error('404'); return { name: r.name }; },
  } };
  const cache = new GeminiPromptCache();
  const ask = async (prompt = PROMPT, model = 'gemini-3.8-flash') => { const name = cache.getCachedOrWarmInBackground(client, model, prompt); await settle(); return name; };
  return { cache, made, extended, ask };
}

beforeEach(() => mock.timers.enable({ apis: ['Date'], now: 1_000_000 }));
afterEach(() => mock.timers.reset());

describe('a paid Gemini cache', () => {
  test('is made when a prompt comes back, not at first sight', async () => {
    const { ask, made } = setup();
    assert.equal(await ask(), null);
    assert.equal(made.length, 0, 'seen once: nothing is bought');
    assert.equal(await ask(), null, 'made beside the second question, which does not wait');
    assert.equal(made.length, 1);
    assert.equal(made[0].config.ttl, '900s');
    assert.equal(await ask(), 'cachedContents/1');
    assert.equal(await ask('y'.repeat(22_000)), null);
    assert.equal(made.length, 1);
  });

  test('lives on while it is used, at one short request in ten minutes', async () => {
    const { ask, made, extended } = setup();
    await ask(); await ask();
    for (let i = 0; i < 30; i++) { mock.timers.tick(2 * MINUTE); assert.equal(await ask(), 'cachedContents/1', `question ${i}`); }
    assert.equal(made.length, 1, 'an hour of questions, bought once');
    assert.ok(extended.length >= 4 && extended.length <= 6, `${extended.length} extensions`);
    assert.deepEqual(extended[0], { name: 'cachedContents/1', config: { ttl: '900s' } });
  });

  test('ends when nobody asks, and a prompt that comes back later is new', async () => {
    const { ask, made } = setup();
    await ask(); await ask();
    mock.timers.tick(16 * MINUTE);
    assert.equal(await ask(), null, 'its name is not used after its end');
    assert.equal(made.length, 1, 'questions this far apart never pay for a cache');
    mock.timers.tick(2 * MINUTE);
    await ask();
    assert.equal(made.length, 2);
  });

  test('is never asked of a model that has none, nor for a prompt too short to be kept', async () => {
    for (const model of ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-flash-latest', 'gemini-30-x', 'm']) {
      const { ask, made } = setup();
      for (let i = 0; i < 3; i++) await ask(PROMPT, model);
      assert.equal(made.length, 0, model);
    }
    const { ask, made } = setup();
    for (let i = 0; i < 3; i++) { await ask('x'.repeat(12_000)); await ask('x'.repeat(8_000), 'gemini-2.5-flash'); }
    assert.equal(made.length, 0, '4,096 tokens on Gemini 3, 2,048 on 2.5');
    for (let i = 0; i < 2; i++) await ask('x'.repeat(12_000), 'gemini-2.5-flash');
    assert.equal(made.length, 1);
  });

  test('refused once: not asked for again for a while, and no error reaches the question', async () => {
    const { ask, made } = setup({ create: true });
    for (let i = 0; i < 4; i++) { assert.equal(await ask(), null); mock.timers.tick(30_000); }
    assert.equal(made.length, 1);
  });

  test('not extended: used until it ends, then made again', async () => {
    const { ask, made } = setup({ update: true });
    await ask(); await ask();
    for (let i = 0; i < 7; i++) { mock.timers.tick(2 * MINUTE); assert.equal(await ask(), 'cachedContents/1'); }
    mock.timers.tick(2 * MINUTE);
    assert.equal(await ask(), null);
    assert.equal(made.length, 2);
  });

  test('prompts that never come back are forgotten', async () => {
    const { cache, ask } = setup();
    for (let i = 0; i < 500; i++) { mock.timers.tick(MINUTE); await ask(`${i} ${PROMPT}`); }
    assert.ok(cache.size() <= 20, `${cache.size()} remembered`);
  });
});
