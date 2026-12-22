// A question that asks for a number of sentences gets that number (2026-12-18).
//
// A question that states its own length gets no length default, and the style directive for it never reaches the
// model on this path, so nothing in the request carried the count. Across all recordings 7 of 46 answers ran longer
// than asked: typed "give me the main result in one sentence" in Seminar got a second sentence ("That's the main
// result on slide 5.") in 4 of 6, and a heard "What is a WMS, in one sentence?" in Sales got a question back after it
// in 2 of 2. Replayed on seven recorded requests, six times each way, interleaved: the count asked for was met in 29
// of 42 answers without the line and 42 of 42 with it (the four requests already met stayed met).
// The first wording ended "and write nothing after it", and that dropped the [[GIST]] line too (0 of 6 recorded
// answers carried it, 5 of 6 without the line). The line now counts the SPOKEN answer and names the [[GIST]] line
// as separate: count met 32 of 32, [[GIST]] kept on 14 of 14 answers past forty words (3 of 11 without that
// sentence).
// In Sales this also removes the question back to the customer that followed the one sentence. That is a choice,
// not a defect fixed: NATIVELY_SENTENCE_COUNT_LINE=0 gives the old behaviour back.
// Text only: no platform branch.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/SentenceCountLine2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron');
const composer = require(path.join(DIST, 'context-intelligence/generation/prompt-composer.js'));
const { decide } = require(path.join(DIST, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(DIST, 'context-intelligence/policies/mode-policy-registry.js'));
const { sentenceCountLine } = composer;

const SWITCH = 'NATIVELY_SENTENCE_COUNT_LINE';
const off = (fn) => { const before = process.env[SWITCH]; process.env[SWITCH] = '0'; try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; } };
const ONE = 'This question asks for one sentence: the spoken answer is exactly one sentence, with no second sentence.';
const many = (n) => `This question asks for ${n} sentences: the spoken answer is exactly ${n} sentences, with none added.`;
const GIST = ' The [[GIST]] line is not part of it.';

describe('the count the question asks for', () => {
  test('one sentence', () => {
    for (const q of ['give me the main result in one sentence', 'explain elasticity in one simple sentence', 'What is a WMS, in one sentence?', 'Tell me in a single sentence.', 'explain it in a sentence', 'Give me a one-sentence summary.']) {
      assert.equal(sentenceCountLine(q), ONE, q);
      assert.equal(off(() => sentenceCountLine(q)), '', `off: ${q}`);
    }
  });
  test('two to five', () => {
    assert.equal(sentenceCountLine('give me the claim rules in two sentences'), many('two'));
    assert.equal(sentenceCountLine('in 3 sentences, what happened?'), many('three'));
    assert.equal(sentenceCountLine('the two sentence version please'), many('two'));
    assert.equal(sentenceCountLine('Sum it up in five short sentences.'), many('five'));
  });
  test('the line sets no wording and names no source', () => {
    for (const l of [ONE, many('two')]) assert.doesNotMatch(l, /"|slide|notes/);
  });
  test('it never says "write nothing after": that dropped the [[GIST]] line', () => {
    for (const l of [sentenceCountLine('in one sentence, why?'), sentenceCountLine('in two sentences, why?', true)]) assert.doesNotMatch(l, /nothing after/i);
  });
  test('the [[GIST]] line is named as separate only where the system prompt asks for one', () => {
    assert.equal(sentenceCountLine('What is a WMS, in one sentence?', true), ONE + GIST);
    assert.equal(sentenceCountLine('give me the claim rules in two sentences', true), many('two') + GIST);
    assert.equal(sentenceCountLine('What is a WMS, in one sentence?', false), ONE);
    assert.equal(sentenceCountLine('Keep it short.', true), '');
  });
});

describe('what gets no line', () => {
  test('a loose length, a sentence that is talked about, code', () => {
    for (const q of ['Can you say that in a sentence or two?', 'Explain it in one or two sentences.', 'He wrote one sentence about it.', 'The first sentence is wrong.',
      'Write a function that splits text into sentences.', 'Keep it short.', 'What does it pay?']) assert.equal(sentenceCountLine(q), '', q);
  });
  test('a count per item, a count turned down, an upper bound, a count for the first part only', () => {
    for (const q of ['explain each limit in one sentence', 'in one sentence each, what are the limits?', 'give me a one-sentence summary of each slide', 'in one sentence per point',
      'summarise each section in two sentences', 'put every one of them in one sentence', 'not in one sentence, take your time', 'it does not have to be in one sentence', "don't answer in one sentence",
      'you answered in one sentence, say more', 'in two sentences max', 'say it in three sentences at most', 'in two sentences or less', 'explain it in one sentence and then give an example',
      'in one sentence, then the detail', 'in one sentence first']) assert.equal(sentenceCountLine(q), '', q);
    // An earlier sentence of the turn does not turn the count down.
    assert.equal(sentenceCountLine('I gave you the numbers. Sum it up in one sentence.'), ONE);
  });
  test('a count only in a previous question the resolver glued on', () => {
    assert.equal(sentenceCountLine('more on that (follow-up to: "give me the main result in one sentence")'), '');
    assert.equal(sentenceCountLine('give me the main result in one sentence (referring to: slide 5)'), ONE);
  });
});

describe('in the composed request', () => {
  const composed = (q, modeId, extra = {}) => composer.composePrompt({
    decision: decide({ requestId: 'r', requestSequence: 1, surface: 'what-to-answer', modeId, scope: { userId: 'local' }, sessionId: 's', transcriptQuestion: q }),
    policy: MODE_POLICIES[modeId], evidence: [], heardQuestion: true, ...extra,
  });
  const user = (q, modeId, extra = {}) => composed(q, modeId, extra).user;
  test('one line, as a length instruction, after the question', () => {
    const c = composed('What is a WMS, in one sentence?', 'sales');
    const line = ONE + (c.system.includes('[[GIST]]') ? GIST : '');
    assert.ok(c.user.includes(`<presentation_instruction note="Length this question asks for. Affects length ONLY.">\n${line}\n</presentation_instruction>`));
    assert.ok(c.user.indexOf(ONE) > c.user.indexOf('# Question'));
    assert.ok(!off(() => user('What is a WMS, in one sentence?', 'sales')).includes(ONE));
  });
  test('a question with no count is byte-identical with the change on and off', () => {
    for (const q of ['What does the Growth plan cost?', 'Can you say that in a sentence or two?', 'Explain each plan in one sentence.']) assert.equal(user(q, 'sales'), off(() => user(q, 'sales')), q);
  });
});
