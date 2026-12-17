// A question put to someone else by name (2026-12-17).
//
// "Lena, could you add a size guide to the product page this sprint?", said in a team meeting where the user is not
// Lena, was answered "Yes, I can take that on": the line under a heard question says "you" means the user, so the
// model took a task that was handed to a colleague. A heard question that opens with a name and a comma now carries
// one line, and the app reads the conversation to decide when:
//   - a name the other side called and the user then answered is the user's own: no line;
//   - the line is added only when the other side has also called a different name. On a one-to-one call that never
//     happens ("Sam, what does the business do?" was once answered "That one's for Sam" with the line on every name);
//   - when the conversation shows which name the user answers to, the line says so.
//
// Heard questions only. A question with no name in front, and any question on a one-to-one call, is the request it was.
// String work only: no platform branch, the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/NamedAddresseeNote2026_12_17.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const { composePrompt, namedAddressee, namedAddresseeNote, addresseeEvidence } = await load('context-intelligence/generation/prompt-composer.js');

const SWITCH = 'NATIVELY_NAMED_ADDRESSEE_NOTE';
const withEnv = (value, fn) => {
  const before = process.env[SWITCH];
  if (value === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; }
};
const compose = (modeId, question, over = {}) => composePrompt({
  decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question, hasAttachedDocuments: true, attachedFileNames: ['notes.md'] }),
  policy: MODE_POLICIES[modeId], evidence: [], heardQuestion: true, conversationSummary: `[INTERVIEWER]: ${question}`, ...over,
});
const MARK = '(It opens with "';

describe('which questions open with a name', () => {
  test('a name, a comma and a question or a "you"', () => {
    assert.equal(namedAddressee('Lena, could you add a size guide to the product page this sprint?'), 'Lena');
    assert.equal(namedAddressee('Samira, can you take the duplicate email bug?'), 'Samira');
    assert.equal(namedAddressee('Bo, do customers say why they send things back?'), 'Bo');
    assert.equal(namedAddressee('Deepak, your drivers are on company phones, I think.'), 'Deepak');
  });
  test('a lead-in word before the name is skipped', () => {
    assert.equal(namedAddressee('Okay, Samira, can you take it?'), 'Samira');
    assert.equal(namedAddressee('And Priya, any update on the designs?'), 'Priya');
    assert.equal(namedAddressee('Sorry, Tariq, what was the water bill again?'), 'Tariq');
  });
  test('an ordinary first word is not a name', () => {
    for (const q of ['First, does it work with Exact?', 'Sorry, how many are blocked again?', 'Great, I think that is everything.',
      'Okay, what is the budget?', 'No, sorry, I meant the bugs. How many are still open?', 'Honestly, why would we switch?',
      'Oh, is that right?', 'If so, when?', 'On that, what do you think?', 'Now, where were you before this?', 'Right, what is next?',
      'Everyone, can you hear me?', 'Team, are we ready?']) assert.equal(namedAddressee(q), undefined, q);
  });
  test('no comma after the first word, or nothing asked: no name', () => {
    assert.equal(namedAddressee('Where are we against the budget?'), undefined);
    assert.equal(namedAddressee('Fine. What do you need from me?'), undefined);
    assert.equal(namedAddressee('Hola Lucía, gracias por llamar.'), undefined);
    assert.equal(namedAddressee('Elena, thanks for joining.'), undefined);
    assert.equal(namedAddressee(''), undefined);
    assert.equal(namedAddressee(undefined), undefined);
  });
  test('a follow-up hint after the question does not hide the name', () => {
    assert.equal(namedAddressee('Samira, can you take it? (follow-up to: "Where is the bug?")'), 'Samira');
  });
});

// A team meeting: the chair greets the user by name, the user answers, then a colleague is asked something.
const TEAM = [
  '[INTERVIEWER]: Morning all. Ingrid, good weekend?',
  '[ME]: Morning Marek. Yes, thanks.',
  '[INTERVIEWER]: Ingrid, how many orders did we do last week?',
  '[ME]: Four hundred and twelve.',
].join('\n');
const LENA = 'Lena, could you add a size guide to the product page this sprint?';
const withQuestion = (conversation, q) => conversation + '\n[INTERVIEWER]: ' + q;

describe('what the conversation shows about a name', () => {
  test('a name the user answered to is the user\'s own', () => {
    const seen = addresseeEvidence('Ingrid', withQuestion(TEAM, 'Ingrid, why were shipments late?'));
    assert.equal(seen.userAnsweredToIt, true);
  });
  test('a colleague\'s name: not answered to, another name was called, and the user\'s name is known', () => {
    assert.deepEqual(addresseeEvidence('Lena', withQuestion(TEAM, LENA)), { userAnsweredToIt: false, anotherNameCalled: true, userName: 'Ingrid' });
  });
  test('a greeting with the name counts ("Morning Jonah."), and so does a name at the end ("..., Farah?")', () => {
    assert.equal(addresseeEvidence('Samira', '[INTERVIEWER]: Morning Jonah. Ready?\n[ME]: Morning. Yes, go ahead.').anotherNameCalled, true);
    assert.equal(addresseeEvidence('Wen', '[INTERVIEWER]: Morning everyone. Are you set, Farah?\n[ME]: Yes, ready.').anotherNameCalled, true);
    assert.equal(addresseeEvidence('Jonah', '[INTERVIEWER]: Morning Jonah. Ready?\n[ME]: Morning. Yes, go ahead.').userAnsweredToIt, true);
    assert.equal(addresseeEvidence('Farah', '[INTERVIEWER]: Morning everyone. Are you set, Farah?\n[ME]: Yes, ready.').userAnsweredToIt, true);
  });
  test('one answered call is not enough to state the user\'s name; two are', () => {
    const once = '[INTERVIEWER]: Morning Jonah. Ready?\n[ME]: Morning. Yes, go ahead.';
    assert.equal(addresseeEvidence('Samira', once).userName, undefined);
    assert.equal(addresseeEvidence('Samira', once + '\n[INTERVIEWER]: Jonah, where are we on Halberd?\n[ME]: Thirty four of fifty two done.').userName, 'Jonah');
  });
  // In a live meeting the user often speaks right after a colleague is asked something: reading out the line the
  // app just gave ("That one's for Bo"), or chipping in a fact. Neither makes the colleague's name the user's.
  test('a reply that says the called name is talk about that person, not an answer as them', () => {
    const talk = TEAM + '\n[INTERVIEWER]: Bo, can you take the sizing complaints?\n[ME]: That one\'s for Bo.\n[INTERVIEWER]: Bo, do customers say why they send things back?';
    assert.deepEqual(addresseeEvidence('Bo', talk), { userAnsweredToIt: false, anotherNameCalled: true, userName: 'Ingrid' });
    assert.match(namedAddresseeNote('Bo, do customers say why they send things back?', true, talk), /answered when "Ingrid" was called, so "Bo" is not the user/);
  });
  test('a name the user spoke after, without saying it, gets no line: an own answer and a remark look the same', () => {
    const talk = TEAM + '\n[INTERVIEWER]: Yusuf, what did we spend on ads?\n[ME]: About eighteen hundred, I think.\n[INTERVIEWER]: Yusuf, should we slow the ads?';
    assert.deepEqual(addresseeEvidence('Yusuf', talk), { userAnsweredToIt: true, anotherNameCalled: true, userName: undefined });
    assert.equal(namedAddresseeNote('Yusuf, should we slow the ads?', true, talk), '');
    // ...and it does not unseat the user's name for a third person.
    assert.equal(addresseeEvidence('Lena', withQuestion(talk, LENA)).userName, 'Ingrid');
  });
  test('the user\'s own name is never called someone else\'s, however often they spoke after a colleague', () => {
    // Own name answered once; then two remarks after questions to Bo that do not say "Bo". By the counts Bo leads.
    const talk = '[INTERVIEWER]: Ingrid, good weekend?\n[ME]: Yes, thanks.\n[INTERVIEWER]: Bo, can you take the sizing complaints?\n[ME]: I will leave that with him.'
      + '\n[INTERVIEWER]: Bo, do customers say why they send things back?\n[ME]: Mostly sizing, I think.\n[INTERVIEWER]: Ingrid, how many orders did we do last week?';
    assert.equal(addresseeEvidence('Ingrid', talk).userAnsweredToIt, true);
    assert.equal(namedAddresseeNote('Ingrid, how many orders did we do last week?', true, talk), '');
  });
  test('a chipped-in remark before the user\'s own name was ever answered never names the colleague as the user', () => {
    const talk = '[INTERVIEWER]: Morning all.\n[ME]: Morning.\n[INTERVIEWER]: Yusuf, what did we spend on ads?\n[ME]: About eighteen hundred, I think.';
    assert.equal(addresseeEvidence('Ingrid', talk + '\n[INTERVIEWER]: Ingrid, how many orders did we do?').userName, undefined);
    // The user's own first question, after a colleague was asked first: no line at all. A line that left it to the
    // model here turned that question away in 1 of 2 runs of a scripted call ("That one's for Ivo").
    assert.equal(namedAddresseeNote('Ingrid, how many orders did we do?', true, talk + '\n[INTERVIEWER]: Ingrid, how many orders did we do?'), '');
  });
  test('a one-to-one call: only one name is ever called', () => {
    const call = '[INTERVIEWER]: Hello, thanks for calling.\n[ME]: Hi.\n[INTERVIEWER]: Sam, what does the business do?';
    assert.deepEqual(addresseeEvidence('Sam', call), { userAnsweredToIt: false, anotherNameCalled: false, userName: undefined });
  });
  test('names the user says are not counted: those are always someone else', () => {
    const call = '[INTERVIEWER]: Hello, thanks for joining.\n[ME]: Thank you, Stefan. Good to meet you.\n[INTERVIEWER]: Sam, what does the business do?';
    assert.equal(addresseeEvidence('Sam', call).anotherNameCalled, false);
  });
  test('"Alex" and "Alexander" are one name', () => {
    const talk = '[INTERVIEWER]: Hello Alexander, thanks for coming in.\n[ME]: Thank you.\n[INTERVIEWER]: Alex, which tools do you work in?';
    assert.equal(addresseeEvidence('Alex', talk).userAnsweredToIt, true);
    assert.equal(addresseeEvidence('Alex', talk).anotherNameCalled, false);
  });
  test('the user answered once each to two different names: no name is given for the user', () => {
    const talk = '[INTERVIEWER]: Ingrid, good weekend?\n[ME]: Yes, thanks.\n[INTERVIEWER]: Yusuf, what did we spend on ads?\n[ME]: About eighteen hundred, I think.';
    assert.equal(addresseeEvidence('Lena', withQuestion(talk, LENA)).userName, undefined);
    assert.equal(addresseeEvidence('Lena', withQuestion(talk, LENA)).anotherNameCalled, true);
    assert.equal(namedAddresseeNote(LENA, true, withQuestion(talk, LENA)), '');
  });
  test('answered twice to one name and once to another: the first is the user\'s', () => {
    const talk = TEAM + '\n[INTERVIEWER]: Yusuf, what did we spend on ads?\n[ME]: About eighteen hundred, I think.';
    assert.equal(addresseeEvidence('Lena', withQuestion(talk, LENA)).userName, 'Ingrid');
  });
  test('a weekday, a month or an ordinary first word is not a called name', () => {
    const talk = '[INTERVIEWER]: Right, let us go round. Friday, is that the deadline?\n[ME]: Yes.\n[INTERVIEWER]: Okay. Sure. Great, thanks.';
    assert.equal(addresseeEvidence('Lena', talk).anotherNameCalled, false);
  });
  test('assistant lines and section text are not speech', () => {
    const talk = 'Question heard in the meeting: Bo, can you take it?\nAssistant: That one is for Bo.\n[INTERVIEWER]: Sam, what does the business do?';
    assert.equal(addresseeEvidence('Sam', talk).anotherNameCalled, false);
  });
});

describe('the line under the question', () => {
  test('a colleague is asked, and the user\'s name is known: the line says so', () => {
    const note = namedAddresseeNote(LENA, true, withQuestion(TEAM, LENA));
    assert.match(note, /^\n\(It opens with "Lena,"\./);
    assert.match(note, /the user answered when "Ingrid" was called, so "Lena" is not the user/);
    assert.match(note, /When "Lena" is a person, it was put to that person and not to the user/);
    assert.match(note, /do not take the task on for the user/);
    assert.match(note, /One short line that leaves it with them/);
  });
  test('another name was called but the user\'s name is not known: no line', () => {
    const talk = '[INTERVIEWER]: Petra, did you hear back?\n[INTERVIEWER]: Not yet.';
    assert.equal(namedAddresseeNote(LENA, true, withQuestion(talk, LENA)), '');
  });
  test('the user\'s own name gets no line', () => {
    assert.equal(namedAddresseeNote('Ingrid, why were shipments late?', true, withQuestion(TEAM, 'Ingrid, why were shipments late?')), '');
  });
  test('a one-to-one call gets no line, whoever the name is', () => {
    const call = '[INTERVIEWER]: Hello, thanks for calling.\n[ME]: Hi.\n[INTERVIEWER]: Sam, what does the business do?';
    assert.equal(namedAddresseeNote('Sam, what does the business do?', true, call), '');
    assert.equal(namedAddresseeNote('Sam, what does the business do?', true, undefined), '');
  });
  test('a topic in front, in a meeting with names: the line asks whether it is a person', () => {
    // "Python, how long have you used it?" looks the same to this code. Measured on five such questions in a scripted
    // panel interview, twice each: all answered in full.
    const once = '[INTERVIEWER]: Hello Rosa, thanks for coming in.\n[ME]: Hello.';
    const twice = once + '\n[INTERVIEWER]: Rosa, what are you working on?\n[ME]: The tracking API.';
    const q = 'Python, how long have you used it?';
    assert.match(namedAddresseeNote(q, true, withQuestion(twice, q)), /When "Python" is a person/);
    assert.equal(namedAddresseeNote(q, true, withQuestion(once, q)), '');
  });
  test('a typed question never carries it', () => {
    assert.equal(namedAddresseeNote(LENA, false, withQuestion(TEAM, LENA)), '');
  });
  test('the switch turns it off', () => {
    withEnv('0', () => assert.equal(namedAddresseeNote(LENA, true, withQuestion(TEAM, LENA)), ''));
  });
});

describe('in the composed request', () => {
  const talk = withQuestion(TEAM, LENA);
  test('a colleague asked by name in a meeting with names carries the line, in every mode', () => {
    for (const modeId of Object.keys(MODE_POLICIES)) {
      const p = compose(modeId, LENA, { conversationSummary: talk });
      assert.ok(p.user.includes(`${MARK}Lena,".`), modeId);
      assert.ok(p.user.indexOf(MARK) > p.user.lastIndexOf('# Question'), `${modeId}: the line sits under the question`);
    }
  });
  test('the same question with no other name in the conversation is unchanged', () => {
    for (const modeId of Object.keys(MODE_POLICIES)) {
      assert.ok(!compose(modeId, LENA).user.includes(MARK), modeId);
      assert.equal(compose(modeId, LENA).user, withEnv('0', () => compose(modeId, LENA).user), modeId);
    }
  });
  test('a question with no name in front is unchanged', () => {
    for (const modeId of Object.keys(MODE_POLICIES)) {
      const q = 'How are we for winter jackets?'; const over = { conversationSummary: withQuestion(TEAM, q) };
      assert.ok(!compose(modeId, q, over).user.includes(MARK), modeId);
      assert.equal(compose(modeId, q, over).user, withEnv('0', () => compose(modeId, q, over).user), modeId);
    }
  });
  test('the line is the only difference the switch makes', () => {
    for (const modeId of ['general', 'team-meet', 'sales', 'looking-for-work']) {
      const on = compose(modeId, LENA, { conversationSummary: talk }); const off = withEnv('0', () => compose(modeId, LENA, { conversationSummary: talk }));
      assert.equal(on.user.replace(namedAddresseeNote(LENA, true, talk), ''), off.user, modeId);
      assert.equal(on.system, off.system, modeId);
    }
  });
  test('a typed question that opens with a name does not carry it', () => {
    assert.ok(!compose('general', LENA, { heardQuestion: false, conversationSummary: talk }).user.includes(MARK));
  });
});
