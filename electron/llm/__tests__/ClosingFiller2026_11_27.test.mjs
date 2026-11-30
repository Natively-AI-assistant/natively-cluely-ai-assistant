// "Have you used X?" in Looking for work and Technical Interview: the answer does not close on how fast they would
// learn it or on a comment about the answer (owner 2026-11-27, after live runs showed the prompt rule alone missed 2 to 4
// of 26 answers a run). Deterministic string work: no platform branches, same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/ClosingFiller2026_11_27.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dropClosingFiller, CLOSING_FILLER_RE } from '../../../dist-electron/electron/llm/claimVerifier.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

describe('the live closings are dropped', () => {
  for (const [q, answer, expected] of [
    ['Do you know GraphQL?',
      "I haven't worked with GraphQL directly. It's a query language where the client asks for exactly the fields it needs from one endpoint. My API work has been REST with Node, Express and FastAPI, so the schema and resolver model is new territory I'd pick up quickly.",
      "I haven't worked with GraphQL directly. It's a query language where the client asks for exactly the fields it needs from one endpoint. My API work has been REST with Node, Express and FastAPI."],
    ['How comfortable are you with Kubernetes?',
      "I haven't worked with Kubernetes directly. It's container orchestration, so you declare the desired state and it schedules and restarts pods across a cluster. My closest work is Docker for packaging and running backend services, so containers and their deployment are familiar ground, and the orchestration layer is something I'd pick up.",
      "I haven't worked with Kubernetes directly. It's container orchestration, so you declare the desired state and it schedules and restarts pods across a cluster. My closest work is Docker for packaging and running backend services."],
    ['Have you used Jest?',
      "I haven't used Jest directly. My testing has mostly been manual and API-level checks with Postman. The closest thing is the real-time sync work in Lumen, where I verified behavior across roles. That's the honest answer on Jest.",
      "I haven't used Jest directly. My testing has mostly been manual and API-level checks with Postman. The closest thing is the real-time sync work in Lumen, where I verified behavior across roles."],
    ['Have you used Jenkins?',
      "I haven't worked with Jenkins directly. It's a CI server for automating build, test and deploy pipelines. The closest I've done is shipping Lumen's releases myself, so the idea of an automated pipeline is familiar ground.",
      "I haven't worked with Jenkins directly. It's a CI server for automating build, test and deploy pipelines. The closest I've done is shipping Lumen's releases myself."],
    ['The frontend is Node.js. Are you familiar with it?',
      "Yes, I'm comfortable with Node.js. Both my internships were React/Node.js work, and I built the backend for ShopCache in Express on Node. So the frontend being Node-based is familiar ground.",
      "Yes, I'm comfortable with Node.js. Both my internships were React/Node.js work, and I built the backend for ShopCache in Express on Node."],
    ['Do you know GraphQL?',
      "I haven't used GraphQL directly. Most of my API work has been REST, in Node, Express and FastAPI. I'm comfortable with the concepts, and REST-to-GraphQL is a quick ramp for me.",
      "I haven't used GraphQL directly. Most of my API work has been REST, in Node, Express and FastAPI. I'm comfortable with the concepts."],
    ['We use AWS Lambda for everything. Have you worked with it?',
      "I haven't worked with AWS Lambda directly. It's serverless compute that runs functions on demand, and you pay per invocation rather than per server. The closest I've done is on AWS EC2 at Orbitly, where I built a real-time pixel-streaming pipeline. The event and cost model translates well, so that's where I'd start.",
      "I haven't worked with AWS Lambda directly. It's serverless compute that runs functions on demand, and you pay per invocation rather than per server. The closest I've done is on AWS EC2 at Orbitly, where I built a real-time pixel-streaming pipeline."],
    ['So we moved to Apache Spark last year. Have you used that?',
      "I haven't worked with Apache Spark directly. It's a distributed processing engine for large datasets, running work in parallel across a cluster. The closest I've done is tuning cloud infrastructure at Orbitly for a real-time pipeline, where the cost and throughput tradeoffs are similar. That's where I'd start.",
      "I haven't worked with Apache Spark directly. It's a distributed processing engine for large datasets, running work in parallel across a cluster. The closest I've done is tuning cloud infrastructure at Orbitly for a real-time pipeline, where the cost and throughput tradeoffs are similar."],
    ['Are you comfortable with Docker?',
      "Yes, Docker is on my list of tools and I've used it for packaging and running services in my projects. Happy to go into how I've set things up if that's useful.",
      "Yes, Docker is on my list of tools and I've used it for packaging and running services in my projects."],
    ['Have you used Docker?',
      "Yes, I've used Docker. It's on my stack for containerizing and running services alongside the other backend and infrastructure work. I'd rather walk through where it fit in a real project than just claim it, so tell me where you want to dig in.",
      "Yes, I've used Docker. It's on my stack for containerizing and running services alongside the other backend and infrastructure work."],
  ]) {
    test(answer.slice(-60), () => assert.equal(dropClosingFiller(q, answer), expected));
  }
});

describe('left alone', () => {
  const kafka = "I haven't worked with Kafka directly. It's a distributed log for streaming events between services, with topics split into partitions that consumer groups read in parallel. The closest I've built is the real-time pixel-streaming pipeline at Orbitly.";
  test('a clean answer', () => assert.equal(dropClosingFiller('Have you used Kafka?', kafka), kafka));
  test('a question that is not "have you used X?"', () => {
    const a = "We shipped the migration in two weeks and the team was happy with it. Rust was new territory for me, but I'd pick it up quickly.";
    assert.equal(dropClosingFiller('Tell me about a project you are proud of.', a), a);
  });
  test('filler before the closing sentence', () => {
    const a = "I haven't used Terraform, and I'd pick it up quickly. It's infrastructure as code for provisioning cloud resources declaratively. My cloud work has been on AWS EC2.";
    assert.equal(dropClosingFiller('Have you worked with Terraform?', a), a);
  });
  test('an answer that would drop under 12 words', () => {
    const a = "I haven't used Jest directly. I'd pick it up quickly.";
    assert.equal(dropClosingFiller('Have you used Jest?', a), a);
  });
  test('"familiar with" is not filler', () => {
    assert.doesNotMatch("Yes, I'm very familiar with Node.js.", CLOSING_FILLER_RE);
    assert.doesNotMatch('but nothing at Spark\'s scale.', CLOSING_FILLER_RE);
  });
});

test('the [[GIST]] line stays after the trimmed body', () => {
  const a = "I haven't used Jest directly. It's a JavaScript test framework for unit tests with mocking built in. The closest is how I tested Lumen by hand. That's the honest answer on Jest.\n[[GIST]] No Jest, tested Lumen by hand";
  assert.equal(dropClosingFiller('Have you used Jest?', a),
    "I haven't used Jest directly. It's a JavaScript test framework for unit tests with mocking built in. The closest is how I tested Lumen by hand.\n[[GIST]] No Jest, tested Lumen by hand");
});

test('IntelligenceEngine trims before the checker, in Looking for work and Technical Interview only', () => {
  const src = fs.readFileSync(path.join(HERE, '..', '..', 'IntelligenceEngine.ts'), 'utf8');
  // Only under the verdict the prompt carries, and for the tool it names (2026-11-30).
  const gate = src.indexOf('const verdictNotice = opts.modeId && cv.FULL_RECORD_MODES.has(opts.modeId) ? cv.verdictNoticeOf(opts.material) : null;');
  assert.ok(gate > 0 && src.indexOf('const trimmed = cv.dropClosingFiller(asked, opts.answer);') > gate);
  assert.ok(src.indexOf('cv.dropClosingFiller(') < src.indexOf('cv.claimVerifierKind({'));
});
