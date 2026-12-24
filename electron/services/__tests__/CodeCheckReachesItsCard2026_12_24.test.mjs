// "Verify coding answers" on a question asked in the overlay (2026-12-24).
//
// The code of an answer is run after the answer was shown. Its stream has ended by
// then, and the result was only sent while the stream was "still live": a spoken
// question (the Answer button) never got a "verified" mark or a correction, although
// the code was run and a correction was paid for. A typed question was not checked at
// all since typed chat moved to the V3 path. The launcher's chat, which cannot show a
// result, paid for one.
//
// The real handler and the real code runner (JavaScript in a child process of this Node).

import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadHandlers, sleep, stub } from './ipcHandlersHarness.mjs';

const QUESTION = 'Write a JavaScript function that reverses a string.\nInput: s = "abc"\nOutput: "cba"';
const answer = (body) => `Walk it backwards.\n\n\`\`\`javascript\nfunction reverseString(s) {\n  ${body}\n}\n\`\`\`\n\nIt runs in O(n) time.`;
const RIGHT = answer("return s.split('').reverse().join('');"), WRONG = answer('return s;'), STILL_WRONG = answer("return s + '!';");
const OVERLAY = 91, LAUNCHER = 17;

let h, script, calls;
before(async () => {
  const llm = stub({
    streamChat: () => { const text = script[Math.min(calls++, script.length - 1)]; return (async function* () { yield text; })(); },
    streamChatWithOutcome() { return { stream: this.streamChat(), outcome: { truncated: false } }; },
    answeredBy: () => ({ route: 'natively', provider: 'natively', model: 'natively' }), performanceIdentity: undefined,
    isUsingOllama: () => false, isUsingCodexCli: () => false, getCodexSelectionAuthError: () => null, selectionStaysOnDevice: () => false,
  });
  const im = stub({ getContextEpoch: () => 0, getFormattedContext: () => '', getLastAssistantMessage: () => null, getCurrentMeetingTranscript: () => [] });
  h = loadHandlers({ appState: {
    getIntelligenceManager: () => im, processingHelper: { getLLMHelper: () => llm }, withFormulaScreenshot: async (_d, p) => p, formulaTextFor: (d) => d,
    getWindowHelper: () => ({ getOverlayWindow: () => ({ webContents: { id: OVERLAY } }) }),
  } });
  h.start();
  await h.windowOf(OVERLAY).invoke('set-code-verification', true);
});
after(() => { h.remove(); setTimeout(() => process.exit(), 200).unref(); });

// How the overlay sends its questions: typed (the V3 path), and spoken, with the prompt it wrote itself (the older path).
const HOW = {
  typed: [undefined, { parallel: true, clientRequestId: 'card-7' }],
  spoken: ['You are a real-time interview assistant.', { skipSystemPrompt: true, liveQuestion: true, parallel: true, clientRequestId: 'card-7' }],
};

/** Ask in a window; the check results it was sent (waits for the first one, or for `quiet` ms). */
async function ask(windowId, how, answers, { quiet = 8000, question = QUESTION } = {}) {
  script = answers; calls = 0;
  const w = h.windowOf(windowId);
  await w.invoke('gemini-chat-stream', question, undefined, ...HOW[how]);
  assert.ok(w.sent.some((m) => m.channel === 'gemini-stream-done'), 'the answer was written');
  const results = () => w.sent.filter((m) => m.channel.startsWith('intelligence-code-'));
  for (const end = Date.now() + quiet; Date.now() < end && results().length === 0;) await sleep(50);
  return results();
}

for (const how of Object.keys(HOW)) {
  describe(`a ${how} question`, () => {
    test('code that passes its test cases is marked, on the card of its question', async () => {
      const [result, ...more] = await ask(OVERLAY, how, [RIGHT]);
      assert.equal(result?.channel, 'intelligence-code-verified');
      assert.deepEqual({ ...result.data, question: undefined }, { question: undefined, passed: 1, total: 1, language: 'javascript', clientRequestId: 'card-7' });
      assert.equal(more.length, 0);
    });

    test('a correction that passes them is sent for that card', async () => {
      const [result] = await ask(OVERLAY, how, [WRONG, RIGHT]);
      assert.equal(result?.channel, 'intelligence-code-correction');
      assert.equal(result.data.clientRequestId, 'card-7');
      assert.equal(result.data.reVerified, true);
      assert.match(result.data.answer, /reverse\(\)/);
    });

    test('one that is still wrong, or was cut inside its code, is not', async () => {
      assert.deepEqual(await ask(OVERLAY, how, [WRONG, STILL_WRONG], { quiet: 2500 }), []);
      assert.ok(calls >= 2, 'a correction was asked for');
      assert.deepEqual(await ask(OVERLAY, how, [WRONG, `${RIGHT}\n\nThe same in one line:\n\n\`\`\`javascript\nconst rev = (s) => [...`], { quiet: 2500 }), []);
    });
  });
}

test('the launcher shows no result, so nothing is run or paid for there', async () => {
  for (const how of Object.keys(HOW)) {
    assert.deepEqual(await ask(LAUNCHER, how, [WRONG, RIGHT], { quiet: 1500 }), []);
    assert.equal(calls, 1, how);
  }
});

test('without a test case right code is neither marked nor corrected', async () => {
  assert.deepEqual(await ask(OVERLAY, 'typed', [RIGHT, WRONG], { quiet: 1500, question: 'Write a JavaScript function that reverses a string' }), []);
  assert.equal(calls, 1);
});
