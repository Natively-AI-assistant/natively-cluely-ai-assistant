// A question the lecturer puts to the class that nothing answers (2026-12-17).
//
// In Lecture mode the heard question is the lecturer's. When nothing said or loaded answers it ("does anyone remember
// which room the lab is in?"), the answer ended "it's worth checking the course schedule or asking the lecturer
// directly": advice to ask the person who is asking. One line under the question rules out that suggestion and
// nothing else (the pointer "that would be on the course schedule" stays).
//
//   - Lecture only, heard questions only. Every other mode, and a typed question in a lecture, gets the request it had.
//   - NATIVELY_LECTURER_ASKED_NOTE=0 turns it off.
//
// String work only, no platform branch: the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/LecturerAskedNote2026_12_17.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const { composePrompt, lecturerAskedNote, LECTURER_ASKED_NOTE } = await load('context-intelligence/generation/prompt-composer.js');

const SWITCH = 'NATIVELY_LECTURER_ASKED_NOTE';
const withSwitch = (value, fn) => {
  const before = process.env[SWITCH];
  if (value === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; }
};
const compose = (modeId, question, over = {}) => composePrompt({
  decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question }),
  policy: MODE_POLICIES[modeId], evidence: [], heardQuestion: true, conversationSummary: `[INTERVIEWER]: ${question}`, ...over,
});
const ASKED = 'Does anyone remember which room the lab session is in this week?';

describe('the line', () => {
  test('the wording is the measured one', () => {
    assert.equal(LECTURER_ASKED_NOTE, '\n(Asked by the lecturer. If it is not known, say so plainly; never suggest asking the lecturer or checking with them.)');
  });
  test('a heard question in a lecture carries it', () => withSwitch(undefined, () => {
    assert.equal(lecturerAskedNote({ modeId: 'lecture', heard: true }), LECTURER_ASKED_NOTE);
  }));
  test('not a typed question, not another mode, not with the switch off', () => {
    withSwitch(undefined, () => {
      assert.equal(lecturerAskedNote({ modeId: 'lecture', heard: false }), '');
      for (const mode of Object.keys(MODE_POLICIES).filter((m) => m !== 'lecture')) assert.equal(lecturerAskedNote({ modeId: mode, heard: true }), '', mode);
      assert.equal(lecturerAskedNote({ modeId: undefined, heard: true }), '');
    });
    withSwitch('0', () => assert.equal(lecturerAskedNote({ modeId: 'lecture', heard: true }), ''));
  });
});

describe('the composed request', () => {
  test('a lecture: the line sits under the question, after the line that says who is speaking', () => withSwitch(undefined, () => {
    const p = compose('lecture', ASKED);
    const at = p.user.indexOf(LECTURER_ASKED_NOTE);
    assert.ok(at > 0, p.user.slice(p.user.indexOf('# Question')));
    assert.ok(at > p.user.indexOf('# Question') && at > p.user.indexOf('Said aloud by the lecturer'));
    assert.equal(p.user.split(LECTURER_ASKED_NOTE).length, 2);
  }));
  test('an answerable lecture question carries it too: the line only speaks to the not-known case', () => withSwitch(undefined, () => {
    assert.ok(compose('lecture', 'So if the variance is sixteen, what is the standard deviation?').user.includes(LECTURER_ASKED_NOTE));
  }));
  test('the line is the only thing that changes in a lecture request', () => {
    for (const q of [ASKED, 'So if the variance is sixteen, what is the standard deviation?']) {
      const on = withSwitch(undefined, () => compose('lecture', q));
      const off = withSwitch('0', () => compose('lecture', q));
      assert.equal(on.system, off.system, q);
      assert.equal(on.user.replace(LECTURER_ASKED_NOTE, ''), off.user, q);
    }
  });
  test('every other mode gets the request it had, Seminar included', () => {
    for (const mode of Object.keys(MODE_POLICIES).filter((m) => m !== 'lecture')) {
      const on = withSwitch(undefined, () => compose(mode, ASKED));
      const off = withSwitch('0', () => compose(mode, ASKED));
      assert.equal(on.user, off.user, mode);
      assert.equal(on.system, off.system, mode);
      assert.ok(!on.user.includes('Asked by the lecturer'), mode);
    }
  });
  test('a question the student typed in a lecture is unchanged', () => {
    const typed = (v) => withSwitch(v, () => compose('lecture', 'What is a z-score?', { heardQuestion: false, conversationSummary: '' }));
    assert.equal(typed(undefined).user, typed('0').user);
    assert.ok(!typed(undefined).user.includes('Asked by the lecturer'));
  });
});
