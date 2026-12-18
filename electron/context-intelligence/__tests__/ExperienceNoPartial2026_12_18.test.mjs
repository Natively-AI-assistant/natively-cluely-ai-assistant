// "Have you owned a budget before?" in Looking for work: no smaller version of it is claimed (2026-12-18).
//
// With a résumé that states no budget, both recordings of that question said no and then gave the user a smaller
// version all the same: "My budget experience is at depot level", "My budget responsibility has sat within my
// supervisor role"; replayed, "My financial side has been around shift planning and cost control". The note written for
// "have you used Kafka?" asks for "the closest experience from the same kind of work", and that is what came back.
// A heard question about work that names no tool now gets its own note: that they have not, at most one sentence on
// the job as the record states it (not called close to the thing asked), then nothing. Once such a question has been
// answered in the conversation, the next gets the one sentence: the code decides that, so the job is not recited again. Not for a tool, not for hours, travel or place (only the user knows), not in the other
// modes, and nothing changes with NATIVELY_EXPERIENCE_NO_PARTIAL=0.
// Only when the whole résumé is in the request (handed over whole, nothing trimmed): passages or a posting alone
// cannot back a flat "no", and keep the earlier note.
// Text only: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/ExperienceNoPartial2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const composer = require(path.join(DIST, 'context-intelligence/generation/prompt-composer.js'));
const experience = require(path.join(DIST, 'llm/experienceQuestion.js'));
const { decide } = require(path.join(DIST, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(DIST, 'context-intelligence/policies/mode-policy-registry.js'));

const SWITCH = 'NATIVELY_EXPERIENCE_NO_PARTIAL';
const off = (fn) => { const before = process.env[SWITCH]; process.env[SWITCH] = '0'; try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; } };
const NEW = /\(This asks whether the user has done something\. [^)]*the answer is (?:short and then it stops\. First: that they have not|one sentence and then it stops: that they have not)/;
const LATER = /the answer is one sentence and then it stops: that they have not/;
const TOOL_LINES = /one sentence on what it is and what it is used for/;
const notice = (q, mode = 'looking-for-work', heard = true, hasRecord = true, ownWords = false, conversation = '', wholeRecord = true) => composer.personalCommitmentNotice(q, mode, heard, ownWords, true, hasRecord, conversation, wholeRecord);

// A made-up person and employer.
const RESUME = '# Noor Abbasi, operations supervisor\n- 2020 to now: Operations Supervisor, Tidewell Logistics. 3 depots, 46 staff. Cut mis-picks from 2.1% to 0.9%.\n- Tools: SAP EWM, Excel.';
const POSTING = '# Operations Manager, Brevik Cold Chain\n- Owns a site budget of 2 million.';
const item = (id, sourceType, content, extra = {}) => ({
  evidenceId: id, sourceType, sourceId: `s-${id}`, versionId: 'v1', scopeId: 'u1', content, authorityFor: ['USER_PROFILE_FACT'],
  isDirectFact: true, finalScore: 0.9, trustLevel: 'untrusted_reference', acceptedFor: ['USER_PROFILE_FACT'], ...extra,
});
const modeFile = (id, sourceType, content) => item(id, sourceType, content, { documentTitle: `${id}.md`, provenance: 'MODE_REFERENCE_FILE', metadata: { wholeDocument: true } });
const EVIDENCE = [modeFile('resume', 'RESUME', RESUME), modeFile('posting', 'JOB_DESCRIPTION', POSTING)];
function compose(q, modeId, heard = true, conversationSummary = undefined, evidence = EVIDENCE, profileSourceCount = 0) {
  const d = decide({ requestId: 'r', requestSequence: 1, surface: heard ? 'what-to-answer' : 'manual-chat', modeId, scope: { userId: 'u1', sessionId: 's' }, sessionId: 's', transcriptQuestion: q });
  return composer.composePrompt({ decision: d, policy: MODE_POLICIES[modeId], evidence, attachedSourceCount: evidence.length, profileSourceCount, heardQuestion: heard, typedByUser: !heard, conversationSummary }).user;
}

const WORK = ['Have you owned a budget before?', 'Have you managed a budget before?', 'Have you held P and L responsibility?', 'Have you been responsible for a site budget?',
  'What budget have you been responsible for?', 'Have you done any hiring?', 'Have you managed people before?', 'Have you run a returns process?', 'Have you handled vendor contracts?',
  'Have you had responsibility for a whole site?', 'Have you ever overseen an audit?', 'Have you presented to a board before?', 'Have you owned an SEO programme?',
  'Have you managed an IT team?', 'Have you owned a 2m budget?', 'Have you negotiated with suppliers?', 'How many students have you mentored?'];

describe('a heard question about work that names no tool, in Looking for work with a résumé', () => {
  test('gets the note: that they have not, at most one stated fact, then nothing', () => {
    for (const q of WORK) { const n = notice(q); assert.match(n, NEW, q); assert.doesNotMatch(n, TOOL_LINES, q); }
  });
  test('the note gives no sentence to say, and rules out naming the record', () => {
    const n = notice(WORK[0]);
    assert.equal([...n.matchAll(/"([^"]+)"/g)].map((m) => m[1]).join('|'), 'record|résumé');
    assert.match(n, /Then at most one more sentence: their job as it is stated there/);
    assert.match(n, /does not call the job close to it, a part of it or a form of it/);
    assert.match(n, /If it shows it, say so, with what the evidence says about it\./);
  });
  test('it is in the composed request, under the heard question', () => {
    for (const q of [WORK[0], WORK[1]]) {
      const user = compose(q, 'looking-for-work');
      assert.match(user, NEW, q);
      assert.doesNotMatch(off(() => compose(q, 'looking-for-work')), NEW, `off: ${q}`);
    }
  });
});

describe('the job is described once: the code decides, not the model', () => {
  const EARLIER = '[INTERVIEWER]: Have you owned a budget before?\n[ME]: No, I have not.\n[INTERVIEWER]: Have you done any hiring?\n\nQuestion heard in the meeting: Have you owned a budget before?\nAssistant: No, I haven\'t owned a budget before. I\'m an operations supervisor at Tidewell Logistics.';
  test('after an earlier question of this kind was answered, the answer is the one sentence', () => {
    const n = notice('Have you done any hiring?', 'looking-for-work', true, true, false, EARLIER);
    assert.match(n, LATER); assert.doesNotMatch(n, /Then at most one more sentence/);
    assert.match(n, /If it shows it, say so, with what the evidence says about it\./);
    assert.match(compose('Have you done any hiring?', 'looking-for-work', true, EARLIER), LATER);
  });
  test('the question now being asked does not count as its own earlier answer', () => {
    const only = '[INTERVIEWER]: Tell me about your current role.\n[ME]: I run three depots.\n[INTERVIEWER]: Have you done any hiring?\n\nQuestion heard in the meeting: Tell me about your current role.\nAssistant: I run three depots.';
    assert.doesNotMatch(notice('Have you done any hiring?', 'looking-for-work', true, true, false, only), LATER);
    assert.match(notice('Have you done any hiring?', 'looking-for-work', true, true, false, only), /Then at most one more sentence/);
  });
  test('an earlier tool question, or one about hours, does not count', () => {
    for (const earlier of ['Have you used Tableau?', 'Have you worked nights or weekends?', 'Why Bristol?']) {
      const c = `Question heard in the meeting: ${earlier}\nAssistant: An answer.`;
      assert.doesNotMatch(notice('Have you done any hiring?', 'looking-for-work', true, true, false, c), LATER, earlier);
    }
  });
  test('switched off, the conversation changes nothing', () => {
    assert.equal(off(() => notice('Have you done any hiring?', 'looking-for-work', true, true, false, EARLIER)), off(() => notice('Have you done any hiring?')));
    assert.equal(notice('Have you used Tableau?', 'looking-for-work', true, true, false, EARLIER), notice('Have you used Tableau?'));
    assert.equal(notice('Have you done any hiring?', 'technical-interview', true, true, false, EARLIER), notice('Have you done any hiring?', 'technical-interview'));
  });
});

describe('only when the whole résumé is in the request', () => {
  // A flat "No, I haven't" needs the whole record behind it: the same signal the tool verdict waits for.
  const passage = (id, content) => item(id, 'RESUME', content, { documentTitle: `${id}.md`, provenance: 'MODE_REFERENCE_FILE', metadata: {} });
  const same = (q, evidence, profileSourceCount = 0) => {
    const on = compose(q, 'looking-for-work', true, undefined, evidence, profileSourceCount);
    assert.doesNotMatch(on, NEW, q); assert.equal(on, off(() => compose(q, 'looking-for-work', true, undefined, evidence, profileSourceCount)), q);
  };
  test('the résumé came as passages', () => {
    const ev = [passage('resume-a', RESUME.split('\n').slice(0, 2).join('\n')), passage('resume-b', RESUME.split('\n')[2])];
    for (const q of WORK.slice(0, 4)) same(q, ev);
  });
  test('one of two résumé files came as a passage', () => {
    for (const q of WORK.slice(0, 4)) same(q, [modeFile('resume', 'RESUME', RESUME), passage('older', '# Noor Abbasi, earlier roles\n- Dispatcher, 2012 to 2016.')]);
  });
  test('only the job posting is attached', () => { for (const q of WORK.slice(0, 4)) same(q, [modeFile('posting', 'JOB_DESCRIPTION', POSTING)]); });
  test('the profile holds documents too: one may be a résumé that was not retrieved this turn', () => { for (const q of WORK.slice(0, 4)) same(q, EVIDENCE, 1); });
  test('a résumé item that is neither a whole mode file nor the whole profile document', () => {
    for (const q of WORK.slice(0, 4)) same(q, [item('r0', 'RESUME', RESUME, { documentTitle: 'resume.pdf', metadata: { wholeDocument: true } })]);
  });
  test('the function itself: without the signal, the earlier note', () => {
    for (const q of WORK) { const n = notice(q, 'looking-for-work', true, true, false, '', false); assert.doesNotMatch(n, NEW, q); assert.equal(n, off(() => notice(q, 'looking-for-work', true, true, false, '', false)), q); }
  });
});

describe('where it does not apply, the request is what it was', () => {
  const same = (q, ...args) => assert.equal(notice(q, ...args), off(() => notice(q, ...args)), `${q} ${JSON.stringify(args)}`);
  test('a question that names a tool, anywhere in it, keeps the tool lines or the code\'s verdict', () => {
    for (const q of ['Have you used Zendesk?', 'Have you worked with dbt?', 'Have you worked with SAP?', 'Python, how long have you used it?', 'Have you used Power BI?',
      'Kubernetes, have you run it in production? (referring to: Python, named in the previous answer)', 'Have you managed a Kafka cluster?', 'Have you presented in Tableau?']) { same(q); assert.doesNotMatch(notice(q), NEW, q); }
  });
  test('"it" after a tool question points at the tool', () => {
    const q = 'Have you used it? (referring to: Kafka, named in the previous answer)'; same(q); assert.doesNotMatch(notice(q), NEW);
  });
  test('hours, travel and place are the user\'s own to answer', () => {
    for (const q of ['Have you worked nights or weekends?', 'Have you worked nights before?', 'Have you travelled for work?', 'Have you worked remotely?', 'Have you done shift work?', 'Have you worked abroad?']) { same(q); assert.doesNotMatch(notice(q), NEW, q); }
  });
  test('a question about other offers or interviews keeps the commitment note', () => {
    for (const q of ['Have you held any other offers?', 'Have you had other interviews?']) { same(q); assert.match(notice(q), /own preference, commitment or reason/, q); }
  });
  test('a person is not a piece of work', () => { same('Do you know Maria?'); assert.doesNotMatch(notice('Do you know Maria?'), NEW); });
  test('every other mode, also Technical Interview', () => {
    for (const mode of ['technical-interview', 'general', 'sales', 'call-center', 'recruiting', 'team-meet', 'lecture', 'seminar']) for (const q of WORK) { same(q, mode); assert.doesNotMatch(notice(q, mode), NEW, `${mode}: ${q}`); }
  });
  test('no résumé or other record loaded', () => { for (const q of WORK) { same(q, 'looking-for-work', true, false); assert.doesNotMatch(notice(q, 'looking-for-work', true, false), NEW, q); } });
  test('a typed question', () => { for (const q of WORK) { same(q, 'looking-for-work', false); assert.doesNotMatch(notice(q, 'looking-for-work', false), NEW, q); } });
  test('questions that are not about work done', () => {
    for (const q of ['Why Bristol?', 'What is your notice period?', 'How did you cut the mis-picks?', 'Tell me about a time you disagreed with a manager.', 'Have you had lunch?', 'Have you seen our website?',
      'Have you had a chance to read the job description?', 'Have you got any questions for us?', 'Have you applied anywhere else?', 'Have you heard of us before?']) { same(q); assert.doesNotMatch(notice(q), NEW, q); }
  });
});

describe('switched off, nothing is new', () => {
  test('"owned" and "held" get no note at all, "managed" keeps the tool lines', () => {
    off(() => {
      assert.equal(notice('Have you owned a budget before?'), '');
      assert.equal(notice('Have you held P and L responsibility?'), '');
      assert.match(notice('Have you managed a budget before?'), TOOL_LINES);
      for (const q of WORK) assert.doesNotMatch(notice(q), NEW, q);
    });
  });
  test('the composed request is the same as before for a tool question, on or off', () => {
    for (const q of ['Have you used Excel?', 'Have you used Tableau?']) assert.equal(compose(q, 'looking-for-work'), off(() => compose(q, 'looking-for-work')), q);
    for (const q of WORK) assert.equal(compose(q, 'technical-interview'), off(() => compose(q, 'technical-interview')), `technical interview: ${q}`);
  });
});

describe('the two readers', () => {
  test('ownership verbs', () => {
    for (const q of ['Have you owned a budget before?', 'Have you ever held a P&L?', 'Have you been responsible for a site?', 'Have you been in charge of a warehouse?', 'Have you had oversight of contractors?', 'Have you supervised a night team?', 'Have you presented to a board before?', 'Have you hired anyone?', 'How many students have you mentored?', 'Have you taught A level?']) assert.equal(experience.isOwnershipExperienceQuestion(q), true, q);
    for (const q of ['Do you own a car?', 'Have you managed a budget before?', 'Who owned the budget?', 'Was it held up?', 'Have you seen our website?', 'Have you had lunch?']) assert.equal(experience.isOwnershipExperienceQuestion(q), false, q);
  });
  test('a tool word anywhere in the question', () => {
    for (const q of ['Have you worked with dbt?', 'Python, how long have you used it?', 'Have you used Power BI?', 'Have you worked with Go?', 'Have you used Node.js?', 'Have you written any SQL?']) assert.equal(experience.mentionsToolWord(q), true, q);
    for (const q of ['Have you owned a budget before?', 'Have you managed a go-to-market launch?', 'Have you led a cross-functional team?', 'Have you managed 46 staff before?', 'Have you run a 24/7 operation?', 'Have you managed a P&L?', 'Have you worked in e-commerce?', 'Have you owned an SEO programme?', 'Have you managed an IT team?', 'Have you worked in the UK?',
      'Have you owned a 2m budget?', 'Did you go to university?', 'Have you led a spring campaign?']) assert.equal(experience.mentionsToolWord(q), false, q);
  });
});
