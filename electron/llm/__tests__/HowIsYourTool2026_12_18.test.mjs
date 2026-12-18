// "How is your Python?" is a question about a tool the résumé may not name (2026-12-18).
//
// Asked in a job interview of a candidate whose résumé never names Python, it matched none of the experience-question
// forms ("have you used", "experience with", "how comfortable are you with"). So the answer carried neither the code's
// verdict nor the note that the résumé is the full record, and both recorded answers said "My Python is still at an
// early stage, I'm building it up now": a level and a study plan the résumé does not hold. Replayed six times each
// way, interleaved: without the note 2 of 6 gave Python a level ("isn't strong yet") and 5 of 6 closed on how they
// would pick it up; with it 6 of 6 said they have not used Python, what it is for, and the nearest real work.
// String work only: no platform branch.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/HowIsYourTool2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const E = await import(pathToFileURL(path.join(dist, 'llm/experienceQuestion.js')).href);
const P = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);

const SWITCH = 'NATIVELY_HOW_IS_YOUR_TOOL';
const off = (fn) => { const before = process.env[SWITCH]; process.env[SWITCH] = '0'; try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; } };
const RECORD = '# Lena Fischer\n- Operations analyst, Kestrel Freight, 2023 to now. Built the weekly delays report in Excel and Power BI. Cut report preparation from 6 hours to 1.\n- Tools: Excel, Power BI, SQL (basic).';

describe('"how is your <tool>?"', () => {
  const ASKS = ['How is your Python?', "How's your Python?", 'How good is your Python?', 'How would you rate your Python?', 'How is your Python these days?', 'How are your Python skills?', 'So, how is your Python?'];
  test('is an experience question about a tool, and the résumé decides it', () => {
    for (const q of ASKS) {
      assert.equal(E.isExperienceQuestion(q), true, q);
      assert.equal(E.isToolExperienceQuestion(q), true, q);
      assert.deepEqual(E.toolRecordVerdict(q, RECORD), { thing: 'Python', verdict: 'absent', where: [] }, q);
      assert.equal(off(() => E.isExperienceQuestion(q)), false, `off: ${q}`);
      assert.equal(off(() => E.toolRecordVerdict(q, RECORD)), null, `off: ${q}`);
    }
  });
  test('a tool the résumé does name is found', () => {
    assert.equal(E.toolRecordVerdict('How is your Excel?', RECORD).verdict, 'used');
    assert.equal(E.toolRecordVerdict('How is your Power BI?', RECORD).thing, 'Power BI');
  });
  test('with a bracket the resolver glued on', () => {
    for (const q of ['How is your Python? (follow-up to: "What do you do in your current role?")', 'How is your Python these days? (referring to: Thursday)']) {
      assert.deepEqual(E.toolRecordVerdict(q, RECORD), { thing: 'Python', verdict: 'absent', where: [] }, q);
    }
    assert.equal(E.toolRecordVerdict('How is your Python team doing? (follow-up to: "What do you do?")', RECORD), null);
  });
  test('part of the résumé only: never "absent"', () => assert.equal(E.toolRecordVerdict('How is your Python?', RECORD, false), null));
  test('the "no" is worded for a how-question', () => {
    const opening = E.absentOpening('How is your Python?', 'Python');
    assert.match(opening, /Python/); assert.doesNotMatch(opening, /^No,/);
    // Wordings of its own: "so not very" answers "how comfortable are you with", not "how is your".
    const said = ['Python', 'Java', 'SQL', 'Go', 'Tableau', 'Kubernetes', 'Rust', 'Docker'].map((t) => E.absentOpening('How is your ' + t + '?', t));
    for (const o of said) assert.doesNotMatch(o, /so not very|^No,/);
    assert.ok(new Set(said.map((o, i) => o.replace(['Python', 'Java', 'SQL', 'Go', 'Tableau', 'Kubernetes', 'Rust', 'Docker'][i], 'X'))).size >= 3, 'the opening varies by tool');
    assert.notEqual(E.absentOpening('How is your Python?', 'Python').replace('Python', 'X'), E.absentOpening('How is your Java?', 'Java').replace('Java', 'X'));
    assert.match(E.absentOpening('How comfortable are you with Python?', 'Python'), /Python/);
  });
  test('the interview modes add the note that the résumé is the full record', () => {
    for (const mode of ['looking-for-work', 'technical-interview']) {
      assert.match(P.personalCommitmentNotice('How is your Python?', mode, true, false, false, true), /their full record/, mode);
      assert.equal(off(() => P.personalCommitmentNotice('How is your Python?', mode, true, false, false, true)), '', `off: ${mode}`);
    }
    assert.equal(P.personalCommitmentNotice('How is your Python?', 'sales', true, false, false, true), '');
  });
});

describe('a tool whose name is an ordinary word', () => {
  test('counts in this form only when written with a capital', () => {
    for (const q of ['How is your Go?', 'How is your Rust?', 'How is your Spring?']) assert.equal(E.isExperienceQuestion(q), true, q);
    for (const q of ['how is your go?', 'How is your cargo?', 'how is your rust?', 'How is your spring?', "How's your chef?", 'How is your express?']) {
      assert.equal(E.isExperienceQuestion(q), false, q);
      assert.equal(E.toolRecordVerdict(q, RECORD), null, q);
    }
  });
  test('a name that is not an ordinary word counts either way', () => {
    for (const q of ['how is your python?', 'How is your excel?', 'how are your sql skills?']) assert.equal(E.isExperienceQuestion(q), true, q);
  });
  test('the other forms take the name as before', () => {
    for (const q of ['Have you used go?', 'Have you used express?']) assert.deepEqual(E.toolRecordVerdict(q, RECORD), off(() => E.toolRecordVerdict(q, RECORD)), q);
  });
});

describe('other questions are read as before', () => {
  test('not about a tool', () => {
    for (const q of ['How is your week looking?', 'How is your team set up?', 'How is your notice period?', 'How is your next quarter?', 'How is your Spring looking?', 'How is your relationship with Python?',
      'How is your day?', 'How are you?', 'How is your English?', 'How is your Python team doing?']) {
      assert.equal(E.isExperienceQuestion(q), false, q);
      assert.equal(E.toolRecordVerdict(q, RECORD), null, q);
    }
  });
  test('the words that may follow the tool count only after "how is your"', () => {
    // 'absent' is the one verdict the app enforces on the answer, so the older forms keep their strict reading.
    for (const q of ['Have you used Python currently?', 'Have you used Python skills?', 'Do you have experience with Python these days?']) assert.equal(E.toolRecordVerdict(q, RECORD), null, q);
  });
  test('the forms read before are unchanged, switch on or off', () => {
    for (const q of ['Have you used Tableau?', 'How comfortable are you with Python?', 'Do you have experience with SQL?', 'Have you used Docker a lot?', 'Have you managed people?', 'Are you comfortable with Friday delivery?']) {
      assert.deepEqual(E.toolRecordVerdict(q, RECORD), off(() => E.toolRecordVerdict(q, RECORD)), q);
      assert.equal(E.isExperienceQuestion(q), off(() => E.isExperienceQuestion(q)), q);
      assert.equal(E.isToolExperienceQuestion(q), off(() => E.isToolExperienceQuestion(q)), q);
    }
  });
});
