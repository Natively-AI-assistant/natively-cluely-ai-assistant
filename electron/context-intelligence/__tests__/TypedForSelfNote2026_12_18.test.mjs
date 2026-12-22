// A question the user types mid-call in Sales or Call center is answered to the user (2026-12-18).
//
// In those two modes the persona speaks to the customer and closes with a question to them, and a privately typed
// question got the same treatment: "is training on the sheet" came back "Yes, training is on the sheet: two 1 hour
// remote sessions, included. Would it help to walk through what those sessions cover for your reception team?", and
// "what do i need to check first" came back "I need to check your identity ... Could you give me those two?".
// Three new meetings of typed questions, recorded four times: 14 of 44 answers in these two modes spoke to the
// customer (Recruiting 0 of 20). Recorded requests replayed with and without the line, alternating: answers ending
// with a question 7 of 44 without, 0 of 44 with, at the same length (65 and 64 words).
// The wording is short on purpose: a first form ("and only they read the answer: answer them directly") made a
// summary count the customer's opening remark as a question in 9 of 10 replays (1 of 14 without a line, 1 of 14
// with this one).
// A request for words or questions FOR the other person, and the customer's words relayed as they came ("she wants
// 20 percent off"), get no line and are byte-identical. The answers speak to the user as "you": that is the default
// here, behind NATIVELY_TYPED_FOR_SELF_NOTE=0, until the owner says which voice a typed answer should have.
// Text only: no platform branch.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/TypedForSelfNote2026_12_18.test.mjs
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
const { typedForSelfNote, TYPED_FOR_SELF_NOTE } = composer;

const env = (name, value, fn) => { const before = process.env[name]; if (value === undefined) delete process.env[name]; else process.env[name] = value; try { return fn(); } finally { if (before === undefined) delete process.env[name]; else process.env[name] = before; } };
const off = (fn) => env('NATIVELY_TYPED_FOR_SELF_NOTE', '0', fn);
const note = (question, modeId = 'sales', extra = {}) => typedForSelfNote({ modeId, typedByUser: true, heard: false, question, ...extra });

const OWN = ['summarise what she has asked so far', 'what has she not asked about yet', 'what would starter cost her', 'which of her questions did i answer with a no',
  'what is the first year total on practice with the 12 month term', 'is training on the sheet', 'what do i need to check first', 'summarise what he wants', 'list what i have told him so far',
  'does the guide say anything about smart meters', 'give me the claim rules in two sentences', 'what did i say about the fee', 'give me a quick summary of the plans'];
const FOR_THEM = ['what do i say if she asks for 20 percent off', 'give me two questions to ask him', 'give me three questions to ask them', 'what should i ask her next', 'draft a reply to that',
  'how do i answer that', 'how should i put the price to her', 'write the follow-up email', 'give me a line for the pricing objection', 'what can i offer her instead', 'reword that for her',
  'tell her about the setup fee', 'what did i offer her', 'their budget ceiling is $30,000 for the year. how do i position 60 seats against that?', 'what to say about the delay', 'help me answer the pricing question', 'what questions should i ask',
  'make that shorter (rephrasing request: how to phrase the answer to "What does it cost?")'];

describe('the note', () => {
  test('the user\'s own question, in Sales and Call center', () => {
    for (const q of OWN) for (const m of ['sales', 'call-center']) {
      assert.equal(note(q, m), TYPED_FOR_SELF_NOTE, `${m}: ${q}`);
      assert.equal(off(() => note(q, m)), '', `off: ${q}`);
    }
  });
  test('words, a question or a message for the other person: no note', () => {
    for (const q of FOR_THEM) assert.equal(note(q), '', q);
  });
  test('the other person\'s words relayed as they came: no note', () => {
    for (const q of ['she wants 20 percent off', 'she says it is too expensive', 'she just asked if there is a setup fee', 'she asked about weekend support', 'he says he already sent a reading last week',
      'he wants his credit refunded', 'he is asking for a payment plan', 'the customer wants to cancel', 'ok, she wants a discount', 'they need it by friday']) assert.equal(note(q), '', q);
    // A question ABOUT the other person is the user's own.
    for (const q of ['can he pay next week without a fee', 'what would starter cost her', 'summarise what he wants']) assert.equal(note(q, 'call-center'), TYPED_FOR_SELF_NOTE, q);
  });
  test('the wording stays short: no "answer them directly", no "only they read"', () => {
    assert.doesNotMatch(TYPED_FOR_SELF_NOTE, /answer them directly|only they read/);
    assert.ok(TYPED_FOR_SELF_NOTE.length < 140);
  });
  test('only a typed question, only those two modes', () => {
    const q = 'is training on the sheet';
    for (const m of ['general', 'recruiting', 'team-meet', 'looking-for-work', 'technical-interview', 'lecture', 'seminar', null]) assert.equal(note(q, m), '', String(m));
    assert.equal(note(q, 'sales', { heard: true }), '');
    assert.equal(note(q, 'sales', { typedByUser: false }), '');
    assert.equal(note('', 'sales'), '');
  });
  test('the mode list can be replaced', () => {
    assert.equal(env('NATIVELY_TYPED_FOR_SELF_MODES', 'recruiting', () => note('is training on the sheet', 'recruiting')), TYPED_FOR_SELF_NOTE);
    assert.equal(env('NATIVELY_TYPED_FOR_SELF_MODES', 'recruiting', () => note('is training on the sheet', 'sales')), '');
    assert.equal(env('NATIVELY_TYPED_FOR_SELF_MODES', '', () => note('is training on the sheet', 'sales')), '');
  });
  test('it sets no wording for the answer', () => assert.doesNotMatch(TYPED_FOR_SELF_NOTE, /"/));
});

describe('in the composed request', () => {
  const user = (q, modeId, extra = {}) => composer.composePrompt({
    decision: decide({ requestId: 'r', requestSequence: 1, surface: 'manual-chat', modeId, scope: { userId: 'local' }, sessionId: 's', transcriptQuestion: q }),
    policy: MODE_POLICIES[modeId], evidence: [], typedByUser: true, ...extra,
  }).user;
  test('right under the typed question', () => {
    const u = user('is training on the sheet', 'sales');
    assert.ok(u.includes(`# Question\nis training on the sheet${TYPED_FOR_SELF_NOTE}`));
    assert.ok(!off(() => user('is training on the sheet', 'sales')).includes(TYPED_FOR_SELF_NOTE));
  });
  test('a request for words to say is byte-identical with the change on and off', () => {
    for (const q of ['what do i say if she asks for 20 percent off', 'give me two questions to ask him', 'draft a reply to that', 'she wants 20 percent off', 'he says it is too expensive']) assert.equal(user(q, 'sales'), off(() => user(q, 'sales')), q);
  });
  test('other modes and heard questions are byte-identical with the change on and off', () => {
    for (const m of ['general', 'recruiting', 'seminar', 'looking-for-work']) assert.equal(user('is training on the sheet', m), off(() => user('is training on the sheet', m)), m);
    assert.equal(user('Is training included?', 'sales', { typedByUser: false, heardQuestion: true }), off(() => user('Is training included?', 'sales', { typedByUser: false, heardQuestion: true })));
  });
  test('a question the app asked from the screen, or one the user spoke, gets no note', () => {
    assert.ok(!user('is training on the sheet', 'sales', { askedByApp: true }).includes(TYPED_FOR_SELF_NOTE));
    assert.ok(!user('is training on the sheet', 'sales', { questionSpokenByUser: true }).includes(TYPED_FOR_SELF_NOTE));
  });
});
