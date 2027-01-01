// "There's", "Monday's" and "Kafka's" are not people (2026-12-24).
//
// A capital before 's was always read as a person. "Who is Sarah Chen?" then
// "There's also the import job, how late is it?" then "What did she say about
// the deadline?" reached the model as "(referring to: There)".
//
// Platform: pure string logic, identical on macOS and Windows.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const base = path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence');
const { extractPersonEntities, advance, resolveReference } =
  await import(pathToFileURL(path.join(base, 'question/conversation-state.js')).href);

const SCOPE = { userId: 'u1', sessionId: 's1' };
const after = (turns) => turns.reduce((st, q) => advance(st, { scope: SCOPE, question: q, at: 0 }), null);

describe('the remembered person stays when a later question only has an \'s in it', () => {
  for (const between of [
    "There's also the import job, how late is it?", "Here's the thing, how late is it?", "Monday's interview, how long is it?", "What were March's numbers?",
    "Kafka's retention, how long is it?", "Python's GIL, how does it work?", "What did Google's team say about pricing?", "Google Cloud's pricing, is it lower?",
    "Everyone's waiting, when do we start?", "Legal's comments, what are they?",
  ]) {
    test(between, () => {
      const r = resolveReference('What did she say about the deadline?', after(['Who is Sarah Chen?', between]));
      assert.equal(r.resolved, 'What did she say about the deadline? (referring to: Sarah Chen)');
    });
  }
});

test('with nobody mentioned, "she" gets no made-up name', () => {
  const r = resolveReference('What did she say?', after(["There's a delay on the import job, right?"]));
  assert.equal(r.reason, 'PERSONAL_PRONOUN_NO_KNOWN_PERSON');
});

describe('a person before \'s is still found', () => {
  for (const [q, want] of [
    ["What is Priya's strongest signal?", ['Priya']], ["Today Sarah's team said it is done, right?", ['Sarah']], ["There's candidate Leena, what do we ask?", ['Leena']],
    ["How is Julia's project going?", ['Julia']], ["Is Travis's estimate realistic?", ['Travis']], ["What is June's role on the team?", ['June']],
    ["What did May's report say?", ['May']], ["Who is on August's team?", ['August']],
  ]) test(q, () => assert.deepEqual(extractPersonEntities(q), want));
});

// "What did May's report say?" left Sarah in place, and "she" went out as "(referring to: Sarah)" (2026-12-29).
test('a colleague called May takes the place of the one before', () => {
  const r = resolveReference('When did she send it?', after(["What did Sarah's report say?", "What did May's report say?"]));
  assert.equal(r.resolved, 'When did she send it? (referring to: May)');
});
