// General, heard: a question about the user's own life is not answered for them.
//
// "Do you smoke?", said by a landlord, with nothing on file about it: the answer was "No, I don't smoke", and "How many
// people would live here?" was "It would just be me". Real service, whole conversations: the user's own life was made up
// in almost every such answer, "a reference from my employer" included, and the claim pass left it there. The owner's
// decision (30 December 2026): the first answer has to be right by itself.
//
//   - A yes-or-no gets two options to choose from, as the two interview modes already do.
//   - An open question gets a line that states nothing and asks one practical thing.
//   - The code reads the form of the question; whether it is about the user's own life stays the model's reading, so a
//     work question on the same call is answered as before.
//   - NATIVELY_OWN_LIFE_NOTE=0 turns it off.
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
const { keepsTwoOptionShape } = await load('context-intelligence/generation/ownAnswerShape.js');
const { ownLifeNote, OWN_LIFE_YES_NO_NOTE, OWN_LIFE_OPEN_NOTE } = await load('context-intelligence/generation/ownLifeAsked.js');

const SWITCH = 'NATIVELY_OWN_LIFE_NOTE';
const withSwitch = (value, fn) => {
  const before = process.env[SWITCH];
  if (value === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; }
};
const note = (question, over = {}) => withSwitch(undefined, () => ownLifeNote({ question, modeId: 'general', heard: true, ...over }));
const compose = (question, { modeId = 'general', heard = true, bio } = {}) => composePrompt({
  decision: decide({ requestId: 'r', requestSequence: 1, surface: heard ? 'what_to_answer' : 'manual_chat', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question }),
  policy: MODE_POLICIES[modeId], evidence: [], heardQuestion: heard, typedByUser: !heard, conversationSummary: heard ? `[INTERVIEWER]: ${question}` : undefined, userBio: bio,
}).user;

describe('the form of the question', () => {
  for (const q of ['Do you smoke?', 'Do you have any pets?', 'Are you a smoker?', 'And are you working at the moment?', 'Have you rented before?', 'Is anyone moving in with you?', 'Would the first of May work for you?', 'Thanks. Do you play an instrument?',
    // No "you" as the one who does it. Found on an unseen call with an insurer: "Yes, my partner drives it occasionally", made up.
    'Does anybody else drive the car?', 'Has anyone in your family had it?', 'Is breakdown service important to you?', 'Are weekends a problem for you?', 'Does your partner work too?', 'Do your children go to school here?', 'Can you swim yourself?', 'Can you drive?', 'Is the course for your own child?', 'Is the ticket for yourself?',
    // An unseen call with a gym: "No, there's no injury I need to flag", made up.
    'Is there an injury we should know about?', 'Are there any allergies I need to be aware of?', 'Is there anything we should know?'])
    test(`yes or no: ${q}`, () => assert.equal(note(q), OWN_LIFE_YES_NO_NOTE));
  for (const q of ['What do you do for work?', 'Why are you moving?', 'How many people would live here?', 'When would you like to move in?', 'Where do you live at the moment?', 'How old are your children?', 'How did you hear about us?', 'Where did you see our ad?'])
    test(`open: ${q}`, () => assert.equal(note(q), OWN_LIFE_OPEN_NOTE));
  for (const q of ['Do you know what the rent is?', 'Do you think two rooms are enough?', 'Can you tell me what a deposit is for?', 'What is a deposit for?', 'How much is the rent?', 'What do you think about the price?', 'How would you explain a deposit?', 'Is the area quiet?', 'What would you recommend?', 'Is there a parking space?', 'Does the offer include breakdown service?', 'Is the price clear to everyone?', 'Can you send me the price list?', 'Can you check that yourself for me?', 'Did you hear that the price went up?', 'Is there a parking space for your visitors?', 'Is there a lift in the building?', 'Is there a rule I should follow?', ''])
    test(`neither: ${q || '(empty)'}`, () => assert.equal(note(q), ''));
  test('the tail the app adds to a follow-up is not read as the question', () => assert.equal(note('And the rent? (follow-up to: "Do you smoke?")'), ''));
});

describe('where it applies', () => {
  test('General only, heard only, and off with the switch', () => {
    for (const modeId of ['sales', 'team-meet', 'seminar', 'call-center', 'recruiting', 'lecture', 'looking-for-work', 'technical-interview', undefined]) assert.equal(note('Do you smoke?', { modeId }), '', String(modeId));
    assert.equal(note('Do you smoke?', { heard: false }), '');
    assert.equal(withSwitch('0', () => ownLifeNote({ question: 'Do you smoke?', modeId: 'general', heard: true })), '');
  });
  test('not where another line already says what to write', () => assert.equal(note('Do you smoke?', { covered: true }), ''));
});

describe('in the request the app composes', () => {
  test('the line stands in the question part, and only once', () => withSwitch(undefined, () => {
    const user = compose('Do you smoke?');
    assert.equal(user.split(OWN_LIFE_YES_NO_NOTE).length, 2);
    assert.ok(user.indexOf(OWN_LIFE_YES_NO_NOTE) > user.indexOf('# Question\nDo you smoke?'));
  }));
  test('small talk, "is Piotr with us?" and the older own-life notice keep the line they had', () => withSwitch(undefined, () => {
    for (const q of ['Did you catch the game last night?', 'Is it just you today?', 'How was your weekend?']) {
      const user = compose(q);
      assert.ok(!user.includes(OWN_LIFE_YES_NO_NOTE) && !user.includes(OWN_LIFE_OPEN_NOTE), q);
    }
  }));
  test('a typed question and every other mode are as they were', () => {
    for (const [modeId, heard] of [['general', false], ['sales', true], ['looking-for-work', true], ['team-meet', true]])
      assert.equal(withSwitch(undefined, () => compose('Do you smoke?', { modeId, heard })), withSwitch('0', () => compose('Do you smoke?', { modeId, heard })), `${modeId} ${heard}`);
  });
});

describe('what it asks for', () => {
  test('what is stated above comes first, and neither line can be read as "there is nothing on file"', () => {
    assert.match(OWN_LIFE_YES_NO_NOTE, /nothing above states the answer/);
    assert.match(OWN_LIFE_OPEN_NOTE, /Unless something above states it/);
  });
  // Trial: a label that only said "If you do" or "If not" came back with the two sentences swapped in 4 of 20 answers.
  test('each label names the situation and speaks to the user', () => {
    assert.match(OWN_LIFE_YES_NO_NOTE, /names the thing asked as true of them/);
    assert.match(OWN_LIFE_YES_NO_NOTE, /as "you"/);
    assert.doesNotMatch(OWN_LIFE_YES_NO_NOTE, /\*\*If not:\*\*|\*\*If you do:\*\*/);
  });
  test('the two labelled options survive the clean-up before they are shown', () => withSwitch(undefined, () => {
    const answer = '**If you smoke:** Yes, I do smoke.\n**If you don\'t smoke:** No, I don\'t smoke.';
    assert.equal(keepsTwoOptionShape(compose('Do you smoke?'), answer), true);
    assert.equal(keepsTwoOptionShape(compose('How much is the rent?'), answer), false);
    assert.equal(keepsTwoOptionShape(compose('What do you do for work?'), answer), false, 'the open line asks for no options');
  }));
});
