// Issue #855: a caution about EXCESS brevity was read as a length request, and
// which request depended on the punctuation. "Avoid overly brief responses."
// resolved to 'long' and rendered a binding "full, detailed answers" line;
// "Avoid superficial, generic or unnecessarily short answers." lost its negator
// at the comma and resolved to 'short'. The same lost negator turned "Avoid
// jargon, filler, and long answers." into that binding line.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/LengthCautionNotARequest2026_12_17.test.mjs
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = (p) => pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron/llm', p)).href;
const {
  analyzeUserInstructions, renderUserInstructionBlock, userInstructionsOverrideAppLength,
} = await import(dist('userInstructionContract.js'));

const DETAILED_LINE = /LENGTH is set by the user: full, detailed answers/;

/** The verdict, and everything it decides downstream. */
const check = (raw, expected) => test(`"${raw}" -> ${expected}`, () => {
  const a = analyzeUserInstructions(raw);
  const block = renderUserInstructionBlock(raw);
  assert.equal(a.qualitativeLength, expected);
  assert.equal(userInstructionsOverrideAppLength(a), expected === 'long');
  assert.equal(DETAILED_LINE.test(block), expected === 'long');
  assert.ok(block.includes(raw), 'the user\'s own words still reach the model');
});

describe('#855: a caution about excessive brevity asks for no length', () => {
  for (const raw of [
    'Avoid superficial, generic or unnecessarily short answers.',
    'Avoid overly brief responses.',
    "Don't be too brief.", 'Don’t be too brief.', 'Please avoid overly terse replies.',
    'Never give unnecessarily brief answers.', 'Do not be excessively concise.', 'No overly short answers.',
    "Answers shouldn't be too short.", "Make sure answers aren't overly short.", 'Avoid answers that are too short.',
    'Avoid generic, overly brief, or vague responses.', 'Avoid overly brief or terse answers.', 'Avoid being too vague or brief.',
    'Expand the answer if it is too short.',
    'Avoid very short answers.', "Don't give extremely brief answers.", 'Don’t give extremely brief answers.', "Answers shouldn't be very short.",
  ]) check(raw, null);
});

describe('#855: a real request beside the caution still counts', () => {
  for (const [raw, expected] of [
    ['Avoid overly brief responses, but keep them concise.', 'short'],
    ['Keep it concise and not overly brief.', 'short'],
    ['Keep it short but not too short.', 'short'],
    ['Avoid overly brief responses. Give detailed answers.', 'long'],
    ['Avoid overly brief responses and give detailed answers.', 'long'],
    ['Be detailed, not overly brief.', 'long'],
  ]) check(raw, expected);

  test('a word count beside the caution is still the length', () => {
    const a = analyzeUserInstructions('Avoid overly brief responses. Answer in 120 words.');
    assert.deepEqual(a.length, { unit: 'words', count: 120, bound: 'about' });
    assert.equal(a.qualitativeLength, null);
  });
});

describe('#855: "avoid" reaches the rest of its comma-separated list', () => {
  check('Avoid superficial, generic or overly long answers.', 'short');
  // "Avoid generic, long answers" and "No fluff, long answers" look alike, so a
  // plain length word on the list forces neither length. It must never bind 'long'.
  for (const raw of [
    'Avoid jargon, filler, and long answers.', 'Avoid jargon, filler and lengthy explanations.',
    'No fluff, jargon or long explanations.', "Don't give generic, long-winded answers.",
    "Don't give long, detailed answers.", 'Avoid long, detailed explanations.',
    'Never give vague, rambling or verbose answers.', 'Keep it clear and avoid jargon, filler, and long answers.',
    "Answers shouldn't be vague, rambling or verbose.",
    'Avoid superficial, generic or short answers.',
  ]) check(raw, null);
});

describe('#855: too long is a caution however it is negated', () => {
  for (const raw of [
    "Answers shouldn't be too long.", "Make sure answers aren't too long.", "Answers shouldn't be overly detailed.",
    "Don't make it overly long and detailed.", 'Avoid overly brief or verbose answers.',
    'Avoid answers that are too short or too long.', 'Not too short, not too long.', 'Not too long please',
  ]) check(raw, 'short');
});

describe('#855: direct requests are read as before', () => {
  for (const [raw, expected] of [
    ['Keep answers short.', 'short'], ['Be very brief.', 'short'], ['Keep it extremely short.', 'short'], ['Super short answers.', 'short'],
    ['Avoid short answers.', 'long'], ["Don't be brief.", 'long'], ["Don't give short answers.", 'long'],
    ['Avoid long answers.', 'short'], ["Don't be verbose.", 'short'], ['Be verbose.', 'long'],
    // A comma, then a new request: the prohibition ends there.
    ['No fluff, short answers.', 'short'], ['No fluff, clear and concise answers.', 'short'],
    ["Don't repeat the question, short and crisp answers.", 'short'], ['No fluff, no jargon, and concise answers.', 'short'],
    ['Avoid jargon, keep it brief.', 'short'], ['Avoid jargon, give long answers.', 'long'],
    ['No jargon, clear and detailed answers.', 'long'], ['Never use Python, detailed answers please.', 'long'],
    ['Avoid jargon; long answers please.', 'long'], ['No long intros, detailed answers.', 'long'],
    ['No fluff, just long answers.', 'long'], ['Avoid filler, but long answers please.', 'long'], ['No jargon, longer answers please.', 'long'],
    ["Give detailed answers that aren't too long.", 'long'],
    ['No fluff, short or medium answers.', 'short'], ['No fluff, detailed answers with pros or cons.', 'long'],
    ['No jargon, detailed answers as long as needed.', 'long'],
    // The apostrophe people paste is curly; it negates like the typed one.
    ['Don’t be verbose.', 'short'], ['Don’t be brief.', 'long'],
  ]) check(raw, expected);
});
