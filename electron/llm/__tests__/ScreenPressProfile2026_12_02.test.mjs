/**
 * A screenshot press whose spoken question gave way still reads the résumé and
 * the job description (owner, 2026-12-02).
 *
 * screenPressQuestion.ts lets an answered question step aside for a screenshot
 * the user attached. The press then had no question at all, and the résumé layer
 * refuses an empty question: in Looking for work, with a résumé loaded, a slide
 * of the team's stack pressed after "why are you a good fit?" came back as three
 * generic questions to ask, where the same press with the question kept tied the
 * candidate's own work to the slide.
 *
 * Now such a press asks the résumé layer a question of its own about the screen.
 * The answered question stays out of it.
 *
 * Run: npm run build:electron && ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron --test electron/llm/__tests__/ScreenPressProfile2026_12_02.test.mjs
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const dist = path.resolve(__dirname, '../../../dist-electron/electron');
const screenPress = await import(pathToFileURL(path.join(dist, 'llm/screenPressQuestion.js')).href);
const { SCREEN_PRESS_ASK, screenPressLookupAsk } = screenPress;

// Made-up profile.
const RESUME = [
  '# Alex Rivera', 'Senior Software Engineer', '', '## Experience', '',
  '**Brightline Logistics** · Senior Software Engineer · 2022 to now',
  '- Led the move of the checkout service to a new payments provider (6 engineers).',
  '- Rebuilt the release as a staged rollout behind feature flags; checkout errors dropped 62% over the next quarter.',
  '', '**Fernway Health** · Software Engineer · 2019 to 2022',
  '- Built the appointment booking API used by 1.2 million patients.',
  '', '## Skills', 'TypeScript, Go, PostgreSQL, Kafka, AWS',
].join('\n');
const JD = 'Senior Backend Engineer, Northwind Freight\n\nRequirements:\n- Strong Go, and experience running services on Kubernetes\n- PostgreSQL at scale\n- Event streaming with Kafka';
const profile = () => ({
  activeResume: { id: 'res-1', raw_text: RESUME, structured_data: { identity: { name: 'Alex Rivera' }, skills: ['TypeScript', 'Go', 'PostgreSQL', 'Kafka', 'AWS'], experience: [{ company: 'Brightline Logistics', role: 'Senior Software Engineer', start_date: '2022-01' }] } },
  activeJD: { id: 'jd-1', raw_text: JD, structured_data: { title: 'Senior Backend Engineer', company: 'Northwind Freight', requirements: ['Go', 'Kubernetes', 'PostgreSQL', 'Kafka'] } },
  isKnowledgeMode: () => true,
});

const FIT = 'Why do you think you are a good fit for this role?';
const FIT_ANSWER = 'I have spent the last few years on backend services, and Go, PostgreSQL and Kafka are all things I work in.';
const SHOT = path.join(dist, 'not-read-by-this-test.png');

/**
 * The real engine and session, a mode by template, and the profile the résumé layer collects for itself.
 * `presses`: each is one What to Answer press (`heard`: a line the interviewer says just before it); the last one's dispatched prompt is returned.
 */
async function run({ mode = 'looking-for-work', withProfile = true, heard = FIT, answer = FIT_ANSWER, presses = [{ image: SHOT }] }) {
  const { IntelligenceEngine } = await import(pathToFileURL(path.join(dist, 'IntelligenceEngine.js')).href);
  const { SessionTracker } = require(path.join(dist, 'SessionTracker.js'));
  const orchestrator = withProfile ? profile() : null;
  const dispatched = [];
  const record = (args) => dispatched.push({ user: String(args[0] ?? ''), system: String(args[3] ?? ''), images: args[1] });
  const helper = new Proxy({}, {
    get(_, prop) {
      if (prop === 'streamChat') return (...args) => { record(args); return (async function* () { yield 'stub answer.'; })(); };
      if (prop === 'streamChatWithOutcome') return (...args) => { record(args); return { stream: (async function* () { yield 'stub answer.'; })(), outcome: { truncated: false } }; };
      if (prop === 'fitContextForCurrentModel') return (s) => s;
      if (prop === 'canUseLocalFallback' || prop === 'isUsingOllama') return () => false;
      if (prop === 'getCurrentModel' || prop === 'getSelectedModel' || prop === 'getModelId') return () => 'test-model';
      if (prop === 'getCapabilities') return () => ({ outputBudgetTokens: 2000, supportsVision: true, supportsStreaming: true });
      if (prop === 'getPromptTier') return () => 'standard';
      if (prop === 'getKnowledgeOrchestrator') return () => orchestrator;
      if (prop === 'then' || prop === 'textTurn' || prop === 'performanceIdentity') return undefined;
      return () => undefined;
    },
  });
  // The résumé layer's question chain is per process, keyed by session: each run starts with none.
  require(path.join(dist, 'context-intelligence/question/conversation-state-store.js')).clearConversationState();
  const session = new SessionTracker();
  const engine = new IntelligenceEngine(helper, session);
  if (mode !== 'general') engine.getActiveModeInfo = () => ({ id: `mode_test_${mode}`, templateType: mode, name: mode, isCustom: false });
  if (heard) session.handleTranscript({ speaker: 'interviewer', text: heard, timestamp: Date.now() - 7000, final: true });
  if (heard && answer) session.addAssistantMessage(answer, undefined, 'what_to_answer');
  const logs = [];
  const quiet = console.log; const quietWarn = console.warn;
  console.log = (...a) => { logs.push(a.map((x) => (typeof x === 'string' ? x : '')).join(' ')); }; console.warn = () => {};
  let last = 0;
  try {
    for (const p of presses) {
      // An answer on record is older than the press that follows it; in one tick they share a millisecond.
      await new Promise((r) => setTimeout(r, 5));
      last = dispatched.length;
      if (p.heard) { session.handleTranscript({ speaker: 'interviewer', text: p.heard, timestamp: Date.now(), final: true }); await new Promise((r) => setTimeout(r, 5)); }
      await engine.runWhatShouldISay(undefined, 0.8, p.image ? [p.image] : undefined, {
        skipCooldown: true, forceFresh: true, ...(p.image ? { screenFromImage: true } : {}),
        ...(p.instruction ? { promptInstruction: p.instruction } : {}),
      });
    }
  } finally { console.log = quiet; console.warn = quietWarn; }
  assert.ok(dispatched.length > last, 'the last press did not reach the model');
  const d = dispatched[last];
  const whole = `${d.system}\n${d.user}`;
  const at = d.user.lastIndexOf('# Question');
  return {
    whole,
    question: at >= 0 ? d.user.slice(at, at + 600) : '',
    resume: (whole.match(/source_type="RESUME"/g) || []).length,
    jd: (whole.match(/source_type="JOB_DESCRIPTION"/g) || []).length,
    gaveWay: logs.some((l) => l.includes('already has its answer')),
  };
}

describe('what the résumé layer is asked on such a press', () => {
  test('an ask about the screen when the question gave way and a profile is loaded', () => {
    assert.equal(typeof SCREEN_PRESS_ASK, 'string');
    assert.ok(SCREEN_PRESS_ASK.trim().length > 10);
    assert.match(SCREEN_PRESS_ASK, /screen/i);
    assert.equal(screenPressLookupAsk({ gaveWay: true, profileMode: true, profileReadable: true, profileDocs: 2 }), SCREEN_PRESS_ASK);
  });
  test('nothing when no question gave way', () => {
    assert.equal(screenPressLookupAsk({ gaveWay: false, profileMode: true, profileReadable: true, profileDocs: 2 }), '');
  });
  test('nothing in a mode that does not read the profile', () => {
    assert.equal(screenPressLookupAsk({ gaveWay: true, profileMode: false, profileReadable: true, profileDocs: 2 }), '');
  });
  test('nothing when the profile may not be read, or none is loaded', () => {
    assert.equal(screenPressLookupAsk({ gaveWay: true, profileMode: true, profileReadable: false, profileDocs: 2 }), '');
    assert.equal(screenPressLookupAsk({ gaveWay: true, profileMode: true, profileReadable: true, profileDocs: 0 }), '');
  });
  test('nothing when the press carries its own instruction (a custom screenshot prompt, an action card)', () => {
    assert.equal(screenPressLookupAsk({ gaveWay: true, profileMode: true, profileReadable: true, profileDocs: 2, ownInstruction: 'Translate this to German' }), '');
    assert.equal(screenPressLookupAsk({ gaveWay: true, profileMode: true, profileReadable: true, profileDocs: 2, ownInstruction: '   ' }), SCREEN_PRESS_ASK);
  });
});

describe('Looking for work, résumé and job description loaded, answered question, then a screenshot', () => {
  test('the prompt carries the résumé and the job description', async () => {
    const r = await run({});
    assert.equal(r.gaveWay, true, 'the answered question stepped aside');
    assert.ok(r.resume >= 1, 'résumé evidence in the prompt');
    assert.ok(r.jd >= 1, 'job description evidence in the prompt');
    assert.match(r.whole, /Brightline/);
  });
  test('the answered question is not the question, and the ask is not labelled as speech', async () => {
    const r = await run({});
    assert.ok(r.question.includes(SCREEN_PRESS_ASK), r.question);
    assert.ok(!r.question.includes(FIT), 'the answered question is back in the question block');
    assert.doesNotMatch(r.question, /Said aloud by|Asked aloud by/);
  });
  test('the previous exchange is not folded back into the ask', async () => {
    // First press answers the heard question through the résumé layer, which records it as the previous question.
    const r = await run({ answer: '', presses: [{}, { image: SHOT }] });
    assert.equal(r.gaveWay, true);
    assert.ok(r.question.includes(SCREEN_PRESS_ASK), r.question);
    assert.ok(!r.question.includes(FIT), r.question);
    assert.doesNotMatch(r.question, /referring to|follow-up to/);
  });
  test('the next heard question is not read as a follow-up to the ask', async () => {
    const next = 'Why did you do it that way?';
    const r = await run({ presses: [{ image: SHOT }, { heard: next }] });
    assert.ok(r.question.includes(next), r.question);
    assert.ok(!r.question.includes(SCREEN_PRESS_ASK), r.question);
  });
});

describe('presses this does not touch', () => {
  test('no profile loaded: the press goes out as before, with no question block', async () => {
    const r = await run({ withProfile: false });
    assert.equal(r.gaveWay, true);
    assert.equal(r.question, '');
    assert.equal(r.resume, 0);
  });
  test('General mode with a profile on the device: no question block, no résumé', async () => {
    const r = await run({ mode: 'general' });
    assert.equal(r.gaveWay, true);
    assert.equal(r.question, '');
    assert.equal(r.resume, 0);
  });
  test('a press with a custom screenshot prompt: that prompt still reaches the model, and no ask replaces it', async () => {
    const r = await run({ presses: [{ image: SHOT, instruction: 'Translate this to German' }] });
    assert.equal(r.gaveWay, true);
    assert.match(r.whole, /Translate this to German/);
    assert.ok(!r.whole.includes(SCREEN_PRESS_ASK));
  });
  test('a question that has no answer yet keeps the press', async () => {
    const r = await run({ answer: '' });
    assert.equal(r.gaveWay, false);
    assert.ok(r.question.includes(FIT));
    assert.ok(!r.question.includes(SCREEN_PRESS_ASK));
  });
});

describe('the résumé layer does not resolve a standalone question against the session', () => {
  const ci = (rel) => pathToFileURL(path.join(dist, 'context-intelligence', rel)).href;
  const ask = async (sessionId, extra) => {
    const { orchestrate } = await import(ci('orchestration/orchestrator.js'));
    const scope = { userId: 'local', sessionId };
    const base = { surface: 'what-to-answer', modeId: 'looking-for-work', scope, sessionId };
    await orchestrate({ ...base, requestId: 'r1', requestSequence: 1, transcriptQuestion: 'Tell me about the Kafka migration.' });
    const second = await orchestrate({ ...base, requestId: 'r2', requestSequence: 2, manualQuestion: 'Why?', ...extra });
    return second.trace.resolvedQuestion;
  };
  test('a bare follow-up is normally rewritten with the previous question', async () => {
    assert.match(await ask('screen-press-standalone-a', {}), /Why\? \(referring to: Kafka\)/);
  });
  test('standaloneQuestion leaves it as it was asked', async () => {
    assert.equal(await ask('screen-press-standalone-b', { standaloneQuestion: true }), 'Why?');
  });
});

describe('wiring', () => {
  const engineSrc = fs.readFileSync(path.resolve(__dirname, '../../IntelligenceEngine.ts'), 'utf8');
  test('the same ask decides that the résumé layer composes and is the question it is given', () => {
    assert.match(engineSrc, /lastInterviewerTurn \|\| screenPressAsk \|\| ''\)\.trim\(\)\.length > 0/);
    assert.match(engineSrc, /question: String\(wtaTurnQuestion \|\| screenPressAsk \|\| ''\)/);
  });
  test('the ask is the app\'s own: not speech, not a follow-up, not resolved against the session', () => {
    assert.match(engineSrc, /standaloneQuestion: askedByApp/);
    assert.match(engineSrc, /questionSpeaker: askedByApp \? 'app'/);
    assert.match(engineSrc, /isFollowUp: askedByApp \? false : extractedQuestion\.isFollowUp/);
  });
});
