// The short spoken forms of "have you used X?" (2026-12-18).
//
// "Any gRPC experience?" matched none of the experience-question forms. In a technical interview with gRPC nowhere on
// the résumé it got neither the code's verdict nor the full-record note, and both recorded answers added a claim the
// résumé does not hold ("I'm comfortable with protobuf-style contracts", "haven't used gRPC in production").
// Recorded: 2 of 4 answers without the change carried such a phrase, 0 of 2 with it; with it the request carries the
// code's verdict, which the answer-side checks enforce.
// Read now, for a known tool that ends the question: "Any X experience?", "X experience?", "What's your X
// experience?", "Ever used X?", "Used X before?", "Have you ever touched X?", "Familiar with X?".
// Also: with a previous question glued on in a bracket, the pattern used to match that previous question, and the
// verdict was about ITS tool. The question's own words are read first.
// String work only: no platform branch.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/ShortToolAsk2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const E = await import(pathToFileURL(path.join(dist, 'llm/experienceQuestion.js')).href);

const SWITCH = 'NATIVELY_SHORT_TOOL_ASK';
const off = (fn) => { const before = process.env[SWITCH]; process.env[SWITCH] = '0'; try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; } };
// A made-up person and employer.
const RECORD = '# Mateus Oliveira\n- Backend engineer, Corvid Pay, 2022 to now. Owns the ledger service: Go on PostgreSQL with Kafka consumers.\n- Skills: Go, PostgreSQL, Kafka, Node.js, Docker.';
const verdict = (q) => { const v = E.toolRecordVerdict(q, RECORD); return v ? `${v.thing}:${v.verdict}` : null; };

describe('the short forms', () => {
  test('a tool the résumé does not name', () => {
    for (const q of ['Any gRPC experience?', 'gRPC experience?', 'Do you have any gRPC experience?', 'What is your gRPC experience?', "What's your gRPC experience?", 'Familiar with gRPC?',
      'Ever used gRPC?', 'Used gRPC before?', 'Have you ever touched gRPC?', 'Have you tried gRPC?', 'And gRPC experience?', 'Got any gRPC experience?', 'We run it everywhere. Any gRPC experience?']) {
      assert.equal(E.isExperienceQuestion(q), true, q);
      assert.equal(E.isToolExperienceQuestion(q), true, q);
      assert.equal(verdict(q), 'gRPC:absent', q);
      assert.equal(off(() => E.isExperienceQuestion(q)), false, `off: ${q}`);
      assert.equal(off(() => verdict(q)), null, `off: ${q}`);
    }
  });
  test('a tool the résumé does name is found', () => {
    assert.equal(verdict('Any Kafka experience?'), 'Kafka:used');
    assert.equal(verdict('Familiar with PostgreSQL?'), 'PostgreSQL:used');
    assert.equal(verdict('Used Docker before?'), 'Docker:listed');
    assert.equal(verdict('Any Go experience?'), 'Go:used');
  });
  test('part of the résumé only: never "absent"', () => assert.equal(E.toolRecordVerdict('Any gRPC experience?', RECORD, false), null));
  test('an ordinary-word name counts only with a capital', () => {
    assert.equal(E.isExperienceQuestion('any go experience?'), false);
    assert.equal(E.isExperienceQuestion('Ever used express?'), false);
    assert.equal(E.isExperienceQuestion('Ever used Express?'), true);
  });
  test('the "no" names the tool and is not a bare template', () => {
    const said = ['gRPC', 'Rust', 'Kafka', 'Redis', 'Docker', 'Tableau'].map((t) => E.absentOpening(`Any ${t} experience?`, t));
    said.forEach((o, i) => assert.match(o, new RegExp(['gRPC', 'Rust', 'Kafka', 'Redis', 'Docker', 'Tableau'][i])));
    assert.ok(new Set(said.map((o, i) => o.replace(['gRPC', 'Rust', 'Kafka', 'Redis', 'Docker', 'Tableau'][i], 'X'))).size >= 2);
  });
});

describe('look-alikes are left alone', () => {
  test('not a question about a tool', () => {
    for (const q of ['Any questions for me?', 'Any thoughts on that?', 'Any experience?', 'Any relevant experience?', 'Any customer experience?', 'Any experience managing people?',
      'They used Kafka before the migration.', 'I used Redis before.', 'Used cars before?', 'Familiar with the area?', 'Have you tried turning it off?', 'What about gRPC?',
      'Any gRPC experience on the team you would join?', 'Is the gRPC experience good?']) {
      assert.equal(verdict(q), off(() => verdict(q)), q);
      assert.equal(E.isExperienceQuestion(q), off(() => E.isExperienceQuestion(q)), q);
    }
    for (const q of ['Any questions for me?', 'Used cars before?', 'I used Redis before.', 'What about gRPC?']) assert.equal(E.isExperienceQuestion(q), false, q);
  });
  test('the forms read before are unchanged', () => {
    for (const q of ['Have you used Tableau?', 'How comfortable are you with Python?', 'Do you have experience with SQL?', 'Have you used Docker a lot?', 'Do you know Kafka?', 'How is your Python?',
      'Any experience with gRPC?', 'We run Kafka heavily here. Have you used it?', 'Have you managed people?']) {
      assert.deepEqual(E.toolRecordVerdict(q, RECORD), off(() => E.toolRecordVerdict(q, RECORD)), q);
      assert.equal(E.isExperienceQuestion(q), off(() => E.isExperienceQuestion(q)), q);
    }
  });
});

describe('a previous question glued on in a bracket', () => {
  test('the question\'s own words decide which tool is asked about', () => {
    assert.equal(verdict('Any gRPC experience? (follow-up to: "Have you used Redis in production?")'), 'gRPC:absent');
    assert.equal(off(() => verdict('Any gRPC experience? (follow-up to: "Have you used Redis in production?")')), 'Redis:absent');
    assert.equal(verdict('How are your Python skills? (follow-up to: "Have you used Kafka?")'), 'Python:absent');
    assert.equal(verdict('Any Kafka experience? (referring to: Thursday)'), 'Kafka:used');
  });
  test('a question that is itself a recognised form reads as before', () => {
    for (const q of ['Have you used Tableau? (follow-up to: "Have you used Kafka?")', 'Have you used Docker a lot? (follow-up to: "Any gRPC experience?")']) assert.equal(verdict(q), off(() => verdict(q)), q);
    assert.equal(verdict('Have you used Tableau? (follow-up to: "Have you used Kafka?")'), 'Tableau:absent');
  });
  test('a follow-up with no form of its own still leans on the bracket, exactly as before', () => {
    for (const head of ['And the second one?', 'In production?', 'And Tableau?'])
      for (const tail of ['', ' before', ' these days', ' much', ' professionally', ' lately', ' at all', ' in production', ' a lot', ' currently']) {
        const q = `${head} (follow-up to: "Have you used Kafka${tail}?")`;
        assert.equal(verdict(q), off(() => verdict(q)), q);
      }
  });
  // KNOWN WRONG, and older than this change: "And Tableau?" after "Have you used Kafka?" is read as a question about
  // Kafka. Pinned here only so this change is seen not to touch it; the fix is its own piece of work.
  test('known wrong, unchanged here: "And Tableau?" is still read from the bracket', () => {
    assert.equal(verdict('And Tableau? (follow-up to: "Have you used Kafka?")'), 'Kafka:used');
  });
});
