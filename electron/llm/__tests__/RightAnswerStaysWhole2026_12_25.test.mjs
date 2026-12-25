// Two clean-ups of a finished answer that took a right one apart: the first sentence of "The client is asking for a
// 15% discount. They also want delivery by June." was deleted as the model thinking aloud, and "You are hiring for
// scale, and I have done exactly that" became "I am hiring for scale" after it had been read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const built = (file) => createRequire(import.meta.url)(path.join(root, 'dist-electron/electron/llm', file));
const { stripPlanningPreamble, PreambleStreamGate } = built('planningPreamble.js');
const { sanitizeCandidateAnswer } = built('ProfileOutputValidator.js');

/** What is shown: the finished answer and the streamed one, which must agree. */
const shown = (answer, question) => {
  const whole = stripPlanningPreamble(answer, question).text;
  for (const size of [1, 7, 1000]) {
    const gate = new PreambleStreamGate(undefined, question);
    let out = '';
    for (let i = 0; i < answer.length; i += size) out += gate.push(answer.slice(i, i + size));
    assert.equal(out + gate.flush(), whole, `in pieces of ${size}`);
  }
  return whole;
};

for (const [question, answer] of [
  ['Summarize what the client said', 'The client is asking for a 15% discount. They also want delivery by June.'],
  ['What did they say about pricing?', 'The customer is asking for a 15% discount. Ana said no.'],
  ['What is this email about?', 'The customer is asking for a refund of 300 euros. They bought it on 3 May.'],
  ['Can you recap what the customer needs?', 'The customer wants an overview of the roadmap by Friday. Tom owns it.'],
  ['What did the interviewer say about the team?', 'The interviewer wanted to know how large your team was. Then came the salary.'],
  ['When can you let us know about the offer?', "I'll respond by Friday at noon. I have one other process running."],
  ['Write a short reply to the customer', "I'll respond within two days. Thanks for the details."],
  ['How do you treat reviews?', "I'll reply to every review within a day. That keeps the authors moving."],
  ['What would you do with a hard ticket?', 'I will respond as soon as I have read it. Then I look for the cause.'],
]) {
  test(`stays whole: ${question}`, () => assert.equal(shown(answer, question), answer));
}

for (const [question, answer, rest] of [
  ['How do you scale a queue?', 'The interviewer is asking about scaling. I would add partitions first.', 'I would add partitions first.'],
  ['What are the next steps?', 'The candidate is asking about next steps. We will do a team call.', 'We will do a team call.'],
  ['Why did you leave?', "I'll answer in my own voice and keep it short. I wanted a larger team.", 'I wanted a larger team.'],
  ['Why did you leave?', 'I should respond to them with the real reason. I wanted a larger team.', 'I wanted a larger team.'],
  // Also when others are asked about: the model's own plan is a plan.
  ['Summarize what the client said', 'The user wants a summary of the call. The client is asking for a discount.', 'The client is asking for a discount.'],
  ['Summarize what the client said', "I'll answer with the main points. The client is asking for a discount.", 'The client is asking for a discount.'],
]) {
  test(`the plan before it goes: ${answer.slice(0, 40)}`, () => assert.equal(shown(answer, question), rest));
}

for (const [question, answer] of [
  ['Why should we hire you?', 'You are hiring for scale, and I have done exactly that at Shiplane. You have a team of ten, so I would start small.'],
  ['Why do you want to work here?', "You're building the payment rails that small shops need, and that is the problem I want to work on. Your role is also close to what I do now."],
  ['What do you know about our company?', "You've built a scheduling product for clinics, and you had a Series B last year."],
  ['What salary do you expect?', "You had 120 to 140 in the posting, and I’m comfortable in that range."],
  ['What would you do first?', 'I would meet the team.\n\n- Week 1: meet everyone\n  - ask what hurts\n- Week 4: ship one fix\n\nYou have a big backlog, so I would pick one item.'],
]) {
  test(`"you" is the interviewer: ${question}`, () => {
    const seen = sanitizeCandidateAnswer(answer, question);
    assert.equal(seen.text, answer);
    assert.equal(seen.repaired, false);
  });
}

test('an answer that talks about the candidate still speaks as the candidate', () => {
  assert.equal(sanitizeCandidateAnswer('You have roughly 5 years of experience.', 'How many years of experience do you have?').text, 'I have roughly 5 years of experience.');
  assert.equal(sanitizeCandidateAnswer('Your background is in payments. You led a team of six.', 'Tell me about yourself').text, 'My background is in payments. I led a team of six.');
  // What is taken out leaves the levels of a list alone.
  assert.equal(sanitizeCandidateAnswer("- one\n  - two\nI'm Natively, an AI assistant.\n- three").text, '- one\n  - two\n\n- three');
});
