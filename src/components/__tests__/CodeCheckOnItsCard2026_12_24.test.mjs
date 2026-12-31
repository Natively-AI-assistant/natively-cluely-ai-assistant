// The result of a code check goes to the answer it is about (2026-12-24).
//
// It went to the last card: with a second question asked meanwhile, the tests of the
// first answer put "verified" on the second one, and a correction took its place.
//
// The real overlay runs here, on a small fake DOM and a mocked clock (mountInFakeDom.mjs).

import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { bundle, start } from './mountInFakeDom.mjs';

let code;
before(async () => { code = await bundle(`export { default as Overlay } from './src/components/NativelyInterface';`); });

const A = 'Answer A: `function reverse(s) { return s; }`', B = 'Answer B: thirty days.';
const passed = { question: 'a', passed: 3, total: 3, language: 'javascript' };
const corrected = { question: 'a', answer: 'Corrected A', note: 'fixed', reVerified: true };
/** The card of a corrected answer: its header, the new text, the mark. */
const CORRECTED = /^↻Corrected answer — fixedCorrected A✓/;

async function overlay() {
  const app = start(code, { search: '?window=overlay', api: { getDirectAssistEnabled: async () => false, streamGeminiChat: () => new Promise(() => {}) } });
  await app.show('Overlay');
  await app.pass(100);
  let streamId = 0;
  const input = () => app.find('[data-testid="overlay-chat-input"]');
  return {
    ...app,
    rows: () => app.all('[data-msg-id]').map((row) => row.textContent),
    /** A typed question with its whole answer. Returns the card's id, as the overlay sent it. */
    ask: async (question, answer, { done = true } = {}) => {
      await app.type(input(), question); await app.press(input(), 'Enter'); await app.pass(700);
      const { clientRequestId } = app.callsTo('streamGeminiChat').at(-1)[3];
      const id = { streamId: ++streamId };
      await app.emit('onGeminiStreamStarted', { ...id, clientRequestId });
      await app.emit('onGeminiStreamToken', answer, id);
      if (done) await app.emit('onGeminiStreamDone', { finalText: answer, ...id });
      await app.pass(3000);
      return clientRequestId;
    },
    live: async (generationId, answer) => {
      await app.emit('onIntelligenceTokenBatch', { kind: 'suggested_answer', items: [{ token: answer, question: 'q', confidence: 1, generationId }] });
      await app.emit('onIntelligenceSuggestedAnswer', { answer, question: 'q', confidence: 1, generationId });
      await app.pass(3000);
    },
  };
}
const marked = (rows) => rows.map((row) => /✓/.test(row));

test('two typed questions: the first one\'s result stays with the first', async () => {
  const app = await overlay();
  const a = await app.ask('reverse a string', A);
  await app.ask('what is the notice period', B);
  const [qa, , qb] = app.rows();
  await app.emit('onIntelligenceCodeVerified', { ...passed, clientRequestId: a });
  assert.deepEqual(marked(app.rows()), [false, true, false, false]);
  await app.emit('onIntelligenceCodeCorrection', { ...corrected, clientRequestId: a });
  const [q1, answer, q2, b] = app.rows();
  assert.deepEqual([q1, q2, b], [qa, qb, 'Answer B: thirty days.']);
  assert.match(answer, CORRECTED);
});

test('a live answer and a typed question after it', async () => {
  const app = await overlay();
  await app.live(4, A);
  await app.ask('what is the notice period', B);
  await app.emit('onIntelligenceCodeVerified', { ...passed, generationId: 4 });
  assert.deepEqual(marked(app.rows()), [true, false, false]);
  await app.emit('onIntelligenceCodeCorrection', { ...corrected, generationId: 4 });
  assert.match(app.rows()[0], CORRECTED);
  assert.equal(app.rows().at(-1), 'Answer B: thirty days.');
});

test('a live answer that arrived whole, and a result of an older one', async () => {
  const app = await overlay();
  await app.emit('onIntelligenceSuggestedAnswer', { answer: A, question: 'q', confidence: 1, generationId: 6 });
  await app.pass(3000);
  const before = app.rows();
  await app.emit('onIntelligenceCodeCorrection', { ...corrected, generationId: 5 });
  assert.deepEqual(app.rows(), before);
  await app.emit('onIntelligenceCodeCorrection', { ...corrected, generationId: 6 });
  assert.match(app.rows().at(-1), CORRECTED);
});

test('a correction waits until its card has been written to the end', async () => {
  const app = await overlay();
  const a = await app.ask('reverse a string', A, { done: false });
  await app.emit('onIntelligenceCodeCorrection', { ...corrected, clientRequestId: a });
  assert.match(app.rows().at(-1), /^Answer A/, 'the end of the writing would put the old text back over it');
  await app.emit('onGeminiStreamDone', { finalText: A, streamId: 1 });
  await app.pass(3000);
  assert.match(app.rows().at(-1), CORRECTED);
  assert.equal(app.rows().length, 2);
});

test('a result whose card is gone adds nothing', async () => {
  const app = await overlay();
  const a = await app.ask('reverse a string', A);
  await app.emit('onSessionReset');
  await app.pass(200);
  const before = app.rows();
  await app.emit('onIntelligenceCodeCorrection', { ...corrected, clientRequestId: a });
  await app.emit('onIntelligenceCodeVerified', { ...passed, clientRequestId: a });
  assert.deepEqual(app.rows(), before);
});
