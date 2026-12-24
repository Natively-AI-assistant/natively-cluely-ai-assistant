// The answer to a spoken question about the meeting, looked up in the transcript, is a
// chat answer like any other (2026-12-25): written under a stream id tied to its card.
//
// Its events had no id, so Stop, a mode switch or a newer question left it running: the
// overlay had to guess whose words they were, the answer nobody wanted was paid for and
// recorded, and a question stopped before its first word went on to the chat. Finished
// after a newer question, it also became what the next "explain that" was about.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { loadHandlers, sleep, stub } from './ipcHandlersHarness.mjs';

const ASKED = 'what did John say about the deadline';
/** One search: the test hands out its words. */
let search;
const queryMeeting = (_meeting, question, signal) => (async function* () {
  search = { question, signal, words: [], over: null };
  while (!signal.aborted) {
    if (search.words.length) yield search.words.shift();
    else if (search.over instanceof Error) throw search.over;
    else if (search.over) return;
    else await sleep(2);
  }
  // As the real one: stopped while it looks things up, it can still find nothing.
  if (search.throwsWhenStopped) throw new Error('NO_RELEVANT_CONTEXT_FOUND');
})();

const recorded = [];
const im = stub({
  getContextEpoch: () => 0, getFormattedContext: () => '', getLastAssistantMessage: () => null, getActiveDesign: () => null,
  getCurrentMeetingTranscript: () => [], conversationSessionId: () => 'm:1', logUsage: (type, question, answer) => recorded.push({ type, question, answer }),
});
const llm = stub({
  streamChatWithOutcome: () => ({ stream: (async function* () { yield 'A lock.'; })(), outcome: { truncated: false } }),
  answeredBy: () => ({ route: 'natively', provider: 'natively', model: 'natively' }),
  performanceIdentity: undefined, textTurn: undefined,
  isUsingOllama: () => false, isUsingCodexCli: () => false, getCodexSelectionAuthError: () => null, selectionStaysOnDevice: () => false,
});
const overlay = { id: 9, isDestroyed: () => false, isVisible: () => true, webContents: { id: 9, isDestroyed: () => false, send: () => {} } };
const h = loadHandlers({ inside: ['PhoneMirrorService'], appState: {
  getRAGManager: () => ({ isReady: () => true, getLiveMeetingId: () => 'live', queryMeeting }),
  getIntelligenceManager: () => im, processingHelper: { getLLMHelper: () => llm }, getMainWindow: () => overlay,
  withFormulaScreenshot: async (_d, paths) => paths, formulaTextFor: (d) => d, takePhoneChatImages: () => [],
  getWindowHelper: () => stub({ getOverlayWindow: () => overlay, getLauncherWindow: () => overlay }),
} });
process.env.NATIVELY_CONTEXT_INTELLIGENCE_V3 = '1';
h.start();
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });

const phone = h.inside.PhoneMirrorService.getInstance();
const toPhone = [];
Object.assign(phone, { isRunning: () => true, hasClients: () => true, getAttachmentPaths: () => [], broadcast: (event) => toPhone.push(event) });
const conversation = () => globalThis.__nativelyV3ConversationStateV1__?.get('m:1');
const until = async (what, met) => { for (let i = 0; i < 500 && !met(); i++) await sleep(2); assert.ok(met(), what); };

/** A spoken question of window `id`: what the window is sent, and main's side of the search. */
async function ask(id = 9, card = 'card-1') {
  const w = h.windowOf(id);
  const reply = w.invoke('rag:query-live', { query: ASKED, clientRequestId: card });
  await until('the search started', () => search);
  const mine = search;
  return {
    w, reply, signal: mine.signal, search: mine,
    says: async (words) => { const n = w.sent.length; mine.words.push(words); await until('the words were sent on', () => w.sent.length > n); },
    ends: (how = true) => { mine.over = how; return reply; },
  };
}
const channels = (w) => w.sent.map((e) => e.channel);
beforeEach(() => { search = null; recorded.length = 0; toPhone.length = 0; globalThis.__nativelyV3ConversationStateV1__?.clear(); });

test('it is written under a stream id of its own, tied to its card', async () => {
  const q = await ask();
  await q.says('John said ');
  await q.says('Friday.');
  assert.deepEqual(await q.ends(), { success: true });
  const [started, ...rest] = q.w.sent;
  assert.equal(started.channel, 'gemini-stream-started');
  assert.equal(started.data.clientRequestId, 'card-1');
  const { streamId } = started.data;
  assert.deepEqual(rest, [
    { channel: 'gemini-stream-token', data: 'John said ', meta: { streamId } },
    { channel: 'gemini-stream-token', data: 'Friday.', meta: { streamId } },
    { channel: 'gemini-stream-done', data: { streamId } },
  ]);
  assert.deepEqual(recorded, [{ type: 'rag_live', question: ASKED, answer: 'John said Friday.' }]);
  assert.equal(conversation().previousQuestion, ASKED, 'what the next "explain that" is about');
});

for (const [what, stop] of [
  ['Stop', (q) => q.w.send('gemini-chat-stream-stop')],
  ['a mode switch', () => h.windowOf(2).invoke('modes:set-active', null)],
]) {
  test(`${what} ends the search, its answer and its card on the phone`, async () => {
    const q = await ask();
    await q.says('John said ');
    await stop(q);
    assert.equal(q.signal.aborted, true, 'the AI is told to stop writing');
    assert.deepEqual(await q.reply, { success: true });
    assert.deepEqual(channels(q.w), ['gemini-stream-started', 'gemini-stream-token']);
    assert.deepEqual(recorded, []);
    assert.deepEqual(phone.liveStreamIds(), [], 'nothing is still being written on the phone');
    assert.deepEqual(toPhone.filter((e) => ['done', 'error'].includes(e.type)).map((e) => [e.type, e.content]), [['done', 'John said ']]);
  });
}

test('stopped before its first word, it does not go on to the chat', async () => {
  const q = await ask();
  q.search.throwsWhenStopped = true;
  q.w.send('gemini-chat-stream-stop');
  assert.deepEqual(await q.reply, { success: true });
});

test('Stop in another window leaves it alone', async () => {
  const q = await ask();
  h.windowOf(2).send('gemini-chat-stream-stop');
  await q.says('John said Friday.');
  await q.ends();
  assert.equal(channels(q.w).at(-1), 'gemini-stream-done');
});

test('a question typed meanwhile leaves it alone, and stays what the next one is about', async () => {
  const q = await ask();
  await q.says('John said ');
  await h.windowOf(9).invoke('gemini-chat-stream', 'What is a mutex?', undefined, undefined, { parallel: true, clientRequestId: 'card-2' });
  await q.says('Friday.');
  await q.ends();
  assert.equal(channels(q.w).at(-1), 'gemini-stream-done');
  assert.equal(recorded.at(-1).answer, 'John said Friday.');
  const { previousQuestion, previousAnswerSummary, turns } = conversation();
  assert.deepEqual([previousQuestion, previousAnswerSummary], ['What is a mutex?', 'A lock.']);
  assert.deepEqual(turns.map((t) => t.q), ['What is a mutex?', ASKED], 'and it is part of the conversation');
});

test('with three questions asked after it, the oldest is ended and its card named', async () => {
  const first = await ask(9, 'card-1');
  for (const card of ['card-2', 'card-3']) { search = null; await ask(9, card); }
  search = null;
  const fourth = await ask(9, 'card-4');
  assert.deepEqual(await first.reply, { success: true });
  const id = first.w.sent[0].data.streamId;
  assert.deepEqual(fourth.w.sent[0].data.stoppedStreamIds, [id]);
  fourth.w.send('gemini-chat-stream-stop');
});

test('an answer that breaks off is marked as cut off, not written anew by the chat', async () => {
  const q = await ask();
  await q.says('John said ');
  assert.deepEqual(await q.ends(new Error('socket hang up')), { success: true });
  const { incomplete, incompleteReason } = q.w.sent.at(-1).data;
  assert.deepEqual([channels(q.w).at(-1), incomplete, incompleteReason], ['gemini-stream-done', true, 'provider_failed_after_first_token']);
  assert.equal(toPhone.at(-1).type, 'error');
});

for (const [why, how, reply] of [
  ['nothing found', new Error('NO_RELEVANT_CONTEXT_FOUND'), { fallback: true }],
  ['an AI that wrote nothing', true, { fallback: true }],
  ['an AI that failed', new Error('401'), { success: false, error: '401' }],
]) {
  test(`${why}: the chat answers, and the card hears of no end`, async () => {
    const q = await ask();
    assert.deepEqual(await q.ends(how), reply);
    assert.deepEqual(channels(q.w), ['gemini-stream-started']);
  });
}
