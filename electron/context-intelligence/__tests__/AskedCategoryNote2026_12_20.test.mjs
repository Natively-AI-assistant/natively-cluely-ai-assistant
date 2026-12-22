// "Which advanced planning system have you used?" when the job posting asks for one and the résumé names none (2026-12-20).
//
// 11 of 16 replays listed SAP ERP and Excel as if they answered it and never said none was used. With one line under
// the question (the posting asks for it, the record does not use those words, and the shape if nothing in the record
// is one): "I haven't used one directly" first, 16 of 16; look-alikes the résumé does answer stay right, 48 of 48.
// "another document above names ..." in place of "the job posting asks for ..." denied listed tools in 4 of 8, so the
// line is written only for a job posting. NATIVELY_ASKED_CATEGORY_NOTE=0 turns it off.
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const { askedCategory, askedCategoryNote, jobPostingText } = require(path.join(DIST, 'context-intelligence/generation/askedCategory.js'));
const composer = require(path.join(DIST, 'context-intelligence/generation/prompt-composer.js'));
const { decide } = require(path.join(DIST, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(DIST, 'context-intelligence/policies/mode-policy-registry.js'));

const off = (fn) => { process.env.NATIVELY_ASKED_CATEGORY_NOTE = '0'; try { return fn(); } finally { delete process.env.NATIVELY_ASKED_CATEGORY_NOTE; } };
// A made-up person and employer.
const RESUME = '# Ama Owusu\n- 2022 to now: Senior Supply Planner, Asantewaa Cocoa Processing.\n- Systems: SAP ERP (MM and PP modules), Excel (advanced), Qlik Sense.';
const POSTING = '# Supply Planning Lead, Brunnmatt Chocolatiers\n- At least 5 years in supply planning.\n- Experience with an advanced planning system.\n- Experience with an ERP system and reporting tools.';
const Q = 'Which advanced planning system have you used?';
const LINE = '\n(Checked for you: the job posting asks for "advanced planning system", and the user\'s record above does not use those words. If nothing in the record is one, the first sentence says they have not used one directly, then what they have used that is nearest to it. If something in the record is one, answer with it as usual. Nothing about the record or this check.)';
const note = (question, over = {}) => askedCategoryNote({ question, heard: true, modeId: 'looking-for-work', record: RESUME, posting: POSTING, wholeRecord: true, ...over });

describe('the question', () => {
  test('which of a kind, named in two words or more', () => {
    for (const [q, kind] of [[Q, 'advanced planning system'], ['And which advanced planning systems have you worked with?', 'advanced planning systems'], ['What kind of advanced planning system do you use?', 'advanced planning system'],
      ['Which other planning tools are you familiar with?', 'planning tools'], ['Which message queue have you worked with? (referring to: Kafka)', 'message queue']])
      assert.equal(askedCategory(q), kind, q);
  });
  test('not it: one word, a pointer back, no "which", no use asked', () => {
    for (const q of ['Which systems have you used?', 'Which of those have you used?', 'What have you used for planning?', 'Have you used an advanced planning system?', 'Which advanced planning system would you pick?', 'Which planning system do we use here?'])
      assert.equal(askedCategory(q), null, q);
  });
});

describe('the line', () => {
  test('the posting asks for it and the record does not use the words', () => {
    assert.equal(note(Q), LINE);
    assert.match(note('And which advanced planning systems have you worked with?'), /asks for "advanced planning systems"/);
  });
  test('the record uses the words (singular or plural): no line', () => {
    assert.equal(note(Q, { record: RESUME + '\n- Advanced planning systems: Kinaxis.' }), '');
    assert.equal(note('Which reporting tools have you used?', { record: RESUME + '\n- Reporting tool: Qlik Sense.' }), '');
  });
  test('the posting does not use the words: no line', () => {
    assert.equal(note('Which demand sensing tools have you used?'), '');
    assert.equal(note(Q, { posting: '' }), '');
  });
  test('not heard, another mode, part of the record missing, no record, the switch: no line', () => {
    assert.equal(note(Q, { heard: false }), '');
    for (const modeId of ['general', 'sales', 'recruiting', 'team-meet', 'call-center', 'lecture', 'seminar', undefined]) assert.equal(note(Q, { modeId }), '', String(modeId));
    assert.equal(note(Q, { wholeRecord: false }), '');
    assert.equal(note(Q, { record: '' }), '');
    assert.equal(off(() => note(Q)), '');
  });
});

describe('which documents count as a job posting', () => {
  const block = (type, name, text) => `<evidence source_type="${type}" source_name="${name}" provenance="MODE_REFERENCE_FILE">\n${text}\n</evidence>`;
  test('a JOB_DESCRIPTION, and a reference file whose name says so', () => {
    assert.match(jobPostingText(block('JOB_DESCRIPTION', 'x.md', 'an advanced planning system')), /advanced planning/);
    for (const name of ['brunnmatt-supply-planning-lead-job.md', 'JD.pdf', 'Vacancy 2027.docx', 'role_profile.txt', 'job posting.md'])
      assert.match(jobPostingText(block('REFERENCE_FILE', name, 'an advanced planning system')), /advanced planning/, name);
  });
  test('not a résumé named "job history", notes, a transcript, or any other file', () => {
    for (const [type, name] of [['RESUME', 'job-history.md'], ['REFERENCE_FILE', 'my-notes.md'], ['REFERENCE_FILE', 'jobs-to-be-done.md'], ['MEETING_TRANSCRIPT', 'job.md'], ['REFERENCE_FILE', 'company-overview.md']])
      assert.equal(jobPostingText(block(type, name, 'an advanced planning system')), '', `${type} ${name}`);
  });
});

describe('in the composed prompt', () => {
  const item = (id, sourceType, content, title) => ({ evidenceId: id, sourceType, sourceId: `s-${id}`, versionId: 'v1', scopeId: 'u1', content, authorityFor: ['USER_PROFILE_FACT'], isDirectFact: true, finalScore: 0.9,
    trustLevel: 'untrusted_reference', acceptedFor: ['USER_PROFILE_FACT'], documentTitle: title, provenance: 'MODE_REFERENCE_FILE', metadata: { wholeDocument: true } });
  const EV = [item('resume', 'RESUME', RESUME, 'ama-owusu-resume.md'), item('posting', 'REFERENCE_FILE', POSTING, 'brunnmatt-supply-planning-lead-job.md')];
  const compose = (q, modeId, evidence = EV) => {
    const d = decide({ requestId: 'r', requestSequence: 1, surface: 'what-to-answer', modeId, scope: { userId: 'u1', sessionId: 's' }, sessionId: 's', transcriptQuestion: q });
    return composer.composePrompt({ decision: d, policy: MODE_POLICIES[modeId], evidence, attachedSourceCount: evidence.length, profileSourceCount: 0, heardQuestion: true });
  };
  test('job modes: the line rides once under the question, and is the only difference', () => {
    let modes = 0;
    for (const modeId of ['looking-for-work', 'technical-interview']) {
      const on = compose(Q, modeId); const without = off(() => compose(Q, modeId));
      assert.equal(on.user.split(LINE).length, 2, modeId);
      assert.ok(on.user.indexOf(LINE) > on.user.indexOf('# Question'), modeId);
      assert.equal(on.user.replace(LINE, ''), without.user, modeId);
      assert.equal(on.system, without.system, modeId);
      modes++;
    }
    assert.equal(modes, 2);
  });
  test('a kind the résumé answers in other words still gets the line, which leaves the call to the answer; a kind the posting never names gets none', () => {
    assert.match(compose('Which reporting tools have you used?', 'looking-for-work').user, /the job posting asks for "reporting tools"/);
    assert.doesNotMatch(compose('Which forecasting methods have you used?', 'looking-for-work').user, /the job posting asks for/);
  });
  test('a named tool keeps its own decided answer and gets no second line', () => {
    const user = compose('Have you used Kinaxis?', 'looking-for-work').user;
    assert.doesNotMatch(user, /the job posting asks for/);
  });
  test('every other mode: the prompt is the same with the switch on and off', () => {
    let modes = 0;
    for (const modeId of Object.keys(MODE_POLICIES)) {
      if (modeId === 'looking-for-work' || modeId === 'technical-interview') continue;
      const on = compose(Q, modeId); const without = off(() => compose(Q, modeId));
      assert.equal(on.user, without.user, modeId); assert.equal(on.system, without.system, modeId);
      modes++;
    }
    assert.ok(modes >= 7);
  });
});
