// Direct Assist, 2026-12-25: after a few long pastes the chat was longer than
// main accepts with one request, and every further question was refused, for
// good: a turn is only added after an answer, so nothing ever made it shorter.
// The overlay leaves the oldest turns out now; main's check stays as a guard.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadHandlers, sleep, stub, ROOT } from './ipcHandlersHarness.mjs';
import { directHistoryToSend, DIRECT_HISTORY_MAX_CHARS } from '../../../src/lib/directAssistHistory.mjs';

const prompts = [];
const llm = stub({
  getDirectAssistSelection: () => ({ provider: 'claude', model: 'claude-opus-5-5' }),
  streamDirectAssist: async function* answer(request) { prompts.push(request.userPrompt); yield `ANSWER-${prompts.length}`; },
});
const h = loadHandlers({ appState: { processingHelper: { getLLMHelper: () => llm }, getIntelligenceManager: () => null } });
h.start();
const overlay = h.windowOf(91);
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });

/** One question the way the overlay asks it; resolves with main's reply once the answer has ended. */
async function ask(requestId, currentRequest, history) {
  const reply = await overlay.invoke('direct-assist-stream', { requestId, source: 'typed', currentRequest, history });
  const ended = () => overlay.sent.some(({ data }) => data?.requestId === requestId && (data.type === 'done' || data.type === 'error'));
  for (let i = 0; reply.accepted && !ended() && i < 200; i += 1) await sleep(5);
  return reply;
}

test('after five long pastes the next questions are answered, with the newest turns', async () => {
  assert.equal((await overlay.invoke('set-direct-assist-enabled', true)).success, true);
  let chat = [];
  for (let n = 1; n <= 9; n += 1) {
    const question = n <= 5 ? `PASTE-${n} ${'x'.repeat(45_000)}` : `And in one sentence? (${n})`;
    const reply = await ask(`paste-${n}`, question, directHistoryToSend(chat));
    assert.equal(reply.accepted, true, `question ${n}: ${reply.error?.message}`);
    chat = [...chat, { role: 'user', content: question }, { role: 'assistant', content: `ANSWER-${n}` }].slice(-24);
  }
  const last = prompts.at(-1);
  for (const mark of ['PASTE-2 ', 'PASTE-5 ', 'ANSWER-5', 'ANSWER-8', '(8)', '(9)']) assert.ok(last.includes(mark), `${mark} is in the prompt`);
  assert.ok(!last.includes('PASTE-1 '), 'the oldest paste is what is left out');
});

test('a caller that sends too much is still refused', async () => {
  const history = [{ role: 'user', content: 'x'.repeat(DIRECT_HISTORY_MAX_CHARS) }, { role: 'assistant', content: 'y' }];
  const reply = await ask('too-much', 'And now?', history);
  assert.equal(reply.accepted, false);
  assert.equal(reply.error.code, 'CONTEXT_TOO_LARGE');
  assert.equal((await ask('just-fits', 'And now?', history.slice(0, 1))).accepted, true, 'the two limits are the same');
});

test('a chat that fits is sent as it is, and the newest 24 turns at most', () => {
  const chat = Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `turn ${i}`, ...(i === 28 ? { imagePaths: ['a.png'] } : {}) }));
  assert.deepEqual(directHistoryToSend(chat.slice(0, 4)), chat.slice(0, 4));
  assert.deepEqual(directHistoryToSend(chat), chat.slice(-24));
  assert.equal(chat.length, 30, 'the chat itself is not touched');
  assert.deepEqual(directHistoryToSend([{ role: 'user', content: 'x'.repeat(DIRECT_HISTORY_MAX_CHARS + 1) }]), []);
});

test('the overlay sends its chat through it', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src/components/NativelyInterface.tsx'), 'utf8');
  assert.match(source, /history: directHistoryToSend\(directAssistHistoryRef\.current\),/);
});
