// A Seminar answer speaks as the presenter and never says "my notes" aloud (the owner's decision, 2026-12-18).
//
// The user presents; the heard question comes from the audience. The answer said "my talk notes don't break the
// results down by species" to the room, because the mode text asked it to cite the file and to say "the material
// does not specify it". Now the mode text words the absent fact as the presenter would, and one line under a heard
// question says the same. Slide, page and section numbers are still cited.
//
//   - Seminar only, heard questions only. A typed question, and every other mode, gets the request it had.
//   - NATIVELY_SEMINAR_PRESENTER_NOTE=0 turns the line off (the mode text stays).
//
// String work only, no platform branch: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/SeminarPresenterNote2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const { composePrompt, seminarPresenterNote, SEMINAR_PRESENTER_NOTE } = await load('context-intelligence/generation/prompt-composer.js');

const SWITCH = 'NATIVELY_SEMINAR_PRESENTER_NOTE';
const withSwitch = (value, fn) => {
  const before = process.env[SWITCH];
  if (value === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; }
};
const compose = (modeId, question, over = {}) => composePrompt({
  decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question }),
  policy: MODE_POLICIES[modeId], evidence: [], heardQuestion: true, conversationSummary: `[INTERVIEWER]: ${question}`, ...over,
});
const ASKED = 'Did the tree species matter?';

describe('the line', () => {
  test('the wording is the measured one', () => {
    assert.equal(SEMINAR_PRESENTER_NOTE, '\n(Answer as the presenter, about the work itself: what the study, the paper or the talk shows or does not cover. Never mention notes, talk notes or a file aloud. A slide, page or section number may be named.)');
  });
  test('a heard question in a seminar carries it', () => withSwitch(undefined, () => {
    assert.equal(seminarPresenterNote({ modeId: 'seminar', heard: true }), SEMINAR_PRESENTER_NOTE);
  }));
  test('not a typed question, not another mode, not with the switch off', () => {
    withSwitch(undefined, () => {
      assert.equal(seminarPresenterNote({ modeId: 'seminar', heard: false }), '');
      for (const mode of Object.keys(MODE_POLICIES).filter((m) => m !== 'seminar')) assert.equal(seminarPresenterNote({ modeId: mode, heard: true }), '', mode);
      assert.equal(seminarPresenterNote({ modeId: undefined, heard: true }), '');
    });
    withSwitch('0', () => assert.equal(seminarPresenterNote({ modeId: 'seminar', heard: true }), ''));
  });
});

describe('the composed request', () => {
  test('a seminar: the line sits under the question, after the line that says who is speaking', () => withSwitch(undefined, () => {
    const p = compose('seminar', ASKED);
    const at = p.user.indexOf(SEMINAR_PRESENTER_NOTE);
    assert.ok(at > 0, p.user.slice(p.user.indexOf('# Question')));
    assert.ok(at > p.user.indexOf('# Question') && at > p.user.indexOf('an examiner or audience member'));
    assert.equal(p.user.split(SEMINAR_PRESENTER_NOTE).length, 2);
  }));
  test('the line is the only thing the switch changes in a seminar request', () => {
    for (const q of [ASKED, 'How many streets did you compare?']) {
      const on = withSwitch(undefined, () => compose('seminar', q));
      const off = withSwitch('0', () => compose('seminar', q));
      assert.equal(on.system, off.system, q);
      assert.equal(on.user.replace(SEMINAR_PRESENTER_NOTE, ''), off.user, q);
    }
  });
  test('a typed question in a seminar does not carry it: the presenter may ask about their own notes', () => withSwitch(undefined, () => {
    assert.ok(!compose('seminar', 'What do my notes say about wind?', { heardQuestion: false }).user.includes('Answer as the presenter'));
  }));
  test('every other mode gets the request it had, Lecture included', () => {
    for (const mode of Object.keys(MODE_POLICIES).filter((m) => m !== 'seminar')) {
      const on = withSwitch(undefined, () => compose(mode, ASKED));
      const off = withSwitch('0', () => compose(mode, ASKED));
      assert.equal(on.user, off.user, mode);
      assert.equal(on.system, off.system, mode);
      assert.ok(!on.user.includes('Answer as the presenter'), mode);
    }
  });
});

describe('the Seminar mode text', () => {
  const built = fs.readFileSync(path.join(dist, 'llm/promptSystem.js'), 'utf8');
  const block = built.slice(built.indexOf('<active_mode name="seminar">'), built.indexOf('</active_mode>', built.indexOf('<active_mode name="seminar">')));
  test('it words an absent fact as the presenter would, and does not ask for the file to be cited', () => {
    assert.ok(block.length > 100, 'the seminar block is in the built prompt file');
    // 2026-12-30: "it was not measured, not part of the work" is a claim nobody can know from a silent paper (workAsked.ts).
    assert.ok(block.includes('it is unknown, not a no: say as the presenter, in your own words, that you would have to check.'), block);
    assert.ok(block.includes('Speak about the work itself, never about notes or a file.'), block);
    assert.ok(!block.includes('cite the file'), block);
    assert.ok(!block.includes('the material does not specify it'), block);
  });
  test('slide, page and section are still to be cited, and a citation is never invented', () => {
    assert.ok(block.includes('then cite the slide, page, or section when that locator is available. Never invent a citation.'), block);
  });
  test('no other mode text carries the new sentences', () => {
    assert.equal(built.split('Speak about the work itself, never about notes or a file.').length, 2);
  });
});
