// What the overlay lost, or carried along, during a live meeting (2026-12-24):
//
// - After the first Direct Assist question every Auto Answer stayed hidden: the mark
//   that hides the late words of an older live answer was never taken off.
// - A "What to answer?" that found nothing took the place of whatever answer was being
//   written by then, and a Brainstorm that failed left "Thinking" standing.
// - A screenshot taken between Stop and the last words of a spoken question left the
//   tray and was never sent.
// - History, page and running answer of one meeting reached the next one.
// - The interviewer's speaking light went off in the middle of a sentence.
//
// The real overlay runs here, on a small fake DOM and a mocked clock (mountInFakeDom.mjs).

import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { bundle, start } from './mountInFakeDom.mjs';

let code;
before(async () => { code = await bundle(`export { default as Overlay } from './src/components/NativelyInterface';`); });

const never = () => new Promise(() => {});
const SEND_FIRST = 'No answer yet. Wait a few seconds after speech, then try again.';

async function overlay(api = {}) {
  const app = start(code, { search: '?window=overlay', api: { getDirectAssistEnabled: async () => false, streamGeminiChat: never, ...api } });
  await app.show('Overlay');
  await app.pass(100);
  const input = () => app.find('[data-testid="overlay-chat-input"]');
  const live = (generationId, token) => app.emit('onIntelligenceTokenBatch', { kind: 'suggested_answer', items: [{ token, question: 'q', confidence: 1, generationId }] });
  const direct = (requestId, event) => app.emit('onDirectAssistEvent', { requestId, provider: 'x', ...event });
  return {
    ...app, live, direct,
    /** The text of every row in the chat. */
    rows: () => app.all('[data-msg-id]').map((row) => row.textContent),
    ask: async (question) => { await app.type(input(), question); await app.press(input(), 'Enter'); await app.pass(50); },
    /** A typed answer, up to its first words. Returns the way to go on. */
    typedAnswer: async (words) => {
      const { clientRequestId } = app.callsTo('streamGeminiChat').at(-1)[3];
      await app.emit('onGeminiStreamStarted', { streamId: 1, clientRequestId });
      const more = (token) => app.emit('onGeminiStreamToken', token, { streamId: 1 });
      await more(words);
      return more;
    },
    shortcut: (action) => app.emit('onGlobalShortcut', { action }),
    liveFinal: (generationId, answer) => app.emit('onIntelligenceSuggestedAnswer', { answer, question: 'q', confidence: 1, generationId }),
    directAnswer: async (requestId, text) => {
      await direct(requestId, { type: 'start', sequence: 0 });
      await direct(requestId, { type: 'delta', sequence: 1, text });
      await direct(requestId, { type: 'done', sequence: 1, fullText: text });
      await app.pass(600);
    },
  };
}
const DIRECT = { getDirectAssistEnabled: async () => true, startDirectAssist: async ({ requestId }) => ({ accepted: true, requestId }) };
const lastDirect = (app) => app.callsTo('startDirectAssist').at(-1)[0];

test('Auto Answers show after a Direct Assist question; late words of an older live answer do not', async () => {
  const app = await overlay(DIRECT);
  await app.live(3, 'Older live answer');
  await app.ask('direct question');
  await app.directAnswer(lastDirect(app).requestId, 'Direct reply.');
  const before = app.rows();
  assert.equal(before.at(-1), 'Direct reply.');

  await app.live(3, ' with late words');
  await app.liveFinal(3, 'Older live answer with late words');
  await app.pass(500);
  assert.deepEqual(app.rows(), before);

  await app.live(4, 'Auto Answer in pieces.');
  await app.liveFinal(4, 'Auto Answer in pieces.');
  await app.pass(500);
  await app.liveFinal(5, 'Auto Answer in one piece.');
  await app.pass(500);
  assert.deepEqual(app.rows(), [...before, 'Auto Answer in pieces.', 'Auto Answer in one piece.']);
  await app.close();
});

test('the next meeting starts without the history and the page of the last one', async () => {
  const app = await overlay(DIRECT);
  await app.ask('question of meeting one');
  await app.directAnswer(lastDirect(app).requestId, 'Answer of meeting one.');
  await app.emit('onDomContextReceived', 'PAGE OF MEETING ONE', { title: 'Offer', url: 'https://example.test/offer' });
  await app.emit('onSessionReset');

  await app.ask('question of meeting two');
  const sent = lastDirect(app);
  assert.equal(sent.currentRequest, 'question of meeting two');
  assert.deepEqual({ history: sent.history, page: sent.pageContext }, { history: [], page: undefined });
  await app.close();
});

for (const [kind, api, begin] of [
  ['typed', {}, (app) => app.typedAnswer('Half an ans')],
  ['Direct Assist', DIRECT, (app) => app.direct(lastDirect(app).requestId, { type: 'start', sequence: 0 })],
]) {
  test(`a ${kind} answer cut off by the end of a meeting does not swallow the first live answer of the next`, async () => {
    const app = await overlay(api);
    await app.ask('question of meeting one');
    await begin(app);
    await app.emit('onSessionReset');
    assert.deepEqual(app.rows(), []);
    await app.liveFinal(9, 'First answer of meeting two.');
    await app.pass(500);
    assert.deepEqual(app.rows(), ['First answer of meeting two.']);
    await app.close();
  });
}

test('"What to answer?" that finds nothing leaves the answer being written alone', async () => {
  let finish;
  const app = await overlay({ generateWhatToSay: () => new Promise((resolve) => { finish = resolve; }) });
  await app.click(app.button('What to answer?'));
  await app.ask('typed question');
  const more = await app.typedAnswer('The first half');
  await app.act(() => finish({ answer: null, question: 'q' }));
  await more(' and the second.');
  await app.pass(300);
  // The note stands under its own press; the typed answer goes on in its row.
  assert.deepEqual(app.rows(), ['What should I say?', SEND_FIRST, 'typed question', 'The first half and the second.']);
  await app.close();
});

test('a Brainstorm that fails takes its "Thinking" with it', async () => {
  let finish;
  const app = await overlay({ generateBrainstorm: () => new Promise((resolve) => { finish = resolve; }) });
  await app.shortcut('brainstorm');
  assert.equal(app.rows().at(-1), 'Thinking');
  await app.emit('onIntelligenceError', { mode: 'brainstorm', error: 'fetch failed' });
  await app.act(() => finish({ script: null }));
  await app.pass(100);
  assert.equal(app.rows().filter((row) => row.includes('Thinking')).length, 0, app.rows().join(' | '));
  assert.equal(app.rows().length, 2, 'the press and what went wrong');
  await app.close();
});

test('a Code Hint is written under its own card, not in the row of an answer still thinking', async () => {
  const app = await overlay({ generateWhatToSay: never, generateCodeHint: never });
  await app.shortcut('whatToAnswer');
  await app.shortcut('codeHint');
  await app.emit('onIntelligenceTokenBatch', { kind: 'suggested_answer', items: [{ token: 'Use a set.', question: 'Code Hint', confidence: 1 }] });
  await app.pass(200);
  assert.equal(app.rows().at(-1), 'Use a set.', app.rows().join(' | '));
  await app.close();
});

test('screenshots taken while the last spoken words come in go with the question', async () => {
  const shot = (name) => ({ path: `/shots/${name}.png`, preview: 'data:image/png;base64,AA==' });
  const app = await overlay({
    finalizeMicSTT: async () => ({ pending: true }), streamGeminiChat: async () => null,
    takeScreenshot: () => new Promise((resolve) => setTimeout(() => resolve(shot('slow')), 500)),
  });
  await app.click(app.button('Speak'));
  await app.click(app.button('Stop'));
  await app.pass(100);
  await app.emit('onScreenshotAttached', shot('quick'));
  await app.press(app.window, 'h', { metaKey: true }); // still capturing when the words arrive
  await app.emit('onNativeAudioTranscript', { speaker: 'user', text: 'what does this error mean', final: true, confidence: 1 });
  await app.pass(2000);
  const sent = app.callsTo('streamGeminiChat').map(([question, images]) => ({ question, images }));
  assert.deepEqual(sent, [{ question: 'what does this error mean', images: ['/shots/quick.png', '/shots/slow.png'] }]);
  assert.deepEqual(app.callsTo('phoneMirrorSetAttachments').at(-1), [[]], 'nothing is left in the tray for the next question');
  await app.close();
});

test("the interviewer's speaking light stays on while the next sentence is spoken", async () => {
  const app = await overlay();
  await app.emit('onSttStatusChanged', { channel: 'interviewer', status: 'connected', provider: 'x' });
  const say = (text, final) => app.emit('onNativeAudioTranscript', { speaker: 'interviewer', text, final, timestamp: Date.now() });
  const light = () => app.find('[data-testid="fold-transcript"]').querySelector('[data-testid="speaking-light"]') !== null;
  await say('So tell me about yourself.', true);
  await app.pass(2500);
  assert.equal(light(), false, 'off between sentences');
  await say('And then why', false);
  await app.pass(1000);
  assert.equal(light(), true, '3 s after the first sentence, in the middle of the second');
  await say('And then why you left.', true);
  await app.pass(200);
  assert.equal(light(), false, 'off when it ends');
  await app.close();
});
