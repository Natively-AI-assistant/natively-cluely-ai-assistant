// A name the user's own notes give as an owner is a person (2026-12-19).
//
// "Lucia, are you on track with that?" was answered as the user in 4 of 4 recordings of one Team meeting. The chair
// had said the user's name ("Kwabena, over to you"), but there was no greeting to a group and no round of the table,
// so the note that marks a question put to a colleague was not added. On a replay of those four prompts without the
// note, 5 of 10 answers spoke as the user and 3 of them said the task "is mine"; with it, 12 of 12 left it with Lucia.
//
// The gate is there for a reason: on a one-to-one call a first word is usually a topic ("Hiring, can you give me an
// update?"). So it is not opened for the mode. It is opened for one kind of proof, read from the user's own notes: the
// name is written as the owner of something ("Owner Lucia.", "Lead: Priya", "Jonas owns it", "On call this week:
// Jonas.", "inductions are Mei's"). Over the recorded questions of all nine modes that changes two prompts, both put
// to a colleague, and none that open with a topic, a product or a day.
//
//   - Team meeting only. On a one-to-one call, and in every other mode, nothing changes.
//   - Only forms a tool is not written in: "Xero handles the books", "Slack is out until Friday" and "Legal reviews
//     the contract" do not count. A first version let them through; a review before the commit caught it.
//   - Not a department or a team ("Owner: Marketing."): the user may be the one who speaks for it.
//   - Not a question ABOUT the owner, which is the user's to answer ("Lucia, is she on track?").
//   - Still needed: the other side has said the user's name; the opening name is not the user's; the user has not
//     answered to it.
//   - Only the notes count, never what was said: "we track it in Jira" proves nothing about Jira.
//   - NATIVELY_NAME_NOTED_OWNER=0 turns it off.
//
// String work only, no platform branch: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/NotedOwnerName2026_12_19.test.mjs
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

process.env.NATIVELY_TEST_USERDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'noted-owner-name-'));
const require = createRequire(import.meta.url);
const dist = (p) => path.join(process.cwd(), 'dist-electron/electron', p);
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: { app: { isReady: () => true, getPath: () => process.env.NATIVELY_TEST_USERDATA, getVersion: () => '0.0.0-test' }, safeStorage: { isEncryptionAvailable: () => false },
    BrowserWindow: { getAllWindows: () => [] } },
};
const { namedAddresseeNote, notedAsOwner, notesUseTheName, ownRepliesAfterQuestionsTo, addresseeEvidence, LEAVE_IT_WITH_THEM, LEAVE_IT_WITH_THEM_BEFORE } = await import(pathToFileURL(dist('context-intelligence/generation/prompt-composer.js')).href);

const SWITCH = 'NATIVELY_NAME_NOTED_OWNER';
const CHIP_IN = 'NATIVELY_NAME_OWNER_OVER_CHIP_IN';
const BEFORE_SAID = 'NATIVELY_NAME_OWNER_BEFORE_NAME_SAID';
afterEach(() => { delete process.env[SWITCH]; delete process.env[CHIP_IN]; delete process.env[BEFORE_SAID]; });

const talk = (...lines) => lines.join('\n');
// The chair says the user's name; no greeting to a group, nobody else has been asked anything yet.
const HANDED_OVER = talk('[INTERVIEWER]: Shall we start? Dario, over to you.', '[ME]: Thanks, let us go through it.');
const DARIO = { userName: 'Dario Conti', modeId: 'team-meet' };
const note = (question, material, before = HANDED_OVER, known = DARIO) => namedAddresseeNote(question, true, `${before}\n[INTERVIEWER]: ${question}`, material, known);

describe('how the notes name an owner', () => {
  const yes = [
    ['Lucia', '- Blocker 1: payment SDK update. Owner Lucia. Due 16 March.'],
    ['Lucia', '- Payment SDK update (owner: Lucia)'],
    ['Priya', '- Design review. Lead: Priya'],
    ['Priya', '- Pricing page test, led by Priya, ends Friday.'],
    ['Jonas', '- Checkout timeout: Jonas owns it, the fix is in review.'],
    ['Jonas', '- On call this week: Jonas. Next week: Aiko.'],
    ['Mei', "- The rota, the volunteers and inductions are Mei's. Grants are Rafael's."],
    ['Anouk', '- Stock transfer: 3 lorries a day. Assigned to Anouk.'],
    ['Wen', '- Structural drawings: Wen is on leave until the 20th.'],
  ];
  for (const [name, notes] of yes) test(`"${notes}" names ${name}`, () => assert.equal(notedAsOwner(name, notes), true));

  const no = [
    ['Jira', '- Backlog lives in Jira. 42 open tickets.'],
    ['Grafana', '- Dashboards: Grafana. Alerts: PagerDuty.'],
    ['Hiring', '- Hiring: two roles open. Owner Marta.'],
    ['Kubernetes', '- Lead Kubernetes migration by June.'],
    ['Platform', '- Owner Platform team rota is in the wiki.'],
    ['Budget', '- Budget: 60,000. Committed so far: 48,500.'],
    ['Lucia', '- Lucia has asked for the release notes.'],
    ['Xero', '- Xero handles the books.'],
    ['Stripe', '- Stripe handles card payments.'],
    ['Slack', '- Slack is out until Friday.'],
    ['Legal', '- Legal reviews the contract.'],
    ['Priya', '- Reviewer: Priya'],
    ['Marketing', '- Launch page. Owner: Marketing.'],
    ['Finance', '- Finance owns the forecast.'],
    ['Platform', '- On call this week: Platform.'],
    ['Lucia', ''],
  ];
  for (const [name, notes] of no) test(`"${notes}" does not name ${name} as an owner`, () => assert.equal(notedAsOwner(name, notes), false));

  test('a name is matched whole and with its capital', () => {
    assert.equal(notedAsOwner('Mei', '- Owner Meike.'), false);
    assert.equal(notedAsOwner('lucia', '- Owner Lucia.'), false);
  });
  test('the switch turns it off', () => {
    process.env[SWITCH] = '0';
    assert.equal(notedAsOwner('Lucia', '- Owner Lucia.'), false);
  });
});

describe('a question that opens with an owner from the notes', () => {
  const NOTES = '- Blocker 1: payment SDK update. Owner Lucia. Due 16 March.\n- Blocker 2: translation of 3 screens. Owner Mehmet. Due 18 March.';

  test('gets the note before any greeting to a group or round of the table', () => {
    const line = note('Lucia, are you on track with that?', NOTES);
    assert.match(line, /It opens with "Lucia,"\. The user is "Dario", so "Lucia" is not the user\./);
    assert.match(line, /The whole answer is then one short sentence that leaves it with them and stops there: no question to them, and nothing added about it\.\)$/);
  });
  test('gets nothing with the switch off, as before', () => {
    process.env[SWITCH] = '0';
    assert.equal(note('Lucia, are you on track with that?', NOTES), '');
  });
  test('also when the name only ever follows a colon in the notes and no task is handed over', () => {
    const before = talk('[INTERVIEWER]: Morning all. Dario, are you on?', '[ME]: Morning everyone, yes I am here.');
    const notes = '- Checkout timeout: Jonas owns it, the fix is in review.';
    assert.match(note('Jonas, is the checkout fix merged yet?', notes, before), /"Jonas" is not the user/);
    process.env[SWITCH] = '0';
    assert.equal(note('Jonas, is the checkout fix merged yet?', notes, before), '');
  });
  test('the wording is the one the other signs use', () => {
    const before = talk('[INTERVIEWER]: Morning all. Dario how many orders did we do last week?', '[ME]: Four hundred and twelve.');
    const viaGreeting = note('Lucia, could you send the SDK changelog?', '', before);
    const viaNotes = note('Lucia, could you send the SDK changelog?', NOTES);
    assert.ok(viaGreeting);
    assert.equal(viaNotes, viaGreeting);
  });
});

describe('how the note ends', () => {
  const NOTES = '- Payment SDK. Owner Lucia.';
  test('it states the shape: one short sentence, no question to the colleague', () => {
    assert.ok(note('Lucia, are you on track with that?', NOTES).endsWith(LEAVE_IT_WITH_THEM + ')'));
    assert.match(LEAVE_IT_WITH_THEM, /one short sentence/);
    assert.match(LEAVE_IT_WITH_THEM, /no question to them/);
  });
  test('NATIVELY_NAMED_ADDRESSEE_ONE_SENTENCE=0 brings the earlier ending back', () => {
    process.env.NATIVELY_NAMED_ADDRESSEE_ONE_SENTENCE = '0';
    try { assert.ok(note('Lucia, are you on track with that?', NOTES).endsWith(LEAVE_IT_WITH_THEM_BEFORE + ')')); } finally { delete process.env.NATIVELY_NAMED_ADDRESSEE_ONE_SENTENCE; }
  });
  test('the rest of the note is the same either way', () => {
    const now = note('Lucia, are you on track with that?', NOTES);
    process.env.NATIVELY_NAMED_ADDRESSEE_ONE_SENTENCE = '0';
    try { assert.equal(now.replace(LEAVE_IT_WITH_THEM, LEAVE_IT_WITH_THEM_BEFORE), note('Lucia, are you on track with that?', NOTES)); } finally { delete process.env.NATIVELY_NAMED_ADDRESSEE_ONE_SENTENCE; }
  });
  test('no quoted sentence for the model to repeat', () => assert.ok(!/["“”]/.test(LEAVE_IT_WITH_THEM)));
});

describe('what it must not catch', () => {
  const cases = [
    ['a tool the user spoke of', 'Jira, are you still using it for the backlog?', '- Backlog lives in Jira. 42 open tickets.',
      talk(HANDED_OVER, '[INTERVIEWER]: Where is the backlog?', '[ME]: We track it in Jira.')],
    ['a tool that is a label in the notes', 'Grafana, could you set up the dashboard?', '- Dashboards: Grafana. Alerts: PagerDuty.', HANDED_OVER],
    ['a topic whose owner is someone else', 'Hiring, can you give me an update?', '- Hiring: two roles open. Owner Marta.', HANDED_OVER],
    ['a task that starts with "Lead"', 'Kubernetes, have you finished the migration?', '- Lead Kubernetes migration by June.', HANDED_OVER],
    ['an owner label before a longer phrase', 'Platform, are you ready for the cutover?', '- Owner Platform team rota is in the wiki.', HANDED_OVER],
    ['a day', 'Monday, could you come in to sign the forms?', '- Owner Monday rota: me.', HANDED_OVER],
  ];
  for (const [label, question, notes, before] of cases) test(label, () => assert.equal(note(question, notes, before), ''));

  const NOTES = '- Payment SDK. Owner Lucia.\n- On call this week: Jonas.';
  for (const question of ['Lucia, is she on track?', 'Jonas, is he on call next week?', 'Lucia, does she need anything from us?', 'Lucia, is it done?', 'Lucia, how is her SDK work going?']) {
    test(`a question about the owner is the user's: "${question}"`, () => assert.equal(note(question, NOTES), ''));
  }
  test('"their" about other people does not make it a question about the owner', () => {
    assert.match(note('Lucia, did the new starters get their logins?', NOTES), /"Lucia" is not the user/);
  });
  test('"him" beside "you" is still put to the owner', () => {
    assert.match(note('Lucia, can you ask him for the changelog?', NOTES), /"Lucia" is not the user/);
  });
  for (const modeId of ['general', 'sales', 'call-center', 'lecture', 'seminar']) {
    test(`${modeId}: unchanged, also with an owner in the notes`, () => {
      assert.equal(note('Lucia, are you on track with that?', NOTES, HANDED_OVER, { userName: 'Dario Conti', modeId }), '');
    });
  }
  test('a tool or a team written like an owner', () => {
    assert.equal(note('Xero, are you keeping the books in that yourself?', '- Xero handles the books.'), '');
    assert.equal(note('Marketing, can you give me an update?', '- Launch page. Owner: Marketing.'), '');
    assert.equal(note('Legal, have you had the contract back?', '- Legal reviews the contract.'), '');
  });
  test('the user named as an owner in their own notes', () => {
    assert.equal(note('Dario, are you on track with that?', '- Blocker 1: payment SDK update. Owner Dario.'), '');
  });
  test('an owner in the notes while the other side has not said the user\'s name', () => {
    const before = talk('[INTERVIEWER]: Shall we start?', '[ME]: Yes.');
    assert.equal(note('Lucia, are you on track with that?', '- Owner Lucia.', before), '');
  });
  test('a name the user has already answered to', () => {
    const before = talk(HANDED_OVER, '[INTERVIEWER]: Lucia, when is the SDK due?', '[ME]: The sixteenth.');
    assert.equal(note('Lucia, are you on track with that?', '- Owner Lucia.', before), '');
  });
  test('the same when the chair only acknowledges the answer', () => {
    const before = talk(HANDED_OVER, '[INTERVIEWER]: Lucia, when is the SDK due?', '[ME]: The sixteenth.', '[INTERVIEWER]: Great, thanks.');
    assert.equal(note('Lucia, are you on track with that?', '- Owner Lucia.', before), '');
  });
  test('no name from the app', () => {
    assert.equal(note('Lucia, are you on track with that?', '- Owner Lucia.', HANDED_OVER, { modeId: 'team-meet' }), '');
  });
  for (const modeId of ['recruiting', 'looking-for-work', 'technical-interview']) {
    test(`${modeId}: unchanged`, () => {
      assert.equal(note('Lucia, are you on track with that?', '- Owner Lucia.', HANDED_OVER, { userName: 'Dario Conti', modeId }), '');
    });
  }
  test('a typed question', () => {
    assert.equal(namedAddresseeNote('Lucia, are you on track with that?', false, HANDED_OVER, '- Owner Lucia.', DARIO), '');
  });
});

// Two cases the first version left out (2026-12-19). Both showed up in recordings of one Team meeting where the notes
// say "The rota, the volunteers and inductions are Mei's":
//   - "Mei, did the new volunteers get their induction?" came after the user had said one thing following an earlier
//     question to Mei ("The rota is on the shared drive."), and Mei had then answered herself. One reply after a
//     question to a name cleared the name for good. Replayed on the four recorded prompts, three times each: with the
//     note 12 of 12 answers left it with Mei, without it 8 of 12 took it on ("I'll check with Mei and come back").
//   - "Mei, how many volunteers do we have for Saturday?" was the first question of the meeting, before anybody had
//     said the user's name. With the note 12 of 12 left it with Mei; without it 5 of 12 took it on or asked Mei.
//     Those notes are headed "my notes" and never use the user's name, so THAT question still gets no note: the one
//     sign taken here is the notes using the app's name for the user. Notes in the first person were tried as a
//     second sign and dropped (see the tests below): it would turn away a user's own question.
describe('a remark after a question to an owner, which the owner then answered, is a chip-in', () => {
  const NOTES = "- The rota, the volunteers and inductions are Mei's.\n- Grants are Rafael's.";
  const HANA = { userName: 'Hana Kimura', modeId: 'team-meet' };
  const START = talk('[INTERVIEWER]: Shall we start? Hana, over to you.', '[ME]: Thanks, let us go through it.');
  const ONE = talk(START, '[INTERVIEWER]: Mei, could you update the rota by Friday?', '[ME]: The rota is on the shared drive.', '[INTERVIEWER]: Yes, I will do it tomorrow.');
  const Q = 'Mei, did the new volunteers get their induction?';

  test('what counts as the user speaking for that name', () => {
    assert.equal(ownRepliesAfterQuestionsTo('Mei', START, NOTES), 0);
    assert.equal(ownRepliesAfterQuestionsTo('Mei', ONE, NOTES), 0, 'Mei answered it herself afterwards');
    assert.equal(ownRepliesAfterQuestionsTo('Mei', talk(ONE, '[INTERVIEWER]: Mei, is Saturday covered?', '[ME]: Yes, six people.'), NOTES), 1, 'nobody answered after the user');
    assert.equal(ownRepliesAfterQuestionsTo('Mei', talk(START, '[INTERVIEWER]: Mei, is Saturday covered?', '[ME]: Yes, six people.', '[INTERVIEWER]: Great, thanks.'), NOTES), 1, 'an acknowledgement is not an answer');
    assert.equal(ownRepliesAfterQuestionsTo('Mei', talk(START, '[INTERVIEWER]: Mei, is Saturday covered?', '[ME]: Yes, six people.', '[INTERVIEWER]: Mei, and Sunday?'), NOTES), 1, 'a new question is not an answer');
    assert.equal(ownRepliesAfterQuestionsTo('Mei', talk(START, '[INTERVIEWER]: Mei, can you cover Thursday?', '[ME]: I think Mei is away on Thursday.'), NOTES), 0, 'the reply talks about Mei');
    assert.equal(ownRepliesAfterQuestionsTo('Mei', talk(START, '[INTERVIEWER]: Mei, is she on the rota or the till?', '[ME]: The rota.'), NOTES), 0, 'a question about Mei');
    assert.deepEqual(Object.keys(addresseeEvidence('Mei', ONE, NOTES)).sort(), ['anotherNameCalled', 'userAnsweredToIt', 'userName']);
  });
  test('the next question to that owner still gets the note', () => {
    assert.match(note(Q, NOTES, ONE, HANA), /The user is "Hana", so "Mei" is not the user\./);
  });
  test('not with the switch off', () => {
    process.env[CHIP_IN] = '0';
    assert.equal(note(Q, NOTES, ONE, HANA), '');
  });
  test('also after two such remarks', () => {
    const two = talk(ONE, '[INTERVIEWER]: Mei, is Saturday covered?', '[ME]: I can do the morning if that helps.', '[INTERVIEWER]: Yes, eight people so far.');
    assert.match(note(Q, NOTES, two, HANA), /"Mei" is not the user\./);
  });
  test('also after an answer to a question ABOUT the owner', () => {
    const about = talk(START, '[INTERVIEWER]: Mei, is she on the rota or the till?', '[ME]: The rota.');
    assert.match(note(Q, NOTES, about, HANA), /"Mei" is not the user\./);
  });
  test('not once the user has answered for that name and nobody else did: the user may be speaking for them', () => {
    const spokeFor = talk(ONE, '[INTERVIEWER]: Mei, is Saturday covered?', '[ME]: Yes, six people.');
    assert.equal(note(Q, NOTES, spokeFor, HANA), '');
    assert.equal(note(Q, NOTES, talk(spokeFor, '[INTERVIEWER]: Great, thanks.'), HANA), '');
  });
  test('not when the other side has never said the name the app has for the user, and the notes show no sign either', () => {
    const before = talk('[INTERVIEWER]: Shall we start?', '[ME]: Yes.', '[INTERVIEWER]: Mei, could you update the rota by Friday?', '[ME]: The rota is on the shared drive.');
    assert.equal(note(Q, NOTES, before, HANA), '');
  });
  test('not when the notes do not give that name as an owner', () => {
    assert.equal(note(Q, '- Inductions happen on Saturdays.', ONE, HANA), '');
  });
  for (const modeId of ['general', 'sales', 'call-center', 'recruiting', 'looking-for-work', 'technical-interview', 'lecture', 'seminar']) {
    test(`${modeId}: unchanged`, () => {
      const on = note(Q, NOTES, ONE, { userName: 'Hana Kimura', modeId });
      process.env[CHIP_IN] = '0';
      assert.equal(on, note(Q, NOTES, ONE, { userName: 'Hana Kimura', modeId }));
    });
  }
});

describe('a question to an owner before anybody has said the user\'s name', () => {
  const HANA = { userName: 'Hana Kimura', modeId: 'team-meet' };
  const START = talk('[INTERVIEWER]: Shall we start?', '[ME]: Yes, let us go through it.');
  const MINE = "# Food bank, my notes\n- The rota, the volunteers and inductions are Mei's.\n- Stock in this week: 1,840 kg.";
  const NAMED = "Catch-up notes.\n- The rota, the volunteers and inductions are Mei's.\n- Stock and delivery: Hana.";
  const NEITHER = "Catch-up notes.\n- The rota, the volunteers and inductions are Mei's.\n- Stock and delivery: the warehouse lead.";
  const Q = 'Mei, how many volunteers do we have for Saturday?';

  test('notes that use the app\'s name for the user: the note, with that name', () => {
    assert.match(note(Q, NAMED, START, HANA), /It opens with "Mei,"\. The user is "Hana", so "Mei" is not the user\./);
  });
  test('notes written in the first person are not a sign: nothing, as before', () => {
    assert.equal(note(Q, MINE, START, HANA), '');
  });
  test('a "my notes" heading above a tracker that lists the user under a nickname: the user\'s own question keeps its answer', () => {
    const tracker = '# Fit-out, my notes\n- IT cabling: assigned to Sasha.\n- Furniture. Lead: Ravi.\n- I still need to call the landlord.';
    assert.equal(note('Sasha, are you on track with the cabling?', tracker, START, { userName: 'Alexander Petrov', modeId: 'team-meet' }), '');
  });
  test('notes with neither sign: nothing, as before', () => {
    assert.equal(note(Q, NEITHER, START, HANA), '');
  });
  test('the résumé says Alexander, the notes and the call say Sasha: nothing', () => {
    assert.equal(note('Sasha, are you on track with the cabling?', '- IT cabling: assigned to Sasha.\n- Furniture. Lead: Ravi.', START, { userName: 'Alexander Petrov', modeId: 'team-meet' }), '');
  });
  test('not with the switch off', () => {
    process.env[BEFORE_SAID] = '0';
    assert.equal(note(Q, NAMED, START, HANA), '');
  });
  test('not when the app has no name, or the name is the one asked', () => {
    assert.equal(note(Q, NAMED, START, { modeId: 'team-meet' }), '');
    assert.equal(note(Q, NAMED, START, { userName: 'Mei Tanaka', modeId: 'team-meet' }), '');
  });
  test('not a question about the owner, a tool or a department', () => {
    assert.equal(note('Mei, is she covering Saturday?', NAMED, START, HANA), '');
    assert.equal(note('Xero, how many invoices are open?', 'Stock: Hana.\n- Xero handles the books.', START, HANA), '');
    assert.equal(note('Marketing, how many leads this week?', 'Stock: Hana.\n- Owner: Marketing.', START, HANA), '');
  });
  test('not once the user has answered to that name', () => {
    const before = talk(START, '[INTERVIEWER]: Mei, could you update the rota by Friday?', '[ME]: Yes, I will do it tomorrow.');
    assert.equal(note(Q, NAMED, before, HANA), '');
  });
  for (const modeId of ['general', 'sales', 'call-center', 'recruiting', 'looking-for-work', 'technical-interview', 'lecture', 'seminar']) {
    test(`${modeId}: unchanged`, () => {
      const on = note(Q, NAMED, START, { userName: 'Hana Kimura', modeId });
      process.env[BEFORE_SAID] = '0';
      assert.equal(on, note(Q, NAMED, START, { userName: 'Hana Kimura', modeId }));
    });
  }
  test('what counts as the notes using the name', () => {
    assert.equal(notesUseTheName('Hana', 'Stock: Hana.'), true);
    assert.equal(notesUseTheName('Hana', 'Stock: Hanako.'), false);
    assert.equal(notesUseTheName('Hana', 'Stock is up.'), false);
    assert.equal(notesUseTheName(undefined, 'Stock: Hana.'), false);
  });
});

describe('where it sits in the code', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'electron/context-intelligence/generation/prompt-composer.ts'), 'utf8');
  test('it stands beside the meeting gate, and still needs the name said by the other side', () => {
    assert.ok(src.includes('const owner = ownerIsAsked(name, question, material, known?.modeId);'));
    assert.ok(src.includes('said && (owner || (someoneElse() && (seen.userName || spokenTo())))'));
    assert.match(src, /function ownerIsAsked\([^)]*\): boolean \{\n  if \(modeId !== 'team-meet' \|\| !notedAsOwner\(name, material\)\) return false;/);
  });
  test('no platform branch in the new function', () => {
    assert.ok(!src.includes('\b'), 'a word boundary written as a control character');
    const body = src.slice(src.indexOf('export function notedAsOwner'), src.indexOf('export function namedAddresseeNote'));
    assert.ok(body.length > 100 && !/process\.platform|darwin|win32/.test(body));
  });
});
