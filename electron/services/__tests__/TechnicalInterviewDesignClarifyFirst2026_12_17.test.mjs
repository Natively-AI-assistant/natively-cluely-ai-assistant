// electron/services/__tests__/TechnicalInterviewDesignClarifyFirst2026_12_17.test.mjs
//
// Technical Interview, an open design question (2026-12-17). The owner's decision of 2026-12-16 for an unclear ask:
// Natively shows the questions to ask, the user reads them aloud, and the full answer follows the interviewer's reply.
// For "Okay. Now design a rate limiter." that did not happen (0 of 6 recorded answers asked anything), because the
// diagram contract of a design turn requires a drawing and says not to stop and ask.
//
//   turn 1  a heard design prompt with no requirement stated: no diagram contract, one note under the question, and
//           the answer is the clarifying questions;
//   turn 2  the interviewer's reply is tied back to the prompt, gets the diagram contract, and the design comes.
// The reply is what the interviewer says after the questions (as in the coding flow reviewed 2026-12-17): a second
// press with nothing said since is not one. Technical Interview only, heard turns only (a press, Auto Answer),
// NATIVELY_DESIGN_CLARIFY_FIRST=0 off.
//
// Real SessionTracker + real IntelligenceEngine, the same harness as TechnicalInterviewClarifyThenAnswer2026_12_16:
// only the provider call is stubbed.
//
// Platform: string work and engine state only, no platform branch: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/services/__tests__/TechnicalInterviewDesignClarifyFirst2026_12_17.test.mjs

import { test, describe, afterEach } from 'node:test';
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
  process.env.NATIVELY_TEST_USERDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ti-design-clarify-first-'));
}
const { SessionTracker } = require(path.resolve(repoRoot, 'dist-electron/electron/SessionTracker.js'));
const { IntelligenceEngine } = require(path.resolve(repoRoot, 'dist-electron/electron/IntelligenceEngine.js'));
const dcf = require(path.resolve(repoRoot, 'dist-electron/electron/llm/designClarifyFirst.js'));

const SWITCH = 'NATIVELY_DESIGN_CLARIFY_FIRST';
afterEach(() => { delete process.env[SWITCH]; });

const QUESTIONS = 'Before I sketch it, two things decide the design: is the limit per user or per API key, and does it have to hold across several servers or is one instance enough?';
const DESIGN = [
  'A shared counter per user in Redis, incremented atomically on every request, with a one minute window.',
  '', '```mermaid', 'flowchart LR', '  client["Client"] -->|"request"| gateway["API Gateway"]', '  gateway -->|"check"| limiter["Rate Limiter"]',
  '  limiter -->|"increment"| store[("Redis")]', '  gateway -->|"429"| client', '```', '',
  'Every server asks the same store, so the limit holds across them. Over the limit the gateway returns 429.',
].join('\n');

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

const PROMPT = 'Okay. Now design a rate limiter.';
const REPLY = 'Per user, one hundred requests a minute, across several servers, and reject when over.';
const questionLine = (prompt) => (prompt.match(/# Question\n([^\n]*)/) || [])[1] || '';
const ASK_NOTE = /\(An open design question: the interviewer has stated no requirements\./;
const REPLY_NOTE = /\(follow-up to the system design question: "Okay\. Now design a rate limiter\."/;

function setup({ mode = 'technical-interview', replies }) {
  const session = new SessionTracker();
  const prompts = [];
  const engine = new IntelligenceEngine(makeHelper(prompts, replies), session);
  if (mode !== 'general') engine.getActiveModeInfo = () => ({ id: `mode_test_${mode}`, templateType: mode, name: mode, isCustom: false });
  const say = (speaker, text, agoSec = 0) => session.handleTranscript({ speaker, text, timestamp: Date.now() - agoSec * 1000, final: true });
  // The pause: a reply counts only when it is heard after the questions reached the screen, never in the same millisecond.
  const run = async (fn) => { const before = prompts.length; const answer = await fn(); await new Promise((resolve) => setTimeout(resolve, 4)); return { answer, prompt: prompts.slice(before).join('\n'), calls: prompts.length - before }; };
  // A press resolves its question from the transcript; Auto Answer passes the heard line in.
  const press = () => run(() => engine.runWhatShouldISay(undefined, 0.9, undefined, { skipCooldown: true }));
  let n = 0;
  const auto = (lastQuestion) => run(async () => {
    let shown = '';
    const onAnswer = (text) => { shown = String(text ?? ''); };
    engine.on('suggested_answer', onAnswer);
    try {
      await engine.handleSuggestionTrigger({ context: session.getFormattedContext(180), lastQuestion, confidence: 0.9, automatic: true, questionId: `q-${++n}`, answerability: 0.9,
        dialogueAct: 'question', isFollowUp: false, candidateGeneration: 1, reuseSpeculative: false });
    } finally { engine.off('suggested_answer', onAnswer); }
    return shown;
  });
  return { session, engine, say, press, auto, prompts };
}

// The clarifying questions are short (2026-12-17). Measured on recorded requests against deepseek-v4.1-flash: with
// the sentence added, a borderline coding prompt was answered with questions 37 times in 40 (21 in 40 before), the
// questions were about a third shorter, and 80 replays of ten complete questions never got a question back. The same
// words put inside the instruction itself ("each a single short sentence that asks one thing") asked LESS often
// (15 in 40), so the sentence stands on its own after "do not solve it on a guess".
describe('Technical Interview: the clarifying questions are short', () => {
  const v2 = require(path.resolve(repoRoot, 'dist-electron/electron/llm/promptSystemV2.js'));
  test('the mode text asks for one short sentence per question, as a sentence of its own', () => {
    const p = v2.buildSystemPromptV2({ mode: 'technical-interview', action: 'what_to_say', tier: 'cloud', surface: 'live' });
    assert.match(p, /and stop: do not solve it on a guess\. Each question is one short sentence\. Once the interviewer has answered them, answer in full\./);
  });
  test('no other mode carries it', () => {
    for (const mode of ['general', 'call-center', 'sales', 'recruiting', 'team-meet', 'looking-for-work', 'lecture', 'seminar']) {
      const p = v2.buildSystemPromptV2({ mode, action: 'what_to_say', tier: 'cloud', surface: 'live' });
      assert.doesNotMatch(p, /Each question is one short sentence\./, mode);
    }
  });
  test('the note on an open design prompt asks for the same', () => {
    assert.match(dcf.withDesignClarifyFirst('Design a rate limiter.'), /the one or two questions that decide the design, each a single short sentence that asks one thing, worded for the user to read aloud/);
  });
});

describe('which prompts are open design questions', () => {
  test('a design prompt with no requirement stated', () => {
    for (const q of ['Okay. Now design a rate limiter.', 'Design a URL shortener.', 'How would you design a job queue?', 'Let\'s design a chat service.', 'Alright, next. Can you design the news feed?',
      'So, could you architect a notification service?', 'I\'d like you to design a key value store.', 'Now design an API gateway for our platform.']) {
      assert.equal(dcf.isBareDesignPrompt(q), true, q);
    }
  });
  test('a prompt that states what the design has to do is answered as before', () => {
    for (const q of ['Design a rate limiter: per user, one hundred requests a minute, across several servers.', 'Design a notification service that sends about ten million push messages a day.',
      'Design a cache that must stay consistent across regions.', 'How would you design a queue that handles retries?', 'Design a URL shortener for 100 million links.',
      'Design a chat service, assume one to one messages only.']) {
      assert.equal(dcf.isBareDesignPrompt(q), false, q);
    }
  });
  test('talk about a design that exists, and everything else', () => {
    for (const q of ['How did you design the refunds service at Heron Pay?', 'Walk me through the design.', 'What design patterns do you use?', 'What is the weakness of that design?',
      'Tell me about a system you designed.', 'Have you used Redis before?', 'Write a function that reverses a list.', 'Is the design review on Friday?', 'You designed a rate limiter at your last job, right?', '']) {
      assert.equal(dcf.isBareDesignPrompt(q), false, q);
    }
  });
  test('what counts as the questions having been shown', () => {
    assert.equal(dcf.isDesignQuestionsAnswer(QUESTIONS), true);
    assert.equal(dcf.isDesignQuestionsAnswer('Is it per user or per key? I would keep the counters in something shared like Redis.'), true, 'it need not end on the question mark');
    assert.equal(dcf.isDesignQuestionsAnswer(DESIGN), false);
    assert.equal(dcf.isDesignQuestionsAnswer('I would put a token bucket per key in Redis.'), false);
    assert.equal(dcf.isDesignQuestionsAnswer(''), false);
  });
  test('what counts as the interviewer\'s reply', () => {
    const now = Date.now();
    const base = { asked: { problem: PROMPT, at: now - 20_000 }, bareAnswerType: 'general_meeting_answer', modeTemplateType: 'technical-interview', now };
    // By default the latest turn is also what was heard since the questions.
    const is = (latestAsk, over = {}) => dcf.isDesignClarificationReply({ ...base, latestAsk, heardSinceAsked: latestAsk, ...over });
    assert.equal(is(REPLY), true);
    assert.equal(is('Just one server for now.'), true);
    assert.equal(is('It is up to you, make reasonable assumptions.'), true);
    assert.equal(is('What would you assume?'), true, 'left to the candidate');
    assert.equal(is(PROMPT, { heardSinceAsked: '' }), false, 'a second press with nothing said since the questions is not a reply');
    assert.equal(is(PROMPT, { heardSinceAsked: REPLY }), true, 'the extractor still returns the prompt, the reply was heard since');
    assert.equal(is(PROMPT, { heardSinceAsked: 'By the way, have you used Redis before?' }), false);
    assert.equal(is(REPLY, { heardSinceAsked: '' }), false);
    assert.equal(is('By the way, have you used Redis before?'), false, 'a different question');
    assert.equal(is('Let\'s design a chat service.'), false, 'a new design prompt');
    assert.equal(is('Tell me about your last project.', { bareAnswerType: 'behavioral_answer' }), false, 'a turn with its own subject');
    assert.equal(is(REPLY, { asked: null }), false);
    assert.equal(is(REPLY, { modeTemplateType: 'general' }), false);
    assert.equal(is(REPLY, { asked: { problem: PROMPT, at: now - dcf.DESIGN_CLARIFY_WINDOW_MS - 1000 } }), false, 'too long ago');
    process.env[SWITCH] = '0';
    assert.equal(is(REPLY), false);
  });
});

describe('Technical Interview: an open design question gets the clarifying questions, then the design', () => {
  test('turn 1 (a press): no diagram contract, one note under the question, the questions are shown', async () => {
    const t = setup({ replies: [QUESTIONS, DESIGN] });
    t.say('interviewer', PROMPT, 4);
    const first = await t.press();
    assert.ok(first.calls >= 1);
    assert.match(questionLine(first.prompt), ASK_NOTE, questionLine(first.prompt));
    assert.match(questionLine(first.prompt), /^Okay\. Now design a rate limiter\. \(An open design question/);
    assert.doesNotMatch(first.prompt, /<diagram_contract>/, 'the contract that requires a drawing is left off this turn');
    assert.equal(String(first.answer).trim(), QUESTIONS);
  });

  test('turn 2 (a press): the reply is tied back, gets the diagram contract, and the design comes back whole', async () => {
    const t = setup({ replies: [QUESTIONS, DESIGN] });
    t.say('interviewer', PROMPT, 8);
    await t.press();
    t.say('user', 'Is the limit per user or per API key, and does it have to hold across several servers?');
    t.say('interviewer', REPLY);
    const second = await t.press();
    const q = questionLine(second.prompt);
    assert.match(q, /^Per user, one hundred requests a minute, across several servers, and reject when over\. \(follow-up to the system design question: "Okay\. Now design a rate limiter\."/, q);
    assert.match(q, /The interviewer has now replied to the clarifying questions: "Per user, one hundred requests a minute/, 'the note quotes what was said after the questions');
    assert.match(q, /Do not ask again: state anything still missing as an assumption\.\)$/);
    assert.match(second.prompt, /<diagram_contract>/, 'the reply turn is the design turn');
    assert.match(String(second.answer), /```mermaid/);
    // The notes are scaffolding for one request: neither is carried into the next turn's history.
    t.say('interviewer', 'What is the weakness of a fixed window?');
    const third = await t.press();
    assert.doesNotMatch(third.prompt, /An open design question:|follow-up to the system design question/);
  });

  test('Auto Answer: both turns, because the owner asked for the answer to come automatically', async () => {
    const t = setup({ replies: [QUESTIONS, DESIGN] });
    t.say('interviewer', PROMPT, 8);
    const first = await t.auto(PROMPT);
    assert.match(questionLine(first.prompt), ASK_NOTE, questionLine(first.prompt));
    assert.doesNotMatch(first.prompt, /<diagram_contract>/);
    t.say('interviewer', REPLY);
    const second = await t.auto(REPLY);
    assert.match(questionLine(second.prompt), REPLY_NOTE, questionLine(second.prompt));
    assert.match(second.prompt, /<diagram_contract>/);
  });

  test('a second press with nothing said since is not taken for the reply', async () => {
    const t = setup({ replies: [QUESTIONS, QUESTIONS] });
    t.say('interviewer', PROMPT, 8);
    await t.press();
    const second = await t.press();
    assert.doesNotMatch(second.prompt, /follow-up to the system design question/);
  });

  test('"it is up to you" is a reply: the design comes, with its assumptions', async () => {
    const t = setup({ replies: [QUESTIONS, DESIGN] });
    t.say('interviewer', PROMPT, 8);
    await t.press();
    t.say('interviewer', 'It is up to you, make reasonable assumptions.');
    const second = await t.press();
    assert.match(questionLine(second.prompt), /follow-up to the system design question/, questionLine(second.prompt));
    assert.match(second.prompt, /<diagram_contract>/);
  });

  test('a different question after the questions keeps its own route, and the reply after it is still tied', async () => {
    const t = setup({ replies: [QUESTIONS, 'Yes, mostly for counters and caching.', DESIGN] });
    t.say('interviewer', PROMPT, 10);
    await t.press();
    t.say('interviewer', 'By the way, have you used Redis before?');
    const other = await t.press();
    assert.doesNotMatch(questionLine(other.prompt), /system design question|open design question/, questionLine(other.prompt));
    t.say('interviewer', REPLY);
    const reply = await t.press();
    assert.match(questionLine(reply.prompt), REPLY_NOTE, questionLine(reply.prompt));
  });

  test('the model designed anyway: nothing is remembered, so the next line is not tied back', async () => {
    const t = setup({ replies: [DESIGN, 'Sure.'] });
    t.say('interviewer', PROMPT, 8);
    await t.press();
    t.say('interviewer', 'Okay, that makes sense to me.');
    const next = await t.press();
    assert.doesNotMatch(next.prompt, /follow-up to the system design question/);
  });
});

describe('the coding flow of 2026-12-16 under Auto Answer', () => {
  const PROBLEM = 'Write a function that finds a target value in an array of numbers and returns its position.';
  const ASKS = 'Is the input array already sorted? And how large can it get, thousands of items or millions?';
  const SOLUTION = ['## Approach', '- Binary search, since the array is sorted.', '', '## Technique', '- Binary search.', '', '## Code', '```python', 'def find(a, t):', '    lo, hi = 0, len(a) - 1',
    '    while lo <= hi:', '        mid = (lo + hi) // 2', '        if a[mid] == t:', '            return mid', '        if a[mid] < t:', '            lo = mid + 1', '        else:', '            hi = mid - 1',
    '    return -1', '```', '', '## Dry Run', '- [1, 3, 5], target 3: mid is 1, found.', '', '## Complexity', '- Time Complexity: O(log n), because the range halves each step.',
    '- Space Complexity: O(1), because nothing is stored.', '', '## Interviewer Follow-up Points', '- Duplicates, empty input.'].join('\n');
  test('the interviewer\'s reply, picked up by Auto Answer, is tied back to the problem', async () => {
    const t = setup({ replies: [ASKS, SOLUTION] });
    t.say('interviewer', PROBLEM, 8);
    await t.auto(PROBLEM);
    const reply = 'Yes, it is sorted, and it can be up to a million elements.';
    t.say('interviewer', reply);
    const second = await t.auto(reply);
    const q = questionLine(second.prompt);
    assert.match(q, /^Yes, it is sorted, and it can be up to a million elements\. \(follow-up to the coding problem: "Write a function that finds a target value/, q);
    assert.match(second.prompt, /<coding_contract>/, 'the reply turn is a coding turn');
  });
  test('a typed question is still not taken for the reply', async () => {
    const t = setup({ replies: [ASKS, 'Sure.'] });
    t.say('interviewer', PROBLEM, 8);
    await t.press();
    const before = t.prompts.length;
    await t.engine.runWhatShouldISay('Yes, it is sorted, and it can be up to a million elements.', 0.9, undefined, { skipCooldown: true });
    assert.doesNotMatch(questionLine(t.prompts.slice(before).join('\n')), /The interviewer has now replied to the clarifying questions/);
  });
});

describe('what stays as it was', () => {
  test('a design prompt that states its requirements: the design and the diagram at once', async () => {
    const t = setup({ replies: [DESIGN] });
    t.say('interviewer', 'Design a rate limiter: per user, one hundred requests a minute, across several servers.', 4);
    const first = await t.press();
    assert.doesNotMatch(first.prompt, /An open design question:/);
    assert.match(first.prompt, /<diagram_contract>/);
  });
  for (const mode of ['general', 'team-meet', 'looking-for-work']) {
    test(`outside Technical Interview (${mode}): the same prompt is a design turn`, async () => {
      const t = setup({ mode, replies: [DESIGN, DESIGN] });
      t.say('interviewer', PROMPT, 4);
      const first = await t.press();
      assert.doesNotMatch(first.prompt, /An open design question:/);
      assert.match(first.prompt, /<diagram_contract>/);
    });
  }
  test('a typed question is the user\'s own ask', async () => {
    const t = setup({ replies: [DESIGN] });
    t.say('interviewer', 'Thanks for joining.', 20);
    const before = t.prompts.length;
    await t.engine.runWhatShouldISay(PROMPT, 0.9, undefined, { skipCooldown: true });
    assert.doesNotMatch(t.prompts.slice(before).join('\n'), /An open design question:/);
  });
  test(`${SWITCH}=0: the request is the one from before`, async () => {
    const on = setup({ replies: [QUESTIONS] });
    on.say('interviewer', PROMPT, 4);
    const withIt = await on.press();
    process.env[SWITCH] = '0';
    const off = setup({ replies: [DESIGN] });
    off.say('interviewer', PROMPT, 4);
    const without = await off.press();
    assert.doesNotMatch(without.prompt, /An open design question:/);
    assert.match(without.prompt, /<diagram_contract>/);
    assert.match(withIt.prompt, /An open design question:/);
  });
});

// Advisor review 2026-12-17: what a run did to its question travels with the run, not in engine state, and the
// regenerated-answer path records it too. Both are cases the one-turn-at-a-time tests above could not see.
describe('Technical Interview, open design question: the state belongs to the run that set it', () => {
  test('a draft prepared ahead and revealed after another run has started still records the questions', async () => {
    const t = setup({ replies: ['A covering index holds every column the query needs.', DESIGN] });
    t.say('interviewer', PROMPT, 8);
    const paintedAt = Date.now() - 2000;
    // The draft for the design prompt finished earlier and waits; meanwhile another question is answered.
    t.engine.completeSpeculativeRun(515151, PROMPT, 0.9, QUESTIONS, undefined, undefined,
      { answerType: 'general_meeting_answer', firstPaintAt: paintedAt, modeTemplateType: 'technical-interview', designTurn: { kind: 'ask', problem: PROMPT } });
    const draft = t.engine.speculativeAnswer;
    assert.deepEqual(draft?.designTurn, { kind: 'ask', problem: PROMPT }, 'the draft carries what its run did');
    t.say('interviewer', 'By the way, what is a covering index?');
    await t.press();
    assert.equal(t.engine.designQuestionsAsked, null, 'the other run did not record anything');
    t.engine.revealSpeculativeAnswer(draft, false, { emitted: true, pendingBuffer: '' });
    assert.deepEqual(t.engine.designQuestionsAsked, { problem: PROMPT, at: paintedAt }, 'the reveal recorded the questions, from the draft\'s first paint');
    t.say('interviewer', REPLY);
    const reply = await t.press();
    assert.match(questionLine(reply.prompt), REPLY_NOTE, questionLine(reply.prompt));
    assert.match(reply.prompt, /<diagram_contract>/);
  });

  test('a draft of another question leaves the state alone when it is revealed', async () => {
    const t = setup({ replies: [QUESTIONS] });
    t.say('interviewer', PROMPT, 8);
    await t.press();
    const asked = t.engine.designQuestionsAsked;
    assert.ok(asked, 'the questions were remembered');
    t.engine.revealSpeculativeAnswer({ generationId: t.engine.currentGenerationId, question: 'Have you used Redis?', confidence: 0.9, text: 'Yes, mostly as a cache.', writeDecision: undefined,
      answerType: 'general_meeting_answer', firstPaintAt: Date.now(), modeTemplateType: 'technical-interview' }, false, { emitted: true, pendingBuffer: '' });
    assert.deepEqual(t.engine.designQuestionsAsked, asked);
  });

  test('a design regenerated after a non-answer ends the questions state', async () => {
    const t = setup({ replies: [QUESTIONS, '[[NO_ACTION]]', DESIGN, 'Sure.'] });
    t.say('interviewer', PROMPT, 8);
    await t.press();
    assert.ok(t.engine.designQuestionsAsked, 'the questions were remembered');
    t.say('interviewer', REPLY);
    const second = await t.press();
    assert.match(String(second.answer), /mermaid|flowchart/, 'the regenerated design was shown: ' + String(second.answer).slice(0, 120));
    assert.equal(t.engine.designQuestionsAsked, null, 'the shown design ended the questions state');
  });
});
