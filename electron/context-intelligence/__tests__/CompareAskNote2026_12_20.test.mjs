// "We have 240 rooms. How does that compare with your hotel?" (2026-12-20).
//
// The résumé says 186 rooms. The answer gave the difference and then a share from the air: "roughly a third larger"
// in 11 of 16 recordings; it is 29 percent. One line under the question when the question itself gives a figure and
// asks how it compares. Replayed twelve times each way: "about 29 percent larger" 12 of 12 with the line.
//
// NATIVELY_COMPARE_ASK_NOTE=0 turns it off. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const { composePrompt, compareAskNote, COMPARE_ASK_NOTE, COMPARE_ASK_RE, calculationNotice, gapAskNote } = await load('context-intelligence/generation/prompt-composer.js');

const withEnv = (env, fn) => { const before = {}; for (const k of Object.keys(env)) { before[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; } try { return fn(); } finally { for (const k of Object.keys(env)) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; } } };
const ON = { NATIVELY_COMPARE_ASK_NOTE: undefined };
const OFF = { NATIVELY_COMPARE_ASK_NOTE: '0' };
const RECORD = 'Front Office Manager, Hotel Quilla Mar, Lima (186 rooms). Team of 19.';

describe('when it is added', () => {
  test('a figure in the question, "how does that compare", a second figure in the material', () => withEnv(ON, () => {
    for (const q of [
      'We have two hundred and forty rooms. How does that compare with your hotel?',
      'We have 240 rooms. How does that compare with your hotel?',
      'The rooms division here is fifty five people. How does that compare with the team you lead now?',
      'We had sold 5,200 at this point last year. How does this compare with where we are now?',
      'Our last supplier quoted 40 a unit, how would that compare to yours?',
      'We run 12 depots. How do those compare with what you are used to?',
      'So 240 rooms. How does a hotel that size compare with yours?',
    ]) assert.equal(compareAskNote(q, true, '', RECORD), COMPARE_ASK_NOTE, q);
  }));
  test('no figure in the question: not added (a seminar answer moved when it was)', () => withEnv(ON, () => {
    for (const q of ['How does that compare with bottled water?', 'How do you compare with PaperTrail on price?', 'How does it compare with your last role?', 'How does that compare?']) assert.equal(compareAskNote(q, true, '', RECORD), '', q);
  }));
  test('no second figure anywhere: not added', () => withEnv(ON, () => {
    assert.equal(compareAskNote('We have 240 rooms. How does that compare with your hotel?', true, '', 'Front Office Manager, Hotel Quilla Mar.'), '');
    assert.equal(compareAskNote('We have 240 rooms. How does that compare with your hotel?', true), '');
  }));
  test('a question that does not ask to compare: not added', () => withEnv(ON, () => {
    for (const q of ['We have 240 rooms. Have you run a hotel that size?', 'Compare notes with Dana on the 240 rooms.', 'We have 240 rooms and 55 staff.', 'What is 240 compared to?']) assert.equal(compareAskNote(q, true, '', RECORD), '', q);
  }));
  test('a typed question: not added', () => withEnv(ON, () => {
    assert.equal(compareAskNote('they have 240 rooms, how does that compare with mine', false, '', RECORD), '');
  }));
  test('where the calculation section or the gap line already covers it: not added twice', () => withEnv(ON, () => {
    const pct = 'And how does the sixty four percent compare with last year?';
    assert.notEqual(calculationNotice(pct, 'Last year 52% at the same point.'), '');
    assert.equal(compareAskNote(pct, true, 'Last year 52% at the same point.'), '');
    assert.equal(compareAskNote('We have 240 rooms. How much bigger is that, and how does that compare?', true, '', RECORD), '');
    const gap = 'We are at 620. How does that compare, how far are we from the target?';
    assert.notEqual(gapAskNote(gap, true, 'Target 800 a second.'), '');
    assert.equal(compareAskNote(gap, true, 'Target 800 a second.'), '');
  }));
  test('the switch', () => withEnv(OFF, () => {
    assert.equal(compareAskNote('We have 240 rooms. How does that compare with your hotel?', true, '', RECORD), '');
  }));
  test('what it says: the difference as a figure, a share worked out; no example figure, no quoted sentence', () => {
    assert.match(COMPARE_ASK_NOTE, /^\n\(It gives a figure and asks how it compares: give the difference as a figure\. If you add a share or a ratio, work it out from the two figures and say what it comes to, not a rounder fraction\.\)$/);
    assert.ok(!/\d|"/.test(COMPARE_ASK_NOTE));
    assert.ok(COMPARE_ASK_RE.test('How does that compare with your hotel?'));
  });
});

describe('in the composed prompt', () => {
  const item = (content) => ({ evidenceId: 'e1', sourceType: 'RESUME', sourceId: 'resume', versionId: 'v1', retrievedVersionId: 'v1', scopeId: 's', documentTitle: 'resume.md', content, acceptedFor: ['DOCUMENT_FACT'], authorityFor: [], finalScore: 0.9, isDirectFact: true, isInferred: false, trustLevel: 'untrusted_reference', metadata: {} });
  const compose = (modeId, question, over = {}) => composePrompt({
    decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question, hasAttachedDocuments: true, attachedFileNames: ['resume.md'] }),
    policy: MODE_POLICIES[modeId], evidence: [item(`# Valeria Ortega\n- ${RECORD}`)], heardQuestion: true, conversationSummary: `[INTERVIEWER]: ${question}`, now: new Date(2027, 2, 11, 10, 0), ...over,
  });
  const Q = 'We have two hundred and forty rooms. How does that compare with your hotel?';
  test('every mode carries it once under that question; the system prompt is the same with and without', () => {
    let carried = 0;
    for (const modeId of Object.keys(MODE_POLICIES)) {
      const on = withEnv(ON, () => compose(modeId, Q));
      const off = withEnv(OFF, () => compose(modeId, Q));
      assert.equal(on.user.split(COMPARE_ASK_NOTE).length, 2, modeId);
      assert.ok(on.user.indexOf(COMPARE_ASK_NOTE) > on.user.indexOf(`# Question\n${Q}`), modeId);
      assert.equal(on.user.replace(COMPARE_ASK_NOTE, ''), off.user, modeId);
      assert.equal(on.system, off.system, modeId);
      carried++;
    }
    assert.equal(carried, Object.keys(MODE_POLICIES).length);
    assert.ok(carried >= 9);
  });
  test('any other question: the prompt is the same with the switch on and off', () => {
    for (const q of ['Where did you study?', 'How does that compare with bottled water?', 'How many rooms does your hotel have?']) {
      const on = withEnv(ON, () => compose('looking-for-work', q));
      const off = withEnv(OFF, () => compose('looking-for-work', q));
      assert.equal(on.user, off.user, q);
    }
  });
  test('typed: not there', () => withEnv(ON, () => {
    assert.ok(!compose('looking-for-work', 'they have 240 rooms, how does that compare with mine', { heardQuestion: false, typedByUser: true, conversationSummary: '' }).user.includes(COMPARE_ASK_NOTE));
  }));
});

describe('the source', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'electron/context-intelligence/generation/prompt-composer.ts'), 'utf8');
  test('one switch, one call site', () => {
    assert.equal(src.split("process.env.NATIVELY_COMPARE_ASK_NOTE === '0'").length, 2);
    assert.equal(src.split('compareAskNote(d.resolvedQuestion').length, 2);
    assert.ok(!src.includes('\x08'));
  });
});
