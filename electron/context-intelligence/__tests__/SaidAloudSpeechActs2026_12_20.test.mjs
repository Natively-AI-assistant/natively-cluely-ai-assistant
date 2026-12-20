// "did i correct him when he said seventeen lari" (2026-12-20).
//
// Typed during a sales visit. It was not read as a question about what the user said aloud, so the list of the
// user's own lines was not sent, and the answer was built from the app's suggested line instead: "you ... then
// restated 1,134 lari a month, with the yearly billing and the 24-month minimum term" (2 of 2 recordings). The user
// had said "No, twenty seven lari a bus a month." and nothing more. More speech acts now count, only as a question
// ("did / have / had I ..."). NATIVELY_SAID_ALOUD_SPEECH_ACTS=0 turns them off.
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { asksOwnPastSpeech, saidAloudNote } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);
const off = (fn) => { process.env.NATIVELY_SAID_ALOUD_SPEECH_ACTS = '0'; try { return fn(); } finally { delete process.env.NATIVELY_SAID_ALOUD_SPEECH_ACTS; } };

const NEW = ['did i correct him when he said seventeen lari', 'did i correct that', 'have i corrected the price yet', 'did i set him straight on the deposit', 'did i push back on the discount', 'did i object when she changed the date',
  'did i deny it', 'did i admit we were late', 'have i apologised for the delay', 'did i apologize', 'did i thank her for the referral', 'did i introduce myself properly', 'did i decline the extra day', 'did i refuse the discount',
  'did i respond to his point about price', 'did i reply to her question on notice', 'did i disclose the fee', 'did i reveal the margin', 'did i suggest a second visit', 'did i recommend the bigger model', 'did i propose a date',
  'did i remind him about the deposit', 'did i describe the trial', 'did i let him know about the rise', "didn't i correct him already", 'did i not thank them', 'did i already correct the figure'];
const NOT = ['i corrected the invoice yesterday, what now', 'should i correct him', 'can i push back on that', 'what do i say if he corrects me', 'did you correct him', 'did he correct me', 'did we thank them',
  'how do i decline politely', 'would i suggest the bigger model', 'write a note thanking him', 'i suggested friday to my manager last week', 'did they respond to the offer', 'correct me if i am wrong'];

describe('read as a question about what the user said aloud', () => {
  test('the new phrasings', () => { for (const q of NEW) assert.equal(asksOwnPastSpeech(q), true, q); });
  test('off: as before', () => { for (const q of NEW) assert.equal(off(() => asksOwnPastSpeech(q)), false, q); });
  test('not it: a statement, advice asked, someone else, the app', () => { for (const q of NOT) assert.equal(asksOwnPastSpeech(q), false, q); });
  test('what counted before still counts, with the switch off too', () => {
    for (const q of ['did i tell him the delivery time', 'did i make it clear the afterburner is extra', 'have i brought up dbt at all', 'i said friday, right']) { assert.equal(asksOwnPastSpeech(q), true, q); assert.equal(off(() => asksOwnPastSpeech(q)), true, q); }
  });
});

describe('the list of what the user said aloud is then sent', () => {
  const ownSpeech = ['[ME]: Twenty seven lari a bus a month, so one thousand one hundred and thirty four a month, billed yearly.', '[INTERVIEWER]: Sorry, seventeen lari a bus, did you say?', '[ME]: No, twenty seven lari a bus a month.'].join('\n');
  const base = { typedByUser: true, heard: false, ownSpeech, conversation: 'Assistant: No, it is 27 lari per bus a month, not 17. On all forty-two that is 1,134 lari a month, billed yearly in advance with a 24-month minimum term.' };
  test('the user\'s own line is in it, the app\'s suggestion is not', () => {
    const note = saidAloudNote({ ...base, question: 'did i correct him when he said seventeen lari' });
    assert.ok(note.includes('No, twenty seven lari a bus a month.'), note);
    assert.ok(!note.includes('24-month'), note);
  });
  test('off: no list, as before', () => {
    assert.equal(off(() => saidAloudNote({ ...base, question: 'did i correct him when he said seventeen lari' })), '');
  });
});
