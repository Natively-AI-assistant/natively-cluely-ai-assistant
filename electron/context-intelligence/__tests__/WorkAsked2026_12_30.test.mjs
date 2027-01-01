// Seminar: "Did you control for caffeine?" is not answered with a no the paper does not contain.
//
// The mode text told the model to word an absent fact as "it was not measured, not part of the work, or not something you
// have". The first two are claims about the study. Measured on the real service, whole conversations: with a paper loaded,
// a yes/no question about something the paper never mentions was answered "No, we didn't ... " in 6 of 20 answers, and the
// claim pass left every one of them as it was. The owner's decision (30 December 2026): the first answer has to be right.
//
//   - The mode text says that an absent fact is unknown, not a no.
//   - A yes/no question about the work carries one line at the question, typed or heard, but only when a word of the
//     question is missing from the documents. A question whose words are all there ("Was the study blinded?") gets none.
//   - Every other mode gets the request it had. NATIVELY_WORK_ASKED_NOTE=0 turns the line off.
//
// String work only, no platform branch: the same on macOS and Windows.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { MODE_POLICIES } = await load('context-intelligence/policies/mode-policy-registry.js');
const { decide } = await load('context-intelligence/orchestration/orchestrator.js');
const { composePrompt } = await load('context-intelligence/generation/prompt-composer.js');
const { workAskedNote, asksWhatTheWorkDid, WORK_ASKED_NOTE } = await load('context-intelligence/generation/workAsked.js');

const PAPER = `# Sleep and recall in students
We tested 64 students at one university for 6 weeks. The group that slept 8 hours recalled 22% more words than the group that slept 6 hours. No gender effect was found. Sleep was measured with a wrist tracker.
## Limits
One university, one age group. The study was not blinded.`;
const SWITCH = 'NATIVELY_WORK_ASKED_NOTE';
const withSwitch = (value, fn) => {
  const before = process.env[SWITCH];
  if (value === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; }
};
const seminar = (question, material = PAPER) => workAskedNote({ question, modeId: 'seminar', material });
const item = (id, sourceType, content) => ({ evidenceId: id, sourceType, sourceId: `s-${id}`, versionId: 'v1', scopeId: 'u1', content, authorityFor: ['DOCUMENT_FACT'], acceptedFor: ['DOCUMENT_FACT'],
  isDirectFact: true, finalScore: 0.9, trustLevel: 'untrusted_reference', documentTitle: `${id}.md`, provenance: sourceType === 'MEETING_TRANSCRIPT' ? 'LIVE_STT' : 'MODE_REFERENCE_FILE', metadata: { wholeDocument: true } });
const doc = (text) => [item('e1', 'REFERENCE_FILE', text)];
const compose = (modeId, question, heard, evidence = []) => composePrompt({
  decision: decide({ requestId: 'r', requestSequence: 1, surface: heard ? 'what_to_answer' : 'manual_chat', modeId, scope: { userId: 'u1' }, sessionId: 's', manualQuestion: question }),
  policy: MODE_POLICIES[modeId], evidence, heardQuestion: heard, typedByUser: !heard, conversationSummary: heard ? `[INTERVIEWER]: ${question}` : undefined,
});

describe('which questions ask what the work did', () => {
  for (const q of ['Did you control for caffeine?', 'And did you ask the students about stress?', 'Was the study registered in advance?', 'Were there any side effects?', 'Have you compared weekdays with weekends?', 'Is the data public?', 'Do you report confidence intervals?', 'Okay, so did anybody drop out?', 'Are the materials online?'])
    test(`yes: ${q}`, () => assert.equal(asksWhatTheWorkDid(q), true));
  for (const q of ['How large was the effect?', 'What was the p-value?', 'Would this hold for older people?', 'Could caffeine explain it?', 'Does caffeine affect memory in general?', 'Is REM sleep the same as deep sleep?', 'Do you think sleep matters more than practice?', 'Can you repeat that?', 'Why did you use a tracker?', '', undefined])
    test(`no: ${q}`, () => assert.equal(asksWhatTheWorkDid(q), false));
});

describe('the line', () => {
  test('a word the paper never mentions brings it', () => withSwitch(undefined, () => {
    for (const q of ['Did you control for caffeine?', 'Did you ask the students about stress?', 'Did you measure naps during the day?', 'Did an ethics board approve it?', 'Did anybody drop out?'])
      assert.equal(seminar(q), WORK_ASKED_NOTE, q);
  }));
  test('a question whose words are all in the paper gets none: the paper answers it', () => withSwitch(undefined, () => {
    for (const q of ['Was the study blinded?', 'Were the students from one university?', 'Was the sleep measured with a tracker?', 'Did you test one age group?'])
      assert.equal(seminar(q), '', q);
  }));
  test('without any document nothing is known, so it comes with every such question', () => withSwitch(undefined, () => {
    assert.equal(seminar('Was the study blinded?', ''), WORK_ASKED_NOTE);
  }));
  test('it tells the model that a stated no is an answer, and never that the paper does not state it', () => {
    assert.match(WORK_ASKED_NOTE, /a stated no included/);
    assert.doesNotMatch(WORK_ASKED_NOTE, /isn't stated|not in the (?:paper|material)/);
  });
  test('not in another mode, not for another kind of question, not with the switch off', () => {
    withSwitch(undefined, () => {
      for (const mode of Object.keys(MODE_POLICIES).filter((m) => m !== 'seminar')) assert.equal(workAskedNote({ question: 'Did you control for caffeine?', modeId: mode, material: PAPER }), '', mode);
      assert.equal(workAskedNote({ question: 'Did you control for caffeine?', modeId: undefined, material: PAPER }), '');
      assert.equal(seminar('How large was the effect?'), '');
    });
    withSwitch('0', () => assert.equal(seminar('Did you control for caffeine?'), ''));
  });
});

describe('the composed request', () => {
  for (const heard of [true, false]) {
    test(`${heard ? 'heard' : 'typed'}: the line stands right under the question, once`, () => withSwitch(undefined, () => {
      const { user } = compose('seminar', 'Did you control for caffeine?', heard, doc(PAPER));
      assert.equal(user.split(WORK_ASKED_NOTE).length, 2, user.slice(user.indexOf('# Question')));
      assert.ok(user.includes(`Did you control for caffeine?${WORK_ASKED_NOTE}`), user.slice(user.indexOf('# Question')));
    }));
    test(`${heard ? 'heard' : 'typed'}: nothing is added when the paper has the words`, () => withSwitch(undefined, () => {
      assert.ok(!compose('seminar', 'Was the study blinded?', heard, doc(PAPER)).user.includes(WORK_ASKED_NOTE));
    }));
  }
  test('an earlier question about the topic does not count as the paper mentioning it', () => withSwitch(undefined, () => {
    const transcript = [item('t1', 'MEETING_TRANSCRIPT', 'ME (typed to the assistant): Did you control for caffeine?')];
    const { user } = compose('seminar', 'Did you control for caffeine?', false, [...doc(PAPER), ...transcript]);
    assert.ok(/<evidence source_type="MEETING_TRANSCRIPT"[\s\S]*caffeine/.test(user), 'the transcript with the earlier question is in the request');
    assert.ok(user.includes(WORK_ASKED_NOTE));
  }));
  test('the other modes get the request they had', () => {
    for (const mode of Object.keys(MODE_POLICIES).filter((m) => m !== 'seminar')) for (const heard of [true, false]) {
      const on = withSwitch(undefined, () => compose(mode, 'Did you control for caffeine?', heard, doc(PAPER)));
      const off = withSwitch('0', () => compose(mode, 'Did you control for caffeine?', heard, doc(PAPER)));
      assert.equal(on.user, off.user, mode); assert.equal(on.system, off.system, mode);
    }
  });
});

describe('the Seminar mode text', () => {
  const built = fs.readFileSync(path.join(dist, 'llm/promptSystem.js'), 'utf8');
  const start = built.indexOf('<active_mode name="seminar">');
  const block = built.slice(start, built.indexOf('</active_mode>', start));
  test('an absent fact is unknown, not a no', () => {
    assert.ok(block.includes('If an on topic fact is absent, it is unknown, not a no:'), block);
    assert.ok(!block.includes('it was not measured, not part of the work'), block);
  });
});
