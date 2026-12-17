// electron/services/__tests__/TechnicalInterviewSecondReview2026_12_17.test.mjs
//
// Second code review of the Technical Interview clarifying-questions work (2026-12-17), end to end on the engine:
//   1. the problem's last line, arriving just after the questions first painted, is not the interviewer's reply;
//   4. a manual press whose answer was regenerated after a non-answer ends the questions state like any shown answer;
//   5. an adopted prefetched draft records the questions from its first paint and the mode it was built in.
//
// Real SessionTracker + real IntelligenceEngine, the harness of TechnicalInterviewClarifyThenAnswer2026_12_16: only
// the provider call is stubbed.
//
// Platform: no platform branch is involved; the same on macOS and Windows.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const require = createRequire(import.meta.url);
if (!process.env.NATIVELY_TEST_USERDATA) {
  process.env.NATIVELY_TEST_USERDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ti-second-review-'));
}
const { SessionTracker } = require(path.resolve(repoRoot, 'dist-electron/electron/SessionTracker.js'));
const { IntelligenceEngine } = require(path.resolve(repoRoot, 'dist-electron/electron/IntelligenceEngine.js'));

const QUESTIONS = 'Is the input array already sorted? And how large can it get, thousands of items or millions?';
const SOLUTION = [
  '## Approach', '- Binary search, since the array is sorted.', '', '## Technique', '- Binary search.', '', '## Code',
  '```python', 'def find(a, t):', '    lo, hi = 0, len(a) - 1', '    while lo <= hi:', '        mid = (lo + hi) // 2',
  '        if a[mid] == t:', '            return mid', '        if a[mid] < t:', '            lo = mid + 1', '        else:',
  '            hi = mid - 1', '    return -1', '```', '', '## Dry Run', '- [1, 3, 5], target 3: mid is 1, found.', '',
  '## Complexity', '- Time Complexity: O(log n), because the range halves each step.', '- Space Complexity: O(1), because nothing is stored.', '',
  '## Interviewer Follow-up Points', '- Duplicates, empty input.',
].join('\n');

function makeHelper(prompts, replies) {
  let call = 0;
  const base = {
    setNegotiationCoachingHandler() {}, isUsingOllama() { return false; }, canUseLocalFallback() { return false; },
    getPromptTier() { return 'cloud'; }, getCapabilities() { return { contextWindow: 128000, supportsVision: true }; },
    fitContextForCurrentModel(x) { return x; }, rememberAnswerCall() {},
    async *streamChat(...a) {
      prompts.push(`${String(a[3] ?? '')}\n${String(a[0] ?? '')}`);
      const reply = replies[Math.min(call++, replies.length - 1)];
      // A function reply streams in parts and can act between them (a line heard mid-stream).
      if (typeof reply === 'function') yield* reply();
      else yield reply;
    },
  };
  return new Proxy(base, { get(t, k) { return k in t ? t[k] : undefined; }, has() { return true; } });
}

const PROBLEM = 'Write a function that finds a target value in an array of numbers and returns its position.';
const questionLine = (prompt) => (prompt.match(/# Question\n([^\n]*)/) || [])[1] || '';

function setup({ mode = 'technical-interview', replies }) {
  const session = new SessionTracker();
  const prompts = [];
  const engine = new IntelligenceEngine(makeHelper(prompts, replies), session);
  let activeMode = mode;
  engine.getActiveModeInfo = () => ({ id: `mode_test_${activeMode}`, templateType: activeMode, name: activeMode, isCustom: false });
  const setMode = (m) => { activeMode = m; };
  const say = (speaker, text, agoSec = 0) => session.handleTranscript({ speaker, text, timestamp: Date.now() - agoSec * 1000, final: true });
  const press = async () => {
    const before = prompts.length;
    const answer = await engine.runWhatShouldISay(undefined, 0.9, undefined, { skipCooldown: true });
    return { answer, prompt: prompts.slice(before).join('\n'), calls: prompts.length - before };
  };
  return { session, engine, say, press, prompts, setMode };
}

describe('Technical Interview, second review', () => {
  test('1. the end of the problem, heard just after the questions painted, is not the reply', async () => {
    let t;
    const TAIL = 'Take your time with it, there is no rush at all.';
    // The questions start painting, then the interviewer finishes stating the problem 400 ms later.
    const streamedQuestions = async function* () {
      yield 'Is the input array already sorted, or can it be in any order at all? ';
      yield 'And ';
      await new Promise((r) => setTimeout(r, 400));
      t.say('interviewer', TAIL);
      yield 'how large can it get, thousands of items or millions?';
    };
    t = setup({ replies: [streamedQuestions, QUESTIONS] });
    t.say('interviewer', PROBLEM, 6);
    await t.press();
    const asked = t.engine.clarifyingQuestionsAsked;
    assert.ok(asked, 'the questions were remembered');
    assert.ok(asked.problem.endsWith(TAIL), 'this test needs the last line folded into the problem as shown: ' + asked.problem);
    assert.equal(t.session.interviewerSpeechSince(asked.at), TAIL, 'this test needs the line stamped after the first paint');
    const second = await t.press();
    assert.doesNotMatch(questionLine(second.prompt), /replied to the clarifying questions/, questionLine(second.prompt));
  });

  test('4. a regenerated full answer after a non-answer ends the questions state', async () => {
    const t = setup({ replies: [QUESTIONS, '[[NO_ACTION]]', SOLUTION, 'Sure, I start with the middle element and halve the range each step.'] });
    t.say('interviewer', PROBLEM, 6);
    await t.press();
    assert.ok(t.engine.clarifyingQuestionsAsked, 'the questions were remembered');
    // A real reply comes seconds after the questions; here it must at least not share their first-paint millisecond.
    await new Promise((r) => setTimeout(r, 5));
    t.say('user', 'Is the input array already sorted, and how large can it get?');
    t.say('interviewer', 'Yes, it is sorted, and it can be up to a million elements.');
    const second = await t.press();
    assert.match(String(second.answer), /def find\(a, t\)/, 'the regenerated solution was shown: ' + String(second.answer).slice(0, 120));
    assert.equal(t.engine.clarifyingQuestionsAsked, null, 'the shown solution ended the questions state');
    t.say('interviewer', 'Okay, walk me through it.');
    const third = await t.press();
    assert.doesNotMatch(questionLine(third.prompt), /replied to the clarifying questions/, questionLine(third.prompt));
  });

  test('5. an adopted draft records the questions from its first paint, in the mode it was built in', () => {
    const t = setup({ replies: [QUESTIONS] });
    t.say('interviewer', PROBLEM, 6);
    const paintedAt = Date.now() - 3000;
    t.setMode('general'); // switched after the draft was written
    t.engine.revealSpeculativeAnswer({
      generationId: t.engine.currentGenerationId, question: PROBLEM, confidence: 0.9, text: QUESTIONS, writeDecision: undefined,
      answerType: 'dsa_question_answer', firstPaintAt: paintedAt, modeTemplateType: 'technical-interview',
    }, false, { emitted: true, pendingBuffer: '' });
    assert.ok(t.engine.clarifyingQuestionsAsked, 'the questions were remembered under the mode the draft was built in');
    assert.equal(t.engine.clarifyingQuestionsAsked.at, paintedAt);
  });

  test('5. a finished draft keeps its first paint and mode until it is adopted', () => {
    const t = setup({ replies: [QUESTIONS] });
    t.engine.completeSpeculativeRun(424242, 'q', 0.9, QUESTIONS, undefined, undefined,
      { answerType: 'dsa_question_answer', firstPaintAt: 1234, modeTemplateType: 'technical-interview' });
    assert.equal(t.engine.speculativeAnswer?.firstPaintAt, 1234);
    assert.equal(t.engine.speculativeAnswer?.modeTemplateType, 'technical-interview');
  });
});
