// "Have you planned weekend cover?" in Looking for work (2026-12-18).
//
// "Planned" was in neither list of verbs that mark a question about work done, so the question got no note about the
// record at all, only the general one for the user's own side ("you may say how the user generally approaches it").
// The answer then explained how they would plan it and never said they have not: 9 of 9 recordings. A further list of
// duty verbs now gives such a question the same note as "have you owned a budget?": that they have not, at most one
// sentence on the job as the résumé states it, then nothing. The same verbs also ask about the interview itself ("have
// you prepared any questions for us?", "have you reviewed the job description?"): those stay as they were.
// With it, a word like "weekend" or "night" no longer shuts a duty question out by itself ("have you managed a night
// shift?"); the candidate's own hours ("have you worked nights?") still do.
// And the two options for hours worked each state the one fact and stop: without that line both options ended on a
// promise about the new job ("and I'm happy to keep that up here") in 13 of 18 replays, with it 0 of 18.
// A day written in the plural ("Have you worked Sundays?") was read as a tool called Sundays; it is a day.
// Switches, =0 to turn off: NATIVELY_EXPERIENCE_DUTY_VERBS, NATIVELY_HOURS_OPTION_PAST, NATIVELY_CALENDAR_PLURAL_NOT_TOOL.
// Text only: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/ExperienceDutyVerbs2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const composer = require(path.join(DIST, 'context-intelligence/generation/prompt-composer.js'));
const experience = require(path.join(DIST, 'llm/experienceQuestion.js'));
const own = require(path.join(DIST, 'context-intelligence/generation/ownAnswerShape.js'));
const { decide } = require(path.join(DIST, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(DIST, 'context-intelligence/policies/mode-policy-registry.js'));

const without = (name, fn) => { const before = process.env[name]; process.env[name] = '0'; try { return fn(); } finally { if (before === undefined) delete process.env[name]; else process.env[name] = before; } };
const DUTY = 'NATIVELY_EXPERIENCE_DUTY_VERBS';
const NEW = /\(This asks whether the user has done something\. [^)]*the answer is (?:short and then it stops\. First: that they have not|one sentence and then it stops: that they have not)/;
const notice = (q, mode = 'looking-for-work', wholeRecord = true) => composer.personalCommitmentNotice(q, mode, true, false, true, true, '', wholeRecord);

const DUTIES = ['Have you planned weekend cover?', 'Have you interviewed candidates?', 'Have you planned a seasonal campaign?', 'Have you organised a stock count?', 'Have you organized a conference?',
  'Have you set up a new store?', 'Have you produced progress reports?', 'Have you forecast project costs?', 'Have you tracked subcontractors?', 'Have you designed a training programme?',
  'Have you delivered a school project?', 'Have you ever prepared board papers?', 'Have you resolved customer complaints?', 'Have you sold to enterprise customers?', 'Have you reconciled supplier statements?'];
const NOT_DUTIES = ['Have you prepared any questions for us?', 'Have you reviewed the job description?', 'Have you interviewed elsewhere?', 'Have you tested our app?', 'Have you scheduled anything else this week?',
  'Have you created an account with us?', 'Have you prepared for this interview?', 'Have you reviewed our website?', 'Have you approved the offer?', 'Have you set up your references?', 'Have you planned your notice?',
  'Have you resolved things with your current employer?', 'Have you sold your house?', 'Have you interviewed with us before?', 'Have you interviewed at other firms?',
  'Have you interviewed for similar roles?', 'Have you interviewed with Maya yet?'];

describe('a heard question about a duty carried out, in Looking for work with the whole résumé', () => {
  test('the further verbs are read as a question about work done', () => {
    for (const q of DUTIES) assert.equal(experience.isDutyExperienceQuestion(q), true, q);
  });
  test('it gets the note: that they have not, at most the job as stated, then nothing', () => {
    for (const q of DUTIES) assert.match(notice(q), NEW, q);
  });
  test('the same words about the interview itself, the employer\'s own things or the candidate\'s arrangements are not', () => {
    for (const q of NOT_DUTIES) { assert.equal(experience.isDutyExperienceQuestion(q), false, q); assert.doesNotMatch(notice(q), NEW, q); }
  });
  test('an earlier duty question quoted in the resolver\'s bracket does not make the next question one', () => {
    assert.equal(experience.isDutyExperienceQuestion('Why us? (follow-up to: "Have you planned weekend cover?")'), false);
  });
  test('with the switch off none of them is read, and the note is as before', () => {
    without(DUTY, () => {
      for (const q of DUTIES) assert.equal(experience.isDutyExperienceQuestion(q), false, q);
      assert.equal(notice('Have you planned weekend cover?'), '');
    });
  });
});

describe('a word for hours no longer shuts a duty question out', () => {
  test('"have you managed a night shift?" and "have you planned weekend cover?" get the note for work done', () => {
    for (const q of ['Have you managed a night shift?', 'Have you planned weekend cover?', 'Have you run shifts before?', 'Have you scheduled night shifts?']) assert.match(notice(q), NEW, q);
  });
  test('with the switch off the night shift question keeps the earlier lines', () => {
    const off = without(DUTY, () => notice('Have you managed a night shift?'));
    assert.doesNotMatch(off, NEW); assert.match(off, /full record/);
  });
  test('the candidate\'s own hours, and how or where they worked, still stay out', () => {
    for (const q of ['Have you worked nights before?', 'Have you worked Sundays?', 'Have you done much overtime?', 'Have you worked remotely?', 'Have you travelled for work?',
      'Have you worked from home before?', 'Have you worked abroad?', 'Have you done part-time work?', 'Have you managed people remotely?', 'Have you worked Fridays?', 'Have you worked Mondays to Fridays?',
      'Have you worked Christmas?', 'Have you worked Christmas Day?', 'Have you worked Easter?', 'Have you worked Bank Holidays?', 'Have you worked holidays?', 'Have you done Saturdays?']) assert.doesNotMatch(notice(q), NEW, q);
    // Any other verb keeps the note it had before.
    for (const q of ['Have you taken overtime?', 'Have you handled weekends?', 'Have you done any travelling?', 'Have you worked a remote role?', 'Have you done relocation before?']) assert.equal(notice(q), without(DUTY, () => notice(q)), q);
  });
  test('a tool, a person and a pronoun stay with their own notes', () => {
    for (const q of ['Have you configured Kubernetes?', 'Have you tested it?', 'I sent the case study yesterday. Have you reviewed it?', 'Have you prepared one?', 'Have you planned that?',
      'Have you tested it before?', 'Have you reviewed it yet?', 'Have you prepared one already?', 'Have you planned that before?', 'Have you reviewed them all?', 'Have you tested this in production?']) assert.doesNotMatch(notice(q), NEW, q);
    for (const q of ['Have you planned any events?', 'Have you prepared those reports yourself?']) assert.match(notice(q), NEW, q);
    assert.match(notice('Have you planned this kind of launch?'), NEW);
  });
});

describe('what does not change', () => {
  test('Technical Interview and the other modes: the same note with the switch on and off', () => {
    for (const mode of ['technical-interview', 'recruiting', 'sales', 'general']) for (const q of [...DUTIES, 'Have you managed a night shift?']) {
      assert.equal(notice(q, mode), without(DUTY, () => notice(q, mode)), `${mode} ${q}`);
    }
  });
  test('without the whole résumé in the request the note is not given', () => {
    for (const q of DUTIES.slice(0, 4)) assert.doesNotMatch(notice(q, 'looking-for-work', false), NEW, q);
  });
  test('the questions that had the note before keep it', () => {
    for (const q of ['Have you owned a budget before?', 'Have you managed people before?', 'Have you run a returns process?', 'Have you negotiated with suppliers?']) {
      assert.match(notice(q), NEW, q); assert.equal(notice(q), without(DUTY, () => notice(q)), q);
    }
  });
});

describe('the two options for hours worked state the fact and stop', () => {
  const HOURS = 'the hours, shifts or places they have worked';
  const LINE = /Each option states that one fact and stops: no word on what they are comfortable with, open to or would do in this job\./;
  test('the note under an hours question carries the line', () => {
    assert.match(own.ownAnswerDecidedNote([HOURS]), LINE);
  });
  test('no other decided topic gets it', () => {
    for (const label of ['where they live and whether they would move', 'notice period or start date', 'pay', 'relocating']) assert.doesNotMatch(own.ownAnswerDecidedNote([label]), LINE, label);
    assert.equal(own.ownAnswerDecidedNote([]), '');
  });
  test('with the switch off the note is as it was', () => {
    assert.doesNotMatch(own.ownAnswerDecidedNote([HOURS], { NATIVELY_HOURS_OPTION_PAST: '0' }), LINE);
    assert.equal(own.ownAnswerDecidedNote(['pay']), own.ownAnswerDecidedNote(['pay'], { NATIVELY_HOURS_OPTION_PAST: '0' }));
  });
  test('a day in the plural or a holiday is not a tool', () => {
    for (const q of ['Have you worked Sundays?', 'Have you worked Saturdays before?', 'Have you done Saturdays?', 'Have you worked Christmas?', 'Have you worked Bank Holidays?', 'Have you worked Fridays?']) {
      assert.equal(experience.asksAboutNamedTool(q), false, q);
      assert.equal(experience.toolRecordVerdict(q, '# Leona Marsh\n- 2020 to now: Assistant Store Manager, Tolland Garden Centres.'), null, q);
    }
    for (const q of ['Have you used Docker?', 'Have you worked with Kafka?', 'Have you used Monday?']) assert.equal(experience.asksAboutNamedTool(q), without('NATIVELY_CALENDAR_PLURAL_NOT_TOOL', () => experience.asksAboutNamedTool(q)), q);
    assert.equal(without('NATIVELY_CALENDAR_PLURAL_NOT_TOOL', () => experience.asksAboutNamedTool('Have you worked Sundays?')), true);
  });
  test('every weekday and the holidays are hours', () => {
    for (const q of ['Have you worked Sundays?', 'Have you worked Saturdays before?', 'Did you work Sundays at Tolland?', 'Have you worked Fridays?', 'Have you worked Christmas?', 'Have you worked Easter?', 'Have you worked holidays?']) assert.equal(own.asksHoursWorked(q), true, q);
    for (const q of ['Have you worked on the Christmas campaign?', 'Have you planned the Easter rota?', 'Have you worked with Monday?']) assert.equal(own.asksHoursWorked(q), false, q);
  });
  test('the composed request: the line follows an hours question and not "Why Bristol?"', () => {
    const item = (id, sourceType, content) => ({ evidenceId: id, sourceType, sourceId: `s-${id}`, versionId: 'v1', scopeId: 'u1', content, authorityFor: ['USER_PROFILE_FACT'], isDirectFact: true, finalScore: 0.9,
      trustLevel: 'untrusted_reference', acceptedFor: ['USER_PROFILE_FACT'], documentTitle: `${id}.md`, provenance: 'MODE_REFERENCE_FILE', metadata: { wholeDocument: true } });
    const evidence = [item('resume', 'RESUME', '# Noor Abbasi, operations supervisor\n- 2020 to now: Operations Supervisor, Tidewell Logistics. 3 depots, 46 staff.'), item('posting', 'JOB_DESCRIPTION', '# Operations Manager, Brevik\n- Based in Bristol.')];
    const compose = (q) => { const d = decide({ requestId: 'r', requestSequence: 1, surface: 'what-to-answer', modeId: 'looking-for-work', scope: { userId: 'u1', sessionId: 's' }, sessionId: 's', transcriptQuestion: q });
      return composer.composePrompt({ decision: d, policy: MODE_POLICIES['looking-for-work'], evidence, attachedSourceCount: 2, profileSourceCount: 0, heardQuestion: true, typedByUser: false }).user; };
    assert.match(compose('Have you done much overtime?'), LINE);
    assert.doesNotMatch(compose('Why Bristol?'), LINE);
    assert.doesNotMatch(without('NATIVELY_HOURS_OPTION_PAST', () => compose('Have you done much overtime?')), LINE);
  });
});
