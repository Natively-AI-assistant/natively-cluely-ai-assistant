// Two fixes from the fr5 meetings (2026-12-20). Text only: the same on macOS and Windows.
//  1. "Four weeks is a long diary study. How did you keep people going?" after the user said four weeks aloud and the
//     résumé says 3 weeks: one line asks for the correction first (NATIVELY_OWN_SLIP_NOTE=0 turns it off).
//  2. "Moussa, how long did it take your team to coat one roof?" after "Her co-author, Moussa Sarr, ... is also here",
//     the user called "Dr Ndiaye" and known to the app as Awa: the question is Moussa's
//     (NATIVELY_NAME_PRESENT_KNOWN_USER=0 turns it off).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const dist = path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence/generation');
const { ownSlipNote } = require(path.join(dist, 'ownSlip.js'));
const { namedAddresseeNote } = require(path.join(dist, 'prompt-composer.js'));

describe('a figure the user said wrong, repeated in a question', () => {
  const RESUME = '- Ran a diary study with 18 participants over 3 weeks on how small shops use cash and transfers.\n- Hybrid: 3 days a week in the Lisbon office.';
  const TALK = '[INTERVIEWER]: Tell us about the diary study.\n[ME]: Eighteen participants over four weeks, on how small shops use cash and transfers.';
  const Q = 'Four weeks is a long diary study. How did you keep people going?';
  const note = (q = Q, conversation = TALK, material = RESUME) => ownSlipNote({ question: q, heard: true, conversation, material });
  test('the recorded question', () => {
    assert.equal(note(), '\n(Checked for you: the question says "four weeks", which the user said earlier, but the user\'s own record says 3 weeks. Correct it first, in a few words, then answer.)');
  });
  test('left alone', () => {
    assert.equal(note('Three weeks is a long diary study. How did you keep people going?'), '', 'the question has the right figure');
    assert.equal(note(Q, '[INTERVIEWER]: Tell us about the diary study.'), '', 'the user never said it');
    assert.equal(note(Q, `${TALK}\n[ME]: Sorry, three weeks, not four.`), '', 'the user corrected it already');
    assert.equal(note(Q, TALK, '- Hybrid: 3 days a week in the Lisbon office.'), '', 'no document line about it');
    assert.equal(note(Q, TALK, `${RESUME}\n- A second diary study with small shops on cash and transfers ran over 5 weeks.`), '', 'two figures for it');
    assert.equal(ownSlipNote({ question: Q, heard: false, conversation: TALK, material: RESUME }), '', 'typed');
    process.env.NATIVELY_OWN_SLIP_NOTE = '0';
    try { assert.equal(note(), ''); } finally { delete process.env.NATIVELY_OWN_SLIP_NOTE; }
  });
});

describe('a person the others said is present, and the user is someone else', () => {
  const TALK = '[INTERVIEWER]: Merci, Dr Ndiaye. We have fifteen minutes for questions. Her co-author, Moussa Sarr, who led the roof work, is also here.';
  const Q = 'Moussa, how long did it take your team to coat one roof?';
  const known = { modeId: 'seminar', userName: 'Awa' };
  test('the recorded question gets the note', () => {
    assert.match(namedAddresseeNote(Q, true, TALK, '- Roofs coated: 40.', known), /The others said "Moussa" is here as well, and the user is "Awa"/);
  });
  test('left alone: the user has that name, or no name is known, or the switch', () => {
    assert.equal(namedAddresseeNote(Q, true, TALK, '', { modeId: 'seminar', userName: 'Moussa' }), '');
    assert.equal(namedAddresseeNote(Q, true, TALK, '', { modeId: 'seminar' }), '');
    process.env.NATIVELY_NAME_PRESENT_KNOWN_USER = '0';
    try { assert.equal(namedAddresseeNote(Q, true, TALK, '- Roofs coated: 40.', known), ''); } finally { delete process.env.NATIVELY_NAME_PRESENT_KNOWN_USER; }
  });
});
