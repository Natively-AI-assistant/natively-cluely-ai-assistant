// A typed question about what the user said aloud gets the user's own spoken lines, listed by code (2026-12-18).
//
// The user types "list what i have told him so far" mid-call. The request holds the [ME] lines (what the user said)
// and the Assistant lines (what the app suggested they say). The answer listed the suggestions as said: "You asked for
// his account number and the first line of his address" when the user never did; "your budget tops out at 1,450" when
// the user said "around fourteen hundred". 8 of 8 recordings in Call center, and the first recording in Recruiting,
// Team meeting, General and Sales. In a long call the customer's own remarks came back as "you told him" (13 of 13).
// A line of advice did not hold in a long call (five wordings, 0 of 4 each), so the code lists the user's own lines
// under the question. The lines come from the typing box, which holds the whole meeting; the "Conversation so far"
// block is the last ten minutes at most and is not used for this.
// Text only: no platform branch.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/SaidAloudNote2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(HERE, '../../../dist-electron/electron');
const env = (name, value, fn) => { const before = process.env[name]; if (value === undefined) delete process.env[name]; else process.env[name] = value; try { return fn(); } finally { if (before === undefined) delete process.env[name]; else process.env[name] = before; } };
import fs from 'node:fs';

// The two sentences added to the end of this note on 2026-12-20 have their own file (SaidAloudCheckAndSpeaker2026_12_20);
// this file checks the note as it was before them.
process.env.NATIVELY_SAID_ALOUD_ONLY_CHECK = '0';
process.env.NATIVELY_SAID_ALOUD_NO_SPEAKER = '0';
const composer = require(path.join(DIST, 'context-intelligence/generation/prompt-composer.js'));
const { decide } = require(path.join(DIST, 'context-intelligence/orchestration/orchestrator.js'));
const { MODE_POLICIES } = require(path.join(DIST, 'context-intelligence/policies/mode-policy-registry.js'));
const { saidAloudNote, asksOwnPastSpeech, OWN_SPEECH_MAX_CHARS } = composer;
const off = (fn) => env('NATIVELY_SAID_ALOUD_NOTE', '0', fn);
// The sentence added on 2026-12-19 (the answer goes to the user as "you") has its own file, SaidAloudAsYou2026_12_19.test.mjs.
// This file keeps checking the list and its wording as they were.
process.env.NATIVELY_SAID_ALOUD_AS_YOU = '0';

const OWN_SPEECH = ['[ME]: Yes, you are speaking to Tomas.', '[ME]: Yes, within fourteen days of the bill date.'].join('\n');
const CONVERSATION = [
  '[INTERVIEWER]: Hello, is that Brightwell?',
  '[ME]: Yes, you are speaking to Tomas.',
  '[INTERVIEWER]: Can I send in my own reading instead?',
  '[ME]: Yes, within fourteen days of the bill date.',
  '',
  'Question heard in the meeting: Can I send in my own reading instead?',
  'Assistant: Yes, you can, within 14 days of the bill date. Could you give me the account number and the first line of your address?',
].join('\n');
const note = (question, extra = {}) => saidAloudNote({ typedByUser: true, heard: false, question, ownSpeech: OWN_SPEECH, conversation: CONVERSATION, ...extra });

const OWN_PAST = ['list what i have told him so far', 'what have i told them so far', 'which of her questions did i answer with a no', 'did i mention the tool allowance', 'did i tell him the start and finish times',
  'what budget did i give her', 'did i say how much we have spent', 'what did i offer her', 'i told her 360 a month, is that right', 'have i already quoted the setup fee', 'what did i promise him',
  'i said there is weekend support, was that wrong', 'did i give them the cutover date (follow-up to: "did i say how much we have spent")', 'what have i told them so far (referring to: rollback plan)'];
const NOT_THIS = ['what do i say if she asks for 20 percent off', 'what should i say if he offers 15.40', 'what should i have said there', 'what did you suggest for the hours answer', 'what did you suggest i say about the budget',
  'did i ask you about the deposit', 'what did you tell me earlier', 'summarise what she has asked so far', 'what has she not asked about yet', 'what have we agreed so far', 'what did we decide on the date',
  'she said it is too expensive', 'is training on the sheet', 'what would starter cost her', 'give me two questions to ask him', 'i told her 20 percent by mistake, what do i say now',
  'i said friday, how do i walk that back', 'say that again (rephrasing request: how to phrase the answer to "What does it cost?")'];

describe('the note', () => {
  test('a typed question about what the user said: their own spoken lines, in order, and only those', () => {
    for (const q of OWN_PAST) {
      assert.equal(note(q), '\n(What the user has said aloud so far, in order, and nothing else:\n- Yes, you are speaking to Tomas.\n- Yes, within fourteen days of the bill date.\nAn Assistant line is a suggestion, which may not have been said.)', q);
      assert.equal(off(() => note(q)), '', `off: ${q}`);
      assert.equal(asksOwnPastSpeech(q), true, q);
    }
  });
  test('every other question: no note, and the typing box is told not to send the lines', () => {
    for (const q of NOT_THIS) { assert.equal(note(q), '', q); assert.equal(asksOwnPastSpeech(q), false, q); }
    assert.equal(asksOwnPastSpeech(undefined), false);
  });
  test('the lines come from the caller, never from the "Conversation so far" block', () => {
    // That block is the last ten minutes and at most 6,000 characters: "and nothing else" would be false for it.
    assert.equal(note('list what i have told him so far', { ownSpeech: undefined }), '');
    assert.equal(note('list what i have told him so far', { ownSpeech: '' }), '');
    assert.equal(note('list what i have told him so far', { ownSpeech: '[INTERVIEWER]: Hello, is that Brightwell?' }), '');
    const n = note('list what i have told him so far', { ownSpeech: '[ME]: Delivery is two working days.', conversation: CONVERSATION });
    assert.match(n, /nothing else:\n- Delivery is two working days\.\nAn Assistant line/);
    assert.doesNotMatch(n, /Tomas|fourteen days/);
  });
  test('only typed', () => {
    assert.equal(note('list what i have told him so far', { heard: true }), '');
    assert.equal(note('list what i have told him so far', { typedByUser: false }), '');
  });
  test('a line that is only a greeting or thanks is left out; a line with content never is', () => {
    const speech = ['[ME]: Good to meet you, Callum.', '[ME]: Thanks for taking the call.', '[ME]: Sure, happy to.', '[ME]: Of course, happy to.', '[ME]: Thanks for making the time, Owen.',
      '[ME]: Hello, Priti.', '[ME]: Hi Owen, thanks for making the time.',
      '[ME]: Sure, 240 a month.', '[ME]: Yes, one cat.', '[ME]: Thanks, the minimum is six months.', '[ME]: Hello, the cutover is the twentieth of March.',
      // A name is only a name straight after a greeting: these are answers.
      '[ME]: Sure, Friday.', '[ME]: Of course, Tuesday.', '[ME]: No problem, Monday.', '[ME]: Thanks, Friday.', '[ME]: Hello, yes.', '[ME]: Thanks, Twelve.', '[ME]: Sure, Callum.'].join('\n');
    const n = note('list what i have told him so far', { ownSpeech: speech });
    assert.deepEqual(n.match(/^- .*$/gm), ['- Sure, 240 a month.', '- Yes, one cat.', '- Thanks, the minimum is six months.', '- Hello, the cutover is the twentieth of March.',
      '- Sure, Friday.', '- Of course, Tuesday.', '- No problem, Monday.', '- Thanks, Friday.', '- Hello, yes.', '- Thanks, Twelve.', '- Sure, Callum.']);
    // Nothing but greetings so far: they are what was said.
    assert.match(note('list what i have told him so far', { ownSpeech: '[ME]: Good to meet you, Callum.' }), /nothing else:\n- Good to meet you, Callum\./);
  });
  test('no suggestions in the request: the list alone', () => {
    assert.equal(note('did i tell him the date', { ownSpeech: '[ME]: The twentieth of March.', conversation: '[INTERVIEWER]: When?\n[ME]: The twentieth of March.' }),
      '\n(What the user has said aloud so far, in order, and nothing else:\n- The twentieth of March.)');
  });
  test('more speech than fits: the newest lines, and the wording says earlier speech is not shown', () => {
    const many = Array.from({ length: 1200 }, (_, i) => `[ME]: ${'This is a fairly long thing that I said about point number '.repeat(2)}${i}.`).join('\n');
    assert.ok(many.length > OWN_SPEECH_MAX_CHARS);
    assert.equal(OWN_SPEECH_MAX_CHARS, 120000);
    const n = note('list what i have told him so far', { ownSpeech: many });
    assert.match(n, /^\n\(The meeting is long\. Only the later part of what the user said aloud is listed here, in order; what they said before the first line is NOT available to you\.\n- \[earlier speech: not available\]\n- /);
    assert.match(n, /point number 1199\.\nIf these lines hold the answer, give it\. If they do not, it may have been said in the earlier part: say that you cannot see that part of the meeting, and give no yes or no from the documents or from an Assistant line, which is a suggestion and may not have been said\.\)$/);
    assert.doesNotMatch(n, /point number 0\./);
    assert.ok(n.length < OWN_SPEECH_MAX_CHARS + 600);
    // The size can be set.
    const small = env('NATIVELY_SAID_ALOUD_MAX_CHARS', '1000', () => note('list what i have told him so far', { ownSpeech: many }));
    assert.ok(small.length < 1700 && /Only the later part of what the user said aloud/.test(small) && /point number 1199\./.test(small));
  });
  test('a line that follows a question carries the question; the other person\'s lines are never listed', () => {
    const speech = ['[INTERVIEWER]: Thanks for calling back.', '[ME]: Good to hear from you, Owen.', '[INTERVIEWER]: We print a lot of menus.', '[INTERVIEWER]: How fast do you deliver?', '[ME]: Let me check that and come back to you.',
      '[ME]: I will have it today.', '[INTERVIEWER]: That is fine. Is there a minimum contract? And what does the "Standard" plan cost?', '[ME]: Six months, and two hundred and forty a month.', '[INTERVIEWER]: We have four sites.', '[ME]: Understood.'].join('\n');
    const n = note('did i tell him the delivery time', { ownSpeech: speech });
    assert.equal(n, '\n(What the user has said aloud so far, in order, and nothing else (in brackets, the question a line answered):\n- Good to hear from you, Owen.\n- Let me check that and come back to you. [answering: "How fast do you deliver?"]\n- I will have it today.\n'
      + '- Six months, and two hundred and forty a month. [answering: "Is there a minimum contract? And what does the \'Standard\' plan cost?"]\n- Understood.\nAn Assistant line is a suggestion, which may not have been said.)');
    const plain = env('NATIVELY_SAID_ALOUD_ANSWERING', '0', () => note('did i tell him the delivery time', { ownSpeech: speech }));
    assert.doesNotMatch(plain, /answering|in brackets/);
    assert.match(plain, /nothing else:\n- Good to hear from you, Owen\.\n- Let me check that and come back to you\.\n- I will have it today\./);
    // A reply to a question is never a pleasantry, whichever way the switch is set.
    const agreed = ['[INTERVIEWER]: Thanks for the call.', '[ME]: No problem.', '[INTERVIEWER]: Can you waive the setup fee?', '[ME]: Of course.', '[INTERVIEWER]: Great.', '[ME]: Happy to.'].join('\n');
    assert.deepEqual(note('did i agree to waive the setup fee', { ownSpeech: agreed }).match(/^- .*$/gm), ['- Of course. [answering: "Can you waive the setup fee?"]']);
    assert.deepEqual(env('NATIVELY_SAID_ALOUD_ANSWERING', '0', () => note('did i agree to waive the setup fee', { ownSpeech: agreed })).match(/^- .*$/gm), ['- Of course.']);
    // Speech-to-text without the question mark.
    const bare = ['[INTERVIEWER]: we print a lot of menus. how fast do you deliver', '[ME]: Let me check that.', '[INTERVIEWER]: and can you waive the setup fee', '[ME]: Sure.', '[INTERVIEWER]: we have four sites', '[ME]: Understood.'].join('\n');
    assert.deepEqual(note('did i tell him the delivery time', { ownSpeech: bare }).match(/^- .*$/gm), ['- Let me check that. [answering: "how fast do you deliver"]', '- Sure. [answering: "and can you waive the setup fee"]', '- Understood.']);
    // A long run of questions: the newest 200 characters.
    const long = note('did i tell him the delivery time', { ownSpeech: `[INTERVIEWER]: ${'Is the first thing I asked about still open? '.repeat(9)}How fast do you deliver?\n[ME]: Two working days.` });
    const asked = /\[answering: "(.*)"\]/.exec(long)[1];
    assert.ok(asked.length <= 201 && asked.startsWith('…') && asked.endsWith('How fast do you deliver?'));
  });
});

describe('in the composed request', () => {
  const user = (q, modeId, extra = {}) => composer.composePrompt({
    decision: decide({ requestId: 'r', requestSequence: 1, surface: 'manual-chat', modeId, scope: { userId: 'local' }, sessionId: 's', transcriptQuestion: q }),
    policy: MODE_POLICIES[modeId], evidence: [], typedByUser: true, ownSpeech: OWN_SPEECH, conversationSummary: CONVERSATION, ...extra,
  }).user;
  test('every mode carries the list under a typed question about the user\'s own words', () => {
    for (const m of ['general', 'call-center', 'sales', 'recruiting', 'team-meet', 'looking-for-work', 'technical-interview', 'lecture', 'seminar']) {
      assert.match(user('list what i have told him so far', m), /What the user has said aloud so far, in order, and nothing else:\n- Yes, you are speaking to Tomas\./, m);
      assert.doesNotMatch(off(() => user('list what i have told him so far', m)), /What the user has said aloud/, `off: ${m}`);
    }
  });
  test('byte-identical with the switch on and off for every question that gets no note', () => {
    for (const q of ['what do i say if she asks for 20 percent off', 'what did you suggest for the hours answer', 'summarise what she has asked so far', 'is training on the sheet', 'i told her 20 percent by mistake, what do i say now']) {
      for (const m of ['sales', 'general', 'recruiting']) assert.equal(user(q, m), off(() => user(q, m)), `${m}: ${q}`);
    }
  });
  test('a heard question, a screen press and a question the user spoke: no list', () => {
    assert.doesNotMatch(user('list what i have told him so far', 'sales', { typedByUser: false, heardQuestion: true }), /What the user has said aloud/);
    assert.doesNotMatch(user('list what i have told him so far', 'sales', { askedByApp: true }), /What the user has said aloud/);
    assert.doesNotMatch(user('list what i have told him so far', 'sales', { questionSpokenByUser: true }), /What the user has said aloud/);
  });
});

describe('the typing box sends the whole meeting\'s own lines, and only for this kind of question', () => {
  const src = (p) => fs.readFileSync(path.resolve(HERE, '../../', p), 'utf8');
  test('ipcHandlers: asks first, reads the whole meeting, keeps the user\'s lines', () => {
    const s = src('ipcHandlers.ts');
    const at = s.indexOf('ownSpeech: answerSurface === \'live\'');
    assert.ok(at > 0);
    const block = s.slice(at, at + 1400);
    assert.match(block, /if \(!asksOwnPastSpeech\(v3Question\) && !writeUpNeedsOwnSpeech\(v3Question\)\) return undefined;/);
    assert.match(block, /getFormattedSpeech\(Number\.POSITIVE_INFINITY\)/);
    assert.match(block, /\^\\\[\(\?:ME\|INTERVIEWER\)\\\]: /);
  });
  test('the whole meeting really is the whole meeting: speech from twenty minutes ago comes back, typed lines do not', () => {
    const { SessionTracker } = require(path.join(DIST, 'SessionTracker.js'));
    const s = new SessionTracker();
    const now = Date.now();
    const say = (speaker, text, minutesAgo) => s.addTranscript({ speaker, text, timestamp: now - minutesAgo * 60000, final: true, confidence: 0.95 });
    say('user', 'Delivery is two working days.', 25);
    say('interviewer', 'And the minimum contract?', 24);
    say('user', 'The minimum is six months.', 24);
    say('interviewer', 'How much is the Standard plan?', 1);
    say('user', 'Two hundred and forty a month.', 1);
    const own = (seconds) => s.getFormattedSpeech(seconds).split('\n').filter((line) => /^\[ME\]: /.test(line));
    assert.deepEqual(own(Number.POSITIVE_INFINITY), ['[ME]: Delivery is two working days.', '[ME]: The minimum is six months.', '[ME]: Two hundred and forty a month.']);
    assert.deepEqual(own(600), ['[ME]: Two hundred and forty a month.']);
    assert.match(saidAloudNote({ typedByUser: true, heard: false, question: 'list what i have told him so far', ownSpeech: own(Number.POSITIVE_INFINITY).join('\n'), conversation: '' }),
      /so far, in order, and nothing else:\n- Delivery is two working days\.\n- The minimum is six months\.\n- Two hundred and forty a month\.\)$/);
  });
  test('the bridge passes them on for a typed question only', () => {
    const bridge = src('context-intelligence/orchestration/engine-bridge.ts');
    assert.match(bridge, /const ownSpeechText = input\.surface === 'manual-chat' \? input\.ownSpeech : undefined;/);
    // And only with the transcript scope (OwnSpeechScope2026_12_21.test.mjs runs it).
    assert.match(bridge, /ownSpeech: ownSpeechAllowed \? ownSpeechText : undefined,/);
  });
});
