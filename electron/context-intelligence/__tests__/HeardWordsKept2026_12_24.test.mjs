// The words of a heard question reach the model and the retriever (2026-12-24).
//
// The filler rules are written for routing, where a lost word costs nothing, but
// their output was also the model's "# Question" line and the retrieval query:
//   "Which languages do you know?"        -> "Which languages do?"
//   "How would you find the right node?"  -> "How would you find the node?"
//   "...from twenty twenty two to ..."    -> "...from twenty two to ..."
//   "Can you draw an ER diagram?"         -> "Can you draw an diagram?"
// Now the model and the retriever get their own text, from which only words that
// cannot be part of the question are taken. Routing reads what it read before
// (YouKnowIsAVerb2026_11_29, SttFillersAndDocDeixis2026_09_07).
//
// Platform: pure string logic, identical on macOS and Windows.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const base = path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence');
const load = (rel) => import(pathToFileURL(path.join(base, rel)).href);
const { decide } = await load('orchestration/orchestrator.js');
const { composePrompt } = await load('generation/prompt-composer.js');
const { resolveModePolicy } = await load('policies/mode-policy-registry.js');
const { stripSttFillers } = await load('question/turn-classifier.js');
const { cleanUtterance } = await load('question/question-resolver.js');
const { createLegacyRetrievalPort } = await load('retrieval/legacy-retrieval-port.js');

const heard = (q, modeId = 'technical-interview', field = 'transcriptQuestion') => {
  const decision = decide({
    requestId: 'r', requestSequence: 1, surface: 'what-to-answer', modeId, scope: { userId: 'local' }, sessionId: 's',
    [field]: q, attachedSourceCount: 1, hasAttachedDocuments: true, attachedCorpusTokens: 3000, inLiveMeeting: true,
  });
  const { user } = composePrompt({ decision, policy: resolveModePolicy(modeId), evidence: [], heardQuestion: true });
  return { decision, query: decision.retrievalPlan.queries[0], line: /# Question\n([^\n]*)/.exec(user)[1] };
};

describe('a word of the question is not taken for a filler', () => {
  for (const q of [
    'Which languages do you know?', 'What do you know about our company?', 'How would you know if the cache is stale?', 'Tell me what you know about Kafka',
    'Do you know what a mutex is?', 'How would you find the right node in a binary tree?', 'What is the difference between a left join and the right join?',
    'How does the like operator work in SQL?', 'What is so special about Rust?', 'What is okay to share?', 'What are you working on right now?',
    'What should I do so you can approve it?', 'How did revenue change from twenty twenty two to twenty twenty three?', 'the port is eighty eighty',
    'Based on what you know would you recommend it?', 'What is the use of like in SQL?',
    'Does the function return 1 1 2 3 5?', 'What is the complexity of n log log n?', 'Can you draw an ER diagram for this?', 'Wie lange ist er schon im Team?',
    'What does i mean in this loop?', 'Spricht er Deutsch?', 'Kommt er um 9 oder um 10 Uhr?', 'Você tem um exemplo?', 'Er du klar?',
    // A border between letters is not the end of a word: these lost their "er" and "um".
    'Il faut créer une table ici', 'Kdy je večer schůzka?', 'Jest tłum ludzi na scenie',
  ]) {
    test(q, () => {
      for (const field of ['transcriptQuestion', 'manualQuestion']) {
        const { line, query } = heard(q, 'technical-interview', field);
        assert.ok(line.startsWith(q), `the model reads: ${line}`);
        assert.equal(query, q);
      }
    });
  }
});

describe('fillers and stutters still go', () => {
  for (const [q, clean] of [
    ['What is arh the enterprise floor discount um pct?', 'What is the enterprise floor discount pct?'],
    ['What is erm the erm basically period for churn pct?', 'What is the period for churn pct?'],
    ['what is right the the annual um discount you know pct', 'what is the annual discount pct'],
    ['For okay so proposal, what is erm the acv um usd?', 'For proposal, what is the acv usd?'],
    ['So, you know, what is the price?', 'So, what is the price?'], ['Have you, uh, used GraphQL?', 'Have you used GraphQL?'],
    ['I mean, how does it scale?', 'how does it scale?'], ['How does like a load balancer work?', 'How does a load balancer work?'],
    ['What is like the biggest risk here?', 'What is the biggest risk here?'], ['Where do you see yourself in like five years?', 'Where do you see yourself in five years?'],
    ['How you know would you test it?', 'How would you test it?'], ['how many hmm retailers did did PriceX cover', 'how many retailers did PriceX cover'],
  ]) {
    test(q, () => {
      const { line, query } = heard(q, 'sales');
      assert.ok(line.startsWith(clean), `the model reads: ${line}`);
      assert.equal(query, clean);
    });
  }
});

test('routing reads the text it read before', () => {
  const { decision } = heard('Do you know the SLA terms?');
  assert.equal(decision.resolvedQuestion, 'Do the SLA terms?');
  assert.ok(!decision.questionTypes.includes('PERSONAL_EXPERIENCE'));
});

test('the embedding warmed ahead of time is the one of the retrieval query', () => {
  // main.ts warms stripSttFillers(text): a different text would never hit the cache.
  const q = 'So what do you know about um the right side of the org chart?';
  assert.equal(heard(q).query, stripSttFillers(q));
});

test('the second lookup, for an exact code, searches the code as it was said', async () => {
  const searched = [];
  const none = new Map();
  const port = createLegacyRetrievalPort({
    registry: { sourceTypes: none, activeVersions: none, chunkVersions: none, sourceScopes: none },
    retrieve: async (query) => { searched.push(query); return []; },
  });
  await port.retrieve({ decision: heard('What does ERR-40-12 mean?', 'general').decision });
  assert.deepEqual(searched, ['What does ERR-40-12 mean?', 'ERR-40-12']);
});

// 2026-12-28: "What is an HMM?" reached the model as "What is an?".
test('a name in capitals and Go\'s "err" are no hesitation; the sounds still go', () => {
  for (const q of ['What is an HMM?', 'What does the AH protocol do in IPsec?', 'What is a UM in SAP?', 'How do you handle err in Go?', 'Compare a CRF, HMM, and an LSTM.']) assert.equal(stripSttFillers(q), q);
  assert.equal(cleanUtterance('Compare a CRF, HMM, and an LSTM.'), 'Compare a CRF, HMM, and an LSTM.');
  assert.equal(stripSttFillers('Hmm, what is a mutex?'), 'what is a mutex?');
  assert.equal(stripSttFillers('What is, uh, a mutex?'), 'What is a mutex?');
  assert.equal(stripSttFillers('Er, what is errr a mutex?'), 'what is a mutex?');
  assert.equal(stripSttFillers('UM, WHAT IS HMM A MUTEX?'), 'WHAT IS A MUTEX?', 'a transcript all in capitals is read as before');
  assert.equal(stripSttFillers('CAN YOU DRAW AN ER DIAGRAM?'), 'CAN YOU DRAW AN ER DIAGRAM?');
  assert.equal(cleanUtterance('Have you, uh, used GraphQL?'), 'Have you used GraphQL?');
});
