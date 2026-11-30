// "Have you used Docker?" in Looking for work and Technical Interview, with Docker only in the résumé's skills list:
// the answer may say yes, but not tie it to a project or employer the résumé does not tie it to (live 2026-11-27,
// "like the FastAPI backend I built for the kiosk" in 4 of 26 answers after the prompt said not to). The named work is
// cut deterministically (dropUnlinkedWork): the checker's rewrite kept it ("The closest work is the kiosk build"). A
// fictional résumé with the live one's layout. String work only: same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/ListedSkillTiedToWork2026_11_27.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { tiesListedSkillToWork, recordText, dropUnlinkedWork, toolRecordVerdict } from '../../../dist-electron/electron/llm/experienceQuestion.js';
import { claimVerifierKind } from '../../../dist-electron/electron/llm/claimVerifier.js';

const RESUME = `# Sam Okafor

## Summary

Engineer shipping AI products across desktop and web. Built **Lumen**, an open-source note app.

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

describe('a skills-list tool tied to named work', () => {
  for (const draft of [
    "Yes, I have. Docker's on my stack, mostly for packaging and running the backend services I've built, like the FastAPI work I did for the kiosk.",
    "I've used Docker, mostly for containerizing and shipping services. I containerized a FastAPI backend for a retail self-service kiosk.",
    "Yes, I use Docker. On a real-time pixel-streaming pipeline I worked on, I containerized services on AWS EC2.",
    'Yes, Docker is on my stack. My projects include ShopCache, a Node and Mongo backend I built, and Lumen.',
    "Yes, I've used Docker at Brightwave to package the services.",
  ]) test(draft.slice(0, 70), () => {
    assert.equal(tiesListedSkillToWork('Have you used Docker?', draft, RESUME), true);
    // Cut here, not sent to the checker.
    assert.equal(claimVerifierKind({ modeId: 'technical-interview', question: 'Have you used Docker?', draft, surface: 'spoken', noDocuments: false }), null);
  });
});

describe('left as written', () => {
  test('a yes that names no work', () => {
    for (const draft of [
      "Yes, Docker's in my stack. I've used it for containerizing and shipping services, and it's what I reach for when I need an app to run the same way across environments.",
      "Yes, Docker's on my stack. I've used it for containerizing services and keeping environments consistent.",
    ]) {
      assert.equal(tiesListedSkillToWork('Have you used Docker?', draft, RESUME), false, draft);
      assert.equal(dropUnlinkedWork('Have you used Docker?', draft, RESUME), draft);
    }
  });
  test('a tool a project or a sentence names is linked to it', () => {
    assert.equal(tiesListedSkillToWork('Have you used Redis?', 'Yes, I used Redis for caching in ShopCache.', RESUME), false);
    assert.equal(tiesListedSkillToWork('Have you used MongoDB?', 'Yes, MongoDB was the store behind ShopCache.', RESUME), false);
    assert.equal(tiesListedSkillToWork('Have you used FastAPI?', 'Yes, I built the kiosk backend at Brightwave in FastAPI.', RESUME), false);
  });
  test('an honest "I haven\'t", or a tool the résumé does not name', () => {
    assert.equal(tiesListedSkillToWork('How comfortable are you with Kubernetes?', "I haven't worked with Kubernetes directly. My closest is Docker for the kiosk backend.", RESUME), false);
    assert.equal(tiesListedSkillToWork('Have you used Docker?', "No, I haven't used Docker on the kiosk.", RESUME), false);
    assert.equal(tiesListedSkillToWork('Have you used Jest?', 'Yes, I used Jest at Brightwave.', RESUME), false);
  });
  test('not a "have you used X?" question, no material, or typed', () => {
    const draft = 'Yes, I used Docker for the kiosk at Brightwave.';
    assert.equal(tiesListedSkillToWork('Tell me about the kiosk project.', draft, RESUME), false);
    assert.equal(claimVerifierKind({ modeId: 'technical-interview', question: 'Have you used Docker?', draft, surface: 'spoken' }), null);
    assert.equal(claimVerifierKind({ modeId: 'technical-interview', question: 'Have you used Docker?', draft, surface: 'typed' }), null);
  });
});

// What the answer's user message carried live (2026-11-27 trace): the résumé, its skills summary, the meeting so far
// and the answer instructions, whose worked example names Kafka.
const LIVE = `${RESUME}
Devops Skills: The candidate lists the following devops skills: Docker.
Complete list of all skills, languages, frameworks and tools on the résumé: languages: TypeScript, Python. frameworks: React, Node.js, Express, FastAPI. devops: Docker. tools: Git, Postman.
[INTERVIEWER]: Have you used Docker?
THEM: Have you used Docker?
ME: Yes, I've used Docker for the kiosk.
# Question
Have you used Docker?
(This asks whether the user has done something. The evidence above is their full record for this. If it does not, say so plainly: "I haven't worked with Kafka directly. It's a distributed log for streaming events between services.")`;

describe('the live message: only the record counts', () => {
  test('the transcript, the question and the instructions are not record', () => {
    const rec = recordText(LIVE);
    assert.doesNotMatch(rec, /INTERVIEWER|Have you used|Kafka|for the kiosk\./);
    assert.match(rec, /Devops Skills: The candidate lists the following devops skills: Docker\./);
  });
  test('Docker tied to the kiosk is still caught', () => {
    assert.equal(tiesListedSkillToWork('Have you used Docker?', 'Yes, I use Docker, like the FastAPI backend I built for the kiosk.', LIVE), true);
    assert.equal(tiesListedSkillToWork('Have you used Docker?', "Yes, Docker's in my stack for packaging and shipping services.", LIVE), false);
  });
  test('Kafka is not in the record: the instructions\' example does not count', () => {
    assert.equal(toolRecordVerdict('Have you used Kafka?', LIVE).verdict, 'absent');
    assert.equal(toolRecordVerdict('Have you used Docker?', LIVE).verdict, 'listed');
  });
});

describe('the named work is cut, the rest stays word for word', () => {
  const Q = 'Have you used Docker?';
  for (const [draft, expected] of [
    ["Yes, I have. Docker's on my stack, mostly for packaging and running the backend services I've built, like the FastAPI work I did for the kiosk.",
      "Yes, I have. Docker's on my stack, mostly for packaging and running the backend services I've built."],
    ["Yes, I use Docker. I've containerised services for local development and cloud deploys, like the FastAPI backend I built for the kiosk. It's Docker rather than a full orchestration setup, though.",
      "Yes, I use Docker. I've containerised services for local development and cloud deploys. It's Docker rather than a full orchestration setup, though."],
    ["I've used Docker, mostly for containerizing and shipping services. I containerized a FastAPI backend for a retail self-service kiosk at Brightwave.",
      "I've used Docker, mostly for containerizing and shipping services."],
    ["Yes, I have. I've used it alongside shipping my own products, like Lumen, across desktop and web workflows.",
      "Yes, I have. I've used it alongside shipping my own products, across desktop and web workflows."],
    ["Docker is in my toolkit. The closest work is the kiosk build at Brightwave, where I owned the backend.",
      'Docker is in my toolkit.'],
  ]) test(draft.slice(0, 70), () => assert.equal(dropUnlinkedWork(Q, draft, RESUME), expected));
  test('the [[GIST]] line stays', () => {
    assert.equal(dropUnlinkedWork(Q, "Yes, I use Docker for packaging services. I used it on the kiosk at Brightwave.\n[[GIST]] Docker for packaging services", RESUME),
      'Yes, I use Docker for packaging services.\n[[GIST]] Docker for packaging services');
  });
  test('an opening sentence that is only the tie is kept rather than cut to nothing', () => {
    const draft = 'I used Docker on the kiosk at Brightwave.';
    assert.equal(dropUnlinkedWork(Q, draft, RESUME), draft);
  });
  test('a linked tool, or another question, is left alone', () => {
    assert.equal(dropUnlinkedWork('Have you used Redis?', 'Yes, I used Redis for caching in ShopCache.', RESUME), 'Yes, I used Redis for caching in ShopCache.');
    assert.equal(dropUnlinkedWork('Tell me about the kiosk.', 'I used Docker on the kiosk at Brightwave.', RESUME), 'I used Docker on the kiosk at Brightwave.');
  });
});

test('IntelligenceEngine cuts it before the checker, in Looking for work and Technical Interview only', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'IntelligenceEngine.ts'), 'utf8');
  // Only when the prompt's verdict is "only in the skills list" (2026-11-30).
  const at = src.indexOf("verdictNotice.verdict === 'listed' ? cv.dropUnlinkedWork(asked, opts.answer, opts.material)");
  assert.ok(at > src.indexOf('const verdictNotice = opts.modeId && cv.FULL_RECORD_MODES.has(opts.modeId) ? cv.verdictNoticeOf(opts.material) : null;') && at < src.indexOf('cv.claimVerifierKind({'));
});
