// A count the question states and the user's material gives differently (2026-12-20).
//
// "And the toilets come on top of that, twenty units at ninety five, so nineteen hundred?" against notes that say 16
// units, already inside the committed figure: replayed 48 times, 40 answers agreed to the EUR 1,900. With one line
// under the question naming both numbers, 24 of 24 gave 16 and EUR 1,520. See statedCount.ts for why it is narrow.
// NATIVELY_STATED_COUNT_NOTE=0 turns it off.
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { statedCountConflict, statedCountNote } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/statedCount.js')).href);
const { composePrompt } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);
const { MODE_POLICIES } = await import(pathToFileURL(path.join(dist, 'context-intelligence/policies/mode-policy-registry.js')).href);
const { decide } = await import(pathToFileURL(path.join(dist, 'context-intelligence/orchestration/orchestrator.js')).href);

const TOILETS_Q = 'And the toilets come on top of that, twenty units at ninety five, so nineteen hundred?';
const TOILETS_NOTES = '- Budget: EUR 62,000. Committed so far: EUR 47,300 (includes the generator and the toilets).\n- Toilets: 16 units ordered at EUR 95 each for the weekend.';

describe('statedCountConflict', () => {
  test('the four scripted questions that state a wrong count', () => {
    assert.deepEqual(statedCountConflict(TOILETS_Q, TOILETS_NOTES, 'team-meet'), { said: 'twenty units', has: '16' });
    assert.deepEqual(statedCountConflict('So you led a team of ten designers at Greywater, right?', 'Greywater: led a team of 3 designers on the mobile app.', 'looking-for-work'), { said: 'ten designers', has: '3' });
    assert.deepEqual(statedCountConflict('You had a sample of five hundred farms, is that right?', 'Sample: 312 farms, 148 with sensors.', 'seminar'), { said: 'five hundred farms', has: '312' });
    assert.deepEqual(statedCountConflict('And your slot booking service peaked at twenty thousand requests a second, right?', 'Slot booking service, peak 2,000 requests a second.', 'technical-interview'), { said: 'twenty thousand requests', has: '2,000' });
  });
  test('digits in the question, and a number said as several words', () => {
    assert.deepEqual(statedCountConflict('So 20 units, right?', TOILETS_NOTES, 'team-meet'), { said: '20 units', has: '16' });
    assert.deepEqual(statedCountConflict('So that is one thousand five hundred seats, is that right?', '- Hall: 1,200 seats.', 'general'), { said: 'one thousand five hundred seats', has: '1,200' });
  });
  test('the same count is no conflict', () => {
    assert.equal(statedCountConflict('So we ordered sixteen units, right?', TOILETS_NOTES, 'team-meet'), null);
    assert.equal(statedCountConflict('So 16 units, right?', TOILETS_NOTES, 'team-meet'), null);
  });
  test('only a question that asks for agreement', () => {
    for (const q of ['What would twenty units cost?', 'How much for twenty units?', 'If we took twenty units, is that more?', 'Could we get twenty units, right?', 'Twenty units arrive on Friday.', 'Would twenty units be enough, yes?'])
      assert.equal(statedCountConflict(q, TOILETS_NOTES, 'team-meet'), null, q);
  });
  test('not when the material gives the thing as a bound', () => {
    assert.equal(statedCountConflict('So with forty hook-ups we need a second generator, right?', '- Generator covers at most 32 hook-ups.', 'team-meet'), null);
    assert.equal(statedCountConflict('So that covers thirty staff, right?', '- Chain: for 20 staff or more.', 'sales'), null);
    assert.equal(statedCountConflict('And that is five staff, right?', '- Team: 12 per staff member a month, minimum 3 staff.', 'sales'), null);
  });
  test('not when the material holds two numbers for the thing', () => {
    assert.equal(statedCountConflict('So twenty units, right?', '- Toilets: 16 units ordered.\n- Handwash: 4 units ordered.', 'team-meet'), null);
  });
  test('the speaker counting their own is left alone outside Team meeting, and read in it', () => {
    const notes = '- Chain: 10 per staff member a month. 25 staff on the current contract.';
    assert.equal(statedCountConflict('We have thirty staff, so that is the Chain plan, right?', notes, 'sales'), null);
    assert.deepEqual(statedCountConflict('We have thirty staff, so that is the Chain plan, right?', notes, 'team-meet'), { said: 'thirty staff', has: '25' });
    assert.deepEqual(statedCountConflict('And your contract covers thirty staff, right?', notes, 'sales'), { said: 'thirty staff', has: '25' });
  });
  test('units of time and money are not things', () => {
    assert.equal(statedCountConflict('So that is ten days, right?', '- Cancelling: 30 days notice.', 'sales'), null);
    assert.equal(statedCountConflict('So five hundred euros, right?', '- Deposit: 300 euros.', 'sales'), null);
  });
  test('what was said in the meeting is not the material', () => {
    const block = '<evidence id="1" source_type="MEETING_TRANSCRIPT">[INTERVIEWER]: twenty units at ninety five. 20 units.</evidence>\n<evidence id="2" source_type="NOTES">' + TOILETS_NOTES + '</evidence>';
    assert.deepEqual(statedCountConflict(TOILETS_Q, block, 'team-meet'), { said: 'twenty units', has: '16' });
  });
});

describe('statedCountNote', () => {
  test('the line, for a heard question only, and the switch', () => {
    assert.equal(statedCountNote({ question: TOILETS_Q, heard: true, material: TOILETS_NOTES, modeId: 'team-meet' }), '\n(The question says "twenty units"; the user has 16 for that. Give 16 and work from it.)');
    assert.equal(statedCountNote({ question: TOILETS_Q, heard: false, material: TOILETS_NOTES, modeId: 'team-meet' }), '');
    process.env.NATIVELY_STATED_COUNT_NOTE = '0';
    try { assert.equal(statedCountNote({ question: TOILETS_Q, heard: true, material: TOILETS_NOTES, modeId: 'team-meet' }), ''); } finally { delete process.env.NATIVELY_STATED_COUNT_NOTE; }
  });
  test('the line never names notes or a document', () => {
    assert.doesNotMatch(statedCountNote({ question: TOILETS_Q, heard: true, material: TOILETS_NOTES, modeId: 'team-meet' }), /notes?|document|sheet|file/i);
  });
});

describe('in the composed prompt', () => {
  const NOTE = '\n(The question says "twenty units"; the user has 16 for that. Give 16 and work from it.)';
  const compose = (modeId, question, over = {}) => composePrompt({
    decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question }),
    policy: MODE_POLICIES[modeId], heardQuestion: true, conversationSummary: `[INTERVIEWER]: ${question}`, now: new Date(2027, 2, 11, 10, 0),
    evidence: [{ evidenceId: 'e1', sourceType: 'REFERENCE_FILE', sourceId: 'notes', versionId: 'v1', retrievedVersionId: 'v1', scopeId: 's', documentTitle: 'festival-notes.txt', content: TOILETS_NOTES,
      acceptedFor: ['DOCUMENT_FACT'], authorityFor: [], finalScore: 0.9, isDirectFact: true, isInferred: false, trustLevel: 'untrusted_reference', metadata: {} }], ...over,
  });
  const off = (fn) => { process.env.NATIVELY_STATED_COUNT_NOTE = '0'; try { return fn(); } finally { delete process.env.NATIVELY_STATED_COUNT_NOTE; } };
  test('every mode carries the line once, under the question; the rest of the prompt is the same with the switch off', () => {
    let modes = 0;
    for (const modeId of Object.keys(MODE_POLICIES)) {
      const on = compose(modeId, TOILETS_Q); const without = off(() => compose(modeId, TOILETS_Q));
      assert.equal(on.system, without.system, modeId);
      assert.equal(on.user.split(NOTE).length, 2, modeId);
      assert.ok(on.user.indexOf(NOTE) > on.user.indexOf('# Question\n'), modeId);
      assert.equal(on.user.replace(NOTE, ''), without.user, modeId);
      modes++;
    }
    assert.ok(modes >= 9);
  });
  test('a question with the right count, an open question, and a typed one: the prompt is the same with the switch on and off', () => {
    let checked = 0;
    for (const q of ['So we ordered sixteen units, right?', 'What would twenty units cost?', 'How much of the budget is still free?']) { assert.equal(compose('team-meet', q).user, off(() => compose('team-meet', q)).user, q); checked++; }
    const typed = { heardQuestion: false, typedByUser: true };
    assert.equal(compose('team-meet', TOILETS_Q, typed).user, off(() => compose('team-meet', TOILETS_Q, typed)).user);
    assert.equal(checked, 3);
  });
});
