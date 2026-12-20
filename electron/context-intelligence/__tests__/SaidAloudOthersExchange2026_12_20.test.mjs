// A question put to a classmate by name is not what the user's next line answered (2026-12-20).
//
// Lecture: "Bilal, how many moles of water are there in forty five grams?" / "Two point five moles?" / "Correct, two
// point five moles. Well done, Bilal. Now yield ..." / "... What is the percentage yield?" / the user: "Seventy eight
// percent." Every question since the user's last line went into the bracket of that line, so a typed "did i answer
// the water question" came back as "when you were asked how many moles of water ..., you said seventy eight percent".
// A question that opens with a name that is not the user's, and is followed by a line that asks nothing before the
// user speaks, is now left out with everything up to that line. NATIVELY_SAID_ALOUD_OTHERS_EXCHANGE=0 turns it off.
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { saidAloudNote, linesTheUserAnswered } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);
const LECTURE = ['[INTERVIEWER]: So, if I dilute a solution to twice its volume, the concentration doubles. Correct?', '[ME]: No, it halves.',
  '[INTERVIEWER]: Bilal, how many moles of water are there in forty five grams?', '[INTERVIEWER]: Two point five moles?',
  '[INTERVIEWER]: Correct, two point five moles. Well done, Bilal. Now yield. Percentage yield is the actual mass divided by the theoretical mass, times one hundred.',
  '[INTERVIEWER]: We expected twenty five grams of product and got nineteen point five grams. What is the percentage yield?', '[ME]: Seventy eight percent.'].join('\n');
const note = (over = {}) => saidAloudNote({ typedByUser: true, heard: false, question: 'did i answer the water question', ownSpeech: LECTURE, conversation: LECTURE, userName: 'Amira Haddad', ...over });

describe('a question put to someone else, and closed', () => {
  test('the recorded lecture: the user answered the yield question only', () => {
    const n = note();
    assert.ok(n.includes('- Seventy eight percent. [answering: "What is the percentage yield?"]'), n);
    assert.ok(!n.includes('moles of water'), n);
    assert.ok(n.includes('- No, it halves. [answering: "Correct?"]'), n);
  });
  test('the lines kept', () => {
    assert.deepEqual(linesTheUserAnswered(['Bilal, how many moles of water are there?', 'Two point five moles?', 'Correct. Well done, Bilal.', 'What is the percentage yield?'], 'Amira Haddad'), ['What is the percentage yield?']);
    assert.deepEqual(linesTheUserAnswered(['Bilal, how many moles of water are there?', 'Correct, well done.'], 'Amira'), []);
  });
});

describe('left alone', () => {
  test('the user jumps in: no closing line before they speak', () => {
    assert.deepEqual(linesTheUserAnswered(['Bilal, how many moles of water are there?'], 'Amira'), ['Bilal, how many moles of water are there?']);
    assert.deepEqual(linesTheUserAnswered(['Bilal, how many moles of water are there?', 'Anyone?'], 'Amira'), ['Bilal, how many moles of water are there?', 'Anyone?']);
  });
  test('the name is the user\'s own', () => {
    const lines = ['Amira, how many moles of water are there?', 'Take your time.', 'And in grams?'];
    assert.deepEqual(linesTheUserAnswered(lines, 'Amira Haddad'), lines);
  });
  test('an opening word that is not a name', () => {
    for (const first of ['So, how many moles of water are there?', 'Right, what is the yield?', 'Okay, who knows the answer?']) {
      const lines = [first, 'Think about it.', 'What do you get?'];
      assert.deepEqual(linesTheUserAnswered(lines, 'Amira'), lines, first);
    }
  });
  test('two questions to the user with a remark between them stay together', () => {
    const lines = ['Did you send the invoice to Marta?', 'She says she has not got it.', 'And did you copy finance?'];
    assert.deepEqual(linesTheUserAnswered(lines, 'Amira'), lines);
  });
  test('no user name known, or the switch: nothing is dropped', () => {
    const lines = ['Bilal, how many moles of water are there?', 'Correct. Well done.', 'What is the yield?'];
    assert.deepEqual(linesTheUserAnswered(lines, undefined), lines);
    assert.deepEqual(linesTheUserAnswered(lines, ''), lines);
    process.env.NATIVELY_SAID_ALOUD_OTHERS_EXCHANGE = '0';
    try { assert.deepEqual(linesTheUserAnswered(lines, 'Amira'), lines); assert.ok(note().includes('moles of water')); } finally { delete process.env.NATIVELY_SAID_ALOUD_OTHERS_EXCHANGE; }
  });
});
