// "So we begin on Tuesday the tenth of May, is that still right?" when 10 May 2027 is a Monday (2026-12-20).
//
// The user's notes had "Start: Monday 10 May 2027". 2 of 22 recorded answers agreed to the Tuesday ("the tenth of May
// 2027 falls on a Tuesday, so we're aligned"). The check that corrects a weekday before an answer is shown leaves a
// pair the other person said alone, so nothing stood against it. Code now works out the weekday and one line under
// the question states it; which of the two (date or weekday) is meant stays for the answer to settle from the notes.
// NATIVELY_STATED_WEEKDAY_NOTE=0 turns it off.
// Text and calendar only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
process.env.NATIVELY_STATED_WEEKDAY_OPEN = '0'; // the opening sentence is tested in StatedWeekdayOpen2026_12_20

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const { statedWeekdayConflicts, statedWeekdayNote } = require(path.join(DIST, 'context-intelligence/generation/statedWeekday.js'));
const { weekdayDatePairs, weekdayFixContext, fixWeekdays } = require(path.join(DIST, 'llm/weekdayFix.js'));
const composer = require(path.join(DIST, 'context-intelligence/generation/prompt-composer.js'));
const { decide } = require(path.join(DIST, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(DIST, 'context-intelligence/policies/mode-policy-registry.js'));

const off = (fn) => { process.env.NATIVELY_STATED_WEEKDAY_NOTE = '0'; try { return fn(); } finally { delete process.env.NATIVELY_STATED_WEEKDAY_NOTE; } };
// The meeting is on Thursday 11 March 2027. A made-up kitchen job.
const NOW = new Date(2027, 2, 11, 10, 0, 0);
const NOTES = '# Kitchen, planning notes\n- Start: Monday 10 May 2027\n- Estimate: 12 working days, Monday to Friday';
const Q = 'So we begin on Tuesday the tenth of May, is that still right?';
const LINE = '\n(Checked for you: 10 May 2027 is a Monday, not a Tuesday.)';
const find = (question, over = {}) => statedWeekdayConflicts({ question, material: NOTES, now: NOW, ...over });
const note = (question, over = {}) => statedWeekdayNote({ question, heard: true, material: NOTES, now: NOW, ...over });

describe('the weekday module reads the pairs', () => {
  test('weekday straight before a day and a month, either order, in words or figures', () => {
    assert.deepEqual(weekdayDatePairs('Tuesday the tenth of May'), [{ weekday: 'Tuesday', day: 10, month: 4, year: undefined }]);
    assert.deepEqual(weekdayDatePairs('on Friday, June 4, 2027 and Monday 3 May'), [{ weekday: 'Friday', day: 4, month: 5, year: '2027' }, { weekday: 'Monday', day: 3, month: 4, year: undefined }]);
    assert.deepEqual(weekdayDatePairs('on Sunday the ninth, or in May'), []);
  });
  test('the check before display still leaves a pair the material holds alone', () => {
    const ctx = weekdayFixContext(`# Today\nIt is Thursday 11 March 2027 where the user is. x\n[INTERVIEWER]: ${Q}`);
    assert.equal(fixWeekdays('Yes, Tuesday the tenth of May works.', ctx).fixed, 0);
    assert.equal(fixWeekdays('The dinner is on Tuesday 7 April.', ctx).text, 'The dinner is on Wednesday 7 April.');
  });
});

describe('found', () => {
  test('a weekday the calendar does not give that date', () => {
    assert.deepEqual(find(Q), [{ date: '10 May 2027', is: 'Monday', said: 'Tuesday' }]);
    assert.deepEqual(find('And the start would be Monday the fourth of May?', { material: '- Start: Monday 3 May 2027' }), [{ date: '4 May 2027', is: 'Tuesday', said: 'Monday' }]);
    assert.deepEqual(find('Is it Tuesday, May 10 then?'), [{ date: '10 May 2027', is: 'Monday', said: 'Tuesday' }]);
    assert.deepEqual(find('so tuesday 10th may, right? (referring to: the kitchen start)'), [{ date: '10 May 2027', is: 'Monday', said: 'Tuesday' }]);
  });
  test('the year: written, else the one year the material gives that date, else the one near today', () => {
    assert.deepEqual(find('Was it Tuesday 10 May 2022?', { material: '' }), []);
    assert.deepEqual(find('Was it Monday 10 May 2022?', { material: '' }), [{ date: '10 May 2022', is: 'Tuesday', said: 'Monday' }]);
    assert.deepEqual(find('We signed on Thursday 10 May, correct?', { material: '- Contract signed 10 May 2024.' }), [{ date: '10 May 2024', is: 'Friday', said: 'Thursday' }]);
    assert.deepEqual(find(Q, { material: '' }), [{ date: '10 May 2027', is: 'Monday', said: 'Tuesday' }]);
    assert.deepEqual(find('It was Tuesday the fifth of October, right?', { material: '' }), [], 'October seen from March: last autumn or the next');
    assert.deepEqual(find(Q, { material: '- Old job started 10 May 2026.\n- New job starts 10 May 2027.' }), [], 'two years for that date');
    assert.deepEqual(find(Q, { material: '', conversation: '[ME]: We start on 10 May 2027.' })[0].date, '10 May 2027');
  });
  test('two dates in one question, and the same date once', () => {
    assert.deepEqual(find('So Tuesday the tenth of May to Friday the twenty second of May?'), [{ date: '10 May 2027', is: 'Monday', said: 'Tuesday' }, { date: '22 May 2027', is: 'Saturday', said: 'Friday' }]);
    assert.equal(find('Tuesday the tenth of May, so Tuesday 10 May, yes?').length, 1);
  });
});

describe('not found', () => {
  test('the weekday is right, or no month is said, or no weekday', () => {
    for (const q of ['So we begin on Monday the tenth of May, is that still right?', 'Could my lads unload on Sunday the ninth?', 'Do we start on the tenth of May?', 'Is Tuesday good for you?', '', undefined])
      assert.deepEqual(find(q), [], String(q));
  });
  test('one of the user\'s own documents writes that weekday with that date', () => {
    assert.deepEqual(find(Q, { material: '# Notes\n- Start: Tuesday 10 May 2027' }), []);
    assert.deepEqual(find(Q, { material: '<evidence source_type="REFERENCE_FILE" source_name="notes.md">\n- Start: Tuesday 10 May\n</evidence>' }), []);
  });
  test('the meeting transcript is not a document: the other person saying it does not make it so', () => {
    const transcript = `<evidence source_type="MEETING_TRANSCRIPT" source_name="live">\n[INTERVIEWER]: ${Q}\n</evidence>`;
    assert.equal(find(Q, { material: `${NOTES}\n${transcript}` }).length, 1);
    assert.equal(find(Q, { material: '', conversation: `[INTERVIEWER]: ${Q}` }).length, 1);
  });
  test('more than two dates: left to the model', () => {
    assert.deepEqual(find('Tuesday 10 May, Tuesday 11 May or Tuesday 12 May?'), []);
  });
});

describe('the line', () => {
  test('states the calendar and nothing else', () => {
    assert.equal(note(Q), LINE);
    assert.equal(note('So Tuesday the tenth of May to Friday the twenty second of May?'), '\n(Checked for you: 10 May 2027 is a Monday, not a Tuesday; 22 May 2027 is a Saturday, not a Friday.)');
    assert.ok(!/notes|document|wrong|correct/i.test(note(Q)));
  });
  test('none for a typed question, a right weekday, or the switch off', () => {
    assert.equal(note(Q, { heard: false }), '');
    assert.equal(note('So we begin on Monday the tenth of May, is that still right?'), '');
    assert.equal(off(() => note(Q)), '');
  });
  test('a bad clock does not throw', () => {
    assert.equal(typeof note(Q, { now: new Date(Number.NaN) }), 'string');
  });
});

describe('in the composed prompt', () => {
  const item = (id, sourceType, content, title) => ({ evidenceId: id, sourceType, sourceId: `s-${id}`, versionId: 'v1', scopeId: 'u1', content, authorityFor: ['USER_PROFILE_FACT'], isDirectFact: true, finalScore: 0.9,
    trustLevel: 'untrusted_reference', acceptedFor: ['USER_PROFILE_FACT'], documentTitle: title, provenance: 'MODE_REFERENCE_FILE', metadata: { wholeDocument: true } });
  const EV = [item('notes', 'REFERENCE_FILE', NOTES, 'kitchen-notes.md')];
  const compose = (q, modeId, over = {}) => {
    const d = decide({ requestId: 'r', requestSequence: 1, surface: 'what-to-answer', modeId, scope: { userId: 'u1', sessionId: 's' }, sessionId: 's', transcriptQuestion: q });
    return composer.composePrompt({ decision: d, policy: MODE_POLICIES[modeId], evidence: EV, attachedSourceCount: EV.length, profileSourceCount: 0, heardQuestion: true, now: NOW, ...over });
  };
  test('every mode: the line rides once under the question, and is the only difference', () => {
    let modes = 0;
    for (const modeId of Object.keys(MODE_POLICIES)) {
      const on = compose(Q, modeId);
      const without = off(() => compose(Q, modeId));
      assert.equal(on.user.split(LINE).length, 2, modeId);
      assert.ok(on.user.indexOf(LINE) > on.user.lastIndexOf('# Question'), modeId);
      assert.equal(on.user.replace(LINE, ''), without.user, modeId);
      assert.equal(on.system, without.system, modeId);
      modes++;
    }
    assert.ok(modes >= 9);
  });
  test('a question with the right weekday, and a typed one, compose as before', () => {
    for (const modeId of ['general', 'sales', 'looking-for-work']) {
      const right = 'So we begin on Monday the tenth of May, is that still right?';
      assert.equal(compose(right, modeId).user, off(() => compose(right, modeId)).user, modeId);
      assert.ok(!compose(Q, modeId, { heardQuestion: false, typedByUser: true }).user.includes('Checked for you: 10 May'), modeId);
    }
  });
});
