// "Have you used X?" in Looking for work and Technical Interview with a résumé: the verdict is decided in code and the
// model gets one short instruction for that case, right under the question (2026-11-29).
//
// Measured live, same 14 questions, raw answers before any cleanup. The earlier single conditional notice: Docker tied
// to a project the résumé does not tie it to in 2 of 4 Docker answers, plus invented detail ("both ran in Docker
// containers", "testing the Natively backend, where I wrote tests"). With the verdict decided here: 0 of those in the
// same runs. A fictional résumé with the live one's layout. String work only: same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/ToolVerdictNotice2026_11_29.test.mjs
import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toolVerdictNotice, recordEvidenceText } from '../../../dist-electron/electron/context-intelligence/generation/prompt-composer.js';
import { toolRecordVerdict } from '../../../dist-electron/electron/llm/experienceQuestion.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const RESUME = `# Sam Okafor

## Experience

### Full Stack Engineer Intern — Brightwave Robotics
- Owned product engineering for an AI Self-Service Kiosk for retail stores.
- Built a Python/FastAPI backend to process voice and touch inputs with sub-100ms latency.

### Software Engineer Intern — Orbitly AI
- Engineered a real-time pixel-streaming pipeline on AWS EC2.
- Improved React/Node.js workflows for the customer dashboard.

## Projects

### ShopCache – High-Performance E-Commerce Engine
- Built a scalable e-commerce backend with Redis caching.
- **Tools:** React, Node.js, Express, MongoDB, Redis, Stripe.

## Technologies

### Backend & Systems
Node.js, Express, FastAPI, REST APIs, WebSockets, Redis, MongoDB, SQLite, Docker

### AI & Cloud
Local RAG, Vector Embeddings, LLM APIs, AWS EC2, Git/GitHub, Postman`;

describe('the verdict from the record', () => {
  for (const [q, verdict, where] of [
    ['Have you used Jest?', 'absent', []],
    ['We run Kafka heavily here. Have you used it?', 'absent', []],
    ["What's your experience with AWS Lambda?", 'absent', []],
    ['How familiar are you with Go?', 'absent', []],
    ['Have you used Docker?', 'listed', []],
    ['Do you know Postman?', 'listed', []],
    ['Have you used Redis?', 'used', ['ShopCache – High-Performance E-Commerce Engine: Built a scalable e-commerce backend with Redis caching.', 'ShopCache – High-Performance E-Commerce Engine: Tools: React, Node.js, Express, MongoDB, Redis, Stripe.']],
    ['Have you used MongoDB?', 'used', ['ShopCache – High-Performance E-Commerce Engine: Tools: React, Node.js, Express, MongoDB, Redis, Stripe.']],
    ['Have you used FastAPI?', 'used', ['Full Stack Engineer Intern — Brightwave Robotics: Built a Python/FastAPI backend to process voice and touch inputs with sub-100ms latency.']],
    ['The frontend is Node.js. Are you familiar with it?', 'used', ['Software Engineer Intern — Orbitly AI: Improved React/Node.js workflows for the customer dashboard.', 'ShopCache – High-Performance E-Commerce Engine: Tools: React, Node.js, Express, MongoDB, Redis, Stripe.']],
  ]) test(q, () => {
    const v = toolRecordVerdict(q, RESUME);
    assert.equal(v.verdict, verdict);
    assert.deepEqual(v.where, where);
  });
  test('not a tool question, or no record: no verdict', () => {
    assert.equal(toolRecordVerdict('Tell me about yourself.', RESUME), null);
    assert.equal(toolRecordVerdict('Have you used Docker?', ''), null);
  });
  test('the meeting and a question in the record text are not the record', () => {
    assert.equal(toolRecordVerdict('Have you used Jest?', `${RESUME}\n[INTERVIEWER]: Have you used Jest?\nME: Yes, I used Jest at Brightwave.`).verdict, 'absent');
  });
});

describe('what the model is told', () => {
  const STOP = 'Stop there: no question back, no offer to say more, nothing about how fast they would learn it, and nothing about the record or this answer.)';
  for (const mode of ['looking-for-work', 'technical-interview']) {
    test(`${mode}: absent`, () => {
      assert.equal(toolVerdictNotice('Have you used Jest?', mode, true, RESUME),
        '\n(Checked for you: Jest is nowhere in the user\'s record above, so they have not used it. Answer in three short sentences, about 45 words in all. '
        // The "no" and the lead are picked for the question and the tool (absentOpening, closestLead; 2026-11-30).
        + 'First: "I haven\'t used Jest myself." Second: what Jest is and what it is used for, from general knowledge. '
        + 'Third, starting "The closest work I\'ve done is": the one piece of work in the record nearest to what Jest is for, saying only what the record says about it. ' + STOP);
    });
    test(`${mode}: only in the skills list`, () => {
      assert.equal(toolVerdictNotice('Have you used Docker?', mode, true, RESUME),
        '\n(Checked for you: Docker is in the user\'s skills list above, and no job or project there names it. Answer in two short sentences: '
        + 'yes, they use Docker, and what they use it for, in general terms. Name no employer, project or product with it. ' + STOP);
    });
    test(`${mode}: named in work`, () => {
      assert.equal(toolVerdictNotice('Have you used MongoDB?', mode, true, RESUME),
        '\n(Checked for you: the user\'s record above names MongoDB here: "ShopCache – High-Performance E-Commerce Engine: Tools: React, Node.js, Express, MongoDB, Redis, Stripe.". '
        + 'Answer in two or three short sentences: yes, and how they used MongoDB in that work, saying only what the record says about it. ' + STOP);
    });
  }
  test('a pronoun is answered about the tool it points to', () => {
    assert.match(toolVerdictNotice('So we moved to Apache Spark last year. Have you used that?', 'technical-interview', true, RESUME), /Apache Spark is nowhere in the user's record/);
  });
  test('nothing outside those modes, unheard, without a record, or for another question', () => {
    assert.equal(toolVerdictNotice('Have you used Jest?', 'general', true, RESUME), '');
    assert.equal(toolVerdictNotice('Have you used Jest?', 'sales', true, RESUME), '');
    assert.equal(toolVerdictNotice('Have you used Jest?', 'technical-interview', false, RESUME), '');
    assert.equal(toolVerdictNotice('Have you used Jest?', 'technical-interview', true, ''), '');
    assert.equal(toolVerdictNotice('Tell me about a project you are proud of.', 'technical-interview', true, RESUME), '');
    assert.equal(toolVerdictNotice('Are you comfortable with relocating?', 'looking-for-work', true, RESUME), '');
  });
  test('named only in an attached file, the user\'s notes or a repository: left to the general notice', () => {
    assert.equal(toolVerdictNotice('Have you used Jest?', 'technical-interview', true, RESUME, 'Repository blog-app: tests run with Jest and Supertest.'), '');
    assert.notEqual(toolVerdictNotice('Have you used Jest?', 'technical-interview', true, RESUME, 'Repository blog-app: a Flask blog.'), '');
  });
});

describe('the record is the résumé and profile evidence only', () => {
  const block = '<evidence evidence_id="a" source_type="RESUME" source_id="r">Skills: Docker, Redis</evidence>\n'
    + '<evidence evidence_id="b" source_type="MEETING_TRANSCRIPT" source_id="t">THEM: Have you used Jest?</evidence>\n'
    + '<evidence evidence_id="c" source_type="JOB_DESCRIPTION" source_id="j">Must have Kafka and Jest.</evidence>\n'
    + '<evidence evidence_id="d" source_type="PROFILE_FACT" source_id="p">Led the kiosk backend.</evidence>';
  test('transcript and job description are left out', () => {
    assert.equal(recordEvidenceText(block), 'Skills: Docker, Redis\nLed the kiosk backend.');
  });
});

describe('wired into the prompt', () => {
  const src = fs.readFileSync(path.join(HERE, '..', 'generation', 'prompt-composer.ts'), 'utf8');
  test('under the question, in place of the answer-side note', () => {
    // With the own-answer section (2026-11-30 merge): a verdict still stands alone; the own-answer reading only when there is none.
    assert.match(src, /heardQuestionPerspective\(policy\.id\) \+ \(toolVerdict \|\| noRecord \|\| \(ownDecided\.length \? ownAnswerDecidedNote\(ownDecided\) : heardQuestionAnswerSide\(/);
  });
  test('the general experience notice, the story guard and the coverage note stand down for that turn', () => {
    assert.match(src, /push\('personal_commitment', toolVerdict \|\| canDo \|\| noRecord \? '' : commitmentNotice\)/);
    assert.match(src, /push\('evidence_story', toolVerdict \? '' : evidenceStoryGuard\(/);
    assert.match(src, /push\('evidence_coverage', toolVerdict \? '' : weakEvidenceGuidance\(/);
  });
});
