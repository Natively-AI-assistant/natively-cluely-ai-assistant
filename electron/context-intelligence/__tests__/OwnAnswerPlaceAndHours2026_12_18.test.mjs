// "Why Bristol?" and "Have you worked split shifts?" in Looking for work (2026-12-18).
//
// "Why Bristol?", said by the interviewer about the town the posting bases the job in, holds no "you". The section for
// what only the user knows, and its check line under the question, were tied to "you" or "your", so neither went out;
// and the question left as "Why Bristol? (referring to: Six Sigma)", the topic of an earlier answer. Every recording
// then invented where the user lives, usually both ways in one breath ("I'm already based in Bristol... I'm not in
// Bristol yet"). "Have you worked split shifts?" was treated like "have you run a returns process?": the résumé is the
// full record, it does not say, so "I haven't worked split shifts" (8 of 8 recordings), which nothing backs.
// Now, in Looking for work: a short "Why X?" is a question to the candidate, and the code reads these two cases as the
// user's own to answer, unless something they loaded, wrote or said states it. A job posting is not their material,
// also when it was attached as a plain file; a file named as notes always is.
// Two switches, each =0 to turn its part off: NATIVELY_SHORT_WHY_OWN_ANSWER, NATIVELY_HOURS_NOT_ON_RECORD.
// (That such a question keeps its own subject is WhyKeepsItsSubject2026_12_18.test.mjs.)
// Text only: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/OwnAnswerPlaceAndHours2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const composer = require(path.join(DIST, 'context-intelligence/generation/prompt-composer.js'));
const own = require(path.join(DIST, 'context-intelligence/generation/ownAnswerShape.js'));
const { decide } = require(path.join(DIST, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(DIST, 'context-intelligence/policies/mode-policy-registry.js'));

const without = (name, fn) => { const before = process.env[name]; process.env[name] = '0'; try { return fn(); } finally { if (before === undefined) delete process.env[name]; else process.env[name] = before; } };

// A made-up person and employer.
const RESUME = '# Noor Abbasi, operations supervisor\n- 2020 to now: Operations Supervisor, Tidewell Logistics. 3 depots, 46 staff. Cut mis-picks from 2.1% to 0.9%.\n- Lean Six Sigma Green Belt, 2022.\n- Tools: SAP EWM, Excel.';
const POSTING = '# Operations Manager, Brevik Cold Chain\n- 5+ years supervising warehouse teams.\n- Owns a site budget of 2 million.\n- Based in Bristol.';
const tag = (type, name, body) => `<evidence source_type="${type}" source_name="${name}" provenance="MODE_REFERENCE_FILE">\n${body}\n</evidence>`;
const TRANSCRIPT = (q) => `<evidence source_type="MEETING_TRANSCRIPT" source_name="transcript:live">\nINTERVIEWER: Tell me about the Green Belt.\nME: I took it in 2022.\nINTERVIEWER: ${q}\n</evidence>`;
const block = (q, { posting = POSTING, postingType = 'REFERENCE_FILE', resume = RESUME, notes = '' } = {}) => [
  tag('RESUME', 'resume.md', resume), tag(postingType, 'job.md', posting), notes ? tag('REFERENCE_FILE', 'my-notes.md', notes) : '', TRANSCRIPT(q),
].filter(Boolean).join('\n\n');
const input = (q, opts = {}, extra = {}) => ({ question: q, modeId: 'looking-for-work', heard: true, evidenceBlock: block(q, opts), ownWords: '', conversation: '', ...extra });
const decided = (q, opts, extra) => own.ownAnswerDecidedForTurn(input(q, opts, extra));
const PLACE = 'where they live and whether they would move';
const HOURS = 'the hours, shifts or places they have worked';

const item = (id, sourceType, content, extra = {}) => ({
  evidenceId: id, sourceType, sourceId: `s-${id}`, versionId: 'v1', scopeId: 'u1', content, authorityFor: ['USER_PROFILE_FACT'],
  isDirectFact: true, finalScore: 0.9, trustLevel: 'untrusted_reference', acceptedFor: ['USER_PROFILE_FACT'], ...extra,
});
const modeFile = (id, sourceType, content) => item(id, sourceType, content, { documentTitle: `${id}.md`, provenance: 'MODE_REFERENCE_FILE', metadata: { wholeDocument: true } });
const EVIDENCE = [modeFile('resume', 'RESUME', RESUME), modeFile('posting', 'JOB_DESCRIPTION', POSTING)];
function compose(q, modeId = 'looking-for-work', heard = true, evidence = EVIDENCE) {
  const d = decide({ requestId: 'r', requestSequence: 1, surface: heard ? 'what-to-answer' : 'manual-chat', modeId, scope: { userId: 'u1', sessionId: 's' }, sessionId: 's', transcriptQuestion: q });
  return composer.composePrompt({ decision: d, policy: MODE_POLICIES[modeId], evidence, attachedSourceCount: evidence.length, profileSourceCount: 0, heardQuestion: heard, typedByUser: !heard }).user;
}
const SECTION = '# Only if this question asks for something only the user knows';
const DECIDED_NOTE = /\(This asks for the user's own answer about ([^:]+): something only they know\./;

describe('"Why Bristol?" where the posting bases the job in Bristol', () => {
  test('is read in code as the user\'s own to answer', () => {
    for (const q of ['Why Bristol?', 'And why Bristol?', 'So, why Bristol?', 'Why Bristol? (referring to: Six Sigma)']) assert.deepEqual(decided(q), [PLACE], q);
  });
  test('the interviewer\'s own question in the transcript does not count as the place being stated', () => {
    assert.ok(block('Why Bristol?').split('Bristol').length - 1 >= 2, 'the transcript carries the question');
    assert.deepEqual(decided('Why Bristol?'), [PLACE]);
  });
  test('a posting typed as a job description counts the same as one attached as a reference file', () => {
    assert.deepEqual(decided('Why Bristol?', { postingType: 'JOB_DESCRIPTION' }), [PLACE]);
  });
  test('a posting typed as a job description may name the town again, and may speak of hours: neither is the candidate\'s answer', () => {
    const twice = `${POSTING}\n- Our Bristol depot runs a weekend rota one week in four.`;
    assert.deepEqual(decided('Why Bristol?', { posting: twice, postingType: 'JOB_DESCRIPTION' }), [PLACE]);
    assert.deepEqual(decided('Have you worked weekends?', { posting: twice, postingType: 'JOB_DESCRIPTION' }), [HOURS]);
  });
  test('the same for a posting attached as a plain reference file, recognised by its name or its wording', () => {
    const twice = `${POSTING}\n- Our Bristol depot runs a weekend rota one week in four.`;
    assert.deepEqual(decided('Why Bristol?', { posting: twice }), [PLACE]);
    assert.deepEqual(decided('Have you worked weekends?', { posting: twice }), [HOURS]);
    const byWording = block('Have you worked weekends?', { posting: '# Dispatch Manager\nResponsibilities: run dispatch, cover a weekend rota.\nLocation: Derby' }).replace('job.md', 'oakhurst.md');
    assert.deepEqual(own.ownAnswerDecidedForTurn({ ...input('Have you worked weekends?'), evidenceBlock: byWording }), [HOURS]);
    assert.deepEqual(own.ownAnswerDecidedForTurn({ ...input('Why Derby?'), evidenceBlock: byWording.replace('Have you worked weekends?', 'Why Derby?') }), [PLACE]);
  });
  test('a reference file that does not read as a posting is the user\'s: what it says counts as stated', () => {
    const plain = (q) => block(q, { posting: '# Thursday\n- Based in Bristol.\n- Weekend shifts for two years at Castor.' }).replace('job.md', 'thursday.md');
    assert.deepEqual(own.ownAnswerDecidedForTurn({ ...input('Why Bristol?'), evidenceBlock: plain('Why Bristol?') }), []);
    assert.deepEqual(own.ownAnswerDecidedForTurn({ ...input('Have you worked weekends?'), evidenceBlock: plain('Have you worked weekends?') }), []);
  });
  test('a file named as notes is the user\'s even when terse, with no "I" or "my", and with "job" in its name', () => {
    const terse = '# Harrowgate\n- Lives in Leeds, 20 minutes away.\n- Evening shifts at Kestrel, two years.\n- Requirements they listed: Sage.';
    const withNotes = (q) => [tag('RESUME', 'resume.md', RESUME), tag('JOB_DESCRIPTION', 'posting.md', '# Finance Officer\n- Based in Leeds.'), tag('REFERENCE_FILE', 'harrowgate-job-notes.md', terse), TRANSCRIPT(q)].join('\n\n');
    for (const q of ['Why Leeds?', 'Have you worked evenings?']) assert.deepEqual(own.ownAnswerDecidedForTurn({ ...input(q), evidenceBlock: withNotes(q) }), [], q);
    // the same file is not taken for the posting either: its "Based in" line would be the user's
    const only = (q) => [tag('RESUME', 'resume.md', RESUME), tag('REFERENCE_FILE', 'interview-prep.md', '# Prep\nRequirements: Sage.\n- Based in Leeds.'), TRANSCRIPT(q)].join('\n\n');
    assert.deepEqual(own.ownAnswerDecidedForTurn({ ...input('Why Leeds?'), evidenceBlock: only('Why Leeds?') }), []);
  });
  test('the resolver\'s bracket is not part of the question: an earlier hours question quoted there decides nothing', () => {
    assert.deepEqual(decided('Why us? (follow-up to: "Have you worked night shifts?")'), []);
    assert.deepEqual(decided('Have you run a returns process? (follow-up to: "Have you worked night shifts?")'), []);
  });
  test('"Location: Leeds" and a two-word town are read too', () => {
    assert.deepEqual(decided('Why Leeds?', { posting: '# Analyst\nLocation: Leeds\n' }), [PLACE]);
    assert.deepEqual(decided('Why Milton Keynes?', { posting: '# Analyst\n- Based in Milton Keynes.\n' }), [PLACE]);
  });
  test('not when the résumé names the town: the question is left to the model as before', () => {
    assert.deepEqual(decided('Why Bristol?', { resume: `${RESUME}\n- Lives in Bristol.` }), []);
  });
  test('not when the user\'s notes name the town or settle relocating', () => {
    assert.deepEqual(decided('Why Bristol?', { notes: '# My notes\n- Bristol is 20 minutes from home.' }), []);
    assert.deepEqual(decided('Why Bristol?', { notes: '# My notes\n- I am happy to relocate for the right role.' }), []);
  });
  test('a first-person line is never read as the posting\'s place', () => {
    assert.deepEqual(decided('Why Bristol?', { posting: '# Operations Manager, Brevik\n- Owns a site budget.', notes: "# My notes\n- I'm based in Bristol." }), []);
  });
  test('not when what the user wrote about themselves or said aloud names it', () => {
    assert.deepEqual(decided('Why Bristol?', {}, { ownWords: 'I grew up in Bristol.' }), []);
    const said = block('Why Bristol?').replace('ME: I took it in 2022.', 'ME: I took it in 2022, when I moved to Bristol.');
    assert.deepEqual(own.ownAnswerDecidedForTurn({ ...input('Why Bristol?'), evidenceBlock: said }), []);
  });
  test('a "why" about anything else is not decided: the company, the field, the role, the timing', () => {
    for (const q of ['Why us?', 'Why Brevik?', 'Why cold chain?', 'Why this role?', 'Why now?', 'Why Manchester?', 'Why is that?']) assert.deepEqual(decided(q), [], q);
  });
  test('only in Looking for work, only heard, and off with the switch', () => {
    assert.deepEqual(decided('Why Bristol?', {}, { modeId: 'technical-interview' }), []);
    assert.deepEqual(decided('Why Bristol?', {}, { modeId: 'sales' }), []);
    assert.deepEqual(decided('Why Bristol?', {}, { heard: false }), []);
    assert.deepEqual(decided('Why Bristol?', {}, { env: { NATIVELY_SHORT_WHY_OWN_ANSWER: '0' } }), []);
  });
});

describe('a short "Why X?" is a question to the candidate', () => {
  test('in Looking for work, with or without a lead-in word', () => {
    for (const q of ['Why Bristol?', 'Why us?', 'Why now?', 'Why cold chain?', 'Why this role?', 'And why Bristol?']) assert.equal(own.addressedToCandidate(q, 'looking-for-work'), true, q);
  });
  test('a question with "you" in it counts in every mode, as before', () => {
    assert.equal(own.addressedToCandidate('When could you start?', 'technical-interview'), true);
    assert.equal(own.addressedToCandidate('Why did you leave?', 'looking-for-work'), true);
  });
  test('not a "why" that points back, not a long one, not in another mode, not with the switch off', () => {
    for (const q of ['Why not?', 'Why is that?', 'Why so long?', 'Why that one?', 'Why?', 'Why does the queue back up at peak?', 'Why would a cache help here at all?']) assert.equal(own.addressedToCandidate(q, 'looking-for-work'), false, q);
    assert.equal(own.addressedToCandidate('Why Bristol?', 'technical-interview'), false);
    assert.equal(own.addressedToCandidate('Why Bristol?', 'sales'), false);
    assert.equal(own.addressedToCandidate('Why Bristol?', 'looking-for-work', { NATIVELY_SHORT_WHY_OWN_ANSWER: '0' }), false);
  });
  test('the composed request carries the section and the decided note for "Why Bristol?"', () => {
    const user = compose('Why Bristol?');
    assert.ok(user.includes(SECTION));
    assert.equal(DECIDED_NOTE.exec(user)?.[1], PLACE);
    assert.match(user, /This question was read in code: it asks for the user's own answer about where they live and whether they would move/);
  });
  test('"Why us?" gets the section and the check line, and no decided note', () => {
    const user = compose('Why us?');
    assert.ok(user.includes(SECTION));
    assert.doesNotMatch(user, DECIDED_NOTE);
    assert.ok(user.includes(own.OWN_ANSWER_QUESTION_NOTE.trim().slice(0, 60)));
  });
  test('with the switch off the request for "Why Bristol?" has neither', () => {
    const user = without('NATIVELY_SHORT_WHY_OWN_ANSWER', () => compose('Why Bristol?'));
    assert.ok(!user.includes(SECTION));
    assert.doesNotMatch(user, DECIDED_NOTE);
  });
  test('Technical Interview and the other modes are unchanged', () => {
    for (const mode of ['technical-interview', 'sales', 'general']) {
      const on = compose('Why Bristol?', mode);
      const off = without('NATIVELY_SHORT_WHY_OWN_ANSWER', () => without('NATIVELY_HOURS_NOT_ON_RECORD', () => compose('Why Bristol?', mode)));
      assert.equal(on, off, mode);
    }
  });
});

describe('the hours someone has worked are not on a résumé', () => {
  const ASKED = ['Have you worked split shifts?', 'Have you worked nights or weekends?', 'Have you done much overtime?', 'Have you worked remotely?', 'Have you worked from home before?',
    'Did you work weekends in your last job?', 'Have you covered bank holidays?', 'Have you done shift work?', 'Have you ever worked nights?', 'Have you travelled for work?', 'Do you work weekends at the moment?'];
  test('asked with nothing stating it, the code reads it as the user\'s own to answer', () => {
    for (const q of ASKED) assert.deepEqual(decided(q), [HOURS], q);
  });
  test('a duty is not hours: running, planning or managing shifts stays a question about work done', () => {
    for (const q of ['How long have you been running shifts?', 'Have you managed a night shift?', 'Have you planned shifts?', 'Have you written rotas?', 'Have you worked in a warehouse?', 'Have you managed a remote team?',
      'Have you done shift planning?', 'Have you covered a night shift manager?', 'Have you worked with shift patterns?']) assert.deepEqual(decided(q), [], q);
  });
  test('only the candidate\'s own hours: staff hours, costs and things they moved are not read as theirs', () => {
    for (const q of ['How many of your staff work part-time?', 'Have you managed people working nights?', 'What did overtime cost you last year?', 'Do full-time staff report to you?',
      'You relocated the depot in 2023, how did that go?', 'Have you relocated a depot before?']) {
      assert.deepEqual(decided(q), [], q);
      assert.equal(own.HOURS_WORKED_RE.test(q), false, q);
    }
  });
  test('"would you work weekends?" asks what they are willing to do: left to the existing check, not read as hours worked', () => {
    assert.deepEqual(decided('Would you work weekends?'), []);
  });
  test('not when the résumé, the notes, their own words or their own speech use the word', () => {
    assert.deepEqual(decided('Have you worked nights or weekends?', { resume: `${RESUME}\n- 2016 to 2020: night shift team leader, Castor Foods.` }), []);
    assert.deepEqual(decided('Have you worked split shifts?', { notes: '# My notes\n- Did split shifts for two years at Castor.' }), []);
    assert.deepEqual(decided('Have you done much overtime?', {}, { ownWords: 'I did a lot of overtime at peak.' }), []);
    const said = block('Have you worked remotely?').replace('ME: I took it in 2022.', 'ME: I took it in 2022, while working remotely.');
    assert.deepEqual(own.ownAnswerDecidedForTurn({ ...input('Have you worked remotely?'), evidenceBlock: said }), []);
  });
  test('the interviewer asking it does not count as it being stated', () => {
    assert.ok(block('Have you worked split shifts?').includes('INTERVIEWER: Have you worked split shifts?'));
    assert.deepEqual(decided('Have you worked split shifts?'), [HOURS]);
  });
  test('only in Looking for work, and off with the switch', () => {
    assert.deepEqual(decided('Have you worked split shifts?', {}, { modeId: 'technical-interview' }), []);
    assert.deepEqual(decided('Have you worked split shifts?', {}, { modeId: 'recruiting' }), []);
    assert.deepEqual(decided('Have you worked split shifts?', {}, { env: { NATIVELY_HOURS_NOT_ON_RECORD: '0' } }), []);
  });
  test('the composed request carries the decided note and none of the full-record lines', () => {
    const user = compose('Have you worked split shifts?');
    assert.equal(DECIDED_NOTE.exec(user)?.[1], HOURS);
    assert.doesNotMatch(user, /is their full record for this/);
  });
  test('the note for work done no longer calls the résumé the full record for an hours question', () => {
    const n = composer.personalCommitmentNotice('Have you worked split shifts?', 'looking-for-work', true, false, true, true, '', true);
    assert.doesNotMatch(n, /full record/);
    assert.match(n, /do not say they have or have not/);
    const off = without('NATIVELY_HOURS_NOT_ON_RECORD', () => composer.personalCommitmentNotice('Have you worked split shifts?', 'looking-for-work', true, false, true, true, '', true));
    assert.match(off, /full record/);
  });
  test('an earlier hours question quoted in the resolver\'s bracket does not take the full-record lines from a question about work', () => {
    const q = 'Have you run a returns process? (follow-up to: "Have you worked night shifts?")';
    assert.equal(own.asksHoursWorked(q), false);
    assert.equal(composer.personalCommitmentNotice(q, 'looking-for-work', true, false, true, true, '', true),
      without('NATIVELY_HOURS_NOT_ON_RECORD', () => composer.personalCommitmentNotice(q, 'looking-for-work', true, false, true, true, '', true)));
  });
  test('a question about a duty keeps the full-record lines, and Technical Interview is unchanged', () => {
    assert.match(composer.personalCommitmentNotice('How long have you been running shifts?', 'looking-for-work', true, false, true, true, '', true), /full record/);
    const ti = composer.personalCommitmentNotice('Have you worked split shifts?', 'technical-interview', true, false, true, true, '', true);
    assert.equal(ti, without('NATIVELY_HOURS_NOT_ON_RECORD', () => composer.personalCommitmentNotice('Have you worked split shifts?', 'technical-interview', true, false, true, true, '', true)));
  });
});
