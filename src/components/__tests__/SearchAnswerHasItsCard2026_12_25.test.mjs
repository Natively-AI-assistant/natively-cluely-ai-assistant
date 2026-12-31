// The answer to a spoken question about the meeting, looked up in the transcript
// (2026-12-25).
//
// It had events of its own, without an id, that were painted onto the last card:
// - The card stayed blank until the whole answer was there.
// - The next question, or any button, emptied that card, took it away after 30 s, and
//   the rest of the answer was written under the new question.
// - Stop did not end it, and a question stopped before its first word was asked again.
//
// It is a chat answer like any other now: main writes it under a stream id tied to its card.
// And for every chat answer: words already on their way when Stop was pressed opened a
// card of their own.
// The real overlay runs here, on a small fake DOM and a mocked clock (mountInFakeDom.mjs).

import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { bundle, start } from './mountInFakeDom.mjs';

let code;
before(async () => { code = await bundle(`export { default as Overlay } from './src/components/NativelyInterface';`); });

const ASKED = 'what did John say about the deadline';
const never = () => new Promise(() => {});

/** The overlay with a main process that answers from the transcript. */
async function overlay(api = {}) {
  const searches = [];
  const app = start(code, {
    search: '?window=overlay',
    api: {
      getDirectAssistEnabled: async () => false, streamGeminiChat: never,
      ragQueryLive: (question, card) => new Promise((resolve) => { searches.push({ question, card, resolve, streamId: 0 }); }),
      ...api,
    },
  });
  await app.show('Overlay');
  await app.pass(100);
  let streamId = 0;
  const started = async (card) => { await app.emit('onGeminiStreamStarted', { streamId: ++streamId, clientRequestId: card }); return streamId; };
  /** Main's side of one answer, search or chat. */
  const writer = (id, resolve) => ({
    writes: async (words) => { await app.emit('onGeminiStreamToken', words, { streamId: id }); await app.pass(1500); },
    ends: async () => { await app.emit('onGeminiStreamDone', { streamId: id }); await app.act(() => resolve?.({ success: true })); await app.pass(1500); },
  });
  return {
    ...app,
    rows: () => app.all('[data-msg-id]').map((row) => row.textContent),
    /** Speaks a question and presses Stop. */
    speak: async (question) => {
      await app.click(app.button('Speak'));
      await app.emit('onNativeAudioTranscript', { speaker: 'user', text: question, final: true, confidence: 1 });
      await app.click(app.button('Stop'));
      await app.pass(1500);
    },
    type: async (question) => {
      const input = app.find('[data-testid="overlay-chat-input"]');
      await app.type(input, question); await app.press(input, 'Enter'); await app.pass(700);
    },
    search: async () => { const { card, resolve } = searches.at(-1); return { ...writer(await started(card), resolve), gives: async (reply) => { await app.act(() => resolve(reply)); await app.pass(100); } }; },
    chat: async () => writer(await started(app.callsTo('streamGeminiChat').at(-1)[3].clientRequestId)),
    /** ⌘R while an answer is being written. */
    stop: async () => { await app.emit('onGlobalShortcut', { action: 'resetCancel' }); await app.pass(100); },
    asked: () => app.callsTo('streamGeminiChat').map(([question]) => question),
  };
}

test('the answer shows while it is being written', async () => {
  const app = await overlay();
  await app.speak(ASKED);
  assert.deepEqual(app.rows(), [ASKED, 'Thinking']);
  const search = await app.search();
  await search.writes('John said Friday');
  assert.deepEqual(app.rows(), [ASKED, 'John said Friday']);
  await search.writes(', and nobody objected.');
  await search.ends();
  assert.deepEqual(app.rows(), [ASKED, 'John said Friday, and nobody objected.']);
  assert.deepEqual(app.asked(), [], 'no second answer from the chat');
  await app.close();
});

for (const [what, ask, question] of [
  ['a typed question', (app) => app.type('what is a mutex'), 'what is a mutex'],
  ['a spoken question that is not about the meeting', (app) => app.speak('how would you shard a ledger'), 'how would you shard a ledger'],
]) {
  test(`${what} asked meanwhile leaves the answer in its own card`, async () => {
    const app = await overlay();
    await app.speak(ASKED);
    const search = await app.search();
    await search.writes('John said Friday');
    await ask(app);
    assert.deepEqual(app.rows(), [ASKED, 'John said Friday', question, 'Thinking']);

    const chat = await app.chat();
    await chat.writes('A lock');
    await search.writes(', and nobody objected.');
    await chat.writes(' held by one.');
    await search.ends();
    await chat.ends();
    await app.pass(31_000);
    assert.deepEqual(app.rows(), [ASKED, 'John said Friday, and nobody objected.', question, 'A lock held by one.']);
    await app.close();
  });
}

test('What to answer? pressed meanwhile leaves it in its own card too', async () => {
  const app = await overlay({ generateWhatToSay: never });
  await app.speak(ASKED);
  const search = await app.search();
  await search.writes('John said Friday');
  await app.click(app.button('What to answer?'));
  await search.writes(', and nobody objected.');
  await search.ends();
  assert.deepEqual(app.rows(), [ASKED, 'John said Friday, and nobody objected.', 'What should I say?', 'Thinking']);
  await app.close();
});

test('Stop ends it as it stands', async () => {
  const app = await overlay();
  await app.speak(ASKED);
  const search = await app.search();
  await search.writes('John said Friday');
  await app.stop();
  assert.equal(app.callsTo('cancelChatStream').length, 1);
  await search.writes(', and nobody objected.');
  assert.deepEqual(app.rows(), [ASKED, 'John said Friday']);
  await search.gives({ success: true });
  assert.deepEqual([app.rows(), app.asked()], [[ASKED, 'John said Friday'], []]);
  await app.close();
});

test('the last words of a stopped typed answer open no card, and the next question is answered', async () => {
  const app = await overlay();
  await app.type('what is a mutex');
  const first = await app.chat();
  await first.writes('A lock');
  await app.stop();
  await first.writes(' held by');
  assert.deepEqual(app.rows(), ['what is a mutex', 'A lock']);
  await app.type('and a semaphore');
  await first.writes(' one.');
  const second = await app.chat();
  await second.writes('A counter.');
  await second.ends();
  assert.deepEqual(app.rows(), ['what is a mutex', 'A lock', 'and a semaphore', 'A counter.']);
  await app.close();
});

test('stopped before its first word, it is not asked again', async () => {
  const app = await overlay();
  await app.speak(ASKED);
  const search = await app.search();
  await app.stop();
  await search.gives({ fallback: true });
  assert.deepEqual([app.rows(), app.asked()], [[ASKED], []]);
  await app.close();
});

test('with nothing found the chat answers, in the same card, also after a newer question', async () => {
  const app = await overlay();
  await app.speak(ASKED);
  const search = await app.search();
  await app.type('what is a mutex');
  const newer = await app.chat();
  await newer.writes('A lock.');
  await search.gives({ fallback: true });
  assert.deepEqual(app.asked(), ['what is a mutex', ASKED]);
  const chat = await app.chat();
  await chat.writes('Friday, as far as I know.');
  await chat.ends();
  await newer.ends();
  assert.deepEqual(app.rows(), [ASKED, 'Friday, as far as I know.', 'what is a mutex', 'A lock.']);
  await app.close();
});
