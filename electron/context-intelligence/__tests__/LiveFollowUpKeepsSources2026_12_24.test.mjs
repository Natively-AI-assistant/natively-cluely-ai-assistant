// A short follow-up in a live meeting reads the documents its subject came from
// (2026-12-24).
//
// "Tell me about your work with Kubernetes." is answered from the résumé. The
// "Why?" that follows has no words of its own to say so, and since 2026-08-28 it
// takes the sources of the turn before. In a live meeting it did not: there the
// classifier adds a meeting claim to every follow-up, and that counted as the
// question naming its own source. A résumé short enough to be sent whole came
// along anyway; from a longer one, "Why?" was answered without a single passage.
//
// Platform: pure decision logic, identical on macOS and Windows.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence');
const { orchestrate } = await import(pathToFileURL(path.join(dist, 'orchestration/orchestrator.js')).href);
const { recordAnswerSummary } = await import(pathToFileURL(path.join(dist, 'question/conversation-state-store.js')).href);

const RESUME_ASK = 'Tell me about your work with Kubernetes at Acme.';
let sessions = 0;

/** The sources that `next` reads after `first` was asked and answered, with a résumé too long to be sent whole. */
async function sourcesOf(next, { first = RESUME_ASK, modeId = 'looking-for-work', heard = true, live = true } = {}) {
  const sessionId = `live-follow-up-${sessions++}`;
  const asked = [];
  const port = { retrieve: async ({ decision }) => { asked.push(decision.retrievalPlan.sourceTypes); return { evidence: [], attempts: [] }; } };
  const ask = (question) => orchestrate({
    requestId: `r${asked.length}`, requestSequence: asked.length + 1, surface: heard ? 'what-to-answer' : 'manual-chat', modeId,
    scope: { userId: 'u', sessionId }, sessionId, [heard ? 'transcriptQuestion' : 'manualQuestion']: question, questionHeard: heard, inLiveMeeting: live,
    attachedSourceCount: 1, hasAttachedDocuments: true, attachedCorpusTokens: 90000, profileWhole: { tokens: 9000, docs: 2 },
  }, port);
  await ask(first);
  recordAnswerSummary(sessionId, 'I ran the Kubernetes clusters at Acme for two years.', undefined, first, { from: heard ? 'meeting' : 'chat' });
  const { decision } = await ask(next);
  assert.deepEqual(asked.at(-1), decision.retrievalPlan.sourceTypes, 'what was planned is what is searched');
  return [...decision.retrievalPlan.sourceTypes].sort();
}

describe('a follow-up without words of its own, in a live meeting', () => {
  for (const next of ['Why?', 'How so?', 'Why that?', 'How come?']) {
    test(`heard "${next}" reads the résumé again`, async () => {
      assert.deepEqual(await sourcesOf(next), ['MEETING_TRANSCRIPT', 'PROFILE_FACT', 'REFERENCE_FILE', 'RESUME']);
    });
  }
  test('typed during the meeting as well', async () => {
    assert.ok((await sourcesOf('Why?', { heard: false })).includes('RESUME'));
  });
  test('the candidate\'s file in Recruiting', async () => {
    assert.ok((await sourcesOf('Why?', { modeId: 'recruiting', first: 'What did the candidate say about Kubernetes in the resume?' })).includes('CANDIDATE_FILE'));
  });
  test('it reads what the same words read outside a meeting', async () => {
    for (const next of ['Why?', 'What is the difference between that and Docker?']) assert.deepEqual(await sourcesOf(next), await sourcesOf(next, { heard: false, live: false }), next);
  });
});

describe('unchanged', () => {
  test('a follow-up that asks what was said reads the meeting, not the résumé', async () => {
    for (const next of ['What did they say about that?', 'What did we decide about it?']) assert.ok(!(await sourcesOf(next)).includes('RESUME'), next);
  });
  test('a question of its own takes nothing over', async () => {
    assert.deepEqual(await sourcesOf('What is Docker?'), ['MEETING_TRANSCRIPT']);
  });
  test('a subject that did not come from the résumé does not bring it in', async () => {
    assert.ok(!(await sourcesOf('Why?', { first: 'What is Kubernetes?' })).includes('RESUME'));
  });
});
