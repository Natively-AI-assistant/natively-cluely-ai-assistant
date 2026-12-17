// Code review findings on the 2026-12-16 prompt review fixes (2026-12-17).
//
// 1. Technical Interview: after the clarifying questions, the next press was sent as "the interviewer replied, solve it
//    in full" even when the interviewer had said nothing since, or only small talk, and older lines were quoted as
//    the reply.
// 2. Any short answer ending on a question counted as the clarifying questions ("Use a hash map, one pass, O(n). Want
//    me to write it out?"), and it was recorded at the structure check, before the answer was known to be shown.
// 3. Typed chat checked the answer against the mode active when it finished, not the mode its prompt was built with.
// 4. A pay question about the job description or résumé ("total comp with the bonus") lost the Calculation notice.
// 5. "The difference between" was always a concept question, even comparing two plans in an uploaded price sheet.
//
// Platform: string matching and an in-memory session, the same on macOS and Windows.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const base = path.resolve(process.cwd(), 'dist-electron/electron');
const composer = await import(pathToFileURL(path.join(base, 'context-intelligence/generation/prompt-composer.js')).href);
const av = await import(pathToFileURL(path.join(base, 'llm/AnswerValidator.js')).href);
const followup = await import(pathToFileURL(path.join(base, 'llm/codingFollowup.js')).href);
const planner = await import(pathToFileURL(path.join(base, 'llm/AnswerPlanner.js')).href);
const { SessionTracker } = await import(pathToFileURL(path.join(base, 'SessionTracker.js')).href);
const src = (rel) => fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');

const PROBLEM = 'Write a function that finds a target value in an array of numbers.';
const QUESTIONS = 'Is the input array already sorted? And how large can it get, thousands or millions of elements?';
const T0 = 1_800_000_000_000;

describe('1. the reply to the clarifying questions needs something said after them', () => {
  const asked = { problem: PROBLEM, at: T0, questions: QUESTIONS };
  const bare = (q) => planner.planAnswer({ question: q, source: 'what_to_answer' }).answerType;
  const isReply = (q, heardSinceAsked) => followup.isClarificationReply({
    asked, heardSinceAsked, activeProblem: PROBLEM, latestAsk: q, bareAnswerType: bare(q), modeTemplateType: 'technical-interview', now: T0 + 20_000,
  });

  test('a second press with nothing said since the questions is not a reply', () => {
    assert.equal(isReply(PROBLEM, ''), false, 'the extractor returning the problem again');
    assert.equal(isReply('Yes, it is sorted.', ''), false, 'an older line the extractor still picks');
    assert.equal(isReply('Yes, it is sorted.', '   '), false);
  });
  test('small talk after the questions is not a reply', () => {
    for (const said of ["How's your week going?", 'How was your weekend?', 'Where are you joining from today?', 'Can you hear me okay?']) {
      assert.equal(isReply(said, said), false, said);
    }
  });
  test('a reply heard after the questions still is, a question of theirs about the problem too', () => {
    for (const said of ['Yes, it is sorted, and it can be up to a million elements.', 'No, it is not sorted.', 'Okay great, thanks.',
      'Good question. You can assume the input is valid.', 'Is sorted ascending okay for you?', 'yeah sorted, size up to ten to the five']) {
      assert.equal(isReply(said, said), true, said);
    }
    assert.equal(isReply(PROBLEM, 'Yes, it is sorted.'), true);
  });
  test('the note quotes only what was said after the questions', () => {
    const note = followup.withAnsweredClarification(PROBLEM, PROBLEM, 'Yes, sorted.');
    assert.match(note, /clarifying questions: "Yes, sorted\."/);
    const engine = src('electron/IntelligenceEngine.ts');
    assert.match(engine, /const heardSinceAsked = this\.clarifyingQuestionsAsked \? this\.session\.interviewerSpeechSince\(this\.clarifyingQuestionsAsked\.at, this\.clarifyingQuestionsAsked\.problem\) : '';/);
    assert.match(engine, /asked: this\.clarifyingQuestionsAsked,\s*heardSinceAsked,/);
    assert.doesNotMatch(engine, /withAnsweredClarification\(latestAsk, problem, activeCoding\.saidAfter\)/);
  });
  test('the session returns only the interviewer\'s speech after a time', () => {
    const s = new SessionTracker();
    const now = Date.now();
    s.handleTranscript({ speaker: 'interviewer', text: 'Find a target value in an array.', timestamp: now - 30_000, final: true });
    s.handleTranscript({ speaker: 'user', text: 'Is the array sorted, and how large can it get?', timestamp: now - 10_000, final: true });
    assert.equal(s.interviewerSpeechSince(now - 20_000), '', 'the user reading the questions aloud is not the reply');
    s.handleTranscript({ speaker: 'interviewer', text: 'Yes, sorted.', timestamp: now - 5_000, final: true });
    s.handleTranscript({ speaker: 'interviewer', text: 'Up to a million', timestamp: now - 1_000, final: false });
    assert.equal(s.interviewerSpeechSince(now - 20_000), 'Yes, sorted. Up to a million');
    assert.equal(s.interviewerSpeechSince(now), '');
  });
});

describe('2. what counts as the clarifying questions, and when it is recorded', () => {
  test('an answer that solves it and then offers to go on is not the questions', () => {
    for (const a of ['Use a hash map, one pass, O(n). Want me to write it out?', "I'd sort it first and then binary search. Is the input already sorted?",
      'Two pointers from both ends works here. Should I go ahead and code it?', 'Does that make sense?', 'Sounds good. Want me to start with the brute force?',
      'I would use a min heap of size k. Any questions?']) {
      assert.equal(av.isClarifyingQuestionsAnswer(a), false, a);
    }
  });
  test('the questions are still recognised, with a short lead-in too', () => {
    for (const a of [QUESTIONS, 'Before I start, two quick questions. Is the input sorted? Can values repeat?', 'Can I assume the list fits in memory?',
      'Do you need it in O(n) time, or is O(n log n) fine?', '1. Is the array sorted?\n2. Can values repeat?', 'Should the function return indexes or the values?',
      'Should I write it in Python or Java?', 'Should I implement it iteratively or recursively?', 'Can I start by assuming the input is sorted?',
      'The problem says in place. Does that mean O(1) extra space?', 'Recursion is fine here? Or should it be iterative?']) {
      assert.equal(av.isClarifyingQuestionsAnswer(a), true, a);
    }
  });
  test('the structure check repairs a solved-then-offer answer in Technical Interview', () => {
    const r = av.validateAnswerStructure('dsa_question_answer', 'Use a hash map, one pass, O(n). Want me to write it out?', null, 'full', 'technical-interview');
    assert.equal(r.ok, false);
  });
  test('recorded after the final answer is shown, not at the structure check', () => {
    const engine = src('electron/IntelligenceEngine.ts');
    const emitAt = engine.indexOf("this.emit('suggested_answer', finalWtaAnswer, question || 'What to Answer'");
    const noteAt = engine.indexOf('this.noteShownCodingAnswer(answerPlan.answerType, finalWtaAnswer');
    assert.ok(emitAt > 0 && noteAt > emitAt && noteAt - emitAt < 1200, 'right after the final emit');
    assert.ok(engine.lastIndexOf('if (isWtaSuperseded()) return yieldToSupersedingRun(false);', emitAt) > 0, 'a replaced run returns before it');
    assert.doesNotMatch(engine, /noteShownCodingAnswer\(answerPlan\.answerType, fullAnswer/);
    // The time is when the questions first reached the screen: a reply heard while the run was still being checked counts.
    assert.match(engine, /if \(firstPaintAt === null\) firstPaintAt = Date\.now\(\);/);
    assert.match(engine, /noteShownCodingAnswer\(answerPlan\.answerType, finalWtaAnswer, snapshotModeInfo\?\.templateType \?\? null, firstPaintAt \?\? undefined\)/);
  });
});

describe('3. typed chat checks the answer against the mode its prompt was built with', () => {
  test('the mode read once at the start of the turn, not again when the answer is done', () => {
    const ipc = src('electron/ipcHandlers.ts');
    assert.match(ipc, /const chatModeTemplateType: string \| null = manualActiveMode\?\.templateType \?\? null;/);
    assert.doesNotMatch(ipc, /chatModeTemplateType = ModesManager\.getInstance\(\)\.getActiveMode/);
  });
});

describe('4. a pay question about the record keeps the Calculation notice', () => {
  const jd = '<evidence source_type="JOB_DESCRIPTION" source_name="jd.txt">\nSenior Backend Engineer. Base $160,000, 15% bonus. 5+ years of experience.\n</evidence>';
  const resume = '<evidence source_type="RESUME" source_name="resume.pdf">\nSenior Engineer, Fintrail, 2019 to 2023. Led a team of 6. Phone 555 0100.\n</evidence>';
  test('pay questions against a job description', () => {
    for (const q of ["With the bonus, what's the total comp for this role?", 'How much would the base plus bonus come to?', 'What is the total compensation per year?']) {
      assert.equal(composer.calculationNotice(q, '', jd), composer.CALCULATION_NOTICE, q);
    }
  });
  test('the record\'s years, team sizes and phone number still do not count, pay question or not', () => {
    assert.equal(composer.calculationNotice('What would the total comp be?', '', resume), '');
    assert.equal(composer.calculationNotice('How would you budget your time on a project like this?', '', `${resume}\n${jd}`), '');
    assert.equal(composer.calculationNotice('How much would that be?', '', jd), '');
  });
  test('what the user expects to be paid is not a sum, and a résumé\'s percentages never count', () => {
    for (const q of ['How much salary are you expecting per year?', 'What base salary are you looking for?', 'How much are you hoping for in total comp?']) {
      assert.equal(composer.calculationNotice(q, '', jd), '', q);
    }
    const cv = '<evidence source_type="RESUME">Cut p95 latency by 40%. Grew revenue 25%.</evidence>';
    assert.equal(composer.calculationNotice('What was your total comp at Fintrail?', '', cv), '');
    assert.equal(composer.calculationNotice('What was your total comp at Fintrail?', '', '<evidence source_type="RESUME">Base $140,000 and a $20,000 bonus.</evidence>'), composer.CALCULATION_NOTICE);
  });
});

describe('5. "the difference between" two amounts is a sum', () => {
  const sheet = '<evidence source_type="REFERENCE_FILE" source_name="pricing.txt">Monthly plan: $49 a month. Annual plan: $490 a year.</evidence>';
  test('comparing plans or prices from a price sheet', () => {
    for (const q of ["What's the difference between the annual and monthly plan over a year?", 'What is the difference between the two offers?',
      'What is the price difference between the tiers?']) {
      assert.equal(composer.calculationNotice(q, '', sheet), composer.CALCULATION_NOTICE, q);
    }
  });
  test('concept questions stay quiet, with figures around them', () => {
    const tx = 'THEM: Thanks for joining. We have two rounds today, 45 minutes each.';
    for (const q of ['What is the difference between a process and a thread?', 'What is the difference between TCP and UDP?',
      'What is the difference between a rate limiter and a load balancer?']) {
      assert.equal(composer.calculationNotice(q, tx, sheet), '', q);
    }
  });
});

// Second code review of the same work (2026-12-17).
describe('second review: the end of the problem is not the reply', () => {
  test('a problem line that arrived after the questions first painted, but was part of the problem when they were shown, is not the reply', () => {
    const s = new SessionTracker();
    const now = Date.now();
    s.handleTranscript({ speaker: 'interviewer', text: 'Write a function that finds a target value in an array of numbers.', timestamp: now - 3_000, final: true });
    // The questions first painted at now - 1000; the problem's last line arrived 400 ms later.
    s.handleTranscript({ speaker: 'interviewer', text: 'It should return the position of the target or minus one.', timestamp: now - 600, final: true });
    const problemAsShown = s.getDetectedCodingQuestion().question;
    assert.match(problemAsShown, /minus one/, 'this test needs the last line folded into the stored problem');
    assert.match(s.interviewerSpeechSince(now - 1_000), /minus one/, 'without the snapshot the last line reads as speech after the questions');
    assert.equal(s.interviewerSpeechSince(now - 1_000, problemAsShown), '');
  });
  test('a reply after the questions still counts, even once it is appended to the stored problem', () => {
    const s = new SessionTracker();
    const now = Date.now();
    s.handleTranscript({ speaker: 'interviewer', text: 'Write a function that finds a target value in an array of numbers.', timestamp: now - 10_000, final: true });
    const problemAsShown = s.getDetectedCodingQuestion().question;
    s.handleTranscript({ speaker: 'interviewer', text: 'Yes, it is sorted, and it can be up to a million elements.', timestamp: now - 1_000, final: true });
    assert.match(s.getDetectedCodingQuestion().question, /million/, 'the session appended the reply to the problem');
    assert.equal(s.interviewerSpeechSince(now - 5_000, problemAsShown), 'Yes, it is sorted, and it can be up to a million elements.');
  });
  test('a short reply whose words occur in the problem still counts', () => {
    const s = new SessionTracker();
    const now = Date.now();
    s.handleTranscript({ speaker: 'interviewer', text: 'Write a function that finds a target value in an array of numbers.', timestamp: now - 10_000, final: true });
    const problemAsShown = s.getDetectedCodingQuestion().question;
    assert.ok(problemAsShown, 'this test needs a stored problem');
    s.handleTranscript({ speaker: 'user', text: 'Are the values whole numbers or decimals, and can they repeat?', timestamp: now - 4_000, final: true });
    s.handleTranscript({ speaker: 'interviewer', text: 'Numbers.', timestamp: now - 1_000, final: true });
    assert.equal(s.interviewerSpeechSince(now - 5_000, problemAsShown), 'Numbers.');
  });
});

describe('second review: clarifying questions in natural wording', () => {
  const asks = [
    'Do you want me to return the indices or the values?',
    'Would you like me to handle duplicates, or can I assume they are unique?',
    'Do you want me to optimize for time or memory?',
    'Is the array sorted? The answer decides between two pointers and a hash map.',
    'Two things decide whether this is O(n). Is the array sorted? Can values repeat?',
    'Is the input sorted? Can it contain negatives?',
  ];
  const notAsks = [
    'Use a hash map, one pass, O(n). Want me to write it out?',
    'Use a hash map, one pass, O(n). Do you want me to write it out?',
    "I'd use two pointers. Does that make sense?",
    'Hash map, one pass, O(n). Is the input sorted?',
    'Either way I would use a hash map. Is the input sorted?',
    'Want me to go ahead?',
    'Do you want me to?',
    'Would you like to see the code?',
  ];
  test('questions that ask about the problem count', () => {
    for (const a of asks) assert.equal(av.isClarifyingQuestionsAnswer(a), true, a);
  });
  test('offers to go on, and questions after a stated solution, do not', () => {
    for (const a of notAsks) assert.equal(av.isClarifyingQuestionsAnswer(a), false, a);
  });
});
