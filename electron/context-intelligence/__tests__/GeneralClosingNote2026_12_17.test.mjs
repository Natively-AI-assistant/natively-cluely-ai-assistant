// The closing sentence in General (2026-12-17).
//
// Audited one answer at a time, about 4 in 10 General answers carried a statement the user's notes and the meeting
// did not support, with the earlier prompt and with the size-cut prompt alike. Almost all of them sat in a closing
// sentence added after the question was already answered: a plan or wish given to the user, a verdict, a
// consequence. A heard question in General now carries one line that says to stop there.
//
// General, Team meeting and Sales only (Seminar was tested and showed no gain), heard questions only, and only with the user's own notes or files loaded and no table or diagram on
// the turn: every other request is the one it was before.
// String work only: no platform branch, the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/GeneralClosingNote2026_12_17.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const { composePrompt, GENERAL_CLOSING_NOTE, GENERAL_CLOSING_NOTE_OLD_ENDING, generalClosingNote, NOT_KNOWN_LINE, notKnownLine } = await load('context-intelligence/generation/prompt-composer.js');

const SWITCH = 'NATIVELY_GENERAL_CLOSING_NOTE';
const withEnv = (value, fn) => {
  const before = process.env[SWITCH];
  if (value === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; }
};
const compose = (modeId, question, over = {}) => composePrompt({
  decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question, hasAttachedDocuments: true, attachedFileNames: ['notes.md'] }),
  policy: MODE_POLICIES[modeId], evidence: [], heardQuestion: true, conversationSummary: `[INTERVIEWER]: ${question}`, ...over,
});
const NOTES = '# Notes for the call\n- Cash in the bank on 30 September: $64,300.\n- We have not done a stock count since June.';
const NOTE_MODES = ['general', 'team-meet', 'sales', 'seminar'];
const OTHER_MODES = Object.keys(MODE_POLICIES).filter((m) => !NOTE_MODES.includes(m));
const MODES_SWITCH = 'NATIVELY_CLOSING_NOTE_MODES';
const withModes = (value, fn) => {
  const before = process.env[MODES_SWITCH];
  if (value === undefined) delete process.env[MODES_SWITCH]; else process.env[MODES_SWITCH] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[MODES_SWITCH]; else process.env[MODES_SWITCH] = before; }
};

describe('the closing-sentence note', () => {
  test('a heard question in General carries it, once, after the question', () => withEnv(undefined, () => {
    const p = compose('general', 'When did you last do a stock count?', { modeNotes: NOTES });
    assert.equal(p.user.split(GENERAL_CLOSING_NOTE).length, 2);
    assert.ok(p.user.indexOf(GENERAL_CLOSING_NOTE) > p.user.indexOf('# Question'));
  }));

  test('Team meeting and Sales carry it too (2026-12-17), under the same conditions', () => withEnv(undefined, () => {
    for (const mode of ['team-meet', 'sales']) {
      const p = compose(mode, 'When did we last do a stock count?', { modeNotes: NOTES });
      assert.equal(p.user.split(GENERAL_CLOSING_NOTE).length, 2, mode);
      assert.ok(!compose(mode, 'When did we last do a stock count?').user.includes(GENERAL_CLOSING_NOTE), mode + ' with nothing loaded');
      assert.ok(!compose(mode, 'when did we last do a stock count?', { modeNotes: NOTES, heardQuestion: false, typedByUser: true }).user.includes(GENERAL_CLOSING_NOTE), mode + ' typed');
    }
  }));

  test('Seminar carries it too (2026-12-18): with a loaded deck, in front of the presenter line; the earlier list gives the earlier request', () => withEnv(undefined, () => {
    const deck = [{ evidenceId: 'd1', sourceType: 'REFERENCE_FILE', sourceId: 'f1', versionId: 'v1', retrievedVersionId: 'v1', scopeId: 's', content: 'Slide 6: footfall on the lane streets rose 8% against the matched streets.', acceptedFor: [],
      authorityFor: [], finalScore: 0.5, isDirectFact: true, isInferred: false, trustLevel: 'untrusted_reference', metadata: { sourceName: 'deck.md' } }];
    const p = compose('seminar', 'What was the main result?', { evidence: deck });
    assert.equal(p.user.split(GENERAL_CLOSING_NOTE).length, 2);
    assert.ok(p.user.indexOf(GENERAL_CLOSING_NOTE) > p.user.indexOf('# Question'));
    assert.ok(p.user.indexOf(GENERAL_CLOSING_NOTE) < p.user.indexOf('(Answer as the presenter'));
    assert.ok(!compose('seminar', 'What was the main result?').user.includes(GENERAL_CLOSING_NOTE), 'nothing loaded');
    assert.ok(!compose('seminar', 'what was the main result', { evidence: deck, heardQuestion: false, typedByUser: true }).user.includes(GENERAL_CLOSING_NOTE), 'typed');
    const narrow = withModes('general,team-meet,sales', () => compose('seminar', 'What was the main result?', { evidence: deck }));
    assert.equal(narrow.user, p.user.replace(GENERAL_CLOSING_NOTE, ''));
    assert.equal(narrow.system, p.system);
  }));

  test('the list of modes is a switch: General alone gives back the earlier requests in the other two', () => withEnv(undefined, () => {
    for (const mode of ['team-meet', 'sales']) {
      const narrow = withModes('general', () => compose(mode, 'When did we last do a stock count?', { modeNotes: NOTES }));
      const off = withEnv('0', () => compose(mode, 'When did we last do a stock count?', { modeNotes: NOTES }));
      assert.ok(!narrow.user.includes(GENERAL_CLOSING_NOTE), mode);
      assert.equal(narrow.user, off.user, mode);
      assert.equal(narrow.system, off.system, mode);
    }
    assert.ok(withModes('general', () => compose('general', 'When did you last do a stock count?', { modeNotes: NOTES })).user.includes(GENERAL_CLOSING_NOTE));
  }));

  test('a typed question in General does not', () => withEnv(undefined, () => {
    const p = compose('general', 'when did we last do a stock count?', { modeNotes: NOTES, heardQuestion: false, typedByUser: true });
    assert.ok(!p.user.includes(GENERAL_CLOSING_NOTE));
  }));

  test('General with nothing of the user\'s own loaded keeps the request it had', () => {
    const on = withEnv(undefined, () => compose('general', 'What would you do about the launch date?'));
    const off = withEnv('0', () => compose('general', 'What would you do about the launch date?'));
    assert.ok(!on.user.includes(GENERAL_CLOSING_NOTE));
    assert.equal(on.user, off.user);
    assert.equal(on.system, off.system);
  });

  test('what the user said in the meeting is not "their own material": no files, no note', () => {
    const spoken = { conversationSummary: '[ME]: Cash in the bank was sixty four thousand at the end of September.\n[INTERVIEWER]: What would you do about the launch date?' };
    const on = withEnv(undefined, () => compose('general', 'What would you do about the launch date?', spoken));
    const off = withEnv('0', () => compose('general', 'What would you do about the launch date?', spoken));
    assert.ok(!on.user.includes(GENERAL_CLOSING_NOTE));
    assert.equal(on.user, off.user);
  });

  test('a turn that draws a table or a diagram keeps the request it had', () => {
    const turn = { diagramTurn: { note: 'The diagram contract in the system prompt applies to this turn.' }, modeNotes: NOTES };
    const on = withEnv(undefined, () => compose('general', 'How does that compare with last year?', turn));
    const off = withEnv('0', () => compose('general', 'How does that compare with last year?', turn));
    assert.ok(!on.user.includes(GENERAL_CLOSING_NOTE));
    assert.equal(on.user, off.user);
  });

  test('no other mode carries it, and the off switch changes nothing there', () => {
    assert.ok(OTHER_MODES.length >= 5, 'the five other built-in modes are checked');
    for (const mode of OTHER_MODES) {
      const on = withEnv(undefined, () => compose(mode, 'When did you last do a stock count?', { modeNotes: NOTES }));
      const off = withEnv('0', () => compose(mode, 'When did you last do a stock count?', { modeNotes: NOTES }));
      assert.ok(!on.user.includes(GENERAL_CLOSING_NOTE), mode);
      assert.equal(on.user, off.user, mode);
      assert.equal(on.system, off.system, mode);
    }
  });

  // Recruiting: the last sentence alone. The whole note says "then stop", and the interviewer's reply then lost its
  // question back to the candidate ("Does that timeline work for you?").
  test('Recruiting carries only the "not known" sentence, heard and with notes loaded; no other mode does', () => withEnv(undefined, () => {
    const p = compose('recruiting', 'Do you sponsor visas?', { modeNotes: NOTES });
    assert.equal(p.user.split(NOT_KNOWN_LINE).length, 2);
    assert.ok(p.user.indexOf(NOT_KNOWN_LINE) > p.user.indexOf('# Question'));
    assert.ok(!p.user.includes('then stop'), 'not the closing note');
    assert.match(NOT_KNOWN_LINE, /^\n\(Saying that something is not known yet is fine, as the user not knowing it, never as a remark about what notes or a document hold\.\)$/);
    assert.ok(GENERAL_CLOSING_NOTE.endsWith(NOT_KNOWN_LINE.slice(2)), 'one sentence, two carriers');
    assert.ok(!compose('recruiting', 'Do you sponsor visas?').user.includes(NOT_KNOWN_LINE), 'nothing loaded');
    assert.ok(!compose('recruiting', 'do you sponsor visas?', { modeNotes: NOTES, heardQuestion: false, typedByUser: true }).user.includes(NOT_KNOWN_LINE), 'typed');
    for (const mode of Object.keys(MODE_POLICIES).filter((m) => m !== 'recruiting')) {
      assert.equal(notKnownLine({ modeId: mode, heard: true, ownMaterial: NOTES }), '', mode);
      assert.ok(!compose(mode, 'Do you sponsor visas?', { modeNotes: NOTES }).user.includes(NOT_KNOWN_LINE), mode);
    }
  }));
  test('the Recruiting sentence has two switches, and without it the request is what it was', () => withEnv(undefined, () => {
    const on = compose('recruiting', 'Do you sponsor visas?', { modeNotes: NOTES });
    const keep = { a: process.env.NATIVELY_NOT_KNOWN_LINE_MODES, b: process.env.NATIVELY_CLOSING_NOTE_OWN_VOICE };
    try {
      process.env.NATIVELY_NOT_KNOWN_LINE_MODES = '';
      const off = compose('recruiting', 'Do you sponsor visas?', { modeNotes: NOTES });
      assert.equal(on.user.split(NOT_KNOWN_LINE).join(''), off.user);
      assert.equal(on.system, off.system);
      delete process.env.NATIVELY_NOT_KNOWN_LINE_MODES; process.env.NATIVELY_CLOSING_NOTE_OWN_VOICE = '0';
      assert.equal(compose('recruiting', 'Do you sponsor visas?', { modeNotes: NOTES }).user, off.user);
    } finally {
      if (keep.a === undefined) delete process.env.NATIVELY_NOT_KNOWN_LINE_MODES; else process.env.NATIVELY_NOT_KNOWN_LINE_MODES = keep.a;
      if (keep.b === undefined) delete process.env.NATIVELY_CLOSING_NOTE_OWN_VOICE; else process.env.NATIVELY_CLOSING_NOTE_OWN_VOICE = keep.b;
    }
  }));

  test('the switch turns it off in General and leaves the rest of the request as it was', () => {
    const on = withEnv(undefined, () => compose('general', 'When did you last do a stock count?', { modeNotes: NOTES }));
    const off = withEnv('0', () => compose('general', 'When did you last do a stock count?', { modeNotes: NOTES }));
    assert.ok(!off.user.includes(GENERAL_CLOSING_NOTE));
    assert.equal(on.user.split(GENERAL_CLOSING_NOTE).join(''), off.user);
    assert.equal(on.system, off.system);
  });

  test('the helper: the listed modes and heard only', () => withEnv(undefined, () => {
    assert.equal(generalClosingNote({ modeId: 'general', heard: true, ownMaterial: NOTES }), GENERAL_CLOSING_NOTE);
    assert.equal(generalClosingNote({ modeId: 'general', heard: true, ownMaterial: '  ' }), '');
    assert.equal(generalClosingNote({ modeId: 'general', heard: true, ownMaterial: NOTES, visualTurn: true }), '');
    assert.equal(generalClosingNote({ modeId: 'general', heard: false, ownMaterial: NOTES }), '');
    assert.equal(generalClosingNote({ modeId: undefined, heard: true, ownMaterial: NOTES }), '');
    for (const mode of OTHER_MODES) assert.equal(generalClosingNote({ modeId: mode, heard: true, ownMaterial: NOTES }), '', mode);
  }));

  test('the note gives no sentence to say, keeps "not known" open and leaves an asked-for view alone', () => {
    assert.ok(!/["“”]/.test(GENERAL_CLOSING_NOTE), 'no quoted sentence for the model to repeat');
    assert.match(GENERAL_CLOSING_NOTE, /not known yet is fine/);
    assert.match(GENERAL_CLOSING_NOTE, /a view or a next step included when that is the question/);
    assert.ok(GENERAL_CLOSING_NOTE.length < 480);
  });

  // "The notes don't say when we make the call" is a remark about notes, said aloud to the other person.
  test('"not known" is the user not knowing it, never a remark about the notes; one switch gives back the old ending', () => {
    assert.match(GENERAL_CLOSING_NOTE, /as the user not knowing it, never as a remark about what notes or a document hold\.\)$/);
    assert.match(GENERAL_CLOSING_NOTE_OLD_ENDING, /Saying that something is not known is fine\.\)$/);
    assert.equal(GENERAL_CLOSING_NOTE.slice(0, 300), GENERAL_CLOSING_NOTE_OLD_ENDING.slice(0, 300));
    const before = process.env.NATIVELY_CLOSING_NOTE_OWN_VOICE;
    try {
      process.env.NATIVELY_CLOSING_NOTE_OWN_VOICE = '0';
      const old = withEnv(undefined, () => compose('general', 'When did you last do a stock count?', { modeNotes: NOTES }));
      assert.ok(old.user.includes(GENERAL_CLOSING_NOTE_OLD_ENDING) && !old.user.includes(GENERAL_CLOSING_NOTE));
      delete process.env.NATIVELY_CLOSING_NOTE_OWN_VOICE;
      const now = withEnv(undefined, () => compose('general', 'When did you last do a stock count?', { modeNotes: NOTES }));
      assert.equal(now.user.split(GENERAL_CLOSING_NOTE).join(''), old.user.split(GENERAL_CLOSING_NOTE_OLD_ENDING).join(''));
      assert.equal(now.system, old.system);
    } finally { if (before === undefined) delete process.env.NATIVELY_CLOSING_NOTE_OWN_VOICE; else process.env.NATIVELY_CLOSING_NOTE_OWN_VOICE = before; }
  });
});
