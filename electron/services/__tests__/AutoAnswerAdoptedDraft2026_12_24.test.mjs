// electron/services/__tests__/AutoAnswerAdoptedDraft2026_12_24.test.mjs
//
// Review 2026-12-24: an answer Auto Answer prepared ahead IS the answer once
// the judge says yes ("adopted"). Shared by macOS and Windows.
//   - A second question judged while it was being written replaced it in the
//     middle of a sentence; a plain automatic answer always refused that.
//   - It had no time limit: a provider that went quiet held it for 45 s, where
//     the same question without a draft ended after 8 s.
//   - Shorten, Code hint and Brainstorm told the engine "idle" when an answer
//     replaced them, so Auto Answer started another one on top of it.
//   - The clarifying questions of the last meeting were still open in the next.
//
// The real engine runs with a scripted model; time is stepped, not waited for.

import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => path.join(repoRoot, 'dist-electron/electron', p);
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return { app: { isReady: () => false, isPackaged: false, getPath: () => path.join(repoRoot, '.no-such-profile'), getAppPath: () => repoRoot, getName: () => 'natively-test', getVersion: () => '0.0.0-test', on() {}, whenReady: () => new Promise(() => {}) }, BrowserWindow: { getAllWindows: () => [] } };
  return originalLoad.call(this, request, ...rest);
};
after(() => { Module._load = originalLoad; });
const { IntelligenceEngine } = await import(pathToFileURL(dist('IntelligenceEngine.js')).href);
const { SessionTracker } = require(dist('SessionTracker.js'));
const { raceStreamWithDeadline } = await import(pathToFileURL(dist('llm/liveDeadlines.js')).href);

const Q = 'What is the difference between a process and a thread?';
const HEAD = 'A process owns its own address space and resources, while threads inside it share that memory. Because of that, a thread is cheaper to create and to switch between, but one bad write can ';
const real = { sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

function makeEngine(stream) {
  const session = new SessionTracker();
  const engine = new IntelligenceEngine({ setNegotiationCoachingHandler() {} }, session);
  engine.lastTriggerTime = 0;
  engine.planSuggestionTrigger = async () => ({ kind: 'answer', reason: 'answerable_question', confidence: 0.9 });
  engine.verifyAnswerClaims = async (o) => o.answer;
  engine.whatToAnswerLLM = { generateStream: stream };
  const seen = { finals: [], discards: [], tokens: [], modes: [], errors: [] };
  engine.on('suggested_answer', (text, _q, _c, gen, _s, stop) => seen.finals.push({ text, gen, stop }));
  engine.on('suggested_answer_discard', (reason, gen) => seen.discards.push({ reason, gen }));
  engine.on('suggested_answer_token', (t, _q, _c, gen) => seen.tokens.push({ t, gen }));
  engine.on('mode_changed', (m) => seen.modes.push(m));
  engine.on('error', (e) => seen.errors.push(e.message));
  session.addTranscript({ speaker: 'interviewer', text: Q, timestamp: Date.now(), final: true });
  return { engine, session, seen };
}
const ask = (id, text = Q) => [{ id, text, confidence: 0.9, answerability: 0.9, dialogueAct: 'question', isFollowUp: false, candidateGeneration: 1 }, { reuseSpeculative: true, context: '' }];
const until = async (cond, ms = 4000) => { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) throw new Error('timed out'); await real.sleep(5); } };

test('a second question does not replace the prepared answer that is on screen', async () => {
  let finish;
  const { engine, seen } = makeEngine(async function* () { yield HEAD; await new Promise((r) => { finish = r; }); yield 'corrupt the whole process.'; });
  engine.prefetchAutoAnswer('q1', Q);
  await until(() => typeof finish === 'function');
  assert.equal(engine.canAutoAnswer(), true, 'a draft nobody has adopted is not a busy engine');
  void engine.runAutoAnswer(...ask('q1'));
  await until(() => seen.tokens.length > 0);
  engine.lastTriggerTime = 0; // well past the cooldown
  assert.equal(engine.canAutoAnswer(), false, 'the answer on screen is');
  finish();
  await until(() => seen.finals.length === 1);
  assert.match(seen.finals[0].text, /corrupt the whole process\.$/);
  assert.deepEqual(seen.discards, []);
  await until(() => engine.getActiveMode() === 'idle');
  engine.lastTriggerTime = 0;
  assert.equal(engine.canAutoAnswer(), true, 'and the next question has its turn');
});

for (const [label, head, final, stop] of [
  ['goes quiet half way', true, /address space/, 'stall_timeout'],
  ['never says a word', false, /did not produce an answer in time/, undefined],
]) {
  test(`a prepared answer whose provider ${label} ends after the normal limit`, async () => {
    const { engine, seen } = makeEngine(async function* () { if (head) yield HEAD; await new Promise(() => {}); });
    engine.prefetchAutoAnswer('q1', Q);
    await until(() => engine.isAnswerStreaming());
    await real.sleep(150);
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    try {
      void engine.runAutoAnswer(...ask('q1'));
      let seconds = 0;
      while (!seen.finals.length && seconds < 44) {
        for (let i = 0; i < 10; i++) { mock.timers.tick(100); await new Promise((r) => setImmediate(r)); }
        seconds++;
      }
      assert.ok(seen.finals.length === 1 && seconds <= 12, `ended after ${seconds} s with ${seen.finals.length} answers`);
      assert.match(seen.finals[0].text, final);
      assert.equal(seen.finals[0].stop, stop);
    } finally { mock.timers.reset(); }
  });
}

test('the time limits: off for a draft, counted from its adoption, unchanged for the rest', async () => {
  const quiet = async function* () { await new Promise(() => {}); };
  const run = (extra, stream = quiet) => {
    let text = '';
    const t0 = Date.now();
    return raceStreamWithDeadline({
      stream: stream(), firstUsefulDeadlineMs: 80, interTokenStallMs: 80, onToken: (t) => { text += t; }, isUsefulYet: () => text.length > 3, ...extra,
    }).then((reason) => ({ reason, ms: Date.now() - t0, text }));
  };
  assert.equal((await run({})).reason, 'first_useful_timeout');

  const waits = await Promise.race([run({ isSpeculative: true, adopted: new Promise(() => {}) }), real.sleep(300).then(() => 'still waiting')]);
  assert.equal(waits, 'still waiting', 'a draft nobody adopts is never timed out');

  const late = await run({ isSpeculative: true, adopted: real.sleep(200) });
  assert.equal(late.reason, 'first_useful_timeout');
  assert.ok(late.ms >= 270 && late.ms < 700, `${late.ms} ms: the full limit after the adoption`);

  const half = await run({ isSpeculative: true, adopted: real.sleep(200) }, async function* () { yield 'some words'; await new Promise(() => {}); });
  assert.equal(half.reason, 'stall_timeout');
  assert.ok(half.ms >= 270 && half.ms < 700, `${half.ms} ms`);

  const seen = [];
  const whole = await run({ isSpeculative: true, adopted: real.sleep(20), observe: (o) => seen.push(o) }, async function* () { for (const w of ['one ', 'two ', 'three']) { await real.sleep(25); yield w; } });
  assert.deepEqual([whole.reason, whole.text], ['done', 'one two three'], 'no word is lost or doubled at the adoption');
  assert.equal(seen[0].chunkCount, 3);
  assert.equal(seen[0].speculative, false);
});

for (const [label, start, mode] of [
  ['Shorten', (e) => e.runFollowUp('shorten'), 'follow_up'],
  ['Code hint', (e) => e.runCodeHint(undefined, 'Reverse a linked list in place.'), 'code_hint'],
  ['Brainstorm', (e) => e.runBrainstorm(undefined, 'Design a rate limiter.'), 'brainstorm'],
]) {
  test(`${label} replaced by an answer leaves the engine to that answer`, async () => {
    let finish;
    const { engine, session, seen } = makeEngine(async function* () { yield HEAD; await new Promise((r) => { finish = r; }); yield 'corrupt it all.'; });
    const slow = { async *generateStream() { for (let i = 0; i < 200; i++) { yield 'word '; await real.sleep(5); } } };
    Object.assign(engine, { followUpLLM: slow, codeHintLLM: slow, brainstormLLM: slow });
    session.addAssistantMessage('A process has its own memory; threads share it, and are cheaper.', undefined, 'what_to_answer');
    const pressed = start(engine);
    await until(() => engine.getActiveMode() === mode);
    await real.sleep(60);
    const usageBefore = session.getFullUsage().length;
    void engine.runWhatShouldISay(Q, 0.9, undefined, { skipCooldown: true });
    await until(() => typeof finish === 'function');
    assert.equal(await pressed, null);
    assert.equal(engine.getActiveMode(), 'what_to_say');
    assert.ok(!seen.modes.slice(seen.modes.indexOf('what_to_say')).includes('idle'), 'never reported idle under the answer');
    assert.equal(session.getFullUsage().length, usageBefore, 'the replaced press leaves no record');
    assert.deepEqual(seen.errors, []);
    finish();
    await until(() => seen.finals.length === 1 && engine.getActiveMode() === 'idle');
  });
}

test('Recap pressed over an answer keeps its own mode', async () => {
  const { engine, seen } = makeEngine(async function* () { for (let i = 0; i < 400; i++) { yield 'word '; await real.sleep(5); } });
  engine.recapLLM = { async *generateStream() { for (let i = 0; i < 40; i++) { yield 'recap '; await real.sleep(5); } } };
  void engine.runWhatShouldISay(Q, 0.9, undefined, { skipCooldown: true });
  await until(() => seen.tokens.length > 0);
  const recap = engine.runRecap();
  await real.sleep(80);
  assert.equal(engine.getActiveMode(), 'recap');
  await recap;
  assert.equal(engine.getActiveMode(), 'idle');
});

test('a new meeting starts without the clarifying questions of the last one', () => {
  const { engine } = makeEngine(async function* () {});
  engine.designQuestionsAsked = { problem: 'Design a URL shortener.', at: Date.now() };
  engine.clarifyingQuestionsAsked = { problem: 'Two sum', at: Date.now(), questions: 'Is the array sorted?' };
  engine.beginMeetingConversation('conv_2');
  assert.equal(engine.designQuestionsAsked, null);
  assert.equal(engine.clarifyingQuestionsAsked, null);
});
