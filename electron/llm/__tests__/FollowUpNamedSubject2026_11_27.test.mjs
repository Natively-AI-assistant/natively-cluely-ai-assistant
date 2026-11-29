// A follow-up that names its own subject keeps it (2026-11-27, live Technical Interview with a résumé).
//
// Before an answer is written, a bare "it"/"that" is swapped for the entity remembered from earlier in the meeting
// (sessionFollowupResolver) and "what's your <skill>?" is rebuilt as "What is your experience with <skill>?"
// (FollowUpResolver). Live, "So we moved to Apache Spark last year. Have you used that?" became "...Have you used
// Redis?" and the answer was about Redis; "What's your experience with AWS Lambda?" became "What is your experience
// with experience with AWS Lambda?". String work only: no platform branches, same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/FollowUpNamedSubject2026_11_27.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { resolveLiveFollowup } = await import(pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron/llm/index.js')).href);
const { resolveFollowUp } = await import(pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron/llm/FollowUpResolver.js')).href);

describe('a pronoun whose subject an earlier sentence names', () => {
  // The live meeting's interviewer lines, in order.
  const turns = ['Have you used Redis?', 'We use AWS Lambda for everything. Have you worked with it?', 'Have you used Jest?',
    'The frontend is Node.js. Are you familiar with it?', 'Have you used MongoDB?'].map((text, i) => ({ role: 'interviewer', text, t: 10 + i * 20 }));
  const resolve = (q) => resolveLiveFollowup({ turns, latestQuestion: q, now: 200, mode: 'technical-interview', surface: 'what_to_answer' });
  for (const q of [
    'So we moved to Apache Spark last year. Have you used that?', // was "...Have you used Node?"
    'We run Kafka heavily here. Have you used it?',
    'Our frontend is Node.js. Are you comfortable with it?',
  ]) {
    test(q, () => {
      const r = resolve(q);
      assert.equal(r.resolvedQuestion || q, q, r.resolvedQuestion);
    });
  }
});

describe('a pronoun with no subject of its own still resolves', () => {
  // The 2026-09-24 opening: the project on the table is the ledger migration.
  const turns = [
    { role: 'interviewer', text: "Hi, I'm Maya, I'm an engineering manager on the payments platform team at Northwind Pay.", t: 10 },
    { role: 'user', text: "Hi Maya, I'm Arjun. For the last three years I've worked on the ledger service at Tallyfin.", t: 40 },
    { role: 'interviewer', text: 'What was the most interesting project you worked on there?', t: 70 },
    { role: 'user', text: 'Migrating the ledger from MySQL to Postgres with zero downtime, at about twelve thousand transactions a second at peak.', t: 90 },
  ];
  const resolve = (q) => resolveLiveFollowup({ turns, latestQuestion: q, now: 200, mode: 'interview', surface: 'what_to_answer' });
  for (const q of ['What was your role in it?', 'Okay. What was your role in it?', 'Right. So what was your role in it?']) {
    test(q, () => {
      const r = resolve(q);
      assert.ok(r.resolvedQuestion, q);
      assert.doesNotMatch(r.resolvedQuestion, /\bin it\?$/, r.resolvedQuestion);
    });
  }
});

describe('"what\'s your experience with X?" is not rebuilt around itself', () => {
  const prev = { previousQuestion: 'Have you used Redis?', previousAnswerType: 'skill_experience_answer' };
  test('the live Lambda question', () => {
    assert.equal(resolveFollowUp({ latestQuestion: "What's your experience with AWS Lambda?", ...prev }).resolvedQuestion, 'What is your experience with AWS Lambda?');
  });
  test('a bare topic shift still inherits the framing', () => {
    assert.equal(resolveFollowUp({ latestQuestion: 'And Python?', ...prev }).resolvedQuestion, 'What is your experience with Python?');
    assert.equal(resolveFollowUp({ latestQuestion: 'What about Python frameworks?', ...prev }).resolvedQuestion, 'What is your experience with Python frameworks?');
  });
});
