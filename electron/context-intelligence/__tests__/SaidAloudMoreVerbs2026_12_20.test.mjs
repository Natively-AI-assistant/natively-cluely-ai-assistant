// More ways of asking what the user said aloud (2026-12-20).
//
// "did i make it clear the afterburner is extra" was not read as a question about the user's own speech, so the
// list of what they said aloud was not sent. Replayed eight times each way: without the list every answer presented
// one of the app's suggested lines as said ("you said plainly that it isn't free", "your USD 75,000 before
// discount"); with it all eight quoted what the user did say ("an option, six thousand five hundred on this model").
// NATIVELY_SAID_ALOUD_MORE_VERBS=0 turns the new phrasings off.
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { asksOwnPastSpeech, saidAloudNote } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);
const off = (fn) => { process.env.NATIVELY_SAID_ALOUD_MORE_VERBS = '0'; try { return fn(); } finally { delete process.env.NATIVELY_SAID_ALOUD_MORE_VERBS; } };

const NEW = [
  'did i make it clear the afterburner is extra', 'have i brought up dbt at all', 'what on the sheet have i not mentioned yet',
  "didn't i say friday", 'didnt i say friday', 'did i not tell him about the deposit', "haven't i brought the warranty up already",
  'i never said that', "anything i haven't covered yet", "i didn't mention the fee, right", 'did i talk about pricing yet',
  'have i gone over the timeline', 'did i flag the delay', 'did i point that out', 'did i bring the hob up', 'i made it clear we need a deposit right',
  "i've already flagged the risk haven't i", 'have i stated the price', 'did i really spell it out', 'had i warned them about the delay',
];
const STILL = ['did i tell him the delivery time', 'what have i promised so far', 'list what i have told him so far', 'did i say i speak german', 'i said friday, right', "haven't i covered the warranty already"];
const NOT = [
  'how long have i got to get the final numbers in', 'have i got time for one more', 'what should i ask before i agree',
  'i told her 20 percent by mistake, what do i say now', 'can i raise the price', 'should i bring up the discount', 'should i make it clear that it is extra',
  'what do i say if he raises the price', 'i discussed this with my manager last week, what now', 'what did you suggest i say', 'did you make it clear',
  'did we make it clear', 'has he brought up the price', 'write a three line follow up message for him', 'what is still open', 'when exactly is the midterm',
  'how do i make it clear without sounding rude', 'will i have covered everything by friday',
];

describe('asksOwnPastSpeech: more phrasings', () => {
  test('the new phrasings count, and not with the switch off', () => {
    for (const q of NEW) { assert.equal(asksOwnPastSpeech(q), true, q); assert.equal(off(() => asksOwnPastSpeech(q)), false, 'off: ' + q); }
  });
  test('the phrasings that counted before still count, switch on or off', () => {
    for (const q of STILL) { assert.equal(asksOwnPastSpeech(q), true, q); assert.equal(off(() => asksOwnPastSpeech(q)), true, 'off: ' + q); }
  });
  test('look-alikes do not count', () => { for (const q of NOT) assert.equal(asksOwnPastSpeech(q), false, q); });
  test('the resolver\'s bracket after the question does not change the reading', () => {
    assert.equal(asksOwnPastSpeech('did i make it clear the afterburner is extra (referring to: May)'), true);
    assert.equal(asksOwnPastSpeech('make that shorter (rephrasing request: did i make it clear)'), false);
  });
});

describe('saidAloudNote follows', () => {
  const ownSpeech = ['[INTERVIEWER]: And you said the afterburner comes free with it, didn\'t you?', '[ME]: No, the afterburner is an option, six thousand five hundred on this model.'].join('\n');
  const base = { typedByUser: true, heard: false, ownSpeech, conversation: 'Assistant: No, I did not say that. It is not free, and I can show it as a separate line.' };
  test('the list is sent for the new phrasing, with the line the user said and the question it answered', () => {
    const note = saidAloudNote({ ...base, question: 'did i make it clear the afterburner is extra' });
    assert.match(note, /What the user has said aloud so far/);
    assert.match(note, /- No, the afterburner is an option, six thousand five hundred on this model\. \[answering: "And you said the afterburner comes free with it, didn't you\?"\]/);
    assert.match(note, /An Assistant line is a suggestion, which may not have been said\./);
    assert.doesNotMatch(note, /separate line/);
  });
  test('not for a heard question, not for a look-alike, not with the switch off', () => {
    assert.equal(saidAloudNote({ ...base, heard: true, question: 'did i make it clear the afterburner is extra' }), '');
    assert.equal(saidAloudNote({ ...base, question: 'should i make it clear that it is extra' }), '');
    assert.equal(off(() => saidAloudNote({ ...base, question: 'did i make it clear the afterburner is extra' })), '');
  });
});
