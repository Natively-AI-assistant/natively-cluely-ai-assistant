// "Rodrigo, you ran the field work. How did you keep the llamas out of the plots?" (2026-12-20).
//
// A talk. The chair: "Thank you, Wara. Her co-author, Rodrigo Quispe, is here too, so questions to either of them."
// The question to Rodrigo was answered as the presenter, with field details nobody had given ("We didn't fence them
// out ... both were dropped from the analysis"), and two later answers repeated them. A talk has no group greeting
// and no round of questions, and Rodrigo had not spoken, so none of the earlier signs applied. The other side saying
// that a named person is present now counts like that person saying their own name.
// NATIVELY_NAME_GATE_SAID_PRESENT=0 switches it off.
// String work only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { namedAddresseeNote, saidToBePresent } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);
const off = (fn) => { process.env.NATIVELY_NAME_GATE_SAID_PRESENT = '0'; try { return fn(); } finally { delete process.env.NATIVELY_NAME_GATE_SAID_PRESENT; } };

const call = (...lines) => lines.join('\n');
const TALK = ['[INTERVIEWER]: Thank you, Wara. Her co-author, Rodrigo Quispe, is here too, so questions to either of them.', '[ME]: Thank you, happy to take questions.', '[INTERVIEWER]: How much more quinoa did the bokashi plots give?', '[ME]: Two hundred and sixty kilos a hectare more.'];
const NOTES = '# Bokashi on quinoa, talk notes\n- Lost plots: 2, to llama grazing (1 bokashi, 1 usual manure).';
const Q = 'Rodrigo, you ran the field work. How did you keep the llamas out of the plots?';
const KNOWN = { userName: 'Wara', modeId: 'seminar' };

describe('the other side says a named person is present', () => {
  test('forms that count', () => {
    for (const line of ['Her co-author, Rodrigo Quispe, is here too, so questions to either of them.', 'Rodrigo is here as well.', 'Rodrigo from our platform team is with me.', 'Rodrigo Quispe, one of our senior planners, is with me.', 'Rodrigo is joining us today.', 'Rodrigo is on the call.',
      'With me is Rodrigo.', 'With me today is our field lead Rodrigo.', 'I am joined by Rodrigo.', 'Rodrigo will be sitting in.'])
      assert.equal(saidToBePresent(line, 'Rodrigo'), true, line);
  });
  test('asking after them, or only speaking of them: not it', () => {
    for (const line of ['Is Rodrigo here?', 'Is Rodrigo with us today?', 'When Rodrigo is here we can start.', 'If Rodrigo is on the call, he can answer.', 'Rodrigo ran the field work.', 'I spoke with Rodrigo yesterday.', 'Rodrigo is in Oruro this week.', 'The answer is here, Rodrigo.'])
      assert.equal(saidToBePresent(line, 'Rodrigo'), false, line);
  });
  test('only a plain name', () => {
    assert.equal(saidToBePresent('Ro.rigo is here too.', 'Ro.rigo'), false);
    assert.equal(saidToBePresent(undefined, 'Rodrigo'), false);
  });
});

describe('the note at the question', () => {
  test('the recorded talk', () => {
    const note = namedAddresseeNote(Q, true, call(...TALK), NOTES, KNOWN);
    assert.match(note, /It opens with "Rodrigo,"\. The user is "Wara", so "Rodrigo" is not the user\./);
  });
  test('switched off: nothing, as before', () => {
    assert.equal(off(() => namedAddresseeNote(Q, true, call(...TALK), NOTES, KNOWN)), '');
  });
  test('said on the user\'s own channel: not this sign', () => {
    // The user saying it is its own sign since 2026-12-21 (NATIVELY_NAME_USER_SAYS_PRESENT); with that off too, this one
    // still ignores the user's channel.
    const conv = call('[INTERVIEWER]: Thank you, Wara.', '[ME]: Rodrigo Quispe is here too.', '[INTERVIEWER]: Good.');
    process.env.NATIVELY_NAME_USER_SAYS_PRESENT = '0';
    try { assert.equal(off(() => namedAddresseeNote(Q, true, conv, NOTES, KNOWN)), ''); } finally { delete process.env.NATIVELY_NAME_USER_SAYS_PRESENT; }
  });
  test('the user\'s own question is untouched', () => {
    assert.equal(namedAddresseeNote('Wara, how did you keep the llamas out of the plots?', true, call(...TALK), NOTES, KNOWN), '');
    assert.equal(namedAddresseeNote('How did you keep the llamas out of the plots?', true, call(...TALK), NOTES, KNOWN), '');
  });
  test('without the user\'s own name said by the other side, this sign alone does not speak', () => {
    const conv = call('[INTERVIEWER]: Welcome. Rodrigo Quispe is here too.', '[ME]: Thank you.');
    assert.equal(namedAddresseeNote(Q, true, conv, NOTES, { modeId: 'seminar' }), '');
  });
  test('"will join us" counts as present; a question does not (2026-12-21)', () => {
    assert.equal(saidToBePresent('Dimitri, our clinical nurse lead, will join us in a few minutes.', 'Dimitri'), true);
    assert.equal(saidToBePresent("Tomislav, our skipper, will join us in a few minutes.", 'Tomislav'), true);
    assert.equal(saidToBePresent('Will Dimitri join us today?', 'Dimitri'), false);
    const conv = '[ME]: Hello, Mele, welcome. I\'m Bronwyn Hale, the care manager. Dimitri, our clinical nurse lead, will join us in a few minutes.\n[INTERVIEWER]: Thank you.';
    assert.match(namedAddresseeNote('Dimitri, what does a normal morning shift look like for a care worker here?', true, conv, '', { userName: 'Bronwyn Hale', modeId: 'recruiting' }), /introduced "Dimitri"/);
    const before = process.env.NATIVELY_NAME_WILL_JOIN; process.env.NATIVELY_NAME_WILL_JOIN = '0';
    try { assert.equal(saidToBePresent('Dimitri, our clinical nurse lead, will join us in a few minutes.', 'Dimitri'), false); } finally { if (before === undefined) delete process.env.NATIVELY_NAME_WILL_JOIN; else process.env.NATIVELY_NAME_WILL_JOIN = before; }
  });
});
