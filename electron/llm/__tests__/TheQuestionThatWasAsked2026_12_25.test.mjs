// A press answered the wrong line. The user's answer that had begun ("Sure, so when I was at Acme…") took the place of
// the interviewer's question because it holds "when", and so did what the interviewer says after a question: "Take
// your time.", "Is that clear?".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const built = (file) => createRequire(import.meta.url)(path.join(root, 'dist-electron/electron/llm', file));
const { asksSomething } = built('ownSpokenQuestion.js');
const { extractLatestQuestion } = built('transcriptQuestionExtractor.js');

test('an answer that has begun is not a question', () => {
  for (const line of [
    'Sure, so when I was at Acme, we had a disagreement about the release.', 'Okay so I would start with a token bucket, which is',
    'Good question. I think I am someone who learns quickly.', 'Honestly, delegation is something I am working on.',
    'TCP is connection oriented and it is reliable, which means', 'What matters to me is that people can say what they think.',
    'What I did was rewrite the parser.', 'I have five years, you know, mostly in backend.', 'So we had a team of six, right?',
    'It depends on how the data is used.', 'I know how it works, and I know who to ask.', 'When I joined, the company had ten people.',
    'What happened was that the queue filled up.', 'We moved it to Kafka, you know what I mean?',
  ]) assert.equal(asksSomething(line), false, line);
});

test('the user asking something is one, with and without a question mark', () => {
  for (const line of [
    'let me check the scorecard, what are we actually scoring on and what weights', 'did anyone mention the elasticsearch window',
    'how many rounds are there', 'so what is the deadline', 'remind me what the budget was', 'okay and who owns the migration',
    'thanks, how long does the onboarding take', 'what window did they agree on', 'is there a discount for students', 'has the client signed',
    'Und wann beginnt das Projekt?', '予算はいくらですか？',
  ]) assert.equal(asksSomething(line), true, line);
});

const THEM = 'interviewer', ME = 'user';
const heard = (turns, gap = 4000) => {
  const start = Date.now() - gap * turns.length;
  return extractLatestQuestion(turns.map(([role, text], i) => ({ role, text, timestamp: start + i * gap })));
};

for (const [question, after] of [
  ['What is your experience with Kafka?', 'Take your time.'],
  ['How would you migrate a monolith to services?', 'No rush, whenever you are ready.'],
  ['How would you handle a region outage?', 'We had one last month and it was painful.'],
  ['What was your biggest failure?', 'I am just going to take some notes while you talk.'],
  ['Design a URL shortener that handles one million requests a day.', 'Does that make sense?'],
  ['Explain the difference between a mutex and a semaphore.', 'Is that clear?'],
  ['Was ist Ihre größte Schwäche?', 'Nehmen Sie sich ruhig Zeit.'],
]) {
  test(`the question stays the question: ${after}`, () => {
    const found = heard([[THEM, question], [THEM, after]]);
    assert.equal(found.latestQuestion, `${question} ${after}`);
    // Sure enough to look things up for a press, not to answer again by itself.
    assert.ok(found.confidence >= 0.6 && found.confidence < 0.75, String(found.confidence));
  });
}

test('two lines after it, and a question cut in two', () => {
  assert.equal(heard([[THEM, 'What was your biggest failure?'], [THEM, 'It can be from work or from university.'], [THEM, 'Take your time.']]).latestQuestion,
    'What was your biggest failure? It can be from work or from university. Take your time.');
  assert.equal(heard([[THEM, 'What do you know about'], [THEM, 'our company and our products?']]).latestQuestion, 'What do you know about our company and our products?');
  assert.equal(heard([[THEM, 'How did you deal with'], [THEM, 'the database migration last year?']]).latestQuestion, 'How did you deal with the database migration last year?');
});

test('what is not joined: a question already answered, a new question, a long pause, nothing asked', () => {
  const answered = [[THEM, 'How do you test your code?'], [ME, 'I write unit tests first and then a few end to end tests.'], [THEM, 'Interesting, we do it the other way around.']];
  assert.equal(heard(answered).latestQuestion, 'Interesting, we do it the other way around.');
  assert.ok(heard(answered).confidence < 0.6);
  assert.equal(heard([[THEM, 'What is a deadlock?'], [THEM, 'And how would you prevent one in production?']]).latestQuestion, 'And how would you prevent one in production?');
  assert.equal(heard([[THEM, 'What is a deadlock?'], [THEM, 'We had one last month and it was painful.']], 40_000).latestQuestion, 'We had one last month and it was painful.');
  assert.equal(heard([[THEM, 'Hello everyone.'], [THEM, 'We had one last month and it was painful.']]).latestQuestion, 'We had one last month and it was painful.');
});
