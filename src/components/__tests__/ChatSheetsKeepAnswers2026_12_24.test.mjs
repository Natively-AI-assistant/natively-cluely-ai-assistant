// Answers and questions that the two chat sheets lost (2026-12-24).
//
// "Ask me anything" (GlobalChatOverlay): the 20 s limit covered the whole answer, so a
// long one was deleted while it was being written; the last pieces were cut off when the
// reply to the call came first; and after closing the chat in the middle of an answer the
// next question was dropped without a word.
//
// "Ask about this meeting" (MeetingChatOverlay, from the meeting page's ask bar): the same
// question sent again after an error did nothing; a follow-up sent during an answer was
// lost; and after closing the chat in the middle of an answer the next one ended blank.

import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { bundle, start } from './mountInFakeDom.mjs';

let code;
before(async () => {
  code = await bundle(`
    export { default as GlobalChat } from './src/components/GlobalChatOverlay';
    export { default as MeetingPage } from './src/components/MeetingDetails';`);
});

// The events of an answer from the meeting search, and of one from the normal chat.
const SEARCH = {
  piece: (tag, chunk) => ['onRAGStreamChunk', { ...tag, chunk }],
  done: (tag) => ['onRAGStreamComplete', tag],
  error: (tag) => ['onRAGStreamError', { ...tag, error: 'x' }],
};
const CHAT = {
  piece: (tag, chunk) => ['onGeminiStreamToken', chunk, tag],
  done: (tag) => ['onGeminiStreamDone', tag],
  error: (tag) => ['onGeminiStreamError', 'x', tag],
};

/**
 * The main process, as in electron/ipcHandlers.ts: the call returns when the answer is
 * written to its end. A newer question, or a cancel, stops the one before, whose call then
 * returns without a done event. `plan(question)` says how an answer goes.
 */
function main(tag, plan, event = SEARCH) {
  const asked = [];
  let app;
  let stop = () => {};
  const ask = (question) => {
    asked.push(question);
    stop();
    const { pieces = [], every = 400, fails = false, hangs = false, replyFirst = false } = plan(question, asked.length);
    return new Promise((resolve) => {
      const timers = pieces.map((chunk, i) => setTimeout(() => app.send(...event.piece(tag, chunk)), every * (i + 1)));
      stop = () => { timers.forEach(clearTimeout); resolve({ success: true }); };
      if (replyFirst) timers.push(setTimeout(() => resolve({ success: true }), every * pieces.length - 50));
      if (!hangs) {
        timers.push(setTimeout(() => {
          stop = () => {};
          app.send(...(fails ? event.error(tag) : event.done(tag)));
          resolve({ success: !fails });
        }, every * Math.max(1, pieces.length) + 10));
      }
    });
  };
  return { asked, ask, cancel: async () => { stop(); }, use: (a) => { app = a; } };
}

/** The chat from top to bottom: questions, answers, error line. */
const threadOf = (app) => app.all('.custom-scrollbar').at(-1).children.map((c) => c.textContent).filter(Boolean);

/** `searchReady: false`: the sheet then asks the normal chat. */
async function globalChat(plan, { searchReady = true } = {}) {
  const mainProcess = searchReady ? main({ global: true }, plan) : main({ streamId: 7 }, plan, CHAT);
  const app = start(code, {
    api: searchReady
      ? { ragQueryGlobal: mainProcess.ask, ragCancelQuery: mainProcess.cancel }
      : { ragQueryGlobal: async () => ({ fallback: true }), streamGeminiChat: mainProcess.ask, cancelChatStream: mainProcess.cancel },
  });
  mainProcess.use(app);
  const show = (isOpen, initialQuery) => app.show('GlobalChat', { isOpen, initialQuery, onClose() {} });
  return { ...app, asked: mainProcess.asked, thread: () => threadOf(app), open: (question) => show(true, question), shut: () => show(false, '') };
}

for (const searchReady of [true, false]) {
  test(`all meetings: an answer that takes longer than 20 s is kept to its last word (search ${searchReady ? '' : 'not '}ready)`, async () => {
    const pieces = Array.from({ length: 30 }, (_, i) => `part ${i + 1}. `);
    const chat = await globalChat(() => ({ pieces, every: 1000 }), { searchReady });
    await chat.open('long question');
    await chat.pass(25_000);
    assert.match(chat.thread().at(-1), /part 24\.$/);
    await chat.pass(8000);
    assert.deepEqual(chat.thread(), ['long question', `${pieces.join('').trim()}Copy message`]);
    assert.deepEqual([...chat.callsTo('ragCancelQuery'), ...chat.callsTo('cancelChatStream')], []);
    await chat.close();
  });
}

test('all meetings: the last piece is kept when the reply to the call comes before it', async () => {
  const chat = await globalChat(() => ({ pieces: ['The first half', ' and the second.'], replyFirst: true }));
  await chat.open('question');
  await chat.pass(3000);
  assert.deepEqual(chat.thread(), ['question', 'The first half and the second.Copy message']);
  await chat.close();
});

test('all meetings: after 20 s of silence the written part stays, with the error under it', async () => {
  const chat = await globalChat(() => ({ pieces: ['Half an answer'], hangs: true }));
  await chat.open('question');
  await chat.pass(22_000);
  assert.deepEqual(chat.thread(), ['question', 'Half an answerCopy message', 'The search took too long to respond. Please try again.']);
  assert.deepEqual(chat.callsTo('ragCancelQuery'), [[{ global: true }]], 'main is told to stop writing it');
  await chat.close();
});

test('all meetings: a follow-up sent while an answer is being written stays in the box', async () => {
  const chat = await globalChat((question) => ({ pieces: [`About ${question}:`, ' all of it.'] }));
  await chat.open('one');
  await chat.pass(800);
  const box = chat.find('input');
  await chat.type(box, 'two');
  await chat.press(box, 'Enter');
  await chat.click(chat.button('Send'));
  await chat.pass(1000);
  assert.equal(box.value, 'two');
  await chat.press(box, 'Enter');
  await chat.pass(3000);
  assert.deepEqual(chat.asked, ['one', 'two']);
  assert.equal(box.value, '');
  assert.equal(chat.thread().at(-1), 'About two: all of it.Copy message');
  await chat.close();
});

// Still being written when the next question comes, 2 s after the first one.
const slowly = (question) => ({ pieces: [`About ${question}:`, ' more,', ' more,', ' more,', ' all of it.'], every: 1000 });

test('all meetings: a question asked after closing the chat mid-answer is answered', async () => {
  const chat = await globalChat(slowly);
  await chat.open('one');
  await chat.pass(1500);
  assert.deepEqual(chat.thread(), ['one', 'About one:']);
  await chat.shut();
  await chat.pass(500);
  await chat.open('two');
  await chat.pass(7000);
  assert.deepEqual(chat.asked, ['one', 'two']);
  assert.deepEqual(chat.thread(), ['two', 'About two: more, more, more, all of it.Copy message']);
  assert.deepEqual(chat.callsTo('ragCancelQuery'), [[{ global: true }]], 'main stopped writing the closed one');
  await chat.close();
});

async function meetingPage(plan, { searchReady = true } = {}) {
  const mainProcess = searchReady ? main({ meetingId: 'm1' }, plan) : main({ streamId: 7 }, plan, CHAT);
  const app = start(code, {
    api: searchReady
      ? { ragQueryMeeting: (_id, question) => mainProcess.ask(question), ragCancelQuery: mainProcess.cancel }
      : { ragQueryMeeting: async () => ({ fallback: true }), streamGeminiChat: mainProcess.ask, cancelChatStream: mainProcess.cancel },
  });
  mainProcess.use(app);
  const meeting = {
    id: 'm1', title: 'Weekly', date: '2026-12-20T10:00:00.000Z', duration: '10:00', summary: '',
    detailedSummary: { overview: 'Overview', keyPoints: ['Point'], actionItems: [] }, transcript: [{ speaker: 'user', text: 'hello', timestamp: 1 }],
  };
  await app.show('MeetingPage', { meeting, onBack() {}, onOpenSettings() {} });
  const bar = () => app.find('input[placeholder="Ask about this meeting..."]');
  return {
    ...app, asked: mainProcess.asked, thread: () => threadOf(app),
    ask: async (question) => { await app.type(bar(), question); await app.press(bar(), 'Enter'); },
    shut: () => app.press(app.window, 'Escape'),
  };
}

test('one meeting: the same question can be asked again after an error', async () => {
  const page = await meetingPage((question, nth) => (nth === 1 ? { fails: true } : { pieces: ['The answer.'] }));
  await page.ask('same question');
  await page.pass(1500);
  assert.deepEqual(page.thread(), ['same question', "Couldn't get a response. Please try again."]);
  await page.ask('same question');
  await page.pass(1500);
  assert.deepEqual(page.asked, ['same question', 'same question']);
  assert.deepEqual(page.thread(), ['same question', 'same question', 'The answer.']);
  await page.close();
});

test('one meeting: a follow-up sent while an answer is being written is answered after it', async () => {
  const page = await meetingPage((question) => ({ pieces: [`About ${question}:`, ' all of it.'] }));
  await page.ask('one');
  await page.pass(800);
  await page.ask('two');
  await page.pass(50);
  assert.deepEqual(page.thread(), ['one', 'About one:', 'two'], 'the follow-up shows at once, the answer goes on');
  await page.pass(3000);
  assert.deepEqual(page.asked, ['one', 'two']);
  assert.deepEqual(page.thread(), ['one', 'About one: all of it.', 'two', 'About two: all of it.']);
  await page.close();
});

test('one meeting: the last piece is kept when the reply comes before it, also while search is not ready', async () => {
  const page = await meetingPage((question) => ({ pieces: [`About ${question}:`, ' all of it.'], replyFirst: true }), { searchReady: false });
  await page.ask('one');
  await page.pass(600);
  await page.ask('two');
  await page.pass(3000);
  assert.deepEqual(page.thread(), ['one', 'About one: all of it.', 'two', 'About two: all of it.']);
  await page.close();
});

test('one meeting: the answer after a chat that was closed mid-answer does not end blank', async () => {
  const page = await meetingPage(slowly);
  await page.ask('one');
  await page.pass(1500);
  await page.shut();
  await page.pass(500);
  await page.ask('two');
  await page.pass(7000);
  assert.deepEqual(page.asked, ['one', 'two']);
  assert.deepEqual(page.thread(), ['two', 'About two: more, more, more, all of it.']);
  assert.deepEqual(page.callsTo('ragCancelQuery'), [[{ meetingId: 'm1' }]], 'main stopped writing the closed one');
  await page.close();
});
