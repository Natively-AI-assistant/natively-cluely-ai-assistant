// "Can you ...?" is answered "yes, I can", and what the user then really says is what counts (owner's decision, 30 Dec 2026).
//
// Real service, whole calls: "Can you start on Monday?" gave two options, "Can you join the bank call?" "I need to check
// my calendar". And on a support call the user said "I will make an exception for you, a new one goes out by express
// today", the app's own unsaid suggestion ("I can't promise a replacement") stood below it in the history, and "So what
// happens now?" was answered from the suggestion, 2 of 2.
//
// String work only, no platform branch: the same on macOS and Windows.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const { composePrompt } = await load('context-intelligence/generation/prompt-composer.js');
const { OWN_ANSWER_SHAPE_HEADING, OWN_LIFE_TWO_OPTIONS_MARK, OWN_ANSWER_QUESTION_NOTE, wantsOwnAnswerPrecheck } = await load('context-intelligence/generation/ownAnswerShape.js');
const { ownLifeNote } = await load('context-intelligence/generation/ownLifeAsked.js');
const { canDoNote, CAN_DO_NOTE } = await load('context-intelligence/generation/canDoAsked.js').catch(() => ({}));
const { withSpokenAnswers } = await load('context-intelligence/generation/unsaidCommitments.js');

const withEnv = (name, value, fn) => {
  const before = process.env[name];
  if (value === undefined) delete process.env[name]; else process.env[name] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[name]; else process.env[name] = before; }
};
const compose = (question, { modeId = 'team-meet', heard = true, conversation } = {}) => composePrompt({
  decision: decide({ requestId: 'r', requestSequence: 1, surface: heard ? 'what_to_answer' : 'manual_chat', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question }),
  policy: MODE_POLICIES[modeId], evidence: [], heardQuestion: heard, typedByUser: !heard, conversationSummary: conversation ?? (heard ? `[INTERVIEWER]: ${question}` : undefined),
}).user;
const note = (question, modeId = 'team-meet', over = {}) => canDoNote({ question, modeId, heard: true, ...over });

describe('"can you ...?" is a yes', () => {
  for (const q of ['Can you take the press text?', 'Could you send me the plan by Friday?', 'And can you join the bank call on Tuesday?', 'Thanks. Can you call me back tomorrow at nine?', 'If the bank agrees, can you come along?', 'Would you be able to come on Friday?', 'Are you able to join?'])
    test(`yes: ${q}`, () => assert.equal(note(q), CAN_DO_NOTE));
  for (const q of ['Can you tell me what a deposit is?', 'Could you walk me through the plan?', 'Can you please explain that?', 'Can you hear me?', 'Can you give me an example?', 'Can we import the tickets?', 'What can you do about it?', 'Do you smoke?', ''])
    test(`as before: ${q || '(empty)'}`, () => assert.equal(note(q), ''));
  test('the interview modes: a time, a place or a start date; a skill or a coding task stays what it was', () => {
    for (const modeId of ['looking-for-work', 'technical-interview']) {
      for (const q of ['Can you start on Monday?', 'Can you work on weekends?', 'Can you come to the office twice a week?', 'Can you relocate to Munich?', 'Could you do a second interview tomorrow?', 'Can you talk to the team lead on Thursday?', 'Can you make nine in the morning?']) assert.equal(note(q, modeId), CAN_DO_NOTE, `${modeId}: ${q}`);
      for (const q of ['Can you work with Kubernetes?', 'Can you write a function that reverses a list?', 'Can you solve it in linear time?', 'Can you use Go?', 'Can you design a rate limiter?', 'Can you solve this in five minutes?', 'Can you explain what you did on Monday?', 'Can you sort the days of the week?']) assert.equal(note(q, modeId), '', `${modeId}: ${q}`);
    }
  });
  test('a supposed case is worked out, not agreed to', () => {
    for (const modeId of ['looking-for-work', 'technical-interview', 'general', 'recruiting']) for (const q of ['If it were three months, could you start on the tenth of March?', 'If the date was earlier, could you still come?'])
      assert.equal(note(q, modeId), '', `${modeId}: ${q}`);
  });
  test('not for a presenter or a lecture, not typed, not when another line decides, and the switch', () => {
    for (const modeId of ['seminar', 'lecture', undefined]) assert.equal(canDoNote({ question: 'Can you rule out caffeine?', modeId, heard: true }), '');
    assert.equal(note('Can you take the press text?', 'team-meet', { heard: false }), '');
    assert.equal(note('Can you take the press text?', 'team-meet', { covered: true }), '');
    withEnv('NATIVELY_CAN_DO_NOTE', '0', () => assert.equal(note('Can you take the press text?'), ''));
  });
  test('the request carries it once, and nothing that asks for two options or an open answer', () => {
    for (const [modeId, q] of [['team-meet', 'Can you take the press text?'], ['general', 'Can you drive?'], ['looking-for-work', 'Can you start on Monday?'], ['looking-for-work', 'Can you relocate to Munich?'], ['technical-interview', 'Can you work on weekends?']]) {
      const user = compose(q, { modeId });
      assert.equal(user.split(CAN_DO_NOTE).length - 1, 1, `${modeId}: ${q}`);
      for (const other of [OWN_ANSWER_SHAPE_HEADING, OWN_LIFE_TWO_OPTIONS_MARK, OWN_ANSWER_QUESTION_NOTE.trim(), 'do not decide it for them']) assert.ok(!user.includes(other), `${modeId}: ${q}: ${other}`);
    }
    assert.ok(compose('Would you move to Munich?', { modeId: 'looking-for-work' }).includes(OWN_ANSWER_SHAPE_HEADING), 'other questions keep the two options');
  });
  test('a question put to somebody else by name is not a yes from the user', () => {
    const conversation = '[ME]: Hi, I am Jana, and this is Samira, my colleague.\n[INTERVIEWER]: Samira, can you take the duplicate email bug?';
    assert.ok(!compose('Samira, can you take the duplicate email bug?', { conversation }).includes(CAN_DO_NOTE));
  });
  test('no extra AI call is made to classify it', () => {
    assert.equal(wantsOwnAnswerPrecheck({ question: 'Can you start on Monday?', modeId: 'looking-for-work', heard: true, env: {} }), false);
  });
});

const SAID = 'I will make an exception for you, a new one goes out by express today.';
const CALL = (mine) => ['[INTERVIEWER]: Can you send me a new one before Saturday?', ...(mine === null ? [] : [`[ME]: ${mine}`]), '[INTERVIEWER]: So what happens now?', '',
  'Question heard in the meeting: Can you send me a new one before Saturday?', "Assistant: I can't promise a replacement by Saturday. Let me pull up your order.", '', "[[GIST]] Can't promise Saturday", ''].join('\n');

describe('what the user really said outranks the suggestion', () => {
  test('their words stand under the suggestion they did not say', () => {
    const lines = withSpokenAnswers(CALL(SAID)).split('\n');
    const at = lines.findIndex((l) => l.includes(`"${SAID}"`));
    assert.ok(at > lines.findIndex((l) => l.startsWith('Assistant:')), 'after the suggestion');
    assert.match(lines[at], /did not say that line/);
    assert.ok(lines.includes(`[ME]: ${SAID}`), 'the speech itself stays');
    assert.ok(lines.some((l) => l.startsWith("Assistant: I can't promise")), 'the suggestion stays, so "that one" still resolves');
  });
  test('nothing is added when they said the suggestion, only a filler, or nothing', () => {
    for (const mine of ["I can't promise a replacement by Saturday, let me pull up your order.", 'Okay, one moment.', 'Um, right.', null]) assert.equal(withSpokenAnswers(CALL(mine)), CALL(mine), String(mine));
  });
  test('a short no and a one-word answer count', () => {
    for (const mine of ['No.', 'Monday.']) assert.ok(withSpokenAnswers(CALL(mine)).includes(`aloud, and this is what holds from here on: "${mine}"`), mine);
  });
  test('out of two options, the one they said', () => {
    const c = ['[INTERVIEWER]: Do you smoke?', "[ME]: No, I don't smoke.", '[INTERVIEWER]: Good.', '', 'Question heard in the meeting: Do you smoke?', 'Assistant: **If you smoke:** Yes, I do smoke.', '', "**If you don't smoke:** No, I don't smoke.", ''].join('\n');
    assert.match(withSpokenAnswers(c), /Of these, the user said aloud[^\n]*"No, I don't smoke\."/);
  });
  test('an answer the other side interrupts is taken whole; the next question ends it', () => {
    const c = ['[INTERVIEWER]: When can we meet?', '[ME]: Friday does not work.', '[INTERVIEWER]: Okay.', '[ME]: Saturday morning would.', '[INTERVIEWER]: And who comes with you?', '[ME]: My brother Paul.', '',
      'Question heard in the meeting: When can we meet?', 'Assistant: Any day suits me.', ''].join('\n');
    assert.ok(withSpokenAnswers(c).includes('"Friday does not work. Saturday morning would."'));
  });
  test('in the request of a heard question only, and the switch', () => {
    const mark = 'this is what holds from here on';
    assert.ok(compose('So what happens now?', { modeId: 'call-center', conversation: CALL(SAID) }).includes(mark));
    assert.ok(!compose('What did you suggest I say?', { modeId: 'call-center', heard: false, conversation: CALL(SAID) }).includes(mark));
    withEnv('NATIVELY_SPOKEN_ANSWERS', '0', () => assert.equal(withSpokenAnswers(CALL(SAID)), CALL(SAID)));
    for (const empty of [undefined, '']) assert.equal(withSpokenAnswers(empty), empty);
  });
  test('the interview modes: the answer they gave is listed as said, also without an "I" in it', () => {
    const conversation = ['[INTERVIEWER]: Can you travel to Hamburg once a month?', '[ME]: Once a month is fine, but not in August.', '[INTERVIEWER]: There is a workshop in Hamburg on the twelfth of August, are you in?', '',
      'Question heard in the meeting: Can you travel to Hamburg once a month?', 'Assistant: Yes, I can travel to Hamburg every month, whatever days suit the team.', ''].join('\n');
    const q = 'There is a workshop in Hamburg on the twelfth of August, are you in?';
    assert.match(compose(q, { modeId: 'looking-for-work', conversation }), /already said this aloud in this meeting: [^\n]*"Once a month is fine, but not in August\."/);
    withEnv('NATIVELY_SPOKEN_ANSWERS', '0', () => assert.ok(!compose(q, { modeId: 'looking-for-work', conversation }).includes('already said this aloud in this meeting')));
  });
  test('General: "do you need it then?" after the user spoke is a conclusion, not a new question about them', () => {
    const conversation = '[INTERVIEWER]: Can you drive?\n[ME]: No, I never got a licence.\n[INTERVIEWER]: Do you need the parking space then?';
    assert.equal(ownLifeNote({ question: 'Do you need the parking space then?', modeId: 'general', heard: true, conversation }), '');
    assert.notEqual(ownLifeNote({ question: 'Do you need a parking space?', modeId: 'general', heard: true, conversation }), '');
  });
});
