// A privately typed "did I say X?" is answered to the user, as "you" (2026-12-19).
//
// For a typed question about what the user said aloud, the composer lists the user's own spoken lines. Those lines are
// in the user's "I", and about one answer in seventeen came back in that voice: "No, I didn't. I mentioned the 64
// rooms..." The user reads this answer; they do not say it. One sentence at the end of the note: on 30 recorded
// questions of this kind in nine modes, asked four times each way at the same moment, 7 of 120 answers opened in the
// first person without it and 0 of 120 with it. The yes and no answers stayed where they were (17 yes and 87 no
// without, 18 and 83 with), at the same length.
//
// Only where the said-aloud list is sent: a typed question about the user's own past speech. NATIVELY_SAID_ALOUD_AS_YOU=0
// turns it off. String work only: no platform branch, the same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/SaidAloudAsYou2026_12_19.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The two sentences added to the end of this note on 2026-12-20 have their own file (SaidAloudCheckAndSpeaker2026_12_20);
// this file checks the note as it was before them.
process.env.NATIVELY_SAID_ALOUD_ONLY_CHECK = '0';
process.env.NATIVELY_SAID_ALOUD_NO_SPEAKER = '0';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const { composePrompt, saidAloudNote, SAID_ALOUD_AS_YOU } = await load('context-intelligence/generation/prompt-composer.js');

const withEnv = (vars, fn) => {
  const before = {};
  for (const [k, v] of Object.entries(vars)) { before[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return fn(); } finally { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};
const DEFAULTS = { NATIVELY_SAID_ALOUD_AS_YOU: undefined, NATIVELY_SAID_ALOUD_NOTE: undefined, NATIVELY_SAID_ALOUD_ANSWERING: undefined };
const OWN = '[INTERVIEWER]: How many rooms did the last hotel have?\n[ME]: Sixty four rooms, in Cusco.\n[INTERVIEWER]: Have you trained new staff?\n[ME]: Yes, I trained thirty new receptionists there.';
const note = (over = {}) => saidAloudNote({ typedByUser: true, heard: false, question: 'did i say how big my team in cusco was', ownSpeech: OWN, conversation: OWN, ...over });

describe('the sentence', () => {
  test('is one short sentence that names the voice', () => {
    assert.equal(SAID_ALOUD_AS_YOU, ' The user asked this privately: answer them as "you", not as "I".');
    assert.ok(!/[\u0000-\u001f]/.test(SAID_ALOUD_AS_YOU), 'no control character');
  });
});

describe('where it goes', () => {
  test('at the end of the list, on its own line when no suggestion line precedes it', () => withEnv(DEFAULTS, () => {
    const n = note();
    assert.ok(n.endsWith('- Yes, I trained thirty new receptionists there. [answering: "Have you trained new staff?"]\nThe user asked this privately: answer them as "you", not as "I".)'), n.slice(-200));
    assert.equal(n.split('answer them as "you"').length, 2, 'once');
  }));

  test('after the sentence about suggestions when the meeting holds one', () => withEnv(DEFAULTS, () => {
    const n = note({ conversation: `Assistant: say six people\n${OWN}` });
    assert.ok(n.endsWith('An Assistant line is a suggestion, which may not have been said. The user asked this privately: answer them as "you", not as "I".)'), n.slice(-200));
  }));

  test('a long meeting, where only the later lines fit, carries it too', () => withEnv({ ...DEFAULTS, NATIVELY_OWN_SPEECH_MAX_CHARS: '120' }, () => {
    const long = Array.from({ length: 12 }, (_, i) => `[INTERVIEWER]: Question ${i}?\n[ME]: This is answer number ${i} about the front office and the team.`).join('\n');
    const n = note({ ownSpeech: long, conversation: long });
    if (n.includes('The meeting is long.')) assert.ok(n.endsWith('.' + SAID_ALOUD_AS_YOU + ')'), n.slice(-160));
    else assert.ok(n.endsWith(SAID_ALOUD_AS_YOU.trim() + ')'), 'whichever form is sent ends on the sentence');
  }));

  test('the switch removes the sentence and nothing else', () => withEnv(DEFAULTS, () => {
    const on = note();
    const off = withEnv({ NATIVELY_SAID_ALOUD_AS_YOU: '0' }, () => note());
    assert.equal(off, on.replace('\n' + SAID_ALOUD_AS_YOU.trim(), ''));
    const onS = note({ conversation: `Assistant: say six people\n${OWN}` });
    const offS = withEnv({ NATIVELY_SAID_ALOUD_AS_YOU: '0' }, () => note({ conversation: `Assistant: say six people\n${OWN}` }));
    assert.equal(offS, onS.replace(SAID_ALOUD_AS_YOU, ''));
  }));

  test('nowhere else: a heard question, a typed question that is not about past speech, a request for words', () => withEnv(DEFAULTS, () => {
    assert.equal(note({ heard: true, typedByUser: false }), '');
    assert.equal(note({ question: 'what is the deposit' }), '');
    assert.equal(note({ question: 'what should i say about my team in cusco' }), '');
    assert.equal(withEnv({ NATIVELY_SAID_ALOUD_NOTE: '0' }, () => note()), '');
  }));
});

describe('in the composed prompt', () => {
  const compose = (modeId, question, over = {}) => composePrompt({
    decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what_to_answer', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question, hasAttachedDocuments: true, attachedFileNames: ['notes.md'] }),
    policy: MODE_POLICIES[modeId], evidence: [], heardQuestion: false, typedByUser: true, conversationSummary: OWN, ownSpeech: OWN, modeNotes: '# Notes\n- Team of six in Cusco.', ...over,
  });
  test('every mode: the typed question carries it once, in the user message, and the system prompt is unchanged', () => withEnv(DEFAULTS, () => {
    for (const mode of Object.keys(MODE_POLICIES)) {
      const on = compose(mode, 'did i say how big my team in cusco was');
      const off = withEnv({ NATIVELY_SAID_ALOUD_AS_YOU: '0' }, () => compose(mode, 'did i say how big my team in cusco was'));
      assert.equal(on.user.split('answer them as "you"').length, 2, mode);
      assert.ok(on.user.indexOf('answer them as "you"') > on.user.indexOf('# Question'), mode);
      assert.equal(on.system, off.system, mode);
      assert.equal(off.user, on.user.replace('\n' + SAID_ALOUD_AS_YOU.trim(), '').replace(SAID_ALOUD_AS_YOU, ''), mode);
      const heard = compose(mode, 'How big was your team in Cusco?', { heardQuestion: true, typedByUser: false });
      assert.ok(!heard.user.includes('answer them as "you"'), `${mode}: a heard question carries none`);
    }
  }));
});

describe('the source', () => {
  test('one place adds it', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'electron/context-intelligence/generation/prompt-composer.ts'), 'utf8');
    assert.equal(src.split("process.env.NATIVELY_SAID_ALOUD_AS_YOU === '0'").length, 2);
    assert.ok(!/\x08/.test(src));
  });
});
