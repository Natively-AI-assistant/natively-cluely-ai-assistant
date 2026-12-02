// What PR #827 left open (2026-11-30): "Do you know John?" was answered as a tool question; "Have you, uh, used
// GraphQL?" lost its verdict because the cleaner left "Have you, used GraphQL?"; a closing sentence holding a figure
// ("...in eight months") was dropped as filler. (The long job description is covered in ProfileHandedOverWhole.)
// String work only: no platform branches, same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/ExperienceLeftovers2026_11_30.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const eq = require(path.join(DIST, 'llm/experienceQuestion.js'));
const cv = require(path.join(DIST, 'llm/claimVerifier.js'));
const gateMod = require(path.join(DIST, 'llm/experienceStreamGate.js'));
const composer = require(path.join(DIST, 'context-intelligence/generation/prompt-composer.js'));
const { cleanUtterance } = require(path.join(DIST, 'context-intelligence/question/question-resolver.js'));
const { decide } = require(path.join(DIST, 'context-intelligence/orchestration/orchestrator.js'));

// A made-up record.
const RECORD = 'Built ShopCache, a caching layer in Express on Node, at Brightwave.\nSkills: Node.js, Express, Redis, Docker';
const notice = (q, mode = 'technical-interview') => composer.personalCommitmentNotice(q, mode, true, false, true, true);

describe('"do you know" a person is not a tool question', () => {
  for (const q of ['Do you know John?', 'Do you know Sarah Chen?', 'Do you know Priya at Orbitly?']) {
    test(q, () => {
      // "...at Orbitly" is not read as an experience question at all; the two bare names are read as a person.
      if (!/ at /.test(q)) assert.equal(eq.asksAboutPerson(q), true);
      assert.equal(eq.isToolExperienceQuestion(q), false);
      assert.equal(eq.toolRecordVerdict(q, RECORD), null);
      assert.equal(composer.toolVerdictNotice(q, 'technical-interview', true, RECORD), '');
      assert.doesNotMatch(notice(q), /asks whether the user has done something/);
    });
  }
  test('a tool under "do you know" still is: written like one, or a known one', () => {
    for (const [q, kind] of [
      ['Do you know Kafka?', 'absent'], ['Do you know GraphQL?', 'absent'], ['Do you know AWS?', 'absent'], ['Do you know C#?', 'absent'],
      ['Do you know Apache Spark?', 'absent'], ['Do you know Terraform?', 'absent'], ['Do you know Redis?', 'listed'], ['Do you know Docker?', 'listed'],
    ]) {
      assert.equal(eq.asksAboutPerson(q), false, q);
      assert.equal(eq.toolRecordVerdict(q, RECORD)?.verdict, kind, q);
      assert.match(notice(q), /asks whether the user has done something/, q);
    }
  });
  test('"have you used X?" needs no such check', () => {
    assert.equal(eq.asksAboutPerson('Have you used Elm?'), false);
    assert.equal(eq.toolRecordVerdict('Have you used Elm?', RECORD)?.verdict, 'absent');
  });
});

describe('a hesitation set off by commas goes with its commas', () => {
  for (const [heard, clean] of [
    ['Have you, uh, used GraphQL?', 'Have you used GraphQL?'], ['Do you, um, know GraphQL?', 'Do you know GraphQL?'],
    ['What, uh, is the SLA?', 'What is the SLA?'], ['So, um, why did you pick Redis?', 'So why did you pick Redis?'],
  ]) {
    test(heard, () => assert.equal(cleanUtterance(heard), clean));
  }
  test('the question then gets its verdict in the interview modes', () => {
    const d = decide({ requestId: 'r', requestSequence: 1, surface: 'what-to-answer', modeId: 'technical-interview', scope: { userId: 'u1', sessionId: 's' }, sessionId: 's', transcriptQuestion: 'Have you, uh, used GraphQL?' });
    assert.equal(d.resolvedQuestion, 'Have you used GraphQL?');
    assert.match(d.questionTypes.join('+'), /PERSONAL_EXPERIENCE/);
    assert.match(composer.toolVerdictNotice(d.resolvedQuestion, 'technical-interview', true, RECORD), /GraphQL is nowhere in the user's record/);
  });
});

describe('a closing sentence with a figure in it is kept', () => {
  const q = 'Have you used Kafka?';
  test('figures stay, plain filler goes', () => {
    const kept = [
      'Yes, I ran Kafka consumers at Brightwave for about a year on the event stream. I\'m a quick learner and moved from intern to owning the kiosk backend in eight months.',
      'Yes, I ran Kafka consumers at Brightwave for about a year on the event stream. Streaming is familiar ground for me after two years of it.',
      'Yes, I ran Kafka consumers at Brightwave for about a year on the event stream. I picked it up quickly, in 3 weeks.',
    ];
    for (const a of kept) assert.equal(cv.dropClosingFiller(q, a), a, a);
    const dropped = 'Yes, I ran Kafka consumers at Brightwave for about a year on the event stream. I\'d pick up the rest quickly.';
    assert.equal(cv.dropClosingFiller(q, dropped), 'Yes, I ran Kafka consumers at Brightwave for about a year on the event stream.');
  });
  test('the stream holds by the same test: a kept sentence is shown, and nothing shown is taken back', () => {
    const material = `${RECORD}\n# Question\n${q}${composer.toolVerdictNotice(q, 'technical-interview', true, `${RECORD}\n- Ran Kafka consumers at Brightwave.`)}`;
    assert.ok(eq.verdictNoticeOf(material), 'a verdict is in the prompt');
    for (const a of [
      'Yes, I ran Kafka consumers at Brightwave on the event stream. I\'m a quick learner and owned the kiosk backend in eight months. That covers it.',
      'Yes, I ran Kafka consumers at Brightwave on the event stream for a long stretch. I\'d pick up the rest quickly.',
    ]) {
      const final = gateMod.cleanExperienceAnswer('', a, material);
      const gate = new gateMod.ExperienceStreamGate('technical-interview', q, material);
      let shown = '';
      for (const w of a.split(/(?<= )/)) { shown += gate.push(w); assert.ok(final.startsWith(shown), shown); }
      assert.equal(shown + gate.flush(), final);
    }
  });
});
