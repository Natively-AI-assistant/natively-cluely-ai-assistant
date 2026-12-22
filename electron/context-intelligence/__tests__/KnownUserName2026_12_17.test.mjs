// The user's own name, given by the app (2026-12-17).
//
// The note that marks a question put to a colleague ("Lena, could you add a size guide?") needs to know which name is
// the user's. It learned that from the transcript: the user had to answer to their name twice. From a transcript
// without commas that hardly ever happens, and a product asked about twice could be taken for the user. The app has
// the name (the active résumé's, else the Calendar account's), and now passes it in.
//
//   - A question that opens with the user's own name never gets the note.
//   - Once the other side has said the name, a question opening with a different name can get the note at the first
//     colleague question, when the first word looks like a person being spoken to.
//   - Only in a meeting of several people: a greeting to a group, or a question to a named person that someone else
//     answered before the next name was called. On a one-to-one call a first word is a topic ("Pricing, do you...").
//   - A word of the user's own résumé in front is the topic, never a person.
//   - Job and technical interviews: the name only clears, it never adds the note. Recruiting: the name is not used,
//     because the loaded résumé can be the candidate's.
//   - No name given: nothing changes. "Profile and history" off: the name is dropped before it reaches this code.
//
// String work only, no platform branch: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/KnownUserName2026_12_17.test.mjs
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

process.env.NATIVELY_TEST_USERDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'known-user-name-'));
const require = createRequire(import.meta.url);
const dist = (p) => path.join(process.cwd(), 'dist-electron/electron', p);
const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath, filename: electronPath, loaded: true,
  exports: { app: { isReady: () => true, getPath: () => process.env.NATIVELY_TEST_USERDATA, getVersion: () => '0.0.0-test' }, safeStorage: { isEncryptionAvailable: () => false },
    BrowserWindow: { getAllWindows: () => [] } },
};
const load = (p) => import(pathToFileURL(dist(p)).href);
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const { composePrompt, namedAddresseeNote, knownUserNames, userNameSaidByTheOtherSide } = await load('context-intelligence/generation/prompt-composer.js');
const { buildV3Prompt } = await load('context-intelligence/orchestration/engine-bridge.js');
const { CONTEXT_INTELLIGENCE_V3_ENV_KEY } = await load('context-intelligence/contracts/flag.js');
const { DENY_PROVIDER_SCOPES_ENV } = await load('context-intelligence/policies/provider-scope-policy.js');
const { setUserNameSource, currentUserName } = await load('services/userNameSource.js');
process.env[CONTEXT_INTELLIGENCE_V3_ENV_KEY] = '1';

const SWITCH = 'NATIVELY_KNOWN_USER_NAME';
afterEach(() => { delete process.env[SWITCH]; delete process.env[DENY_PROVIDER_SCOPES_ENV]; setUserNameSource(null); });

const talk = (...lines) => lines.join('\n');
/** 'none', 'known' (the line names the user from the app) or 'learned' (the line names the user from the transcript). */
const kind = (before, question, known, material) => {
  const note = namedAddresseeNote(question, true, `${before}\n[INTERVIEWER]: ${question}`, material, known);
  return !note ? 'none' : /\. The user is "/.test(note) ? 'known' : 'learned';
};
const HI_MARTA = talk('[INTERVIEWER]: Hi Marta, thanks for joining. Shall we get started?', '[ME]: Yes, happy to.');
const TEAM = talk('[INTERVIEWER]: Morning all. Ingrid how many orders did we do last week?', '[ME]: Four hundred and twelve.');
const INGRID = { userName: 'Ingrid Solberg', modeId: 'team-meet' };
const MARTA = { userName: 'Marta Kowal', modeId: 'general' };

describe('the parts of a name a question can open with', () => {
  test('first name and surname', () => assert.deepEqual(knownUserNames('Ingrid Solberg'), ['Ingrid', 'Solberg']));
  test('titles and initials are left out', () => assert.deepEqual(knownUserNames('Dr. Leila M. Farouk, PhD'), ['Leila', 'Farouk']));
  test('a name in capitals is read as a name', () => assert.deepEqual(knownUserNames('ROSA DELGADO'), ['Rosa', 'Delgado']));
  test('an e-mail address, a name with digits, or a long label is not a name', () => {
    assert.deepEqual(knownUserNames('rosa@example.com'), []);
    assert.deepEqual(knownUserNames('Team Account 2'), []);
    assert.deepEqual(knownUserNames('Acme Customer Support Shared Mailbox Account'), []);
  });
  test('nothing given', () => { assert.deepEqual(knownUserNames(undefined), []); assert.deepEqual(knownUserNames('  '), []); });
  test('the switch ignores the name', () => { process.env[SWITCH] = '0'; assert.deepEqual(knownUserNames('Ingrid Solberg'), []); });
  test('said by the other side, not by the user', () => {
    assert.equal(userNameSaidByTheOtherSide('Ingrid Solberg', TEAM), 'Ingrid');
    assert.equal(userNameSaidByTheOtherSide('Ingrid Solberg', '[ME]: This is Ingrid.\n[INTERVIEWER]: Morning.'), undefined);
    assert.equal(userNameSaidByTheOtherSide('Ingrid Solberg', '[INTERVIEWER]: Ingridsen called earlier.'), undefined);
  });
});

describe("a question that opens with the user's own name is never turned away", () => {
  test('first name, with and without the comma', () => {
    assert.equal(kind(HI_MARTA, 'Marta, can you tell me what you do?', MARTA), 'none');
    assert.equal(kind(HI_MARTA, 'So Marta can you tell me what you do?', MARTA), 'none');
    assert.equal(kind(TEAM, 'Ingrid what did we spend on rent?', INGRID), 'none');
  });
  test('surname', () => assert.equal(kind(TEAM, 'Solberg, can you confirm?', INGRID), 'none'));
  test('the short form of the name on the résumé', () => {
    const alex = talk('[INTERVIEWER]: Hi Alex, thanks for coming.', '[ME]: Thanks.');
    assert.equal(kind(alex, 'Alex, which tools do you work in?', { userName: 'Alexander Petrov', modeId: 'looking-for-work' }), 'none');
  });
  test('a product was taken for the user by the transcript; the real name still gets through', () => {
    const crowned = talk('[INTERVIEWER]: Hi Sam.', '[ME]: Hi.', '[INTERVIEWER]: Tallyo, does it work offline?', '[ME]: Yes.', '[INTERVIEWER]: Tallyo, what would it cost?', '[ME]: Forty a month.');
    assert.equal(kind(crowned, 'Sam, can you send me that?', { userName: 'Sam Okafor', modeId: 'sales' }), 'none');
    // Without the greeting and without the name from the app, the same question is still turned away (known limit).
    assert.equal(kind(crowned.split('\n').slice(2).join('\n'), 'Sam, can you send me that?', undefined), 'learned');
    assert.equal(kind(crowned.split('\n').slice(2).join('\n'), 'Sam, can you send me that?', { userName: 'Sam Okafor', modeId: 'sales' }), 'none');
  });
  test('a name the user answered to is theirs, whatever the app has', () => {
    const inge = talk(TEAM, '[INTERVIEWER]: Inge, can you share the sheet?', '[ME]: Sure, sharing now.');
    assert.equal(kind(inge, 'Inge, could you also send it?', INGRID), 'none');
  });
});

describe('a colleague is recognised from the first question', () => {
  test('a task handed over, first word only', () => assert.equal(kind(TEAM, 'Bo can you take the sizing complaints?', INGRID), 'known'));
  test('a lead-in word, no comma', () => assert.equal(kind(TEAM, 'And Yusuf what did we spend on ads last week?', INGRID), 'known'));
  test('asked what they did or have, first word only', () => {
    assert.equal(kind(TEAM, 'Petra did you hear back from the speaker?', INGRID), 'known');
    assert.equal(kind(TEAM, 'Bo do you have the returns figures?', INGRID), 'known');
  });
  test('with its comma, once another colleague has been called', () => {
    const more = talk(TEAM, '[INTERVIEWER]: Bo, anything from support?', '[INTERVIEWER]: Not this week.');
    assert.equal(kind(more, 'Yusuf, what did we spend on ads last week?', INGRID), 'known');
  });
  test('the line quotes the name the other side said, and the first word as it was written', () => {
    const note = namedAddresseeNote('Bo can you take the sizing complaints?', true, `${TEAM}\n[INTERVIEWER]: Bo can you take the sizing complaints?`, '', INGRID);
    assert.match(note, /^\n\(It opens with "Bo"\. The user is "Ingrid", so "Bo" is not the user\. When "Bo" is a person, /);
    assert.ok(!note.includes('Solberg'), 'only the part of the name that was said aloud is quoted');
  });
  test('where the transcript already shows the name, the measured wording stays', () => {
    const learned = talk('[INTERVIEWER]: Ingrid, good weekend?', '[ME]: Yes, thanks.', '[INTERVIEWER]: Ingrid, how many orders did we do last week?', '[ME]: Four hundred and twelve.');
    assert.equal(kind(learned, 'Lena, could you add a size guide?', INGRID), 'learned');
    assert.equal(kind(learned, 'Lena, could you add a size guide?', undefined), 'learned');
    assert.equal(
      namedAddresseeNote('Lena, could you add a size guide?', true, `${learned}\n[INTERVIEWER]: Lena, could you add a size guide?`, '', INGRID),
      namedAddresseeNote('Lena, could you add a size guide?', true, `${learned}\n[INTERVIEWER]: Lena, could you add a size guide?`, ''),
    );
  });
});

describe('what is not a colleague', () => {
  test('a topic in front on a one-to-one call', () => {
    assert.equal(kind(HI_MARTA, 'Training, how much of that have you done?', MARTA), 'none');
    assert.equal(kind(HI_MARTA, 'Education, what did you study?', MARTA), 'none');
  });
  test('a colleague the notes name is still a colleague', () => {
    const notes = 'Team: Rafael (fundraising), Mei (volunteers). Grant from the Harbour Trust: applied 3 March.';
    const meeting = talk('[INTERVIEWER]: Morning all. Hana how many crates went out on Tuesday?', '[ME]: Sixty four.', '[INTERVIEWER]: We heard from Rafael on Friday.');
    assert.equal(kind(meeting, 'Okay so Rafael when did the grant come through?', { userName: 'Hana Kimura', modeId: 'team-meet' }, notes), 'known');
    // Not said aloud before, but the notes write it as a name.
    assert.equal(kind(meeting, 'Mei when is the Thursday shift covered?', { userName: 'Hana Kimura', modeId: 'team-meet' }, notes), 'known');
    assert.equal(kind(meeting, 'Mei when is the Thursday shift covered?', undefined, notes), 'none', 'no name from the app: as before');
  });
  test('a word of the user\'s own notes that the question calls "it" is the product, not a person', () => {
    const notes = 'Tallyo: stock counting for small shops. Offline counts sync when back online.';
    const call = talk('[INTERVIEWER]: Hi Sam, thanks for making time. We looked at Tallyo last week.', '[ME]: Glad to hear it.');
    assert.equal(kind(call, 'Tallyo, does it work offline?', { userName: 'Sam Okafor', modeId: 'sales' }, notes), 'none');
    assert.equal(kind(call, 'So Tallyo how does it handle two counters at once?', { userName: 'Sam Okafor', modeId: 'sales' }, notes), 'none');
  });
  test('a word of the user\'s own résumé in front, with or without a name from the app', () => {
    const resume = '# Kofi Mensah\nSkills: Go, PostgreSQL, Redis, gRPC, Docker';
    const panel = talk('[INTERVIEWER]: So Kofi can you tell us what you work on?', '[ME]: Backend at Heron Pay.', '[INTERVIEWER]: Okay Kofi can you explain the idempotency keys?', '[ME]: Sure.', '[INTERVIEWER]: We run Docker and Go here too.');
    assert.equal(kind(panel, 'Docker do you use it day to day?', undefined, resume), 'learned', 'before: the tool was taken for a person');
    assert.equal(kind(panel, 'Docker do you use it day to day?', { modeId: 'technical-interview', resume }, resume), 'none');
    assert.equal(kind(panel, 'Go how long have you written it?', { userName: 'Kofi Mensah', modeId: 'technical-interview', resume }, resume), 'none');
    assert.equal(kind(panel, 'Tomas do you want to take the next one?', { userName: 'Kofi Mensah', modeId: 'technical-interview', resume }, resume), 'learned', 'the other interviewer is still left his question');
  });
  test('the word the notes are titled with, and a day, are never a person', () => {
    const notes = '# Tallyo, product notes\n- Price: $45 a month per shop.\n- Links to tills from Square.';
    const call = talk('[INTERVIEWER]: Hello Chidi, thanks for making the time.', '[ME]: Glad to.');
    const chidi = { userName: 'Chidi Eze', modeId: 'sales' };
    assert.equal(kind(call, 'Tallyo, can you export to a spreadsheet?', chidi, notes), 'none');
    assert.equal(kind(call, 'Tallyo, what would the price be for two shops?', chidi, notes), 'none');
    assert.equal(kind(call, 'Monday, could you come in to sign the forms?', chidi, notes), 'none');
    const both = talk('[INTERVIEWER]: Hello both, thanks for making the time. Chidi, good to see you again.', '[ME]: Glad to.');
    assert.equal(kind(both, 'Tallyo, can you export to a spreadsheet?', chidi, notes), 'none', 'also with two people on the seller side');
    assert.equal(kind(both, 'Joel, could you check the stock room?', chidi, notes), 'known', 'a person is still a person');
    // Also where the transcript had taken the product for the user's name.
    const crowned = talk('[INTERVIEWER]: Square, does it link?', '[ME]: Yes.', '[INTERVIEWER]: Square, what does that cost?', '[ME]: Nothing extra.');
    assert.equal(kind(crowned, 'Tallyo, can you export to a spreadsheet?', undefined, notes), 'none');
  });
  test('a colleague named in a heading of the notes is still a colleague', () => {
    const meeting = talk('[INTERVIEWER]: Morning everyone. Hana how many crates went out on Tuesday?', '[ME]: Sixty four.');
    const hana = { userName: 'Hana Kimura', modeId: 'team-meet' };
    for (const notes of ['# Food bank, weekly notes\n## Actions for Rafael\n- chase the supermarket', '# 1:1 with Rafael\n- grant', '# Notes\n### Rafael\n- fundraising']) {
      assert.equal(kind(meeting, 'Rafael can you chase the supermarket about the donation?', hana, notes), 'known', notes.split('\n')[1] ?? notes);
    }
    assert.equal(kind(meeting, 'Foodbank can you take more volunteers?', hana, '# Foodbank weekly notes\n- crates'), 'none', 'the first word of the title is what the notes are about');
  });
  test('the name was never said by the other side: the transcript decides, as before', () => {
    const morning = talk('[INTERVIEWER]: Morning all.', '[ME]: Morning.');
    assert.equal(kind(morning, 'Lena, could you add a size guide?', INGRID), 'none');
    const sam = talk('[INTERVIEWER]: Hi Sam, thanks for calling.', '[ME]: Hi.');
    assert.equal(kind(sam, 'Sam, can you send me that?', { userName: 'Rosa Delgado', modeId: 'general' }), 'none', 'a résumé with another name on it changes nothing');
  });
});

describe('only in a meeting of several people', () => {
  const chidi = { userName: 'Chidi Eze', modeId: 'sales' };
  const dario = { userName: 'Dario Conti', modeId: 'team-meet' };
  const OWN = ['Pricing, do you charge per shop?', 'Square, can you link to it?', 'Support, are you open on Saturdays?', 'Training, did you say that was included?', 'So Shopify do you link to that?'];
  test('a one-to-one call: the user\'s own questions get no note, whatever word they open with', () => {
    const lines = ['[INTERVIEWER]: Hello Chidi, thanks for making the time.', '[ME]: Glad to.'];
    for (const q of OWN) { assert.equal(kind(lines.join('\n'), q, chidi), 'none', q); lines.push(`[INTERVIEWER]: ${q}`, '[ME]: Sure, here is what I have on that.'); }
    assert.equal(kind(lines.join('\n'), 'Joel, could you check the stock room?', chidi), 'none', 'nothing shows a third person: the first such question is not marked');
  });
  test('speech split over several lines does not make a one-to-one call a group', () => {
    const lines = ['[INTERVIEWER]: Hi Dario, good to catch up.', '[ME]: Busy week, but good.'];
    for (const q of ['Hiring, can you give me an update?', 'Budget, did you get the numbers in?', 'Grafana, could you set up the dashboard?', 'Jira, are you still using it for the backlog?']) {
      assert.equal(kind(lines.join('\n'), q, dario), 'none', q);
      lines.push(`[INTERVIEWER]: ${q}`, '[INTERVIEWER]: I mean roughly, no need to be exact.', '[INTERVIEWER]: We have two sites, so it matters.', '[INTERVIEWER]: And is that the same for both sites?', '[ME]: Sure.');
    }
  });
  test('a greeting to a group opens it, from the first colleague question', () => {
    for (const hello of ['Morning all.', 'Hi everyone, thanks for joining.', 'Thanks both for making the time.', 'Hello team.', 'Good to see you two.']) {
      const meeting = talk(`[INTERVIEWER]: ${hello} Dario how did the release go?`, '[ME]: It went out on Tuesday.');
      assert.equal(kind(meeting, 'Wen can you chase the hoarding licence this week?', dario), 'known', hello);
    }
    assert.equal(kind(talk('[INTERVIEWER]: Morning. Dario how did the release go?', '[ME]: It went out on Tuesday.'), 'Wen can you chase the hoarding licence this week?', dario), 'none', 'no sign of a group yet');
  });
  test('ordinary one-to-one talk is not a greeting to a group', () => {
    const own = 'Pricing, do you charge per shop?';
    for (const phrase of ['That would cost you two hundred a month.', 'I can give you three options on that.', 'I will send you both files after this.', 'Thanks, all good so far.', 'Thanks all the same.',
      'Morning, all fine here.', 'Hello, both sites are open now.', 'Welcome, everyone here speaks highly of you.', 'Thanks, team size is the next thing.', 'Either of you two options works.', 'We are a team of six.',
      'That gets you two for seventy five.', 'I will give you three and you can test them.', 'Thanks, all okay here.', 'Morning, all ok?', 'Thanks all so far so good.', 'I owe you both and more.',
      'Welcome, team can wait.', 'Thanks everyone can see it now.']) {
      for (const side of ['INTERVIEWER', 'ME']) {
        const call = talk('[INTERVIEWER]: Hello Chidi, thanks for making the time.', '[ME]: Glad to.', `[${side}]: ${phrase}`);
        assert.equal(kind(call, own, chidi), 'none', `${side}: ${phrase}`);
      }
    }
    for (const phrase of ['Morning all.', 'Hi everyone, thanks for joining.', 'Thanks both for coming.', 'Good to meet you both.', 'Lovely to see you two, shall we start?', 'Thank you all.', 'Thank you both.', 'I will send both of you the notes.', 'Hello all, how are you?']) {
      for (const side of ['INTERVIEWER', 'ME']) {
        const call = talk('[INTERVIEWER]: Hello Chidi, thanks for making the time.', '[ME]: Glad to.', `[${side}]: ${phrase}`);
        assert.equal(kind(call, 'Joel, could you check the stock room?', chidi), 'known', `${side}: ${phrase}`);
      }
    }
  });
  test('known limit: an asker who goes on to the next topic-led question before the user speaks opens it', () => {
    const call = talk('[INTERVIEWER]: Hello Chidi, thanks for making the time.', '[ME]: Glad to.', '[INTERVIEWER]: Pricing, do you charge per shop?', '[INTERVIEWER]: We have two sites, so it matters.',
      '[INTERVIEWER]: Support, are you open on Saturdays?', '[ME]: Forty five for the first shop, and yes, Monday to Saturday.');
    // Pinned so a change here is seen: the reply of a colleague and the asker's own remark cannot be told apart.
    assert.equal(kind(call, 'Training, did you say that was included?', chidi), 'known');
    process.env.NATIVELY_NAME_GATE_ROUND_TABLE = '0';
    try { assert.equal(kind(call, 'Training, did you say that was included?', chidi), 'none'); } finally { delete process.env.NATIVELY_NAME_GATE_ROUND_TABLE; }
  });
  test('no greeting: a colleague answered before the next name was called', () => {
    const meeting = talk('[INTERVIEWER]: Morning. Dario how did the release go?', '[ME]: It went out on Tuesday.',
      '[INTERVIEWER]: Wen can you send the drawings by Friday?', '[INTERVIEWER]: End of next week if the survey lands.');
    assert.equal(kind(meeting, 'Callum can you chase the hoarding licence this week?', dario), 'known');
    assert.equal(kind(`${meeting}\n[INTERVIEWER]: Callum can you chase the hoarding licence this week?\n[INTERVIEWER]: Yes, I will ring them today.`, 'Wen could you look at a lighter frame?', dario), 'known');
  });
  test('a product the transcript took for the user\'s name does not open it', () => {
    const call = talk('[INTERVIEWER]: Hello Chidi, thanks for making the time.', '[ME]: Glad to.', '[INTERVIEWER]: Tallyo, what would the price be for two shops?', '[ME]: Seventy five a month.',
      '[INTERVIEWER]: Tallyo, can you export to a spreadsheet?', '[ME]: Yes, as a CSV.');
    assert.equal(kind(call, 'Android, do you have a tablet app?', undefined), 'learned', 'with no name from the app the transcript still decides');
    assert.equal(kind(call, 'Android, do you have a tablet app?', chidi), 'none');
    assert.equal(kind(`[INTERVIEWER]: Hello both.\n${call}`, 'Joel, could you check the stock room?', chidi), 'known', 'in a group the user is named correctly');
  });
  test('NATIVELY_NAME_GATE=0 takes the condition away', () => {
    const call = talk('[INTERVIEWER]: Hello Chidi, thanks for making the time.', '[ME]: Glad to.');
    assert.equal(kind(call, 'Joel, could you check the stock room?', chidi), 'none');
    process.env.NATIVELY_NAME_GATE = '0';
    try { assert.equal(kind(call, 'Joel, could you check the stock room?', chidi), 'known'); } finally { delete process.env.NATIVELY_NAME_GATE; }
  });
});

describe('modes that are held back', () => {
  const INTERVIEW = talk('[INTERVIEWER]: Hi Kofi, thanks for joining us. I am Priya and this is Tomas.', '[ME]: Good to meet you both.');
  for (const modeId of ['looking-for-work', 'technical-interview']) {
    test(`${modeId}: the name clears but never adds the note`, () => {
      assert.equal(kind(INTERVIEW, 'Kofi can you tell us what you work on?', { userName: 'Kofi Mensah', modeId }), 'none');
      assert.equal(kind(INTERVIEW, 'Kubernetes can you run it in production?', { userName: 'Kofi Mensah', modeId }), 'none');
      assert.equal(kind(INTERVIEW, 'Tomas can you take the next one?', { userName: 'Kofi Mensah', modeId }), 'none');
    });
  }
  test('the same questions in a team meeting do get it', () => {
    assert.equal(kind(INTERVIEW, 'Tomas can you take the next one?', { userName: 'Kofi Mensah', modeId: 'team-meet' }), 'known');
  });
  test('recruiting: the résumé can be the candidate\'s, so the name is not used at all', () => {
    const panel = talk('[INTERVIEWER]: Thanks for coming in, Rosa.', '[ME]: Let us get started.');
    // The app's "user name" here is the candidate's (her CV is the loaded résumé). The user is an interviewer.
    assert.equal(kind(panel, 'Henrik can you take the next one?', { userName: 'Rosa Delgado', modeId: 'recruiting' }), 'none');
    assert.equal(kind(`[INTERVIEWER]: Thanks both.\n${panel}`, 'Henrik can you take the next one?', { userName: 'Rosa Delgado', modeId: 'recruiting' }), 'none');
    assert.equal(kind(`[INTERVIEWER]: Thanks both.\n${panel}`, 'Henrik can you take the next one?', { userName: 'Rosa Delgado', modeId: 'team-meet' }), 'known', 'what the same input would do if the name were used');
    assert.equal(
      namedAddresseeNote('Rosa, can you tell us about Corvid?', true, `${panel}\n[INTERVIEWER]: Rosa, can you tell us about Corvid?`, '', { userName: 'Rosa Delgado', modeId: 'recruiting' }),
      namedAddresseeNote('Rosa, can you tell us about Corvid?', true, `${panel}\n[INTERVIEWER]: Rosa, can you tell us about Corvid?`, ''),
    );
  });
});

describe('in the composed request', () => {
  const Q = 'Bo can you take the sizing complaints?';
  const compose = (modeId, over = {}) => composePrompt({
    decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: Q, hasAttachedDocuments: true, attachedFileNames: ['notes.md'] }),
    policy: MODE_POLICIES[modeId], evidence: [], heardQuestion: true, conversationSummary: `${TEAM}\n[INTERVIEWER]: ${Q}`, ...over,
  });
  test('team meeting, name given: the line sits under the question', () => {
    const r = compose('team-meet', { userName: 'Ingrid Solberg' });
    assert.match(r.user, /# Question\nBo can you take the sizing complaints\?[\s\S]*\(It opens with "Bo"\. The user is "Ingrid", so "Bo" is not the user\./);
  });
  test('the name is not a section and is nowhere else in the request', () => {
    const r = compose('team-meet', { userName: 'Ingrid Solberg' });
    assert.ok(!`${r.system}\n${r.user}`.includes('Solberg'));
    assert.equal(r.user.split('"Ingrid"').length, 2, 'quoted once, in the line');
  });
  for (const modeId of Object.keys(MODE_POLICIES)) {
    test(`${modeId}: no name given, the request is what it was`, () => {
      const a = compose(modeId); const b = compose(modeId, { userName: undefined }); const c = compose(modeId, { userName: '' });
      assert.equal(`${b.system}\n${b.user}`, `${a.system}\n${a.user}`);
      assert.equal(`${c.system}\n${c.user}`, `${a.system}\n${a.user}`);
      assert.ok(!a.user.includes('The user is "'));
    });
  }
  test('the switch: the request is the one with no name', () => {
    const plain = compose('team-meet');
    process.env[SWITCH] = '0';
    const off = compose('team-meet', { userName: 'Ingrid Solberg' });
    assert.equal(`${off.system}\n${off.user}`, `${plain.system}\n${plain.user}`);
  });
  test('typed questions never get it', () => {
    const r = compose('team-meet', { userName: 'Ingrid Solberg', heardQuestion: false });
    assert.ok(!r.user.includes('(It opens with "'));
  });
});

describe('from the app to the request', () => {
  let n = 0;
  const Q = 'Bo can you take the sizing complaints?';
  const turn = (extra = {}) => {
    n += 1;
    return buildV3Prompt({
      surface: 'what-to-answer', pathTag: 'ipc', question: Q, modeTemplateType: 'team-meet', questionSpeaker: 'interviewer', questionSource: 'transcript',
      conversationSummary: `${TEAM}\n[INTERVIEWER]: ${Q}`, requestId: 'known-name', requestSequence: 1, scope: { userId: 'local', sessionId: 'known-name' }, ...extra,
    });
  };
  test('the name given to the bridge reaches the line', async () => {
    const r = await turn({ userName: 'Ingrid Solberg' });
    assert.ok(r, 'V3 composed the turn');
    assert.match(r.user, /\(It opens with "Bo"\. The user is "Ingrid"/);
  });
  test('the audit: the name is declared as profile data only when the note carries it', async () => {
    const withNote = await turn({ userName: 'Ingrid Solberg' });
    assert.ok(withNote.packedDataScopes.includes('profile_history'), 'the note names the user: declared');
    const noNote = await turn({ userName: 'Ingrid Solberg', question: 'How many orders did we do last week?', conversationSummary: `${TEAM}\n[INTERVIEWER]: How many orders did we do last week?` });
    assert.ok(!noNote.user.includes('The user is "'));
    assert.ok(!noNote.packedDataScopes.includes('profile_history'), 'no note: nothing of the profile left the device');
    process.env[DENY_PROVIDER_SCOPES_ENV] = 'profile_history';
    const denied = await turn({ userName: 'Ingrid Solberg' });
    assert.ok(denied.withheldDataScopes.includes('profile_history'), 'held back, and the audit says so');
    assert.ok(!denied.packedDataScopes.includes('profile_history'));
  });
  test('"Profile and history" off: the request is the one with no name', async () => {
    const plain = await turn();
    process.env[DENY_PROVIDER_SCOPES_ENV] = 'profile_history';
    const plainDenied = await turn();
    const denied = await turn({ userName: 'Ingrid Solberg' });
    assert.equal(`${denied.system}\n${denied.user}`, `${plainDenied.system}\n${plainDenied.user}`);
    assert.ok(!denied.user.includes('The user is "'));
    assert.ok(!plain.user.includes('The user is "'));
  });
  test('the reader of personal context carries the name the app registered', async () => {
    const { personalContextForAnswers } = await load('services/answerPersonalContext.js');
    assert.equal(personalContextForAnswers({}).userName, undefined, 'nothing registered: no name');
    setUserNameSource(() => '  Ingrid   Solberg ');
    assert.equal(currentUserName(), 'Ingrid Solberg');
    assert.equal(personalContextForAnswers({}).userName, 'Ingrid Solberg');
    setUserNameSource(() => { throw new Error('profile not ready'); });
    assert.equal(currentUserName(), '');
    assert.equal(personalContextForAnswers({}).userName, undefined);
    setUserNameSource(() => null);
    assert.equal(personalContextForAnswers({}).userName, undefined);
  });
});
