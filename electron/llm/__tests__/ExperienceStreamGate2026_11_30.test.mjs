// "Have you used X?" in Looking for work and Technical Interview: the answer is cleaned before it is shown, never
// after (owner 2026-11-30: text that changes on screen after it was shown is bad to read from in an interview).
//
// The three in-code cleanups (a made-up yes, the closing filler, work tied to a listed-only tool) ran on the finished
// answer, after it had streamed to the screen, so the user saw the text swap. ExperienceStreamGate applies them to the
// stream: a sentence is shown once it has ended and nothing could still change it. Replayed over 788 saved live
// answers in three chunkings each (2,364 streams, 139 of them answers the cleanups change): what was shown was never
// taken back and always ended as the cleaned answer. Fictional names. String work only: same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/ExperienceStreamGate2026_11_30.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExperienceStreamGate, cleanExperienceAnswer, EXPERIENCE_GATE_MAX_SENTENCE_CHARS } from '../../../dist-electron/electron/llm/experienceStreamGate.js';
import { absentVerdictOpening, denyUnbackedYes, dropUnlinkedWork, unbackedYesOpening } from '../../../dist-electron/electron/llm/experienceQuestion.js';
import { dropClosingFiller } from '../../../dist-electron/electron/llm/claimVerifier.js';
import { toolVerdictNotice } from '../../../dist-electron/electron/context-intelligence/generation/prompt-composer.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESUME = `# Sam Okafor

## Experience

### Full Stack Engineer Intern — Brightwave Robotics
- Owned product engineering for an AI Self-Service Kiosk for retail stores.
- Built a Python/FastAPI backend to process voice and touch inputs with sub-100ms latency.

### Software Engineer Intern — Orbitly AI
- Engineered a real-time pixel-streaming pipeline on AWS EC2.

## Projects

### ShopCache – High-Performance E-Commerce Engine
- Built a scalable e-commerce backend with Redis caching.
- **Tools:** React, Node.js, Express, MongoDB, Redis, Stripe.

## Technologies

### Backend & Systems
Node.js, Express, FastAPI, REST APIs, WebSockets, Redis, MongoDB, SQLite, Docker`;
const MODE = 'technical-interview';
// The answer's user message as the engine sees it: the résumé, then the question with the composer's own notice.
const prompt = (q, mode = MODE) => `${RESUME}\n# Question\n${q}${toolVerdictNotice(q, mode, true, RESUME)}`;

/** Every way a stream may be cut: one character at a time, by word, and in seeded random pieces. */
function chunkings(text) {
  let seed = 11;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const random = (max) => { const out = []; for (let i = 0; i < text.length;) { const n = 1 + Math.floor(rnd() * max); out.push(text.slice(i, i + n)); i += n; } return out; };
  return [[...text], text.match(/\s*\S+\s*/g) ?? [text], random(5), random(30), [text]];
}

/** Streams `answer` through a gate; returns what was on screen after every chunk, and at the end. */
function stream(q, answer, chunks, mode = MODE) {
  const gate = new ExperienceStreamGate(mode, q, prompt(q, mode));
  const seen = [];
  let shown = '';
  for (const c of chunks) { shown += gate.push(c); seen.push(shown); }
  shown += gate.flush();
  return { gate, seen, shown };
}

const CASES = [
  // [question, the model's answer, what is on screen at the end]
  ['Have you used Kafka?', "I haven't worked with Kafka directly. It's a distributed log for streaming events between services. The closest I've done is the real-time pixel-streaming pipeline at Orbitly.", null],
  ['Do you know GraphQL?', "Yes, I've worked with GraphQL on the client side, wiring React frontends to it. GraphQL is a query language where the client asks for exactly the fields it needs. The closest I've done is REST with Node and FastAPI. What does your schema look like?",
    "{NO} GraphQL is a query language where the client asks for exactly the fields it needs. The closest I've done is REST with Node and FastAPI."],
  ['Have you used Jest?', "Yes, I've worked with Jest, mostly unit and integration tests on the React and Node side. Testing is something I care about.\n[[GIST]] Yes, Jest for unit tests",
    "{NO}"],
  ['Do you know GraphQL?', "I haven't worked with GraphQL directly. It's a query language where the client asks for exactly the fields it needs from one endpoint. My API work has been REST with Node, Express and FastAPI, so the schema and resolver model is new territory I'd pick up quickly.",
    "I haven't worked with GraphQL directly. It's a query language where the client asks for exactly the fields it needs from one endpoint. My API work has been REST with Node, Express and FastAPI."],
  ['Have you used Jenkins?', "I haven't worked with Jenkins directly. It's a CI server for automating build, test and deploy pipelines. The closest I've done is shipping ShopCache's releases myself. That's the honest answer on Jenkins.\n[[GIST]] No Jenkins, shipped by hand",
    "I haven't worked with Jenkins directly. It's a CI server for automating build, test and deploy pipelines. The closest I've done is shipping ShopCache's releases myself.\n[[GIST]] No Jenkins, shipped by hand"],
  ['Have you used Docker?', "Yes, I use Docker. I mostly use it to package and run services in consistent containers. I containerized the FastAPI backend for the Brightwave kiosk.",
    'Yes, I use Docker. I mostly use it to package and run services in consistent containers.'],
  ['Have you used Docker?', "Yes, I have. Docker's on my stack, mostly for packaging and running the backend services I've built, like the FastAPI work I did for the Brightwave kiosk.",
    "Yes, I have. Docker's on my stack, mostly for packaging and running the backend services I've built."],
  ['Have you used Redis?', "Yes, I've used Redis. In ShopCache I built a scalable e-commerce backend with Redis caching behind the checkout flow.", null],
];

describe('what is shown is never taken back, and ends as the cleaned answer', () => {
  for (const [q, answer, expected] of CASES) {
    test(`${q} ${answer.slice(0, 44)}`, () => {
      const want = cleanExperienceAnswer(q, answer, prompt(q));
      // {NO} is the "no" the prompt quoted for that question (absentOpening): the code puts in that same sentence.
      assert.equal(want, expected?.replace('{NO}', absentVerdictOpening(prompt(q))) ?? answer);
      for (const chunks of chunkings(answer)) {
        const { seen, shown } = stream(q, answer, chunks);
        for (const s of seen) assert.ok(want.startsWith(s), `shown "${s}" is not the start of "${want}"`);
        assert.equal(shown, want);
      }
    });
  }
  test('cleanExperienceAnswer is the engine\'s three cleanups in the engine\'s order', () => {
    for (const [q, answer] of CASES) {
      const m = prompt(q);
      assert.equal(cleanExperienceAnswer(q, answer, m), dropUnlinkedWork(q, dropClosingFiller(q, denyUnbackedYes(answer, m)), m));
    }
  });
});

describe('a made-up yes never reaches the screen', () => {
  const q = 'Do you know GraphQL?';
  const answer = CASES[1][1];
  test('no chunk ever shows the yes, the made-up use or the question back', () => {
    for (const chunks of chunkings(answer)) {
      const { seen, gate } = stream(q, answer, chunks);
      for (const s of seen) assert.doesNotMatch(s, /Yes|client side|wiring|What does/);
      assert.ok(gate.held.has('yes'));
    }
  });
  test('the code\'s sentence is shown as soon as the made-up one has ended', () => {
    const gate = new ExperienceStreamGate(MODE, q, prompt(q));
    assert.equal(gate.push("Yes, I've worked with GraphQL on the client side, wiring React frontends to it."), '');
    assert.equal(gate.push(' G'), absentVerdictOpening(prompt(q)));
    assert.match(absentVerdictOpening(prompt(q)), /GraphQL/);
  });
});

describe('an honest answer streams sentence by sentence', () => {
  const q = 'Have you used Kafka?';
  test('the first sentence is shown when the second starts', () => {
    const gate = new ExperienceStreamGate(MODE, q, prompt(q));
    assert.equal(gate.push("I haven't worked with Kafka"), '');
    assert.equal(gate.push(' directly.'), '');
    assert.equal(gate.push(' It'), "I haven't worked with Kafka directly.");
    assert.equal(gate.push("'s a distributed log for streaming events."), '');
    assert.equal(gate.push(' The closest'), " It's a distributed log for streaming events.");
    assert.equal(gate.push(" I've done is the pixel-streaming pipeline at Orbitly."), '');
    assert.equal(gate.flush(), " The closest I've done is the pixel-streaming pipeline at Orbitly.");
    assert.equal(gate.held.size, 0);
  });
  test('"Honestly, I haven\'t worked with Kafka." is a no: shown at once and left alone', () => {
    const a = "Honestly, I haven't worked with Kafka. It's a distributed log for streaming events. I've used Kafka-style queues only in reading.";
    assert.equal(unbackedYesOpening(a, prompt(q)), 'no');
    assert.equal(denyUnbackedYes(a, prompt(q)), a);
    const gate = new ExperienceStreamGate(MODE, q, prompt(q));
    assert.equal(gate.push("Honestly, I haven't worked with Kafka. It"), "Honestly, I haven't worked with Kafka.");
  });
  test('"Cypress isn\'t something I\'ve used much" is a no too (live 2026-11-30: that opening held the whole answer for 1.5 s)', () => {
    const cq = 'Are you experienced with Cypress?';
    for (const open of ["Cypress isn't something I've used much, honestly.", "Cypress isn't in my toolkit yet.", "That's not something I have hands-on time with."]) {
      assert.equal(unbackedYesOpening(`${open} My testing has come from my own projects.`, prompt(cq)), 'no', open);
      const gate = new ExperienceStreamGate(MODE, cq, prompt(cq));
      assert.equal(gate.push(`${open} My`), open);
    }
  });
  test('"Yes, I use Docker." is shown before the rest has been written', () => {
    const gate = new ExperienceStreamGate(MODE, 'Have you used Docker?', prompt('Have you used Docker?'));
    assert.equal(gate.push('Yes, I use Docker. I mostly'), 'Yes, I use Docker.');
  });
});

describe('what waits', () => {
  test('closing filler is never shown, in any chunking', () => {
    for (const idx of [3, 4]) {
      const [q, answer] = CASES[idx];
      for (const chunks of chunkings(answer)) {
        const { seen, gate } = stream(q, answer, chunks);
        for (const s of seen) assert.doesNotMatch(s, /new territory|pick up quickly|honest answer/);
        assert.ok(gate.held.has('filler'));
      }
    }
  });
  test('a sentence that reads like filler but is not the last is shown once a normal sentence follows', () => {
    const q = 'Have you worked with Terraform?';
    const a = "I haven't used Terraform, and I'd pick it up quickly. It's infrastructure as code for provisioning cloud resources declaratively. My cloud work has been on AWS EC2.";
    const gate = new ExperienceStreamGate(MODE, q, prompt(q));
    assert.equal(gate.push("I haven't used Terraform, and I'd pick it up quickly. It's infrastructure as code for provisioning cloud resources declaratively."), '');
    assert.equal(gate.push(' My'), "I haven't used Terraform, and I'd pick it up quickly. It's infrastructure as code for provisioning cloud resources declaratively.");
    assert.equal(gate.push(' cloud work has been on AWS EC2.') + gate.flush(), ' My cloud work has been on AWS EC2.');
  });
  test('work tied to a tool the résumé only lists is never shown', () => {
    for (const idx of [5, 6]) {
      const [q, answer] = CASES[idx];
      for (const chunks of chunkings(answer)) {
        const { seen, gate } = stream(q, answer, chunks);
        for (const s of seen) assert.doesNotMatch(s, /kiosk|Brightwave/);
        assert.ok(gate.held.has('work'));
      }
    }
  });
  test('an opening that neither says no nor claims the tool: the whole answer waits for the end', () => {
    const q = 'Do you know GraphQL?';
    const a = "GraphQL comes up a lot in frontend work. I've used GraphQL for the dashboard at Orbitly. GraphQL is a query language for APIs.";
    const { seen, shown } = stream(q, a, a.match(/\s*\S+\s*/g));
    for (const s of seen) assert.equal(s, '');
    assert.equal(shown, `${absentVerdictOpening(prompt(q))} GraphQL is a query language for APIs.`);
  });
});

describe('where the gate does nothing', () => {
  const a = "Yes, I've worked with Jest. I'd pick it up quickly.";
  test('other modes', () => {
    for (const mode of ['general', 'sales', 'lecture', null, undefined]) {
      const gate = new ExperienceStreamGate(mode, 'Have you used Jest?', prompt('Have you used Jest?', 'technical-interview'));
      assert.equal(gate.active, false);
      assert.equal(gate.push('Yes, I'), 'Yes, I');
      assert.equal(gate.flush(), '');
    }
  });
  test('a question that is not "have you used X?"', () => {
    for (const q of ['Tell me about a project you are proud of.', 'How would you design a rate limiter?', 'Why do you want to work here?']) {
      const gate = new ExperienceStreamGate(MODE, q, prompt(q));
      assert.equal(gate.active, false);
      assert.equal(gate.push(a), a);
    }
  });
  test('an answer with a code block is shown as it comes', () => {
    const q = 'Have you used Docker?';
    const code = "Yes, I use Docker. Here is the file:\n```dockerfile\nFROM node:20\n```\nThat's it.";
    const { shown } = stream(q, code, [...code]);
    assert.equal(shown, code);
  });
  test('one unbroken run longer than a sentence can be is shown as it comes', () => {
    const q = 'Have you used Docker?';
    const run = `Yes, I use Docker for ${'packaging and running services and '.repeat(30)}`;
    assert.ok(run.length > EXPERIENCE_GATE_MAX_SENTENCE_CHARS);
    const gate = new ExperienceStreamGate(MODE, q, prompt(q));
    let shown = '';
    for (const c of run.match(/\s*\S+\s*/g)) shown += gate.push(c);
    assert.equal(shown, run);
    assert.equal(gate.push(' More.'), ' More.');
    assert.equal(gate.flush(), '');
  });
});

describe('IntelligenceEngine wiring', () => {
  const src = fs.readFileSync(path.join(HERE, '..', '..', 'IntelligenceEngine.ts'), 'utf8');
  test('built under the same conditions as the verifyAnswerClaims call, from the same question and material', () => {
    assert.match(src, /const experienceGate = \(!codingGate && !isCodingAnswerType\(answerPlan\.answerType\) && !wtaDiagramTurn\?\.signals\s+&& requestSnapshot\.v3Prompt && process\.env\.NATIVELY_CLAIM_VERIFIER !== '0'\)/);
    assert.match(src, /new ExperienceStreamGate\(requestSnapshot\.modeId \?\? null,\s+question \|\| extractedQuestion\.latestQuestion \|\| lastInterviewerTurn \|\| '', requestSnapshot\.v3Prompt\.user \?\? ''\)/);
  });
  test('every live token goes through it before it is painted, after the preamble gate', () => {
    const paint = src.indexOf("const paintBuffered = (token: string, gatedBy: 'none' | 'experience' | 'all' = 'none'): void => {");
    const pre = src.indexOf('token = preambleGate.push(token);', paint);
    const exp = src.indexOf('token = experienceGate.push(token);', paint);
    assert.ok(paint > 0 && pre > paint && exp > pre && exp < src.indexOf('streamingTokenBuffer += token;', paint));
  });
  test('a speculative run goes through it from its first token, shown or not', () => {
    const at = src.indexOf('speculativeGatedAnswer += token;');
    assert.ok(at > 0 && at < src.indexOf('if (this.speculativeAdoptedGenerationId !== generationId) return;', at));
    assert.match(src, /const generated = experienceGate \? speculativeGatedAnswer : fullAnswer;/);
  });
  test('it is flushed when the stream ends, before the guards and the final emit', () => {
    const flush = src.indexOf('const rest = experienceGate.flush();');
    assert.ok(flush > 0 && flush < src.indexOf("trace.mark('response_completed'", flush));
    assert.ok(flush < src.indexOf('fullAnswer = await this.verifyAnswerClaims({'));
    // 'experience': past the preamble and experience gates, still through the own-answer gate (2026-11-30 merge).
    assert.match(src, /if \(!isSpeculative \|\| speculativeStreamingLive\) paintBuffered\(rest, 'experience'\);/);
  });
  test('a first whole sentence is painted without waiting for forty characters', () => {
    assert.match(src, /if \(streamingTokenBuffer\.length >= \(experienceGate \? 4 : FIRST_PAINT_CHARS\)/);
  });
});
