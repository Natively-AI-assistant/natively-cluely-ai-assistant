// 2026-12-02: "what is an api" was typed into chat and answered there. Seven seconds later a What to Answer
// press on a screenshot of an email answered "what is an api" again.
//
// The press carried no question of its own, and the only line in the session was the typed one. The rule that
// answers the latest utterance when no interviewer line exists (always answer, 2026-09-07) took it, so the
// prompt read "# Question / what is an api / (Said aloud by the user in the meeting…)" with the screenshot as
// evidence beside it. A typed line already has its reply; on a press that shows the screen, the screen is the
// subject.
//
// The same day, by another path: the other party asked it ALOUD, a press answered it, and a press on a
// screenshot of the email answered it a second time. A spoken question that has its answer gives way to a
// screenshot the user attached (owner's decision).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const dist = path.resolve(__dirname, '../../../dist-electron/electron');
const { isTypedLineOnScreenPress, spokenQuestionWasAnswered } = await import(pathToFileURL(path.join(dist, 'llm/screenPressQuestion.js')).href);

describe('isTypedLineOnScreenPress', () => {
  const typed = { role: 'user', text: 'what is an api', typed: true };
  const spoken = { role: 'user', text: 'what is an api' };

  test('a typed line on a press that shows the screen is not the question', () => {
    assert.equal(isTypedLineOnScreenPress(typed, true), true);
  });
  test('the same typed line on a press with nothing to look at still is (always answer)', () => {
    assert.equal(isTypedLineOnScreenPress(typed, false), false);
  });
  test('a line the user said is never dropped, screen or not', () => {
    assert.equal(isTypedLineOnScreenPress(spoken, true), false);
    assert.equal(isTypedLineOnScreenPress(spoken, false), false);
  });
  test('the other party\'s lines are never dropped', () => {
    assert.equal(isTypedLineOnScreenPress({ role: 'interviewer', text: 'what is an api', typed: true }, true), false);
    assert.equal(isTypedLineOnScreenPress({ role: 'interviewer', text: 'what is an api' }, true), false);
  });
  test('a missing line is not dropped', () => {
    assert.equal(isTypedLineOnScreenPress(undefined, true), false);
    assert.equal(isTypedLineOnScreenPress(null, true), false);
  });
});

describe('spokenQuestionWasAnswered', () => {
  const Q = { role: 'interviewer', text: 'what is an api', timestamp: 1000 };
  const A = { role: 'assistant', text: 'An API is a defined way for software to talk to software.', timestamp: 2000 };
  const PRESS = 9000;
  const asked = (turns, question = Q.text, before = PRESS) => spokenQuestionWasAnswered(turns, { question, before });

  test('the question with an answer after it', () => {
    assert.equal(asked([Q, A]), true);
  });
  test('no answer yet, no turns, no question', () => {
    assert.equal(asked([Q]), false);
    assert.equal(asked([]), false);
    assert.equal(asked([Q, A], ''), false);
  });
  test('an answer written after the press was made does not count (the retry of the same press)', () => {
    assert.equal(asked([Q, { ...A, timestamp: PRESS + 1 }]), false);
    assert.equal(asked([Q, { ...A, timestamp: PRESS }]), false);
  });
  test('the reply to a line typed into chat is not the answer to the spoken question', () => {
    const typed = { role: 'user', text: 'what port does redis use', typed: true, timestamp: 3000 };
    const reply = { role: 'assistant', text: '6379.', timestamp: 3001 };
    assert.equal(asked([Q, typed, reply]), false);
    assert.equal(asked([Q, A, typed, reply]), true);
  });
  test('"okay, thanks" after the answer does not hide that the question was answered', () => {
    const ack = { role: 'interviewer', text: 'okay, thanks', timestamp: 4000 };
    const said = { role: 'user', text: 'so an api is basically a contract', timestamp: 5000 };
    assert.equal(asked([Q, A, ack, said]), true);
  });
  test('a newer question has no answer yet', () => {
    const next = { role: 'interviewer', text: 'and how would you version one?', timestamp: 4000 };
    assert.equal(asked([Q, A, next], next.text), false);
  });
  test('a question joined from two lines is found by its last line', () => {
    const one = { role: 'interviewer', text: 'Can you', timestamp: 1000 };
    const two = { role: 'interviewer', text: 'think of an api?', timestamp: 1400 };
    assert.equal(asked([one, two, A], 'Can you think of an api?'), true);
    assert.equal(asked([one, A, two], 'Can you think of an api?'), false);
  });
  test('the user\'s own spoken question: answered only by an answer after IT', () => {
    const own = { role: 'user', text: 'how many rounds are there', timestamp: 4000 };
    assert.equal(asked([Q, A, own], own.text), false);
    assert.equal(asked([Q, A, own, { ...A, timestamp: 5000 }], own.text), true);
  });
  test('a typed line is not a spoken question, and a question whose line is gone is not called answered', () => {
    const typed = { role: 'user', text: 'what is an api', typed: true, timestamp: 1000 };
    assert.equal(asked([typed, A]), false);
    assert.equal(asked([{ ...Q, text: 'something else entirely' }, A]), false);
  });
});

// The real engine and session, with the model call recorded at the seam WhatToAnswerLLM hands off.
async function press({ lines, image, page, answeredBefore, attachedByUser }) {
  const { IntelligenceEngine } = await import(pathToFileURL(path.join(dist, 'IntelligenceEngine.js')).href);
  const { SessionTracker } = require(path.join(dist, 'SessionTracker.js'));
  const dispatched = [];
  const record = (args) => dispatched.push({ user: String(args[0] ?? ''), images: args[1] });
  const helper = new Proxy({}, {
    get(_, prop) {
      if (prop === 'streamChat') return (...args) => { record(args); return (async function* () { yield 'stub answer.'; })(); };
      if (prop === 'streamChatWithOutcome') return (...args) => { record(args); return { stream: (async function* () { yield 'stub answer.'; })(), outcome: { truncated: false } }; };
      if (prop === 'fitContextForCurrentModel') return (s) => s;
      if (prop === 'canUseLocalFallback' || prop === 'isUsingOllama') return () => false;
      if (prop === 'getCurrentModel' || prop === 'getSelectedModel' || prop === 'getModelId') return () => 'test-model';
      if (prop === 'getCapabilities') return () => ({ outputBudgetTokens: 2000, supportsVision: true, supportsStreaming: true });
      if (prop === 'getPromptTier') return () => 'standard';
      if (prop === 'getKnowledgeOrchestrator') return () => null;
      if (prop === 'then' || prop === 'textTurn' || prop === 'performanceIdentity') return undefined;
      return () => undefined;
    },
  });
  const session = new SessionTracker();
  const engine = new IntelligenceEngine(helper, session);
  const now = Date.now();
  lines.forEach((line, i) => {
    const timestamp = now - (lines.length - i) * 3000;
    if (line.reply) session.addAssistantMessage(line.reply, undefined, 'manual_chat');
    else if (line.answer) session.addAssistantMessage(line.answer, undefined, 'what_to_answer');
    // Typed chat is recorded the way ipcHandlers records it (IntelligenceManager.addTranscript(seg, true)
    // → session.addTranscript); speech arrives through handleTranscript.
    else if (line.typed) session.addTranscript({ speaker: line.speaker, text: line.text, timestamp, final: true, origin: 'manual_chat' });
    else session.handleTranscript({ speaker: line.speaker, text: line.text, timestamp, final: true });
  });
  // An answer on record is older than the press that follows it; in one tick they share a millisecond.
  await new Promise((r) => setTimeout(r, 5));
  const quiet = console.log; const quietWarn = console.warn;
  console.log = () => {}; console.warn = () => {};
  try {
    await engine.runWhatShouldISay(undefined, 0.8, image ? [image] : undefined, {
      skipCooldown: true, forceFresh: true, ...(image ? { screenFromImage: true } : {}), ...(page ? { domContext: page } : {}),
      ...(answeredBefore !== undefined ? { answeredBefore } : {}),
      ...(attachedByUser !== undefined ? { attachedByUser } : {}),
    });
  } finally { console.log = quiet; console.warn = quietWarn; }
  assert.ok(dispatched.length >= 1, 'the press did not reach the model');
  const user = dispatched[0].user;
  const question = (/# Question\n([\s\S]*?)(?:\n\n|\n<|$)/.exec(user) || [])[1] ?? '';
  return { user, question, images: dispatched[0].images };
}

// The engine only passes the path on; nothing reads the file before the recorded seam.
const SHOT = path.join(dist, 'not-read-by-this-test.png');
const TYPED = { speaker: 'user', text: 'what is an api', typed: true };
const REPLY = { reply: 'An API is a defined way for one piece of software to talk to another.' };

describe('What to Answer press after typed chat', () => {
  test('typed and answered, then a screenshot: the typed line is not the question', async () => {
    const { question, images, user } = await press({ lines: [TYPED, REPLY], image: SHOT });
    assert.deepEqual(images, [SHOT], 'the screenshot rides with the request');
    assert.doesNotMatch(question, /what is an api/i);
    assert.doesNotMatch(user, /Said aloud by the user in the meeting/);
  });

  test('typed and answered, then a press on a captured page (no screenshot): the typed line is not the question', async () => {
    const { question, user } = await press({ lines: [TYPED, REPLY], page: 'Refund request from a customer: the app crashed twice and they want their money back.' });
    assert.doesNotMatch(question, /what is an api/i);
    assert.doesNotMatch(user, /Said aloud by the user in the meeting/);
  });

  test('the user SAID a question, then a screenshot: their question is still asked', async () => {
    const { question } = await press({ lines: [{ speaker: 'user', text: 'what is an api' }], image: SHOT });
    assert.match(question, /what is an api/i);
  });

  test('typed and answered, then a press with nothing on screen: unchanged, the typed line is answered', async () => {
    const { question } = await press({ lines: [TYPED, REPLY] });
    assert.match(question, /what is an api/i);
  });

  test('the other party asked, then typed chat, then a screenshot: their question is kept', async () => {
    const { question } = await press({
      lines: [{ speaker: 'interviewer', text: 'How would you roll back a failed deploy?' }, TYPED, REPLY],
      image: SHOT,
    });
    assert.match(question, /roll back a failed deploy/i);
    assert.doesNotMatch(question, /what is an api/i);
  });
});

describe('What to Answer press on a spoken question that was already answered', () => {
  const HEARD = { speaker: 'interviewer', text: 'what is an api' };
  const ANSWER = { answer: 'An API is a defined way for one piece of software to talk to another.' };
  const PAGE = 'Refund request from a customer: the app crashed twice and they want their money back.';

  test('heard and answered, then a screenshot: the old question is not asked again', async () => {
    const { question, user, images } = await press({ lines: [HEARD, ANSWER], image: SHOT });
    assert.deepEqual(images, [SHOT]);
    assert.doesNotMatch(question, /what is an api/i);
    assert.doesNotMatch(user, /Asked aloud by the other person in the meeting/);
    assert.match(user, /what is an api/i, 'the line stays in the transcript the model reads');
  });

  test('heard, not answered yet, then a screenshot: the question is asked with the screenshot', async () => {
    const { question } = await press({ lines: [HEARD], image: SHOT });
    assert.match(question, /what is an api/i);
  });

  test('heard and answered, then a press with no screenshot: unchanged, it is answered again', async () => {
    const { question } = await press({ lines: [HEARD, ANSWER] });
    assert.match(question, /what is an api/i);
  });

  test('heard and answered, then a press with a captured page only: unchanged (a page can be attached automatically)', async () => {
    const { question } = await press({ lines: [HEARD, ANSWER], page: PAGE });
    assert.match(question, /what is an api/i);
  });

  test('answered, then the other party says something new, then a screenshot: the new line is the question', async () => {
    const { question } = await press({ lines: [HEARD, ANSWER, { speaker: 'interviewer', text: 'How would you roll back a failed deploy?' }], image: SHOT });
    assert.match(question, /roll back a failed deploy/i);
  });

  test('answered, then "okay, thanks" and the user talking, then a screenshot: the old question is still not asked again', async () => {
    const { question } = await press({
      lines: [HEARD, ANSWER, { speaker: 'interviewer', text: 'okay, thanks' }, { speaker: 'user', text: 'so an api is basically a contract between two systems' }],
      image: SHOT,
    });
    assert.doesNotMatch(question, /what is an api/i);
  });

  test('heard and answered, then a press whose only image was added for a captured page: unchanged', async () => {
    const { question } = await press({ lines: [HEARD, ANSWER], image: SHOT, page: PAGE, attachedByUser: false });
    assert.match(question, /what is an api/i);
  });

  test('the user SAID a question and it was answered, then a screenshot: it is not asked again', async () => {
    const { question, user } = await press({ lines: [{ speaker: 'user', text: 'what is an api' }, ANSWER], image: SHOT });
    assert.doesNotMatch(question, /what is an api/i);
    assert.doesNotMatch(user, /Said aloud by the user in the meeting/);
  });

  test('the retry of one press keeps its question: an answer written after the press does not count', async () => {
    const { question } = await press({ lines: [HEARD, ANSWER], image: SHOT, answeredBefore: Date.now() - 60_000 });
    assert.match(question, /what is an api/i);
  });
});

describe('source pins', () => {
  const ipc = fs.readFileSync(path.resolve(__dirname, '../../ipcHandlers.ts'), 'utf8');
  const ie = fs.readFileSync(path.resolve(__dirname, '../../IntelligenceEngine.ts'), 'utf8');
  test('the press and its cropped-screenshot retry share one press time', () => {
    assert.ok((ipc.match(/answeredBefore: pressMadeAt,\n\s+attachedByUser,/g) || []).length >= 2, 'both runWhatShouldISay calls of the press must pass both');
  });
  test('what the user attached is counted before main adds a captured page\'s formula screenshot', () => {
    assert.ok(ipc.indexOf('const attachedByUser = Array.isArray(imagePaths) && imagePaths.length > 0;') > 0);
    assert.ok(ipc.indexOf('const attachedByUser = ') < ipc.indexOf('imagePaths = await appState.withFormulaScreenshot('));
  });
  test('only an image the user attached drops an answered question', () => {
    assert.match(ie, /\(options\?\.attachedByUser \?\? hasImages\) && !isSpeculative && !question\?\.trim\(\)\s+&& spokenQuestionWasAnswered\(/);
  });
  test('both press fallbacks skip a typed line on a screen press', () => {
    assert.ok((ie.match(/isTypedLineOnScreenPress\(/g) || []).length >= 2, 'the any-speaker and the user-asked-last fallbacks must both check it');
  });
  test('the press\'s turns keep the typed mark', () => {
    assert.match(ie, /item\.typed \? \{ typed: true \} : \{\}/);
  });
});
