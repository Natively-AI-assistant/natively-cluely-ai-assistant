// 2026-12-09. The funnel's Auto Answer counts (src/lib/funnel/autoAnswerMeeting.mjs)
// fed by the REAL engine (SimpleAutoAnswer, fake clock, fake judge), next to the
// Pro usage rows (AutoAnswerUsageTelemetry) fed by the same events: the two must
// agree on what they both count, and the funnel adds the miss the usage rows
// cannot see. Needs a built dist-electron (npm run build:electron). Pure: no
// platform branches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const require = createRequire(import.meta.url);
const AA = path.join(ROOT, 'dist-electron/premium/electron/autoAnswer');
const { SimpleAutoAnswerEngine, STABILITY_MS, FEEDBACK_WINDOW_MS } = require(path.join(AA, 'SimpleAutoAnswer.js'));
const { AutoAnswerUsageTelemetry } = require(path.join(AA, 'AutoAnswerUsageTelemetry.js'));
const { FakeClock } = await import(pathToFileURL(path.join(ROOT, 'premium/electron/autoAnswer/__tests__/fakeClock.mjs')).href);
const { AutoAnswerMeeting, AA_FEEDBACK_WINDOW_MS } = await import(pathToFileURL(path.join(ROOT, 'src/lib/funnel/autoAnswerMeeting.mjs')).href);

const flush = () => new Promise((r) => setImmediate(r));
const YES = () => JSON.stringify({ is_ask: true, directed_at_user: true, complete: true, act: 'question', answerability: 0.95, question_text: null });
const NO = JSON.stringify({ is_ask: false, directed_at_user: false, complete: true, act: 'statement', answerability: 0, question_text: null });

function rig() {
  const clock = new FakeClock();
  const rows = [];
  const funnel = new AutoAnswerMeeting();
  const usage = new AutoAnswerUsageTelemetry({
    sink: (row) => rows.push(row), mode: () => 'technical-interview', answerModel: () => null,
    now: () => clock.now(), newId: (() => { let n = 0; return () => `id-${++n}`; })(),
  });
  const state = { streaming: false, turns: [] };
  const host = {
    isEnabled: () => true, isMeetingActive: () => true, meetingGeneration: () => 1,
    engineAccepting: () => true, answerStreamActive: () => state.streaming,
    recentTurns: () => state.turns,
    dispatch: () => { state.streaming = true; },
    offer: () => {}, cancelAutomaticAnswer: () => true, log: () => {}, logContent: () => {},
    // The same hook main.ts wires: the Pro usage rows, then the funnel counter.
    telemetry: (e) => {
      usage.observe(e);
      funnel.engineEvent(e, clock.now(), e.name === 'auto_answer_candidate' ? { mode: 'technical-interview', model: 'int8' } : undefined);
    },
    judgeCandidate: async (req) => (/\?\s*$/.test(req.candidateText.trim()) ? YES() : NO),
  };
  const engine = new SimpleAutoAnswerEngine(host, clock);
  usage.meetingStarted();
  engine.onMeetingStart();
  const say = (text) => {
    state.turns.push({ role: 'interviewer', text, timestamp: clock.now() });
    engine.ingest({ speaker: 'interviewer', text, final: true, timestamp: clock.now(), origin: 'stt' });
  };
  const advance = async (ms) => { let left = ms; while (left > 0) { const s = Math.min(100, left); clock.advance(s); left -= s; await flush(); await flush(); } };
  const press = () => { funnel.manualPress(clock.now(), true); usage.stopAwaitingAnswer(); engine.onManualAnswerStarted({ answersHeardSpeech: true }); };
  const answerDone = () => { state.streaming = false; };
  return { clock, rows, funnel, usage, say, advance, press, answerDone };
}

test('the window the funnel uses is the engine\'s own', () => {
  assert.equal(AA_FEEDBACK_WINDOW_MS, FEEDBACK_WINDOW_MS);
});

test('real engine: kept, superseded, silent and a miss; the funnel agrees with the Pro usage row', async () => {
  const r = rig();
  // 1. An ask the engine answers, left alone past the window: kept.
  r.say('Why did you choose PostgreSQL over the alternatives here?');
  await r.advance(STABILITY_MS + 300);
  r.answerDone();
  await r.advance(FEEDBACK_WINDOW_MS + 500);
  // 2. An ask it answers, then the user presses within the window: superseded.
  r.say('How would you shard that database once it outgrows one machine?');
  await r.advance(STABILITY_MS + 300);
  r.answerDone();
  await r.advance(3000);
  r.press();
  await r.advance(FEEDBACK_WINDOW_MS + 500);
  // 3. A statement it stays silent on, then the user presses for it anyway: a miss.
  r.say('So this is the dashboard the operations team looks at every morning.');
  await r.advance(STABILITY_MS + 300);
  r.press();
  await r.advance(500);

  r.usage.meetingEnded();
  const meeting = r.rows.find((x) => x.metadata?.op === 'auto_answer_meeting');
  assert.ok(meeting, 'the Pro usage meeting row was written');
  const p = r.funnel.props();
  assert.equal(p.aa_candidates, meeting.reported_count, 'candidates agree');
  assert.equal(p.aa_answers, meeting.metadata.answered, 'answers agree');
  assert.equal(p.aa_kept, meeting.metadata.kept, 'kept agrees');
  assert.equal(p.aa_superseded, meeting.metadata.superseded, 'superseded agrees');
  assert.equal(p.aa_answers, 2);
  assert.equal(p.aa_kept, 1);
  assert.equal(p.aa_superseded, 1);
  assert.equal(p.aa_missed, 1, 'the press for the statement it stayed silent on');
  assert.equal(p.aa_replaced, 0);
});

test('real engine: the next automatic answer inside the window closes the first with no feedback; the funnel counts it as replaced', async () => {
  const r = rig();
  r.say('Why did you choose PostgreSQL over the alternatives here?');
  await r.advance(STABILITY_MS + 300);
  r.answerDone();
  await r.advance(2000);
  r.say('And how did you handle migrations when the schema changed?');
  await r.advance(STABILITY_MS + 300);
  r.answerDone();
  await r.advance(FEEDBACK_WINDOW_MS + 500);
  r.usage.meetingEnded();
  const meeting = r.rows.find((x) => x.metadata?.op === 'auto_answer_meeting');
  const p = r.funnel.props();
  assert.equal(p.aa_answers, 2);
  assert.equal(p.aa_answers, meeting.metadata.answered, 'answers agree');
  assert.equal(p.aa_kept, meeting.metadata.kept, 'kept agrees');
  assert.equal(p.aa_kept, 1, 'the second answer');
  assert.equal(p.aa_replaced, 1, 'the first answer: the engine reported no feedback for it');
  assert.equal(p.aa_missed, 0);
});
