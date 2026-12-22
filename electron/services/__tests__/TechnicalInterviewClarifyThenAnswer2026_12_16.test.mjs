// electron/services/__tests__/TechnicalInterviewClarifyThenAnswer2026_12_16.test.mjs
//
// Technical Interview, an incomplete coding problem (owner decision 2026-12-16):
//   turn 1  Natively shows the one or two clarifying questions for the user to read aloud;
//   turn 2  the interviewer replies, and the answer is the full solution.
//
// Two things broke that before:
//   - the coding format check rebuilt the questions into a six-section scaffold ("The model did not return code");
//   - the reply ("yes, it's sorted, up to a million items") has no coding words, so the next turn was planned as
//     general talk, with no coding contract.
//
// Real SessionTracker + real IntelligenceEngine.runWhatShouldISay, the same harness as
// WtaActiveCodingProblemSpoken2026_11_15: only the provider call is stubbed. It returns what a model would, and
// captures the prompt that would leave the process.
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
  process.env.NATIVELY_TEST_USERDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ti-clarify-then-answer-'));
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

// A scripted provider: each call returns the next reply, and every prompt is kept.
function makeHelper(prompts, replies) {
  let call = 0;
  const base = {
    setNegotiationCoachingHandler() {}, isUsingOllama() { return false; }, canUseLocalFallback() { return false; },
    getPromptTier() { return 'cloud'; }, getCapabilities() { return { contextWindow: 128000, supportsVision: true }; },
    fitContextForCurrentModel(x) { return x; }, rememberAnswerCall() {},
    async *streamChat(...a) {
      prompts.push(`${String(a[3] ?? '')}\n${String(a[0] ?? '')}`);
      yield replies[Math.min(call++, replies.length - 1)];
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
  if (mode !== 'general') engine.getActiveModeInfo = () => ({ id: `mode_test_${mode}`, templateType: mode, name: mode, isCustom: false });
  const say = (speaker, text, agoSec = 0) => session.handleTranscript({ speaker, text, timestamp: Date.now() - agoSec * 1000, final: true });
  const press = async () => {
    const before = prompts.length;
    const answer = await engine.runWhatShouldISay(undefined, 0.9, undefined, { skipCooldown: true });
    // A reply counts only when it is heard AFTER the questions reached the screen. Said in the same millisecond it was
    // skipped, and this file failed about one run in three on a fast machine (seen 2026-12-17). Real speech is later.
    await new Promise((resolve) => setTimeout(resolve, 4));
    return { answer, prompt: prompts.slice(before).join('\n'), calls: prompts.length - before };
  };
  return { session, engine, say, press, prompts };
}

describe('Technical Interview: clarifying questions, then the full answer', () => {
  test('turn 1: the questions are shown as the model wrote them, not rebuilt into a scaffold', async () => {
    const t = setup({ replies: [QUESTIONS, SOLUTION] });
    t.say('interviewer', PROBLEM, 6);
    assert.equal(t.session.getDetectedCodingQuestion().question, PROBLEM, 'the problem is the session\'s active coding problem');
    const first = await t.press();
    assert.match(first.prompt, /<coding_contract>/, 'turn 1 is a coding turn');
    assert.match(first.prompt, /One case comes before this contract/);
    assert.equal(String(first.answer).trim(), QUESTIONS);
    assert.doesNotMatch(String(first.answer), /did not return code|O\(\?\)|## Approach/);
  });

  test('turn 2: the interviewer\'s reply goes out as a coding turn about that problem, and the solution comes back whole', async () => {
    const t = setup({ replies: [QUESTIONS, SOLUTION] });
    t.say('interviewer', PROBLEM, 6);
    await t.press();
    t.say('user', 'Is the input array already sorted, and how large can it get, thousands of items or millions?');
    t.say('interviewer', 'Yes, it is sorted, and it can be up to a million elements.');
    assert.equal(t.session.getDetectedCodingQuestion().question, PROBLEM, 'the reply did not replace or extend the stored problem');
    const second = await t.press();
    assert.ok(second.calls >= 1, 'the provider was called for the reply turn');
    assert.match(second.prompt, /<coding_contract>/, 'the reply turn has no coding contract');
    const q = questionLine(second.prompt);
    assert.match(q, /^Yes, it is sorted, and it can be up to a million elements\. \(follow-up to the coding problem: "Write a function that finds a target value/, q);
    assert.match(q, /The interviewer has now replied to the clarifying questions: "/);
    assert.match(q, /Do not ask again: state any detail still missing as an assumption\.\)$/);
    assert.match(String(second.answer), /## Code\n```python\ndef find\(a, t\):/);
    assert.match(String(second.answer), /## Complexity/);
  });

  test('the reply right after the problem, with nothing from the user between: the session appends it to the stored problem, and it is still tied back', async () => {
    const t = setup({ replies: [QUESTIONS, SOLUTION] });
    t.say('interviewer', PROBLEM, 6);
    await t.press();
    t.say('interviewer', 'Yes, it is sorted, and it can be up to a million elements.');
    const stored = t.session.getDetectedCodingQuestion().question;
    assert.ok(stored.startsWith(PROBLEM) && stored.length > PROBLEM.length, 'this test needs the appended form: ' + stored);
    const second = await t.press();
    assert.match(second.prompt, /<coding_contract>/);
    assert.match(questionLine(second.prompt), /The interviewer has now replied to the clarifying questions/);
    assert.match(String(second.answer), /## Code\n```python\ndef find\(a, t\):/);
  });

  test('a short reply is enough', async () => {
    const t = setup({ replies: [QUESTIONS, SOLUTION] });
    t.say('interviewer', PROBLEM, 6);
    await t.press();
    t.say('user', 'Is the input array already sorted, and how large can it get, thousands of items or millions?');
    t.say('interviewer', 'Yes, sorted.');
    const second = await t.press();
    assert.match(second.prompt, /<coding_contract>/);
    assert.match(questionLine(second.prompt), /\(follow-up to the coding problem: "Write a function that finds a target value/);
    assert.match(questionLine(second.prompt), /The interviewer has now replied to the clarifying questions/);
  });

  test('numbered questions are shown as written too', async () => {
    const numbered = '1. Is the array sorted?\n2. Can the same value appear more than once?';
    const t = setup({ replies: [numbered, SOLUTION] });
    t.say('interviewer', PROBLEM, 6);
    const first = await t.press();
    assert.equal(String(first.answer).trim(), numbered);
    t.say('user', 'Is the array sorted, and can the same value appear more than once?');
    t.say('interviewer', 'It is sorted and there are no duplicates in it.');
    const second = await t.press();
    assert.match(questionLine(second.prompt), /The interviewer has now replied to the clarifying questions/);
  });

  test('after the full answer the memory is cleared: a later plain line is not tied back', async () => {
    const t = setup({ replies: [QUESTIONS, SOLUTION, 'Sounds good.'] });
    t.say('interviewer', PROBLEM, 6);
    await t.press();
    t.say('interviewer', 'Yes, it is sorted, and it can be up to a million elements.');
    await t.press();
    t.say('user', 'So I would use a binary search here, halving the range on every step until I find it.');
    t.say('interviewer', 'Okay great, thanks for walking me through it.');
    const third = await t.press();
    assert.doesNotMatch(questionLine(third.prompt), /replied to the clarifying questions/);
  });

  test('a new question right after the questions keeps its own route', async () => {
    const t = setup({ replies: [QUESTIONS, 'I raised it with them directly and we agreed a plan.'] });
    t.say('interviewer', PROBLEM, 6);
    await t.press();
    t.say('interviewer', 'Actually, before that, tell me about a time you disagreed with your manager.');
    const second = await t.press();
    const q = questionLine(second.prompt);
    assert.doesNotMatch(q, /follow-up to the coding problem|replied to the clarifying questions/, q);
    assert.doesNotMatch(second.prompt, /<coding_contract>/);
  });

  // Code review 2026-12-17: the reply is what the interviewer says AFTER the questions are on screen.
  test('a second press with nothing said since the questions is not tied back', async () => {
    const t = setup({ replies: [QUESTIONS, QUESTIONS] });
    t.say('interviewer', PROBLEM, 6);
    await t.press();
    const second = await t.press();
    assert.doesNotMatch(questionLine(second.prompt), /replied to the clarifying questions/);
  });

  test('small talk after the questions is not tied back', async () => {
    const t = setup({ replies: [QUESTIONS, 'Pretty good, thanks.'] });
    t.say('interviewer', PROBLEM, 6);
    await t.press();
    t.say('interviewer', "By the way, how's your week going?");
    const second = await t.press();
    assert.doesNotMatch(questionLine(second.prompt), /replied to the clarifying questions/);
  });

  // (What the format check does with such an answer in another mode is covered in PromptReviewFixes2026_12_16: for
  // this wording the turn asks for code only, a shape that was never rebuilt.)
  test('outside Technical Interview nothing is remembered: the reply is not tied back', async () => {
    const t = setup({ mode: 'looking-for-work', replies: [QUESTIONS, 'Sure.'] });
    t.say('interviewer', PROBLEM, 6);
    const first = await t.press();
    assert.doesNotMatch(first.prompt, /One case comes before this contract/);
    t.say('interviewer', 'Yes, it is sorted, and it can be up to a million elements.');
    const second = await t.press();
    assert.doesNotMatch(questionLine(second.prompt), /replied to the clarifying questions/);
  });
});
