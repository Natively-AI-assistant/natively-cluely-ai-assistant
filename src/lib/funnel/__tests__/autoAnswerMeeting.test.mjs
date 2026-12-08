// Auto Answer counts on meeting_ended (src/lib/funnel/autoAnswerMeeting.mjs, 2026-12-09).
// Pure counting: no platform branches, so one run covers macOS and Windows alike.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AutoAnswerMeeting, AA_FEEDBACK_WINDOW_MS, AA_MODES, AA_MODELS, aaModeOf, aaModelOf } from '../autoAnswerMeeting.mjs';
import { checkFunnelProps, AUTO_ANSWER_MODES, AUTO_ANSWER_MODELS, FUNNEL_CATALOG } from '../funnelCatalog.mjs';

const cand = (m, id, now, mode = 'technical-interview', model = 'int8') => m.engineEvent({ name: 'auto_answer_candidate', questionId: id }, now, { mode, model });
const fb = (m, id, feedback, now = 0) => m.engineEvent({ name: 'auto_answer_feedback', questionId: id, feedback }, now);
const auto = (m, id, now) => m.engineEvent({ name: 'auto_answer_decision', questionId: id, action: 'auto' }, now);

test('a meeting in which Auto Answer considered nothing adds nothing to meeting_ended', () => {
  const m = new AutoAnswerMeeting();
  m.manualPress(1000, false);
  m.answerShown();
  assert.deepEqual(m.props(), {});
});

test('answers, first words, kept and superseded follow the engine events', () => {
  const m = new AutoAnswerMeeting();
  cand(m, 'q1', 0);
  auto(m, 'q1', 100);
  m.answerShown();
  m.answerShown(); // later tokens of the same answer are not another first word
  fb(m, 'q1', 'kept', 20_200);
  cand(m, 'q2', 30_000);
  auto(m, 'q2', 30_100);
  m.manualPress(35_000, true); // inside the window: the engine reports it as superseded, not a miss
  fb(m, 'q2', 'superseded', 35_000);
  const p = m.props();
  assert.equal(p.aa_candidates, 2);
  assert.equal(p.aa_answers, 2);
  assert.equal(p.aa_shown, 1, 'the press stopped the wait for q2\'s first word');
  assert.equal(p.aa_kept, 1);
  assert.equal(p.aa_superseded, 1);
  assert.equal(p.aa_missed, 0);
  assert.equal(p.aa_replaced, 0);
  assert.equal(p.aa_mode, 'technical_interview');
  assert.equal(p.aa_model, 'int8');
});

test('a manual press with no automatic answer in the window before it is a miss', () => {
  const m = new AutoAnswerMeeting();
  cand(m, 'q1', 0);
  m.engineEvent({ name: 'auto_answer_ignored', questionId: 'q1' }, 500);
  m.manualPress(4000, true);
  auto(m, 'q2', 10_000);
  m.manualPress(10_000 + AA_FEEDBACK_WINDOW_MS + 1, true); // the answer is too old to be the one replaced
  assert.equal(m.props().aa_missed, 2);
});

test('an automatic answer discarded before its first word is never counted as shown', () => {
  const m = new AutoAnswerMeeting();
  cand(m, 'q1', 0);
  auto(m, 'q1', 10);
  m.answerDiscarded();
  m.answerShown(); // a later stream's text is not this answer's first word
  assert.equal(m.props().aa_shown, 0);
});

test('a press with Auto Answer on before it considered anything is a miss, and the meeting reports it', () => {
  const m = new AutoAnswerMeeting();
  m.manualPress(0, true, { mode: 'sales', model: () => 'q4' });
  const p = m.props();
  assert.equal(p.aa_missed, 1);
  assert.equal(p.aa_candidates, 0);
  assert.equal(p.aa_mode, 'sales');
  assert.equal(p.aa_model, 'q4');
  assert.equal(checkFunnelProps('meeting_ended', p).ok, true);
});

test('a run of presses for one silence counts one miss', () => {
  const m = new AutoAnswerMeeting();
  cand(m, 'q1', 0);
  m.manualPress(30_000, true);
  m.manualPress(35_000, true); // pressed again for the same thing
  m.manualPress(70_000, true); // a new silence
  assert.equal(m.props().aa_missed, 2);
});

test('the installed model is looked up once per meeting', () => {
  const m = new AutoAnswerMeeting();
  let calls = 0;
  const model = () => { calls += 1; return 'int8'; };
  for (let i = 0; i < 5; i++) m.engineEvent({ name: 'auto_answer_candidate', questionId: `q${i}` }, i, { mode: 'general', model });
  assert.equal(calls, 1);
  assert.equal(m.props().aa_model, 'int8');
});

test('a press after Auto Answer was turned off mid-meeting is not a miss', () => {
  const m = new AutoAnswerMeeting();
  cand(m, 'q1', 0);
  m.manualPress(60_000, false);
  assert.equal(m.props().aa_missed, 0);
});

test('an automatic answer replaced by the next one counts as replaced; feedback for it afterwards counts nothing', () => {
  const m = new AutoAnswerMeeting();
  cand(m, 'q1', 0);
  auto(m, 'q1', 10);
  cand(m, 'q2', 5000);
  auto(m, 'q2', 6000);   // q1's window was still open
  fb(m, 'q1', 'kept');   // a late report for the replaced answer
  fb(m, 'q2', 'kept');
  auto(m, 'q3', 40_000); // q2's window had closed: nothing replaced
  const p = m.props();
  assert.equal(p.aa_answers, 3);
  assert.equal(p.aa_replaced, 1);
  assert.equal(p.aa_kept, 1);
});

test('judge failures and on-device decisions are counted; shadow decisions are not', () => {
  const m = new AutoAnswerMeeting();
  cand(m, 'q1', 0);
  for (const o of ['timeout', 'error', 'unparseable', 'verdict', 'stale', 'held_applied']) {
    m.engineEvent({ name: 'auto_answer_judged', questionId: 'q1', judgeOutcome: o }, 10);
  }
  m.deciderEvent({ decisionMode: 'on', decisionBackend: 'local', decisionAction: 'answer', escalated: false });
  m.deciderEvent({ decisionMode: 'on', decisionBackend: 'local', decisionAction: 'silent', escalated: false });
  m.deciderEvent({ decisionMode: 'on', decisionBackend: 'local', decisionAction: 'wait', escalated: false });
  m.deciderEvent({ decisionMode: 'on', decisionBackend: 'local', decisionAction: 'escalate', escalated: true });
  m.deciderEvent({ decisionMode: 'on', decisionBackend: 'none', decisionAction: 'escalate', escalated: true });
  m.deciderEvent({ decisionMode: 'shadow', decisionBackend: 'local', decisionAction: 'answer', escalated: false });
  const p = m.props();
  assert.equal(p.aa_judge_failed, 3);
  assert.equal(p.aa_on_device_answer, 1);
  assert.equal(p.aa_on_device_quiet, 2);
  assert.equal(p.aa_escalated, 2);
});

test('a candidate reported twice counts once; reset starts a fresh meeting', () => {
  const m = new AutoAnswerMeeting();
  cand(m, 'q1', 0);
  cand(m, 'q1', 5);
  assert.equal(m.props().aa_candidates, 1);
  m.reset();
  assert.deepEqual(m.props(), {});
});

test('modes: template ids map to catalogue values, user modes are custom, nothing is none', () => {
  assert.equal(aaModeOf('looking-for-work'), 'looking_for_work');
  assert.equal(aaModeOf('call-center'), 'call_center');
  assert.equal(aaModeOf('general'), 'general');
  assert.equal(aaModeOf('custom:sales'), 'custom');
  assert.equal(aaModeOf('some-future-template'), 'custom');
  assert.equal(aaModeOf(null), 'none');
  assert.equal(aaModeOf(''), 'none');
  assert.equal(AA_MODES, AUTO_ANSWER_MODES);
});

test('model builds: int8 and q4 as they are, nothing installed is none, an unknown build is other; the first candidate decides', () => {
  assert.equal(aaModelOf('int8'), 'int8');
  assert.equal(aaModelOf('q4'), 'q4');
  assert.equal(aaModelOf(null), 'none');
  assert.equal(aaModelOf('fp16'), 'other');
  assert.equal(AA_MODELS, AUTO_ANSWER_MODELS);
  const m = new AutoAnswerMeeting();
  cand(m, 'q1', 0, 'general', null);
  cand(m, 'q2', 1, 'general', 'int8'); // installed mid-meeting: the meeting ran without it
  assert.equal(m.props().aa_model, 'none');
});

test('malformed events are ignored, never thrown', () => {
  const m = new AutoAnswerMeeting();
  assert.doesNotThrow(() => {
    m.engineEvent(null, 0);
    m.engineEvent(/** @type {any} */ ('x'), 0);
    m.engineEvent({ name: 'auto_answer_candidate' }, 0);
    m.deciderEvent(null);
  });
  assert.deepEqual(m.props(), {});
});

test('every props set the module can produce passes the funnel validator, merged into a meeting_ended', () => {
  for (const mode of ['technical-interview', 'custom:general', null, 'general', 'seminar']) {
    const m = new AutoAnswerMeeting();
    cand(m, 'q1', 0, mode);
    auto(m, 'q1', 10);
    m.answerShown();
    m.engineEvent({ name: 'auto_answer_judged', questionId: 'q1', judgeOutcome: 'timeout' }, 20);
    m.deciderEvent({ decisionMode: 'on', decisionBackend: 'local', decisionAction: 'escalate', escalated: true });
    m.manualPress(60_000, true);
    const props = { minutes: 12, first: false, answers: 3, ...m.props() };
    const verdict = checkFunnelProps('meeting_ended', props);
    assert.equal(verdict.ok, true, `${mode}: ${verdict.error}`);
    assert.deepEqual(verdict.props, props, 'nothing dropped');
  }
});

test('worst case: a meeting_ended with every catalogue field at its largest passes the validator', () => {
  const props = {};
  for (const [k, rule] of Object.entries(FUNNEL_CATALOG.meeting_ended)) {
    props[k] = rule === 'int' ? 10_000_000 : rule === 'bool' ? true : rule[rule.length - 1];
  }
  const verdict = checkFunnelProps('meeting_ended', props);
  assert.equal(verdict.ok, true, verdict.error);
});
