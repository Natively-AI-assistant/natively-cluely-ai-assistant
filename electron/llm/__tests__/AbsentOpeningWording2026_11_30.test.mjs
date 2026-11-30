// "Have you used X?" about a tool the résumé never names, in Looking for work and Technical Interview: the "no" is
// worded to fit how the question was asked and changes with the tool (owner 2026-11-30: one fixed "I haven't worked
// with X directly." on every such answer read as a template). Picked in code and quoted to the model, so every wording
// is a plain no the stream can show at once. String work only: no platform branches, same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/AbsentOpeningWording2026_11_30.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  absentOpening, absentVerdictOpening, absentVerdictThing, closestLead, denyUnbackedYes, unbackedYesOpening,
} from '../../../dist-electron/electron/llm/experienceQuestion.js';
import { CLOSING_FILLER_RE } from '../../../dist-electron/electron/llm/claimVerifier.js';
import { toolVerdictNotice } from '../../../dist-electron/electron/context-intelligence/generation/prompt-composer.js';
import { ExperienceStreamGate } from '../../../dist-electron/electron/llm/experienceStreamGate.js';

// A made-up record: ShopCache and Brightwave are not real.
const RECORD = 'Built ShopCache, a caching layer in Express on Node, at Brightwave.\nSkills: Node.js, Express, FastAPI, Redis, Docker';
const TOOLS = ['Kafka', 'GraphQL', 'Kubernetes', 'Jenkins', 'Jest', 'Go', 'AWS Lambda', 'Apache Spark', 'Terraform', 'Cassandra', 'Rust', 'Snowflake'];
const SHAPES = [
  (t) => `Have you used ${t}?`, (t) => `Have you worked with ${t}?`, (t) => `How comfortable are you with ${t}?`, (t) => `Do you know ${t}?`,
  (t) => `What's your experience with ${t}?`, (t) => `We use ${t} for everything. Have you worked with it?`, (t) => `Are you familiar with ${t}?`,
  (t) => `Have you run ${t}?`, (t) => `Do you use ${t}?`,
];
const notice = (q) => toolVerdictNotice(q, 'technical-interview', true, RECORD);

describe('the opening follows how the question was asked', () => {
  for (const [q, thing, expected] of [
    ['Have you used Kafka?', 'Kafka', /haven't used Kafka|isn't something I've used/],
    ['Have you worked with Kafka?', 'Kafka', /worked with/],
    ['We use AWS Lambda for everything. Have you worked with it?', 'AWS Lambda', /worked with/],
    ['How comfortable are you with Kubernetes?', 'Kubernetes', /hands-on|not very/],
    ['Do you know GraphQL?', 'GraphQL', /I know (?:what|of) GraphQL|from the outside/],
    ["What's your experience with Go?", 'Go', /hands-on/],
    ['Have you run Jenkins?', 'Jenkins', /run/],
  ]) {
    test(q, () => {
      const opening = absentOpening(q, thing);
      assert.match(opening, expected);
      assert.ok(opening.includes(thing), opening);
    });
  }
  test('what the interviewer said before the question does not pick the wording', () => {
    assert.match(absentOpening('We have a lot of experience with Kafka here. Have you used it?', 'Kafka'), /used/);
  });
  test('nor does a sentence after the question', () => {
    assert.match(absentOpening('We use AWS Lambda for everything. Have you worked with it? Take your time.', 'AWS Lambda'), /worked with/);
  });
});

test('it changes with the tool, and the same tool always gets the same one', () => {
  const openings = new Set(TOOLS.map((t) => absentOpening(`Have you used ${t}?`, t).replace(t, 'X')));
  assert.ok(openings.size >= 3, [...openings].join(' | '));
  const leads = new Set(TOOLS.map(closestLead));
  assert.ok(leads.size >= 3, [...leads].join(' | '));
  for (const t of TOOLS) assert.equal(absentOpening(`Have you used ${t}?`, t), absentOpening(`Have you used ${t}?`, t));
});

describe('every wording is a plain no', () => {
  for (const shape of SHAPES) {
    test(shape('X'), () => {
      for (const t of TOOLS) {
        const q = shape(t);
        const n = notice(q);
        const opening = absentVerdictOpening(n);
        assert.equal(opening, absentOpening(q, absentVerdictThing(n)), q);
        // Read as a no, so the stream shows it as soon as the next sentence starts and the answer is left alone.
        assert.equal(unbackedYesOpening(`${opening} It is a tool.`, n), 'no', opening);
        // Never a wording that says they have, a little.
        assert.doesNotMatch(opening, /\b(?:in production|much|extensively|limited|directly|professionally|a bit|some)\b/i, opening);
        assert.doesNotMatch(opening, CLOSING_FILLER_RE, opening);
        assert.ok(opening.split(/\s+/).length <= 13, opening);
      }
    });
  }
});

describe('the prompt and the code say the same sentence', () => {
  test('the notice quotes the opening and the lead, and no longer the fixed sentence', () => {
    const n = notice('How comfortable are you with Kubernetes?');
    assert.ok(n.includes(`First: "${absentOpening('How comfortable are you with Kubernetes?', 'Kubernetes')}"`), n);
    assert.ok(n.includes(`Third, starting "${closestLead('Kubernetes')}"`), n);
    assert.doesNotMatch(n, /haven't worked with Kubernetes directly/);
  });
  test('a made-up yes is replaced with that same opening', () => {
    for (const t of TOOLS) {
      const q = `How comfortable are you with ${t}?`;
      const n = notice(q);
      const opening = absentVerdictOpening(n);
      const out = denyUnbackedYes(`Yes, I'm comfortable with ${t}. It's a tool for moving data. ${closestLead(t)} the caching layer in ShopCache.`, n);
      assert.equal(out, `${opening} It's a tool for moving data. ${closestLead(t)} the caching layer in ShopCache.`);
    }
  });
  test('a prompt that quoted no opening falls back to the plain sentence', () => {
    const bare = "\n(Checked for you: Kafka is nowhere in the user's record above, so they have not used it.)";
    assert.equal(absentVerdictOpening(bare), '');
    assert.equal(denyUnbackedYes("Yes, I've used Kafka a lot.", bare), "I haven't worked with Kafka directly.");
  });
});

test('the stream shows the new opening sentence by sentence, unchanged', () => {
  for (const shape of SHAPES) {
    const q = shape('Kafka');
    const n = notice(q);
    const opening = absentVerdictOpening(n);
    const answer = `${opening} It's a distributed log for streaming events between services. ${closestLead('Kafka')} the caching layer in ShopCache.`;
    const gate = new ExperienceStreamGate('technical-interview', q, n);
    let shown = '';
    let afterFirst = '';
    for (const word of answer.split(/(?<= )/)) {
      shown += gate.push(word);
      if (!afterFirst && shown) afterFirst = shown;
    }
    shown += gate.flush();
    assert.equal(afterFirst, opening, q);
    assert.equal(shown, answer, q);
    assert.equal(gate.held.size, 0, q);
  }
});
