// "Do you know GraphQL?" keeps its verb (2026-11-29). The question cleaners removed "you know" everywhere as a spoken
// filler, so the model was asked "Do GraphQL?" and the turn lost its experience notice: live, the GraphQL answer was
// the one that kept coming back without what the tool is, with "I'd pick it up quickly", and once with an invented yes.
// String work only: no platform branches, same on macOS and Windows.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/YouKnowIsAVerb2026_11_29.test.mjs
import assert from 'node:assert/strict';
import { test, describe } from 'node:test';
import { cleanUtterance } from '../../../dist-electron/electron/context-intelligence/question/question-resolver.js';
import { personalCommitmentNotice } from '../../../dist-electron/electron/context-intelligence/generation/prompt-composer.js';

describe('"you know" as the verb stays', () => {
  for (const [q, cleaned] of [
    ['Do you know GraphQL?', 'Do you know GraphQL?'],
    ['Do you know Elasticsearch?', 'Do you know Elasticsearch?'],
    ['Do you know Apache Spark? We use it for batch jobs.', 'Do you know Apache Spark? We use it for batch jobs.'],
    ['Did you know Postgres before this?', 'Did you know Postgres before this?'],
  ]) test(q, () => {
    assert.equal(cleanUtterance(q), cleaned);
  });
  test('the cleaned question still gets the experience notice', () => {
    assert.match(personalCommitmentNotice(cleanUtterance('Do you know GraphQL?'), 'technical-interview', true), /asks whether the user has done something/);
  });
});

describe('"you know" as a filler still goes', () => {
  for (const q of ['So, you know, what is the price?', 'What is, you know, the annual discount?', 'You know, have you used Docker?']) {
    test(q, () => assert.doesNotMatch(cleanUtterance(q), /you know/i));
  }
  // Unchanged on purpose: the seminar routing was measured with this cleaned form (SourcePrimaryModesAndArbitration).
  test('a longer "how do you know ...?" is cleaned as before', () => {
    assert.doesNotMatch(cleanUtterance('Five runs is not many. How do you know the gains are not just noise?'), /you know/i);
  });
});

describe('only the two interview modes route on it (review 2026-11-30)', async () => {
  const { decide } = await import('../../../dist-electron/electron/context-intelligence/orchestration/orchestrator.js');
  const route = (q, modeId) => {
    const d = decide({ requestId: 'r', requestSequence: 1, surface: 'what-to-answer', modeId, scope: { userId: 'u1', sessionId: 's' }, sessionId: 's', transcriptQuestion: q });
    return { text: d.resolvedQuestion, types: d.questionTypes.join('+'), sources: d.retrievalPlan.sourceTypes.join('+') };
  };
  test('a named thing keeps its verb in every mode, and is a question about the user\'s record only in the two interview modes', () => {
    for (const mode of ['sales', 'general', 'call-center', 'team-meet', 'lecture']) {
      const r = route('Do you know MongoDB?', mode);
      assert.equal(r.text, 'Do you know MongoDB?', mode);
      assert.ok(!r.types.includes('PERSONAL_EXPERIENCE'), `${mode}: ${r.types}`);
    }
    for (const mode of ['looking-for-work', 'technical-interview']) {
      const r = route('Do you know MongoDB?', mode);
      assert.equal(r.text, 'Do you know MongoDB?', mode);
      assert.match(r.types, /PERSONAL_EXPERIENCE/, mode);
      assert.match(r.sources, /RESUME/, mode);
    }
  });
  test('a pronoun, article or question word after "you know" is cleaned as before, in every mode', () => {
    for (const mode of ['sales', 'general', 'technical-interview']) {
      for (const q of ['Do you know the SLA terms?', 'How do you know it works?', 'Do you know what I mean?', 'And do you know the price?']) {
        assert.ok(!route(q, mode).types.includes('PERSONAL_EXPERIENCE'), `${mode}: ${q}`);
        assert.doesNotMatch(route(q, mode).text, /you know/, `${mode}: ${q}`);
      }
    }
  });
});
