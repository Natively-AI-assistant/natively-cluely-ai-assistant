// The Stop key reaches the engine (2026-12-25).
//
// Stop closed the card of a button's answer, of What to answer or of an Auto Answer, and
// nobody told the engine: the answer was written to its end and came back in a second card.
// Pressed while the screenshot of a press was still being read, it did nothing at all.
//
// The real engine and the real handlers run here, with a scripted model. Shared by macOS and
// Windows: the key itself is a global shortcut that both send as the same action.

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { compiled, loadHandlers, sleep, stub } from './ipcHandlersHarness.mjs';

let manager = stub({});
let screenshot = async (_dom, paths) => paths;
const h = loadHandlers({ appState: {
  getIntelligenceManager: () => manager, withFormulaScreenshot: (...args) => screenshot(...args), formulaTextFor: (d) => d,
  processingHelper: { getLLMHelper: () => stub({}) }, onManualWhatToAnswer: () => 0, getScreenshotQueue: () => [],
} });
h.start();
after(() => { h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });
const { IntelligenceEngine } = h.require(compiled('IntelligenceEngine.js'));
const { SessionTracker } = h.require(compiled('SessionTracker.js'));
const { createPressStops } = h.require(compiled('services/pressStops.js'));
const phone = h.require(compiled('services/phoneMirrorLiveAnswers.js'));
const overlay = h.windowOf(9);

const Q = 'What is the difference between a process and a thread?';
const HEAD = 'A process owns its own address space and resources, while the threads inside it share that memory. ';
const TAIL = 'A thread is cheaper to create.';
const until = async (cond) => { const end = Date.now() + 4000; while (!cond()) { if (Date.now() > end) throw new Error('timed out'); await sleep(5); } };

const ANSWER_IT = { kind: 'answer', reason: 'answerable_question', confidence: 0.9 };
const JUDGED = { id: 'q1', text: Q, confidence: 0.9, answerability: 0.9, dialogueAct: 'question', isFollowUp: false, candidateGeneration: 1 };

/** A real engine whose model says HEAD, then waits for `go()` before TAIL. */
function engineAt() {
  const session = new SessionTracker();
  for (const speaker of ['system', 'interviewer']) session.addTranscript({ speaker, text: Q, timestamp: Date.now(), final: true });
  session.addAssistantMessage('An earlier answer about processes that is long enough to be refined.', undefined, 'what_to_answer');
  const engine = new IntelligenceEngine({ setNegotiationCoachingHandler() {} }, session);
  engine.lastTriggerTime = 0;
  engine.verifyAnswerClaims = async (o) => o.answer;
  let release;
  const waits = new Promise((r) => { release = r; });
  const model = { async *generateStream() { yield HEAD; await waits; yield TAIL; } };
  for (const llm of ['whatToAnswerLLM', 'recapLLM', 'clarifyLLM', 'codeHintLLM', 'brainstormLLM', 'followUpLLM', 'followUpQuestionsLLM', 'liveHelperLLM']) engine[llm] = model;
  const seen = [];
  const note = (name, pick) => engine.on(name, (...args) => seen.push([name, pick(...args)]));
  note('suggested_answer', (text) => text); note('suggested_answer_discard', (reason) => reason); note('error', (e) => e.message);
  for (const kind of ['recap', 'clarify', 'refined_answer', 'follow_up_questions_update', 'live_helper']) note(kind, (text) => text);
  let words = 0;
  for (const kind of ['suggested_answer_token', 'recap_token', 'clarify_token', 'refined_answer_token', 'follow_up_questions_token', 'live_helper_token']) engine.on(kind, () => { words++; });
  return { engine, session, seen, go: release, started: () => until(() => words > 0) };
}
const PRESSES = {
  'What to answer': (e) => e.runWhatShouldISay(Q, 0.9, undefined, { skipCooldown: true, forceFresh: true }),
  Recap: (e) => e.runRecap(), Clarify: (e) => e.runClarify(), 'Code hint': (e) => e.runCodeHint(undefined, 'Reverse a linked list in place.'),
  Brainstorm: (e) => e.runBrainstorm(undefined, 'Design a rate limiter.'), Shorten: (e) => e.runFollowUp('shorten'),
  'Follow-up questions': (e) => e.runFollowUpQuestions(), 'What did I miss?': (e) => e.runLiveHelper('catch_me_up'),
};

describe('the engine', () => {
  for (const [name, press] of Object.entries(PRESSES)) {
    test(`${name}: ends there, comes back without an answer, and the next press answers`, async () => {
      const { engine, session, seen, go, started } = engineAt();
      const transcript = JSON.stringify(session.getFullTranscript());
      const running = press(engine);
      await started();
      const before = engine.currentGenerationId;
      assert.equal(engine.stopRunningAnswer(), before, 'the run that is over');
      assert.equal(engine.getActiveMode(), 'idle');
      go();
      assert.equal(await running, null);
      assert.deepEqual(seen.filter(([kind]) => kind !== 'suggested_answer_discard'), [], 'neither its answer nor an error');
      if (name === 'What to answer') assert.deepEqual(seen, [['suggested_answer_discard', 'stopped']]);
      assert.equal(JSON.stringify(session.getFullTranscript()), transcript, 'the session is untouched');
      assert.equal(await PRESSES['What to answer'](engine), HEAD + TAIL);
    });
  }

  test('nothing running: nothing changes', () => {
    const { engine, seen } = engineAt();
    const before = engine.currentGenerationId;
    assert.equal(engine.stopRunningAnswer(), before);
    assert.equal(engine.currentGenerationId, before);
    assert.deepEqual(seen, []);
  });

  for (const [name, finished] of [['still being written', false], ['finished', true]]) {
    test(`an answer prepared ahead (${name}) is not on screen: an Auto Answer can still use it`, async () => {
      const { engine, seen, go } = engineAt();
      const numbers = [];
      engine.on('suggested_answer', (_text, _question, _confidence, generation) => numbers.push(generation));
      engine.planSuggestionTrigger = async () => ANSWER_IT;
      engine.prefetchAutoAnswer('q1', Q);
      await until(() => engine.isAnswerStreaming());
      await sleep(50);
      if (finished) { go(); await until(() => !engine.isAnswerStreaming()); }
      const over = engine.stopRunningAnswer();
      const answered = engine.runAutoAnswer(JUDGED, { reuseSpeculative: true, context: '' });
      go();
      await answered;
      await until(() => seen.length > 0);
      assert.deepEqual(seen, [['suggested_answer', HEAD + TAIL]]);
      assert.ok(numbers[0] > over, `shown as run ${numbers[0]}; the overlay hides every run up to ${over}`);
    });
  }

  test('a finished draft older than the answer that is stopped: its question is answered afresh', async () => {
    const { engine, seen, go, started } = engineAt();
    engine.planSuggestionTrigger = async () => ANSWER_IT;
    engine.prefetchAutoAnswer('q1', Q);
    await sleep(50);
    go();
    await until(() => !engine.isAnswerStreaming());
    engine.recapLLM = { async *generateStream() { yield HEAD; await new Promise(() => {}); } };
    void engine.runRecap();
    await started();
    const over = engine.stopRunningAnswer();
    let shown = 0;
    engine.on('suggested_answer', (_text, _question, _confidence, generation) => { shown = generation; });
    await engine.runAutoAnswer(JUDGED, { reuseSpeculative: true, context: '' });
    await until(() => shown);
    assert.equal(seen.at(-1)[1], HEAD + TAIL);
    assert.ok(shown > over, `run ${shown}, over: ${over}`);
  });

  test('an automatic question that is still being judged starts no answer after the Stop', async () => {
    const { engine, seen, go } = engineAt();
    let judged;
    engine.planSuggestionTrigger = () => new Promise((r) => { judged = () => r(ANSWER_IT); });
    const trigger = engine.runAutoAnswer(JUDGED, { reuseSpeculative: false, context: '' });
    await until(() => judged);
    engine.stopRunningAnswer();
    go(); judged();
    await trigger;
    await sleep(50);
    assert.deepEqual(seen, []);
    assert.equal(engine.getActiveMode(), 'idle');
  });
});

test('a press that another one replaces returns no answer, whatever it had written', async () => {
  for (const [name, press] of Object.entries(PRESSES)) {
    const { engine, seen, go, started } = engineAt();
    const first = press(engine);
    await started();
    const second = engine.runClarify();
    go();
    assert.equal(await first, null, name);
    assert.equal(await second, HEAD + TAIL);
    assert.deepEqual(seen.filter(([kind]) => kind !== 'suggested_answer_discard'), [['clarify', HEAD + TAIL]], name);
  }
});

// The overlay keeps the words of an Auto Answer that a waiting Code hint replaced; those of one that another
// Auto Answer replaced go, as always.
test('an Auto Answer that is replaced says whether another Auto Answer did it', async () => {
  const other = { ...JUDGED, id: 'q2', text: 'How would you test a web server under load?' };
  for (const [by, next, byAuto] of [['another Auto Answer', (e) => e.runAutoAnswer(other, { reuseSpeculative: false, context: '' }), true], ['a Code hint', PRESSES['Code hint'], false]]) {
    const { engine, go, started } = engineAt();
    engine.planSuggestionTrigger = async () => ANSWER_IT;
    const said = [];
    engine.on('suggested_answer_discard', (reason, _generation, byAutoAnswer) => said.push([reason, byAutoAnswer]));
    const first = engine.runAutoAnswer(JUDGED, { reuseSpeculative: false, context: '' });
    await started();
    const second = next(engine);
    await sleep(50);
    go();
    await Promise.all([first, second]);
    assert.deepEqual(said, [['superseded', byAuto]], by);
  }
});

describe('the buttons', () => {
  const BUTTONS = {
    'generate-what-to-say': ['runWhatShouldISay', 'answer'], 'generate-recap': ['runRecap', 'summary'], 'generate-clarify': ['runClarify', 'clarification'],
    'generate-code-hint': ['runCodeHint', 'hint'], 'generate-brainstorm': ['runBrainstorm', 'script'], 'generate-follow-up-questions': ['runFollowUpQuestions', 'questions'],
  };
  for (const [channel, [run, field]] of Object.entries(BUTTONS)) {
    test(`${channel} returns at once when stopped, whatever its provider is doing`, async () => {
      let started = 0;
      manager = stub({ stopRunningAnswer: () => 7, [run]: () => { started++; return new Promise(() => {}); } });
      const pressed = overlay.invoke(channel);
      await until(() => started === 1);
      assert.deepEqual(await overlay.invoke('stop-live-answer'), { stoppedThrough: 7 });
      const result = await Promise.race([pressed, sleep(1000).then(() => 'still waiting')]);
      assert.equal(result[field], null, JSON.stringify(result));
      if (field === 'answer') assert.equal(result.replaced, true, 'the overlay leaves out "No answer yet"');
    });
  }

  test('stopped while its screenshot is being read, a press asks nobody', async () => {
    let read;
    let asked = 0;
    screenshot = () => new Promise((r) => { read = r; });
    manager = stub({ stopRunningAnswer: () => 3, runWhatShouldISay: async () => { asked++; return 'An answer nobody waits for.'; } });
    const pressed = overlay.invoke('generate-what-to-say');
    await until(() => read);
    await overlay.invoke('stop-live-answer');
    screenshot = async (_dom, paths) => paths;
    read(undefined);
    const { answer, replaced } = await pressed;
    assert.deepEqual([answer, replaced, asked], [null, true, 0]);
    assert.equal((await overlay.invoke('generate-what-to-say')).answer, 'An answer nobody waits for.', 'the next press is a new one');
  });

  test('replaced by another button it says so; an answer that found nothing does not', async () => {
    const { engine, go, started } = engineAt();
    manager = new Proxy(engine, { get: (t, key) => (key in t ? (typeof t[key] === 'function' ? t[key].bind(t) : t[key]) : () => undefined) });
    const first = overlay.invoke('generate-what-to-say', Q);
    await started();
    const recap = overlay.invoke('generate-recap');
    go();
    assert.deepEqual([(await first).answer, (await first).replaced, 'gaveWay' in (await first)], [null, true, false]);
    assert.equal((await recap).summary, HEAD + TAIL);
    manager = stub({ runWhatShouldISay: async () => null });
    const nothing = await overlay.invoke('generate-what-to-say', Q);
    assert.deepEqual([nothing.answer, 'replaced' in nothing], [null, false]);
  });
});

describe('a press still reading its screenshot when another button is pressed', () => {
  const pressReading = async () => {
    let read;
    screenshot = () => new Promise((r) => { read = r; });
    const pressed = overlay.invoke('generate-what-to-say', Q);
    await until(() => read);
    screenshot = async (_dom, paths) => paths;
    return { pressed, read: () => read(undefined) };
  };
  const real = (engine) => new Proxy(engine, { get: (t, key) => (key in t ? (typeof t[key] === 'function' ? t[key].bind(t) : t[key]) : () => undefined) });

  test('gives way to the answer being written: that one is written to its end', async () => {
    const { engine, seen, go, started } = engineAt();
    manager = real(engine);
    const older = await pressReading();
    const recap = overlay.invoke('generate-recap');
    await started();
    older.read();
    const { answer, replaced, gaveWay } = await older.pressed;
    assert.deepEqual([answer, replaced, gaveWay], [null, true, true], 'and the overlay leaves out "No answer yet"');
    go();
    assert.equal((await recap).summary, HEAD + TAIL);
    assert.deepEqual(seen, [['recap', HEAD + TAIL]]);
  });

  for (const [name, summary] of [['has its answer', 'A recap.'], ['found nothing to say', null]]) {
    test(`is answered when the other one ${name} by then`, async () => {
      manager = stub({ runWhatShouldISay: async () => 'An answer.', runRecap: async () => summary });
      const older = await pressReading();
      assert.equal((await overlay.invoke('generate-recap')).summary, summary);
      older.read();
      assert.equal((await older.pressed).answer, 'An answer.');
    });
  }

  test('a refused screenshot asked again is the same press: a later one is not cut for it', async () => {
    const stops = createPressStops();
    const [first, second] = [stops.begin(), stops.begin()];
    assert.equal(await first.run(async () => 'a refusal'), 'a refusal');
    let end;
    const later = second.run(() => new Promise((r) => { end = r; }));
    assert.equal(await first.run(async () => { throw new Error('asked again'); }), null);
    assert.deepEqual([first.gaveWay, first.stopped, second.gaveWay], [true, false, false]);
    end('the later answer');
    assert.equal(await later, 'the later answer');
    assert.equal(await first.run(async () => 'asked again'), 'asked again');
  });
});

test('a stopped press: its late answer or error is not looked at, and it returns when it is released', async () => {
  const stops = createPressStops();
  const late = []; // resolve and reject of two running calls
  const call = () => new Promise((resolve, reject) => late.push({ resolve, reject }));
  const events = [];
  const runs = [stops.begin(), stops.begin()].map((press) => { const run = press.run(call); run.then((v) => events.push(v), (e) => events.push(e)); return { press, run }; });
  const release = stops.stopAll();
  assert.deepEqual(runs.map(({ press }) => press.stopped), [true, true]);
  late[0].resolve('too late'); late[1].reject(new Error('too late'));
  await sleep(5);
  assert.deepEqual(events, [], 'not before the words that are still on their way are out');
  release();
  await sleep(5);
  assert.deepEqual(events, [null, null]);
  assert.equal(await runs[0].press.run(async () => 'a second try'), null, 'a stopped press starts nothing more');
  assert.equal(await stops.begin().run(async () => 'an answer'), 'an answer');
  await assert.rejects(stops.begin().run(async () => { throw new Error('a real failure'); }), /a real failure/);
});

test('the paired phone keeps the words of a stopped answer', async () => {
  for (const [name, press] of Object.entries(PRESSES)) {
    const { engine, go, started } = engineAt();
    const sent = [];
    const mirror = phone.wireLiveAnswersToPhone(engine, () => ({
      publishUserMessage() {}, publishError() {}, publishAssistantMessage() {}, publishToken() {},
      publishDiscard: () => sent.push('removed'), publishDone: (_id, text) => sent.push(text),
    }));
    const running = phone.startPhonePress().run(() => press(engine));
    await started();
    await sleep(20);
    phone.endStoppedPhoneAnswers(engine.stopRunningAnswer());
    go();
    await running;
    await sleep(20);
    assert.deepEqual(sent.map((text) => text.trim()), [HEAD.trim()], name);
    mirror.dispose();
  }
});
