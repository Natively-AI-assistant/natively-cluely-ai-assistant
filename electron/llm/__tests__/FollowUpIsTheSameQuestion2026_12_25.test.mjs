// A heard follow-up is put in full words before it is answered. Some questions of their own were taken for one, and the
// model was asked something nobody had said: "How do you work under pressure?" became "How are you improving on that?".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { resolveLiveFollowup } = createRequire(import.meta.url)(path.join(root, 'dist-electron/electron/llm/liveSessionMemory.js'));

/** The question that goes to the model: the resolved one when the app is sure enough of it to use it. */
const asked = (mode, before, now) => {
  const turns = [...before, now].map((text, i) => ({ role: 'interviewer', text, t: 900 + i * 20 }));
  const r = resolveLiveFollowup({ turns, latestQuestion: now, now: 1000, mode, surface: 'what_to_answer' });
  return r.confidence >= 0.7 && !r.isClarification ? r.resolvedQuestion : now;
};

for (const [mode, before, now] of [
  ['looking-for-work', 'What is your biggest weakness?', 'How do you work under pressure?'],
  ['looking-for-work', 'Tell me about a time you had a conflict with a colleague.', 'How do you work with difficult people now?'],
  ['looking-for-work', 'What was the biggest challenge in your last job?', 'How do you develop junior engineers?'],
  ['team-meet', 'How comfortable are you with the launch date?', 'And what about the backend?'],
  ['sales', 'Have you used the dashboard yourself?', 'And what about the rest?'],
  ['sales', 'What is your conversion rate?', 'And what about the data?'],
  ['recruiting', 'What does the role pay?', 'And what about the data analytics team?'],
  ['team-meet', 'We built the new pricing page last week.', 'Why?'],
  ['team-meet', 'We are going to hire two people in March.', 'Why?'],
  ['team-meet', 'The role of the finance team changes in January.', 'Why?'],
  ['team-meet', 'When do we implement the new CRM?', 'Why?'],
  ['technical-interview', 'Write a function to reverse a linked list.', 'What about the complexity of your team structure?'],
]) test(`stays as it was asked: ${before} / ${now}`, () => assert.equal(asked(mode, [before], now), now));

for (const [mode, before, now, full] of [
  ['looking-for-work', 'How comfortable are you with Python?', 'And SQL?', 'What is your experience with SQL?'],
  ['looking-for-work', 'Have you used Salesforce?', 'What about Excel?', 'What is your experience with Excel?'],
  ['looking-for-work', 'Have you used Salesforce?', 'And what about Excel?', 'What is your experience with Excel?'],
  ['looking-for-work', 'What is your biggest weakness?', 'How are you working on it?', 'How are you improving on that?'],
  ['looking-for-work', 'What is your biggest weakness?', 'How are you improving?', 'How are you improving on that?'],
  ['looking-for-work', 'Why are you a good fit for this role?', 'Can you elaborate?', 'Can you expand on why you fit this role?'],
  ['technical-interview', 'Implement binary search.', 'What about complexity?', 'What is the time and space complexity of the previous solution?'],
  ['technical-interview', 'Can you implement a queue with two stacks?', 'Why?', 'Can you explain the previous solution in more detail?'],
]) test(`is put in full words: ${now} -> ${full}`, () => assert.equal(asked(mode, [before], now), full));

test('a correction swaps one name for another, a day for a day', () => {
  assert.equal(asked('general', ['Did Anna send the contract to Peter?'], 'Sorry, I meant the invoice.'), 'Did Anna send the contract to Peter — I mean the invoice?');
  assert.equal(asked('sales', ['What does the Pro plan cost in Germany?'], 'Sorry, I meant the Basic plan.'), 'What does the Pro plan cost in Germany — I mean the Basic plan?');
  assert.equal(asked('team-meet', ['Can Maria join the call on Monday?'], 'Actually, I meant Sofia.'), 'Can Sofia join the call on Monday?');
  assert.equal(asked('team-meet', ['Can Maria join the call on Monday?'], 'Sorry, I meant Friday.'), 'Can Maria join the call on Friday?');
  assert.equal(asked('looking-for-work', ['Why did you choose Redis?'], 'Sorry, I mean Kafka.'), 'Why did you choose Kafka?');
});
