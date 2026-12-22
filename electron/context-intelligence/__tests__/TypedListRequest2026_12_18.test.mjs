// A typed request for a list gets a list (2026-12-18).
//
// The list line ("answer as a short numbered list ...") rides only on a question-shaped sentence, because a heard
// "I did the migration in three steps" is a statement. A typed "list the limits as bullets" has no question word and
// no question mark, so it got no line; "list what i want as bullets" got one only because of the word "what".
// Replayed on three recorded Seminar requests, eight times each, interleaved: with no line 13 of 24 answers were a
// paragraph; with the line below 24 of 24 were bullets, and none gained an item that was not asked for.
// Layout text only: no platform branch.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/TypedListRequest2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { listFormLine, TYPED_LIST_FORM_LINE, TYPED_BULLETS_FORM_LINE, TYPED_REQUEST_OPENER_RE, TYPED_LIST_TURNED_DOWN_RE } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);
const { ENUMERABLE_FORM_LINE } = await import(pathToFileURL(path.join(dist, 'llm/answerStyle.js')).href);

const SWITCH = 'NATIVELY_TYPED_LIST_FORM';
const off = (fn) => { const before = process.env[SWITCH]; process.env[SWITCH] = '0'; try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; } };
const line = (q, typed, types = []) => listFormLine({ questionTypes: types, resolvedQuestion: q }, typed);

describe('a typed request that opens with a request verb', () => {
  test('bullets asked for: the bullets line', () => {
    for (const q of ['list the limits as bullets', 'list my asks as bullets', 'write my status as three bullets', 'please list the risks as bullet points']) {
      assert.equal(line(q, true), TYPED_BULLETS_FORM_LINE, q);
      assert.equal(off(() => line(q, true)), '', `off: ${q}`);
      assert.equal(line(q, false), '', `heard: ${q}`);
    }
  });
  test('with a previous question glued on by the resolver (which makes the sentence question-shaped)', () => {
    const q = 'list the limits as bullets (follow-up to: "Who paid for the counters?")';
    assert.equal(line(q, true), TYPED_BULLETS_FORM_LINE);
    assert.equal(off(() => line(q, true)), ENUMERABLE_FORM_LINE);
  });
  test('"bullets" only in a previous question the resolver glued on does not count', () => {
    const q = 'give me the short version of the bradford plan (rephrasing request: how to phrase the answer to "list the limits as bullets")';
    assert.notEqual(line(q, true), TYPED_BULLETS_FORM_LINE);
    assert.equal(line(q, true), off(() => line(q, true)));
  });
  test('a list asked for without the word bullets: the list line', () => {
    for (const q of ['please list the three risks', 'give... no. list the steps to file a claim']) {
      assert.equal(line(q, true), TYPED_LIST_FORM_LINE, q);
      assert.equal(off(() => line(q, true)), '', `off: ${q}`);
    }
  });
  test('typed and question-shaped, with the word bullets: the same bullets line', () => {
    assert.equal(line('list what i want as bullets', true), TYPED_BULLETS_FORM_LINE);
    assert.equal(off(() => line('list what i want as bullets', true)), ENUMERABLE_FORM_LINE);
    assert.equal(line('list what i want as bullets', false), ENUMERABLE_FORM_LINE);
  });
  test('the lines ask for only what was asked, and set no number of items', () => {
    for (const l of [TYPED_LIST_FORM_LINE, TYPED_BULLETS_FORM_LINE]) { assert.match(l, /with only the items asked for\.$/); assert.doesNotMatch(l, /five|numbered/); }
  });
});

describe('what gets no line', () => {
  test('a list turned down, a set named in a statement, a request for sentences', () => {
    for (const q of ['rewrite that without the bullets', 'no bullets, just one sentence', 'he gave me three reasons. summarise them in a sentence', 'summarise the study in two sentences',
      'draft a reply to his offer', 'more on the funding please', 'shorter', 'the list he sent is wrong, draft a polite correction', 'remind me of the price', 'list price for plus']) {
      assert.equal(line(q, true), '', q);
    }
  });
  test('a coding task', () => assert.equal(line('list the steps as bullets', true, ['CODING_TASK']), ''));
  test('the patterns', () => {
    for (const q of ['list the limits', 'Please write it out', 'ok, summarise the call', 'and then outline the plan', 'bullet the risks']) assert.match(q, TYPED_REQUEST_OPENER_RE, q);
    for (const q of ['he listed three reasons', 'the list is wrong', 'i wrote to him already', 'what should i list']) assert.doesNotMatch(q, TYPED_REQUEST_OPENER_RE, q);
    for (const q of ['rewrite that without the bullets', 'no bullets please', 'drop the numbered list', 'not as a list']) assert.match(q, TYPED_LIST_TURNED_DOWN_RE, q);
    for (const q of ['list the limits as bullets', 'no, list them as bullets is what i meant, with the dates']) { if (q.startsWith('list')) assert.doesNotMatch(q, TYPED_LIST_TURNED_DOWN_RE, q); }
  });
});

describe('a heard or question-shaped sentence is read as before', () => {
  test('same line with the change on and off', () => {
    for (const [q, typed] of [['Walk me through the steps to deploy safely.', false], ['What are the three reasons to pick you?', false], ['what are the steps to file a claim', true],
      ['Just a few points before we wrap: Priya owns the review.', false], ['I did the migration in three steps.', false], ['list the limits as bullets', false], ['can you give me the pros and cons', true]]) {
      assert.equal(line(q, typed), off(() => line(q, typed)), q);
    }
    assert.equal(line('Walk me through the steps to deploy safely.', false), ENUMERABLE_FORM_LINE);
    assert.equal(line('I did the migration in three steps.', false), '');
  });
});
