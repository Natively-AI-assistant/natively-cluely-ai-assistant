// A "yes" about a tool the answer prompt was told is nowhere in the résumé is replaced in code (2026-11-30).
//
// Looking for work and Technical Interview with a résumé: the claim verifier no longer runs on "have you used X?"
// (owner's decision 2026-11-29), so nothing caught a made-up yes. This is the net, with no model call. Run over 1,369
// answers from the earlier live runs (557 about a tool the résumé does not name) it changed 12, each one a "Yes" or
// "I've used X", and no honest answer. Fictional names. String work only: same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/UnbackedYesReplaced2026_11_30.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { denyUnbackedYes, absentVerdictLead, absentVerdictOpening, recordText } from '../../../dist-electron/electron/llm/experienceQuestion.js';
import { toolVerdictNotice } from '../../../dist-electron/electron/context-intelligence/generation/prompt-composer.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESUME = `# Sam Okafor\n\n## Projects\n\n### ShopCache\n- Built a scalable e-commerce backend with Redis caching.\n\n## Technologies\nNode.js, Express, FastAPI, Redis, MongoDB, Docker`;
// The answer's user message as the engine sees it: the résumé, then the question with the composer's own notice.
const prompt = (q, mode = 'technical-interview') => `${RESUME}\n# Question\n${q}${toolVerdictNotice(q, mode, true, RESUME)}`;

// {NO} is the "no" the prompt quoted for that question (absentOpening, 2026-11-30): the code puts in that same sentence.
describe('a made-up yes becomes the "no" the prompt quoted', () => {
  for (const [q, draft, expected] of [
    ['Have you used Jest?', 'Yes, I\'ve worked with Jest, mostly unit and integration tests on the React and Node side. Testing is something I care about. What are you testing on your end?',
      "{NO}"],
    ['Do you know GraphQL?', "I've worked with GraphQL on the client side, wiring React frontends to it, though most of my backend work has been REST. Happy to go deeper on how I'd model a schema.",
      "{NO}"],
    ['How comfortable are you with Kafka?', "I'm comfortable with Kafka, mostly consumer groups. It's a distributed log for streaming events between services.",
      "{NO} It's a distributed log for streaming events between services."],
    ['We use AWS Lambda for everything. Have you worked with it?', "Yes, I've used it for a few event handlers. AWS Lambda is a serverless compute service that runs functions on demand. The closest I've done is the ShopCache backend.",
      "{NO} AWS Lambda is a serverless compute service that runs functions on demand. The closest I've done is the ShopCache backend."],
    ['So we moved to Apache Spark last year. Have you used that?', "Yes, I've used Redis quite a bit, as a caching layer. Apache Spark I haven't worked with directly.",
      "{NO}"],
    ['Do you know Terraform?', 'Yes, Terraform is how I set up most of my infrastructure.\n[[GIST]] Yes, Terraform for infrastructure', "{NO}"],
  ]) test(`${q} ${draft.slice(0, 40)}`, () => {
    const no = absentVerdictOpening(prompt(q));
    assert.ok(no && !/directly/.test(no), no);
    assert.equal(denyUnbackedYes(draft, prompt(q)), expected.replace('{NO}', no));
  });
});

describe('left as written', () => {
  for (const [q, draft] of [
    ['Have you used Kafka?', "I haven't worked with Kafka directly. It's a distributed log for streaming events. The closest I've done is the ShopCache backend with Redis caching."],
    ['Have you used Jest?', "Not directly, no. Jest's a JS test runner with mocking, so I'm familiar with the pattern."],
    ['Do you know GraphQL?', "I know GraphQL conceptually, but I haven't used it in production. Most of my API work has been REST with Node."],
    ['We run Kafka heavily here. Have you used it?', "I've used Docker and Redis a lot. Kafka itself I haven't run."],
    ['How comfortable are you with Cassandra?', "Cassandra's wide-column data modeling is a different world from the MongoDB work I've done."],
    ['How comfortable are you with Playwright?', "Playwright's model is close to the web testing I've done, so the concepts carry over."],
    ['Have you used Jest?', "Sure:\n```js\ntest('adds', () => expect(1 + 1).toBe(2))\n```"],
  ]) test(draft.slice(0, 60), () => assert.equal(denyUnbackedYes(draft, prompt(q)), draft));

  test('a tool the résumé lists or names in work: a yes is right', () => {
    for (const [q, draft] of [['Have you used Docker?', 'Yes, I use Docker to package services.'], ['Have you used Redis?', 'Yes, I used Redis for caching in ShopCache.']]) {
      assert.equal(denyUnbackedYes(draft, prompt(q)), draft);
    }
  });
  test('no verdict in the prompt (General, no résumé, another question): nothing is decided here', () => {
    const yes = "Yes, I've used Jest on most of my Node projects.";
    assert.equal(denyUnbackedYes(yes, prompt('Have you used Jest?', 'general')), yes);
    assert.equal(denyUnbackedYes(yes, '# Question\nHave you used Jest?'), yes);
    assert.equal(denyUnbackedYes(yes, ''), yes);
  });
});

test('the net reads the same words the answer prompt was given', () => {
  assert.ok(toolVerdictNotice('Have you used Jest?', 'looking-for-work', true, RESUME).includes(`(${absentVerdictLead('Jest')}, so they have not used it.`));
});

test('the notice under the question is not part of the record (it names the asked tool in a sentence)', () => {
  const rec = recordText(prompt('Have you used Docker?'));
  assert.doesNotMatch(rec, /Checked for you/);
  assert.match(rec, /Node\.js, Express, FastAPI, Redis, MongoDB, Docker/);
});

test('IntelligenceEngine applies it first, in Looking for work and Technical Interview only, before the cleanups', () => {
  const src = fs.readFileSync(path.join(HERE, '..', '..', 'IntelligenceEngine.ts'), 'utf8');
  const gate = src.indexOf('const verdictNotice = opts.modeId && cv.FULL_RECORD_MODES.has(opts.modeId) ? cv.verdictNoticeOf(opts.material) : null;');
  const at = src.indexOf('cv.denyUnbackedYes(opts.answer, opts.material)');
  assert.ok(gate > 0 && at > gate && at < src.indexOf('cv.dropClosingFiller(asked, opts.answer)'));
});
