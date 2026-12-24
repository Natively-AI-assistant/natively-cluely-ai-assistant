// A follow-up that runs a second time refers to what came before it, not to itself (2026-12-24).
//
// The first run had already become "the previous question", so pressing the
// hotkey again on "Why did you choose that?" sent it as
// "Why did you choose that? (follow-up to: "Why did you choose that?")".
// The same happened when a heard question was answered before its last words
// arrived, and when a stopped answer was asked for again.
//
// Platform: pure string logic, identical on macOS and Windows.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const base = path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence');
const load = (p) => import(pathToFileURL(path.join(base, p)).href);
const { advanceConversationState, resolveAgainstSession, recordAnswerSummary, clearConversationState } = await load('question/conversation-state-store.js');
const { orchestrate } = await load('orchestration/orchestrator.js');
const { createLegacyRetrievalPort } = await load('retrieval/legacy-retrieval-port.js');

let n = 0;
/** One conversation: ask(question, answer or null when it was stopped) returns the question as the model gets it. */
function conversation(heard = true) {
  const sessionId = `m:second-run-${n++}`;
  const scope = { userId: 'u', sessionId };
  return (question, answer = null) => {
    const { resolved } = resolveAgainstSession(sessionId, question, scope, { heard, modeId: 'looking-for-work' });
    advanceConversationState({ sessionId, scope, question });
    if (answer) recordAnswerSummary(sessionId, answer, undefined, question, { from: 'meeting' });
    return resolved;
  };
}
const FIRST = ['Walk me through the notification service you built.', 'I built it as a small Go service that reads from Kafka and fans out to email and push.'];

for (const [when, answer] of [
  ['the first run was stopped', null],
  ['the first run was answered', 'It kept retries simple and each part could grow on its own.'],
  ['its answer named something else', 'We moved off Redis because it lost messages.'],
]) {
  describe(`heard again, ${when}: the second and third run refer to the same thing as the first`, () => {
    for (const q of ['Why did you choose that?', 'Why?', 'Can you elaborate?', 'What should I say?', 'What about latency?', 'What is its time complexity?']) {
      test(q, () => {
        const ask = conversation();
        ask(...FIRST);
        const first = ask(q, answer);
        assert.match(first, /Kafka|notification service/);
        assert.equal(ask(q, answer), first);
        assert.equal(ask(q.replace('?', '')), first.replace(q, q.replace('?', '')), 'a missing question mark is the same question');
      });
    }
  });
}

test('a question answered before its last words arrived is not what the finished one refers to', () => {
  const ask = conversation();
  ask(...FIRST);
  ask('And why did you');
  assert.equal(ask('And why did you choose that?'), 'And why did you choose that? (referring to: Kafka, named in the previous answer)');
});

test('the question right before it counts, also when that one was stopped', () => {
  const ask = conversation();
  ask(...FIRST);
  ask('How do you handle conflict in a team?');
  ask('Can you elaborate?');
  assert.equal(ask('Can you elaborate?'), 'Can you elaborate? (follow-up to: "How do you handle conflict in a team?")');
});

test('with nothing before it, the second run gets no made-up reference', () => {
  const ask = conversation();
  ask('Why did you choose that?');
  assert.equal(ask('Why did you choose that?'), 'Why did you choose that?');
});

test('"Why did you ignore the other values?" twice: both see the earlier question\'s sources', async () => {
  clearConversationState();
  const ids = ['cur', 'old'];
  const registry = {
    sourceTypes: new Map(ids.map((id) => [id, 'REFERENCE_FILE'])), activeVersions: new Map(ids.map((id) => [id, 'v1'])),
    chunkVersions: new Map(ids.map((id) => [id, 'v1'])), sourceScopes: new Map(ids.map((id) => [id, { userId: 'u' }])),
  };
  const port = createLegacyRetrievalPort({ registry, retrieve: async () => [
    { sourceId: 'cur', fileName: 'current-plans.md', chunkIndex: 0, text: 'Team plan costs $499 per month.', score: 0.7, metadata: { documentStatus: 'current' } },
    { sourceId: 'old', fileName: 'superseded-plans.md', chunkIndex: 0, text: 'Team plan costs $299 per month.', score: 0.9, metadata: { documentStatus: 'retired' } },
  ] });
  const ask = async (q) => (await orchestrate({
    requestId: 'r', requestSequence: 1, surface: 'manual_chat', modeId: 'sales', scope: { userId: 'u', modeId: 'sales' }, sessionId: 'second-run-why', manualQuestion: q,
  }, port)).decision.precedenceHistory?.question;
  await ask('What is the current Team price?');
  assert.match(await ask('Why did you ignore the other values?'), /current Team price/);
  assert.match(await ask('Why did you ignore the other values?'), /current Team price/);
});

describe('unchanged', () => {
  test('TYPED again after an answer, "Why?" asks about that answer', () => {
    const ask = conversation(false);
    ask(...FIRST);
    ask('Why?', 'We moved off Redis because it lost messages.');
    assert.equal(ask('Why?'), 'Why? (referring to: Redis, named in the previous answer)');
  });
  test('"Why?", answered, then "Why not?" are two questions', () => {
    const ask = conversation();
    ask('How do you handle conflict in a team?', 'I talk to each person first.');
    ask('Why?', 'It keeps people calm.');
    assert.equal(ask('Why not?'), 'Why not? (follow-up to: "Why?")');
  });
  test('a stopped question that names its subject stays the subject', () => {
    const ask = conversation(false);
    ask(...FIRST);
    ask('Explain the refund policy');
    assert.match(ask('Explain the refund policy, shorter'), /how to phrase the answer to "Explain the refund policy"/);
  });
});
