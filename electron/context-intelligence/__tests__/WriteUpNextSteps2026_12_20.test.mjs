// A write-up that reports a step nobody took (2026-12-20).
//
// "write a two line case note for this call" gave "Identity verified, loss claim opened". The agent had said "I will
// check how long a claim takes"; the app, in a suggested line, "I can start the claim now". Under a request to write
// the meeting up the code now lists the user's own spoken sentences about what happens next, word for word.
// NATIVELY_WRITE_UP_NEXT_STEPS=0 turns it off. Text only: the same on macOS and Windows.
// Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { ownNextSteps, writeUpNextStepsNote, writeUpNeedsOwnSpeech } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/writeUpNextSteps.js')).href);
const require = createRequire(import.meta.url);
const { composePrompt } = require(path.join(dist, 'context-intelligence/generation/prompt-composer.js'));
const { decide } = require(path.join(dist, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(dist, 'context-intelligence/policies/mode-policy-registry.js'));
const OFF = { NATIVELY_WRITE_UP_NEXT_STEPS: '0' };

const CALL = [
  '[INTERVIEWER]: Salam, is that Saïs Express? My rug never arrived. Can you tell me where it is?',
  '[ME]: I will look. Can I have the tracking number and your phone number first?',
  '[INTERVIEWER]: How much would I get back, and how long does a claim take?',
  '[ME]: Without a declared value it is up to one thousand dirhams. I will check how long a claim takes.',
  '[INTERVIEWER]: My neighbour says you also give a free voucher when a parcel is late. Can I have one?',
  '[ME]: I have nothing on vouchers here. I will check that for you.',
  '[INTERVIEWER]: Do you deliver to Spain?',
  '[ME]: I am sorry, we only deliver within Morocco.',
].join('\n');
const Q = 'write a two line case note for this call';

describe('the user\'s own spoken next steps', () => {
  test('the whole line, with the question it answered', () => {
    assert.deepEqual(ownNextSteps(CALL), [
      'I will look. Can I have the tracking number and your phone number first? [answering: "Can you tell me where it is?"]',
      'Without a declared value it is up to one thousand dirhams. I will check how long a claim takes. [answering: "How much would I get back, and how long does a claim take?"]',
      'I have nothing on vouchers here. I will check that for you. [answering: "Can I have one?"]',
    ]);
  });
  test('the forms that count', () => {
    for (const line of ["I'll send the quote tonight.", 'We will call you on Monday.', 'Let me check that with the team.', 'Let us measure again before you order.', "I'm going to raise it with finance.",
      'I need to check that and come back to you.', 'I would have to ask the cooperative.', 'I can send you the schedule.', "I won't be able to confirm before Friday.", 'I can confirm it after the call.'])
      assert.equal(ownNextSteps(`[ME]: ${line}`).length, 1, line);
  });
  test('not a next step', () => {
    for (const line of ['It is sixty dirhams, and sixty six from the first of April.', 'Thanks, let us go through the list.', "Let's start with the budget.", 'Let me think.', 'Ten percent.', 'I can see it on the screen.', 'I checked that yesterday.'])
      assert.deepEqual(ownNextSteps(`[ME]: ${line}`), [], line);
  });
  test('a short yes to a request counts; a yes to a plain question does not', () => {
    assert.deepEqual(ownNextSteps('[INTERVIEWER]: Could you send me the quote today?\n[ME]: Of course.'), ['Of course. [answering: "Could you send me the quote today?"]']);
    assert.deepEqual(ownNextSteps('[INTERVIEWER]: Hello Thilini, can you see and hear me?\n[ME]: Yes, clearly, hello.'), []);
    assert.deepEqual(ownNextSteps('[INTERVIEWER]: Could you tell me the price?\n[ME]: Sure, it is sixty.'), []);
  });
  test('only the user\'s lines, the latest ten, none twice', () => {
    assert.deepEqual(ownNextSteps('[INTERVIEWER]: I will send you the drawings.'), []);
    const many = Array.from({ length: 14 }, (_, i) => `[ME]: I will send item ${i + 1}.`).join('\n');
    const got = ownNextSteps(many); assert.equal(got.length, 10); assert.equal(got[0], 'I will send item 5.'); assert.equal(got[9], 'I will send item 14.');
    assert.equal(ownNextSteps('[ME]: I will check.\n[ME]: I will check.').length, 1);
  });
});

describe('the line under a write-up request', () => {
  const base = { typedByUser: true, heard: false, question: Q, ownSpeech: CALL };
  test('lists them, then one sentence', () => {
    const note = writeUpNextStepsNote(base);
    assert.ok(note.startsWith('\n(What the user said aloud about what happens next, word for word:\n- I will look.'), note);
    assert.ok(note.includes('\n- I have nothing on vouchers here. I will check that for you. [answering: "Can I have one?"]\nA line the app suggested is not something that happened:'), note);
    assert.ok(note.endsWith("only what the meeting's own speech shows.)"));
  });
  test('the user spoke but named no next step', () => {
    const note = writeUpNextStepsNote({ ...base, ownSpeech: '[INTERVIEWER]: Do you deliver to Spain?\n[ME]: I am sorry, we only deliver within Morocco.' });
    assert.ok(note.startsWith('\n(The user said nothing aloud about a next step of their own. A line the app suggested'), note);
  });
  test('nothing: no speech of the user, not typed, heard, another kind of question, "my notes", switched off', () => {
    assert.equal(writeUpNextStepsNote({ ...base, ownSpeech: undefined }), '');
    assert.equal(writeUpNextStepsNote({ ...base, ownSpeech: '[INTERVIEWER]: Hello?' }), '');
    assert.equal(writeUpNextStepsNote({ ...base, typedByUser: false }), '');
    assert.equal(writeUpNextStepsNote({ ...base, heard: true }), '');
    assert.equal(writeUpNextStepsNote({ ...base, question: 'what do i say if he asks for a refund' }), '');
    assert.equal(writeUpNextStepsNote({ ...base, question: 'give me the short version of my notes' }), '');
    assert.equal(writeUpNextStepsNote({ ...base, env: OFF }), '');
  });
  test('which typed requests the caller sends the speech for', () => {
    for (const q of [Q, 'write a three line follow up email for him', 'summarise the meeting so far', 'draft a recap for the owner', 'write a two line thank you message to the interviewer'])
      assert.equal(writeUpNeedsOwnSpeech(q), true, q);
    for (const q of ['what is the claim deadline', 'did i tell him the price', 'give me the short version of my notes']) assert.equal(writeUpNeedsOwnSpeech(q), false, q);
    assert.equal(writeUpNeedsOwnSpeech(Q, OFF), false);
  });
});

describe('in the composed prompt', () => {
  const withEnv = (env, fn) => { const before = {}; for (const k of Object.keys(env)) { before[k] = process.env[k]; process.env[k] = env[k]; } try { return fn(); } finally { for (const k of Object.keys(env)) { if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k]; } } };
  const compose = (modeId, extra = {}) => {
    const { question = Q, ...over } = extra;
    const d = decide({ requestId: 'r', requestSequence: 1, surface: 'chat', modeId, scope: { userId: 'u1', sessionId: 's' }, sessionId: 's', manualQuestion: question });
    return composePrompt({ decision: d, policy: MODE_POLICIES[modeId], evidence: [], typedByUser: true, heardQuestion: false, conversationSummary: CALL, ownSpeech: CALL, now: new Date(2027, 2, 11, 10, 0, 0), ...over }).user;
  };
  test('every mode: once, after the question, and the only difference against off', () => {
    for (const modeId of ['general', 'call-center', 'sales', 'recruiting', 'team-meet', 'looking-for-work', 'technical-interview', 'lecture', 'seminar']) {
      const on = compose(modeId); const off = withEnv(OFF, () => compose(modeId));
      const line = writeUpNextStepsNote({ typedByUser: true, heard: false, question: Q, ownSpeech: CALL });
      assert.equal(on.split(line).length, 2, modeId);
      assert.ok(on.indexOf(line) > on.lastIndexOf('# Question'), modeId);
      assert.equal(on.replace(line, ''), off, modeId);
    }
  });
  test('another typed question, or no speech sent: unchanged', () => {
    assert.equal(compose('sales', { question: 'what is the claim deadline' }), withEnv(OFF, () => compose('sales', { question: 'what is the claim deadline' })));
    assert.equal(compose('sales', { ownSpeech: undefined }), withEnv(OFF, () => compose('sales', { ownSpeech: undefined })));
  });
  test('the caller sends the whole meeting\'s speech for a write-up request', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'electron/ipcHandlers.ts'), 'utf8');
    assert.ok(src.includes('if (!asksOwnPastSpeech(v3Question) && !writeUpNeedsOwnSpeech(v3Question)) return undefined;'));
  });
});
