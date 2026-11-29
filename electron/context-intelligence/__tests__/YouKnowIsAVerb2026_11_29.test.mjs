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
