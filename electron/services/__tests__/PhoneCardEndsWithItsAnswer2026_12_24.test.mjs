// The paired phone's card of an answer ends when the answer does, however it ends.
//
// Stop on the desktop, or a second question asked on the phone while the first
// was being answered, sent the phone no end: its card went on "being written"
// until the page was reloaded. An aborted provider returns instead of throwing,
// so the handler's own exits for a stopped answer were not reached (2026-12-24).
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { loadHandlers, sleep, stub } from './ipcHandlersHarness.mjs';

const PARTS = ['It caps how many requests a client may send in a time window. ', 'A token bucket is the usual choice. ', 'Each request takes one token. ', 'Tokens refill at a fixed rate. ', 'When the bucket is empty the request waits. ', 'Keep the counters in Redis. '];
/** An AI that writes a sentence every 25 ms and, like LLMHelper, ends by returning when it is stopped. */
let firstWordAfter = 0;
const slow = (signal) => (async function* () {
  await sleep(firstWordAfter);
  for (const part of PARTS) { await sleep(25); if (signal?.aborted) return; yield part; }
})();
const signalIn = (args) => args.find((a) => a && typeof a === 'object' && 'aborted' in a);
const llm = stub({
  streamChat: (...args) => slow(signalIn(args)),
  streamChatWithOutcome: (...args) => ({ stream: slow(signalIn(args)), outcome: { truncated: false } }),
  answeredBy: () => ({ route: 'natively', provider: 'natively', model: 'natively' }),
  performanceIdentity: undefined, textTurn: undefined, // optional on the real one; the stand-in would answer undefined for them
  isUsingOllama: () => false, isUsingCodexCli: () => false, getCodexSelectionAuthError: () => null, selectionStaysOnDevice: () => false,
});
const im = stub({
  getContextEpoch: () => 0, getFormattedContext: () => '', getLastAssistantMessage: () => null,
  getCurrentMeetingTranscript: () => [], conversationSessionId: () => 'c',
});
const overlay = { id: 9, isDestroyed: () => false, isVisible: () => true, webContents: { id: 9, isDestroyed: () => false, send: () => {} } };
const h = loadHandlers({ inside: ['PhoneMirrorService'], appState: {
  getIntelligenceManager: () => im, processingHelper: { getLLMHelper: () => llm }, getMainWindow: () => overlay,
  withFormulaScreenshot: async (_d, paths) => paths, formulaTextFor: (d) => d, takePhoneChatImages: () => [],
  getWindowHelper: () => stub({ getOverlayWindow: () => overlay, getLauncherWindow: () => overlay }),
} });
h.start();
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });

const phone = h.inside.PhoneMirrorService.getInstance();
const toPhone = [];
Object.assign(phone, { isRunning: () => true, hasClients: () => true, getAttachmentPaths: () => [], broadcast: (event) => toPhone.push(event) });
const onPhone = [...phone.phoneCommandListeners][0];
const ofType = (type) => toPhone.filter((e) => e.type === type);
const words = async (n) => { for (let i = 0; i < 200 && ofType('token').length < n; i++) await sleep(5); assert.ok(ofType('token').length >= n, 'the answer is being written'); };
let sender = 60;
const ask = (text) => { const w = h.windowOf(++sender); return { w, done: w.invoke('gemini-chat-stream', text, undefined, undefined, { surface: 'live' }) }; };
beforeEach(() => { toPhone.length = 0; firstWordAfter = 0; });

for (const [name, flag] of [['the usual path', '1'], ['the older path', '0']]) {
  test(`${name}: Stop on the desktop ends the phone's card with the words it has`, async () => {
    process.env.NATIVELY_CONTEXT_INTELLIGENCE_V3 = flag;
    const { w, done } = ask('What is a rate limiter?');
    await words(2);
    w.send('gemini-chat-stream-stop');
    await done;
    assert.deepEqual(phone.liveStreamIds(), [], 'nothing is still being written on the phone');
    const [end] = ofType('done');
    assert.ok(end, 'the card was ended');
    assert.equal(end.content, ofType('token').map((t) => t.token).join(''), 'with what had arrived');
    assert.equal(ofType('error').length, 0, 'stopping is not an error');
  });

  test(`${name}: stopped before the first word, the Thinking goes`, async () => {
    process.env.NATIVELY_CONTEXT_INTELLIGENCE_V3 = flag;
    firstWordAfter = 150;
    const { w, done } = ask('What is a load balancer?');
    for (let i = 0; i < 100 && !ofType('user').length; i++) await sleep(5);
    assert.equal(ofType('user')[0]?.awaiting, true);
    w.send('gemini-chat-stream-stop');
    await done;
    assert.equal(ofType('discard').length, 1);
    assert.equal(ofType('done').length, 0);
  });

  test(`${name}: an answer that finishes is ended once`, async () => {
    process.env.NATIVELY_CONTEXT_INTELLIGENCE_V3 = flag;
    await ask('What is a circuit breaker?').done;
    assert.equal(ofType('done').length, 1);
    assert.equal(ofType('discard').length + ofType('error').length, 0);
    assert.deepEqual(phone.liveStreamIds(), []);
  });
}

test('a second question on the phone ends the first one\'s card and says why', async () => {
  const first = onPhone({ type: 'chat', message: 'What is a mutex and when is it used?' });
  await words(2);
  const second = onPhone({ type: 'chat', message: 'What is a semaphore and when is it used?' });
  await Promise.all([first, second]);
  assert.deepEqual(phone.liveStreamIds(), []);
  const [firstId, secondId] = ofType('user').map((u) => u.id.slice(2));
  assert.deepEqual(ofType('error').map((e) => [e.streamId, e.message]), [[firstId, 'a newer question replaced it']]);
  assert.deepEqual(ofType('done').map((e) => e.streamId), [secondId]);
});
