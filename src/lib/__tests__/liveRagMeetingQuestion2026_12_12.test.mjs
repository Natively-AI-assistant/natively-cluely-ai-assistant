// Spoken turns go to the live transcript search only when they ask ABOUT the
// meeting (2026-12-12): the customer's read-out interview question was sent
// there and came back as a description of the meeting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spokenTurnAsksAboutMeeting } from '../liveRagFollowUpGate.mjs';

test("the customer's turn (an interview question read out) is not a meeting search", () => {
  const his = "Yep, I'll make it more interview-like. Suppose 2 users in different regions edit the same document while offline, then reconnect, but their changes conflict and one region is partitioned? How would your system resolve conflicts? Guarantee eventual convergence and prevent data loss while still keeping real-time collaboration for other users? What consistency guarantees would you offer, and what trade-offs would you make? All right, I'll dial it up . Suppose a single document has 100,000 concurrent editors generating 500,000 ops per second. You shard by document ID so this doc is a hotspot. How do you spread it across servers without breaking causal ordering or convergence? Then supp";
  assert.equal(spokenTurnAsksAboutMeeting(his), false);
});

test('interview and technical questions want an answer', () => {
  for (const q of [
    'Design a globally distributed real-time collaboration platform for documents.',
    'How would you shard a hot document across servers?',
    'Can you summarize your approach to conflict resolution?',
    'What would be your next steps after launching this?',
    'Tell me about a time you disagreed with your manager.',
    'What are the trade-offs of CRDTs versus operational transforms?',
    'Why do you want to work here?',
    // Review 2026-12-13: these used to match.
    'How would you design a todo list app?',
    'Design a to-do application with reminders',
    'Can you recap the CAP theorem trade-offs?',
    'What did you mean by eventual consistency in your last project?',
    'Walk me through how Kafka handles consumer groups.',
    'Explain how Raft elects a leader.',
    // Someone + a verb of speech, but the question is put to the user.
    'Amazon mentioned leadership principles, which one fits you best?',
    'Google said they value ownership. How would you show that?',
    'The interviewer asked about sharding, how would you answer?',
    'My manager suggested microservices; what would you do?',
    // Review 2 (2026-12-13): behavioural and design questions with no "you" in them.
    'Tell me about a time the client asked for something out of scope',
    'Describe a situation where the customer wanted a refund',
    'We decided to use Kafka here, how would it scale?',
    'Netflix said they use chaos engineering, how does that work',
    'Walk me through what happens when the client asked for a rollback mid-deploy',
    'Give me an example of when the team decided to cut scope',
  ]) assert.equal(spokenTurnAsksAboutMeeting(q), false, q);
});

test('questions about the meeting still use the transcript search', () => {
  for (const q of [
    'What did John say about the API gateway?',
    'What did the interviewer ask about sharding?',
    'What did we decide on the database?',
    'Who mentioned the deadline?',
    'Did anyone bring up pricing?',
    'What was discussed earlier in the call?',
    'Can you recap the last five minutes?',
    'Summarize the meeting so far',
    'What are the action items?',
    'Remind me what she said about the budget',
    'What is the meeting about?',
    // Review 2026-12-13: recall phrasings that must keep the transcript search.
    'When is the deadline John mentioned?',
    'Which database did Priya recommend?',
    'What is the budget we agreed on?',
    'What are the action items from the call?',
    'What did the client want?',
    'recap',
    // Someone + a verb of speech, not addressed to the user: recall.
    'The interviewer mentioned a deadline, when is it?',
    'What did John say to you about the launch?',
    'Which database did Priya recommend to you?',
    // Review 2 (2026-12-13): names in lower case, as speech-to-text writes them.
    'what did john say about the api gateway',
    'did priya mention the deadline',
    'when is the deadline the client mentioned',
  ]) assert.equal(spokenTurnAsksAboutMeeting(q), true, q);
});

test('empty input is not a meeting search', () => {
  assert.equal(spokenTurnAsksAboutMeeting(''), false);
  assert.equal(spokenTurnAsksAboutMeeting(undefined), false);
});
