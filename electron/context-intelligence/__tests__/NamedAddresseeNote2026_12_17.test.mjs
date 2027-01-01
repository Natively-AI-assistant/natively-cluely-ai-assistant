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
const { CAN_DO_NOTE } = await load('context-intelligence/generation/canDoAsked.js');
const { composePrompt, namedAddressee, namedAddresseeNote, addresseeEvidence, writtenAsProperName, usedAsOrdinaryWord } = await load('context-intelligence/generation/prompt-composer.js');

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
    assert.match(note, /one short sentence that leaves it with them/); // the ending was restated on 2026-12-19, see NotedOwnerName2026_12_19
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
      // With the line off nothing says the question is for somebody else, so "can you ..." gets its yes (canDoAsked.ts, 2026-12-30).
      assert.ok(!on.user.includes(CAN_DO_NOTE), modeId);
      assert.equal(on.user.replace(namedAddresseeNote(LENA, true, talk), ''), off.user.replace(CAN_DO_NOTE, ''), modeId);
      assert.equal(on.system, off.system, modeId);
    }
  });
  test('a typed question that opens with a name does not carry it', () => {
    assert.ok(!compose('general', LENA, { heardQuestion: false, conversationSummary: talk }).user.includes(MARK));
  });
});

// ── Ordinary first words, and a name without its comma (2026-12-17) ──────────────────────────────────────────────────
// Two things found by testing the note above:
//   1. On a one-to-one call the other person said "Awesome, can you walk me through it?" twice and then "Brilliant, how
//      do you handle on-call?". "Awesome" became the user's name and "Brilliant" a colleague: 20 of 29 questions in
//      three scripted one-to-one calls carried the line. All 80 answers were still given in full, because the line
//      says "when it is a person"; the line is wrong all the same, and it is gone.
//   2. Speech-to-text often leaves out the comma after a name. With only that comma removed, ten scripted meetings went
//      from 25 marked questions to 0.
const ONE_TO_ONE = (first, second) => [
  `[INTERVIEWER]: ${first}`, '[ME]: Sure, I led the billing rewrite.', `[INTERVIEWER]: ${second}`, '[ME]: The data migration.',
].join('\n');
// The same team meeting as TEAM, as a transcriber without the commas writes it.
const TEAM_NO_COMMAS = [
  '[INTERVIEWER]: Morning all. So Ingrid good weekend?',
  '[ME]: Morning Marek. Yes, thanks.',
  '[INTERVIEWER]: Okay Ingrid how many orders did we do last week?',
  '[ME]: Four hundred and twelve.',
  '[INTERVIEWER]: And Ingrid why were shipments late?',
  '[ME]: The label printer was down.',
].join('\n');
// The user is asked in the plainest way, twice: "can you", "anything".
const TEAM_ASKED = [
  '[INTERVIEWER]: Morning all. So Ingrid can you start us off?',
  '[ME]: Sure. Four hundred and twelve orders last week.',
  '[INTERVIEWER]: And Ingrid anything on late shipments?',
  '[ME]: The label printer was down on Wednesday.',
].join('\n');
const noteFor = (conversation, q, material) => namedAddresseeNote(q, true, withQuestion(conversation, q), material);

describe('an ordinary first word is not a name', () => {
  test('words of approval with a comma never become the user\'s name or a colleague', () => {
    for (const [a, b] of [['Awesome', 'Brilliant'], ['Lovely', 'Excellent'], ['Hmm', 'Gotcha'], ['Fantastic', 'Super'], ['Wonderful', 'Amazing'], ['Certainly', 'Sweet']]) {
      const talk = ONE_TO_ONE(`${a}, can you walk me through your last project?`, `${a}, what was the hardest part?`);
      const q = `${b}, how do you handle on-call?`;
      assert.equal(namedAddressee(q), undefined, b);
      assert.equal(noteFor(talk, q), '', `${a} then ${b}`);
    }
  });
  test('a real name after two such openers still gets no line: the user\'s name is not known', () => {
    const talk = ONE_TO_ONE('Awesome, can you walk me through your last project?', 'Awesome, what was the hardest part?');
    assert.equal(noteFor(talk, LENA), '');
  });
  test('a topic in front is not a name once the word is written in lower case in the talk or the material', () => {
    const q = 'Insurance, what do you have in place?';
    assert.match(noteFor(TEAM, q), /When "Insurance" is a person/, 'never seen as a word: the line still asks');
    assert.equal(noteFor(TEAM + '\n[ME]: We do have insurance for both shops.', q), '');
    assert.equal(noteFor(TEAM, q, '- Public liability insurance with Harbour Mutual.'), '');
    assert.equal(usedAsOrdinaryWord('Insurance', 'Is the insurance paid?'), true);
    assert.equal(usedAsOrdinaryWord('Lena', 'Lena said the insurance is paid.'), false);
    assert.equal(usedAsOrdinaryWord('Lena', 'the Lenaville office'), false, 'a whole word only');
  });
  test('a name that is also written as a word in the talk is left alone (no line)', () => {
    const q = 'Mark, could you send the figures?';
    assert.match(noteFor(TEAM, q), /"Mark" is not the user/);
    assert.equal(noteFor(TEAM + '\n[ME]: I will mark it as done for Marek.', q), '');
  });
  test('a line with no capitals shows nothing: a name is in lower case there too', () => {
    // Real transcripts mix formatted lines and bare ones. "yeah ask lena about it" must not make Lena a word.
    assert.match(noteFor(TEAM + '\n[ME]: yeah ask lena about it', LENA), /"Lena" is not the user/);
    assert.equal(usedAsOrdinaryWord('Lena', '[ME]: yeah ask lena about it'), false);
    assert.equal(usedAsOrdinaryWord('Lena', '[ME]: I think lena knows'), false, 'the word I is not a capital that counts');
    assert.equal(usedAsOrdinaryWord('Insurance', '[INTERVIEWER]: Is the insurance paid?'), true);
    assert.equal(usedAsOrdinaryWord('Insurance', 'Question heard in the meeting: is the insurance paid'), false, 'the label is not the line');
  });
  test('a word the talk writes as a proper name is a name, whatever else is written', () => {
    const talk = TEAM + '\n[ME]: I will ask Mark, and I will mark it as done for Marek.';
    assert.equal(usedAsOrdinaryWord('Mark', talk), false);
    assert.match(noteFor(talk, 'Mark, could you send the figures?'), /"Mark" is not the user/);
  });
});

describe('a name without its comma', () => {
  test('a proper name: written with a capital where no sentence starts', () => {
    assert.equal(writtenAsProperName('Lena', '[INTERVIEWER]: So Lena could you add a size guide?'), true);
    assert.equal(writtenAsProperName('Lena', '[ME]: I will ask Lena about that.'), true);
    assert.equal(writtenAsProperName('Lena', "[ME]: That is Lena's page."), true);
    assert.equal(writtenAsProperName('Lena', '[INTERVIEWER]: Lena could you add a size guide?'), false, 'the start of a line proves nothing');
    assert.equal(writtenAsProperName('Great', '[INTERVIEWER]: Okay. Great can you say more?'), false, 'the start of a sentence proves nothing');
    assert.equal(writtenAsProperName('lena', '[INTERVIEWER]: so lena could you'), false);
  });
  test('a colleague asked without the comma carries the line, and the line quotes the name without one', () => {
    const q = 'So Lena could you add a size guide to the product page this sprint?';
    const note = noteFor(TEAM, q);
    assert.match(note, /^\n\(It opens with "Lena"\. /);
    assert.match(note, /the user answered when "Ingrid" was called, so "Lena" is not the user/);
  });
  test('the user\'s name is learned from calls without commas too', () => {
    assert.equal(addresseeEvidence('Lena', TEAM_NO_COMMAS).userName, undefined, '"how many" and "why" do not teach the name');
    assert.equal(addresseeEvidence('Lena', TEAM_ASKED).userName, 'Ingrid');
  });
  test('a product or a topic in front, answered twice, does not become the user: the user\'s own name is then not turned away', () => {
    for (const [a, b] of [['So Tallyo does it work offline?', 'And Tallyo what would it cost for two shops?'], ['So Python have you used it much?', 'Okay Python how long have you used it?'],
      ['Okay Tallyo does it talk to our till?', 'So Tallyo how many people can count at once?']]) {
      const talk = ['[INTERVIEWER]: Hi, thanks for joining.', '[ME]: Happy to.', `[INTERVIEWER]: ${a}`, '[ME]: Yes, it does.', `[INTERVIEWER]: ${b}`, '[ME]: About forty a month.'].join('\n');
      assert.equal(addresseeEvidence('Sam', talk).userName, undefined, a);
      for (const q of ['Sam can you send me that?', 'So Sam could you send me that?', 'Sam, can you send me that?']) assert.equal(noteFor(talk, q), '', `${a} / ${q}`);
    }
  });
  test('with the user\'s name known, colleagues asked without commas carry the line', () => {
    const TEAM_NO_COMMAS = TEAM_ASKED;
    assert.match(noteFor(TEAM_NO_COMMAS, 'Um Lena could you add a size guide?'), /"Lena" is not the user/);
    assert.match(noteFor(TEAM_NO_COMMAS, 'Right Yusuf what did we spend on ads last week?'), /"Yusuf" is not the user/);
    assert.match(noteFor(TEAM_NO_COMMAS, 'And Bo anything from support?'), /"Bo" is not the user/);
    assert.match(noteFor(TEAM_NO_COMMAS, 'Okay Alex tell me about your redesign.'), /"Alex" is not the user/);
  });
  test('the user\'s own question without the comma gets no line', () => {
    assert.equal(noteFor(TEAM_NO_COMMAS, 'So Ingrid anything on costs?'), '');
    assert.equal(noteFor(TEAM_NO_COMMAS, 'Ingrid what did we spend on rent?'), '');
  });
  test('a first word that is the only sign of the name, before "what" or "how": no line, until the name shows elsewhere', () => {
    const q = 'Lena what did we spend on the size guide?';
    assert.equal(namedAddressee(q, TEAM), undefined);
    assert.equal(noteFor(TEAM, q), '');
    assert.match(noteFor(TEAM + '\n[INTERVIEWER]: Thanks, Lena.', q), /"Lena" is not the user/, 'called with its comma before');
    assert.match(noteFor(TEAM + '\n[ME]: I will ask Lena about the page.', q), /"Lena" is not the user/, 'named in the middle of a sentence');
  });
  test('a task handed over ("Lena could you ...") carries the line with the first word as the only sign of the name', () => {
    for (const q of ['Lena could you add a size guide?', 'Bo can you take the sizing complaints?', 'Yusuf should we slow the jacket ads?', 'Petra did you hear back from the speaker?', 'Kaz do you need an assistant?']) {
      assert.match(noteFor(TEAM, q), /is not the user\. When "[A-Z][a-z]+" is a person/, q);
    }
  });
  test('the user\'s name is never learned from a first word alone', () => {
    // "Alrighty can you ..." twice must not make "Alrighty" the user, or "Lena could you ..." on a one-to-one call with
    // Lena would be turned away.
    const talk = ONE_TO_ONE('Jolly can you walk me through your last project?', 'Jolly can you say what was hard?');
    assert.equal(addresseeEvidence('Lena', talk).userName, undefined);
    assert.equal(noteFor(talk, 'Lena could you add a size guide?'), '');
  });
  test('a name the user answered to without its comma is the user\'s own, also as a first word', () => {
    const talk = TEAM + '\n[INTERVIEWER]: Lena could you check the page?\n[ME]: Yes, I will look today.';
    assert.equal(addresseeEvidence('Lena', talk).userAnsweredToIt, true);
    assert.equal(noteFor(talk, 'Lena could you add a size guide?'), '');
  });
  test('a verb that cannot be the name\'s own ("Deepak are the drivers ...", "Wen does it ...") marks a called name, once it is a known name', () => {
    const talk = TEAM + '\n[INTERVIEWER]: Okay so Deepak how long do the drivers spend planning?\n[INTERVIEWER]: About an hour.\n[ME]: I will check with Wen on the rest.';
    assert.match(noteFor(talk, 'Deepak are the drivers all on company phones?'), /"Deepak" is not the user/);
    assert.match(noteFor(talk, 'Wen does it need planning approval?'), /"Wen" is not the user/);
    assert.equal(noteFor(TEAM, 'Deepak are the drivers all on company phones?'), '', 'not a known name yet');
    assert.equal(noteFor(talk, 'Sales are up this month?'), '', 'a plural noun and its verb');
    assert.equal(noteFor(talk, 'Orders do look better, right?'), '');
  });
  test('"Lena is the checkout bug fixed?" gets no line: "Lena is the designer?" reads the same and asks about Lena', () => {
    const talk = TEAM + '\n[ME]: I will ask Lena about the page.';
    assert.equal(noteFor(talk, 'Lena is the checkout bug fixed?'), '');
    assert.equal(noteFor(talk, 'Lena is the designer?'), '');
    assert.equal(noteFor(talk, 'Lena did the size guide last sprint?'), '');
  });
  test('a drawn-out sound is not a name', () => {
    for (const q of ['Umm can you say that again?', 'Hmmm could you explain?', 'Ahh, do you mean the old one?', 'Ohh, can you show me?']) assert.equal(noteFor(TEAM, q), '', q);
  });
  test('first words that start a question or a request are never names', () => {
    for (const q of ['Will you send that over?', 'Mark that as done.', 'Chase the licence.', 'May I ask what you paid?', 'Grant came through?',
      'Can you send the stock list?', 'Roughly what is your yearly turnover?', 'Explain how you would do it?', 'Tell me how you would test that.',
      'Customers who buy twice, do you track them?', 'Okay what did we spend on ads?', 'So how many orders did we do?', 'Now can you share your screen?',
      'Great can you give an example?', 'Perfect what about the budget?', 'Honestly what do you think?', 'Everyone can you hear me?',
      'Please can you send it?', 'Then can you call them?', 'Also could you check the rota?', 'Maybe could you ask?', 'Where can we park?', 'How can you tell?',
      'Friday can we meet?', 'Tomorrow can you cover?', 'Alright can you start?', 'Hello can you hear me?']) {
      assert.equal(namedAddressee(q, withQuestion(TEAM_NO_COMMAS, q)), undefined, q);
      assert.equal(noteFor(TEAM_NO_COMMAS, q), '', q);
    }
  });
  test('"Great can you ..." twice does not make "Great" the user, with or without commas', () => {
    const talk = ONE_TO_ONE('Great can you walk me through your last project?', 'Great can you say what was hard?');
    assert.equal(addresseeEvidence('Lena', talk).userName, undefined);
    assert.equal(noteFor(talk, 'So Lena could you add a size guide?'), '');
  });
  test('a product or a place in a statement is not a called name', () => {
    const talk = TEAM_NO_COMMAS + '\n[ME]: We use Sage for payroll and I am based in Leeds.';
    assert.equal(noteFor(talk, 'Sage does payroll?'), '');
    assert.equal(noteFor(talk, 'Leeds is where you are based?'), '');
    assert.equal(noteFor(talk, 'Sage is the one you use?'), '');
  });
  test('a transcript all in lower case gets no line (known limit)', () => {
    const talk = '[INTERVIEWER]: so ingrid how many orders did we do\n[ME]: four hundred and twelve\n[INTERVIEWER]: okay ingrid why were shipments late\n[ME]: the printer was down';
    assert.equal(noteFor(talk, 'um lena could you add a size guide'), '');
  });
  test('NATIVELY_NAME_WITHOUT_COMMA=0 turns only this reading off', () => {
    const q = 'So Lena could you add a size guide?';
    const before = process.env.NATIVELY_NAME_WITHOUT_COMMA;
    try {
      process.env.NATIVELY_NAME_WITHOUT_COMMA = '0';
      assert.equal(noteFor(TEAM, q), '');
      assert.equal(addresseeEvidence('Lena', TEAM_NO_COMMAS).userName, undefined);
      assert.match(noteFor(TEAM, LENA), /"Lena" is not the user/, 'the comma form is unchanged');
    } finally { if (before === undefined) delete process.env.NATIVELY_NAME_WITHOUT_COMMA; else process.env.NATIVELY_NAME_WITHOUT_COMMA = before; }
  });
  test('in the composed request: the line, and nothing else, differs from the request without this reading', () => {
    const q = 'So Lena could you add a size guide to the product page this sprint?';
    const conversationSummary = withQuestion(TEAM, q);
    const on = compose('team-meet', q, { conversationSummary });
    const before = process.env.NATIVELY_NAME_WITHOUT_COMMA;
    let off;
    try { process.env.NATIVELY_NAME_WITHOUT_COMMA = '0'; off = compose('team-meet', q, { conversationSummary }); }
    finally { if (before === undefined) delete process.env.NATIVELY_NAME_WITHOUT_COMMA; else process.env.NATIVELY_NAME_WITHOUT_COMMA = before; }
    assert.equal(on.user.split(MARK).length, 2);
    assert.ok(!off.user.includes(MARK));
    assert.equal(on.user.replace(/\n\(It opens with "[^\n]*\)/, ''), off.user);
    assert.equal(on.system, off.system);
  });
});
