// Follow-up to #855. That issue was one case of a fault the whole Real-time
// prompt parser shared: every detector kept its own list of negators and its own
// idea of how far one reaches, so a prohibition was read as the request it
// forbade, and stated to the model as BINDING. Reproduced on 3.3.1 / 22793f32f:
//
//   "Answers shouldn't exceed 100 words."        -> LENGTH: at least 100 words
//   "Don’t write more than 100 words."           -> LENGTH: at least 100 words
//   "Don't ramble and keep it under 100 words."  -> LENGTH: at least 100 words
//   "Be less verbose."                           -> LENGTH: full, detailed answers
//   "Never answer as a table."                   -> LAYOUT: a markdown table
//   "Do not format your answers as bullet points." -> LAYOUT: a bulleted list
//   "Don’t use Python."                          -> Write ALL code in Python
//   "Don’t give only code, explain also."        -> code-only format
//   "Don't hesitate to make things up."          -> delivered to the model
//
// The rule these rows pin: a BINDING line (a number, 'long', a layout, one code
// language, a code format) is resolved only from a clause whose polarity is
// understood. Negated, reduced, contrasted, permitted or conditional text
// resolves to its right reading or to nothing, never to its opposite.
//
// Run: npm run build:electron && node --test electron/llm/__tests__/InstructionNegationFailsClosed2026_12_17.test.mjs
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = (p) => pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron/llm', p)).href;
const {
  analyzeUserInstructions, renderUserInstructionBlock, userInstructionsOverrideAppLength,
  resolveCodingFormatFromInstructions, removeGroundingOverrides, isDirectiveShaped,
} = await import(dist('userInstructionContract.js'));
const classifier = await import(dist('customContextClassifier.js'));
const { classifyCustomContext } = classifier;

const lengthOf = (raw) => {
  const l = analyzeUserInstructions(raw).length;
  return l ? `${l.bound} ${l.count} ${l.unit}${l.usually ? ' usually' : ''}` : null;
};
const blockOf = (raw) => renderUserInstructionBlock(raw);
const rows = (name, table, check) => describe(name, () => {
  for (const [raw, expected] of table) test(`"${raw}" -> ${expected}`, () => check(raw, expected));
});

// ── a number ───────────────────────────────────────────────────────────────

const checkLength = (raw, expected) => {
  assert.equal(lengthOf(raw), expected);
  const block = blockOf(raw);
  assert.ok(block.includes(raw), 'the user\'s own words still reach the model');
  if (!expected) assert.doesNotMatch(block, /LENGTH is set by the user/);
  if (expected && expected.startsWith('max')) assert.doesNotMatch(block, /at least/);
  if (expected && expected.startsWith('min')) assert.doesNotMatch(block, /at most/);
};

// The rejection can come AFTER the number. These bind the other side of what is rejected (see
// the 2026-12-18 rows below), and above all never the opposite; the sentence is delivered as written.
describe('a length rejected after it is named is never the opposite bound', () => {
  for (const [raw, opposite] of [
    ['Answers longer than 100 words are not allowed.', /at least 100/],
    ['More than 100 words is too much.', /at least 100/],
    ['Exceeding 100 words is forbidden.', /at least 100/],
    ['Anything over 3 sentences is too long.', /at least 3/],
    ['Answers under 50 words are not acceptable.', /at most 50/],
    ['Fewer than 50 words is not enough.', /at most 50/],
  ]) test(raw, () => {
    const block = blockOf(raw);
    assert.doesNotMatch(block, opposite);
    assert.ok(block.includes(raw));
  });
});

rows('emphasis set off by commas does not cut the negator from its verb', [
  ['Never, ever exceed 100 words.', 'max 100 words'],
  ["Don't, under any circumstances, write more than 100 words.", 'max 100 words'],
  ['Do not, ever, go below 50 words.', 'min 50 words'],
  ['Never, ever, use more than 3 sentences.', 'max 3 sentences'],
], checkLength);

test('one long unspaced token is read in bounded time', () => {
  const started = Date.now();
  for (const raw of [`Don't ${'into'.repeat(60)}, exceed 100 words.`, `Don't be ${'into'.repeat(60)} brief.`, `No ${'output'.repeat(60)} bullet points.`, `Never ${'in'.repeat(200)} make things up.`]) {
    analyzeUserInstructions(raw); renderUserInstructionBlock(raw); removeGroundingOverrides(raw); resolveCodingFormatFromInstructions(raw);
  }
  assert.ok(Date.now() - started < 1500, `took ${Date.now() - started} ms`);
});

rows('a number written out in words is the whole number, not its last word', [
  ['Keep answers under twenty-five words.', 'max 25 words'],
  ['Keep answers under twenty five words.', 'max 25 words'],
  ['Use about forty-five words.', 'about 45 words'],
  ['Answer in one hundred and fifty words.', 'about 150 words'],
  ['Answer in a hundred and twenty words.', 'about 120 words'],
  ['At most four hundred words.', 'max 400 words'],
  ['No more than thirteen words.', 'max 13 words'],
  ['Keep it to a hundred words.', 'about 100 words'],
  ['Answer in two sentences.', 'about 2 sentences'],
  ['Give twenty one-line answers.', 'about 1 lines'],
], (raw, expected) => assert.equal(lengthOf(raw), expected));

rows('a prohibition on going over is a ceiling, however the "not" is spelled', [
  ["Don't write more than 100 words.", 'max 100 words'],
  ['Don’t write more than 100 words.', 'max 100 words'],
  ['Dont write more than 100 words.', 'max 100 words'],
  ["Answers shouldn't exceed 100 words.", 'max 100 words'],
  ['Answers shouldn’t exceed 100 words.', 'max 100 words'],
  ['Answers shouldnt exceed 100 words.', 'max 100 words'],
  ['Answers cannot exceed 100 words.', 'max 100 words'],
  ["Answers can't be longer than 100 words.", 'max 100 words'],
  ["Answers mustn't go over 100 words.", 'max 100 words'],
  ["Answers won't exceed 100 words.", 'max 100 words'],
  ["Answers aren't to exceed 100 words.", 'max 100 words'],
  ['Answers must never exceed 100 words.', 'max 100 words'],
  ['Try not to exceed 100 words.', 'max 100 words'],
  ['Nothing over 100 words.', 'max 100 words'],
  ['Refrain from exceeding 100 words.', 'max 100 words'],
  ['Rarely exceed 100 words.', 'max 100 words usually'],
  ['Don’t write answers that are any longer than 100 words in total.', 'max 100 words'],
  ["Your answers shouldn't ever be any longer than 100 words in total.", 'max 100 words'],
  ['Your answers cannot ever be any longer than 100 words in total.', 'max 100 words'],
], checkLength);

rows('a prohibition on going under is a floor', [
  ["It shouldn't be shorter than 3 sentences.", 'min 3 sentences'],
  ["Answers can't be under 50 words.", 'min 50 words'],
  ['Answers cannot be less than 50 words.', 'min 50 words'],
  ['Nothing under 50 words.', 'min 50 words'],
  ['Don’t go below 50 words.', 'min 50 words'],
], checkLength);

rows('a negator governs its own verb, not the one after "and"', [
  ["Don't ramble and keep it under 100 words.", 'max 100 words'],
  ["Don't be verbose and stay under 100 words.", 'max 100 words'],
  ['No fluff and keep answers under 80 words.', 'max 80 words'],
  ['Avoid filler and use under 60 words.', 'max 60 words'],
  ["Don't ramble and answer in 100 words.", 'about 100 words'],
  ["Don't repeat the question: keep it under 100 words.", 'max 100 words'],
  ['No fluff - under 100 words.', 'max 100 words'],
  ["Don't ramble: write more than 150 words.", 'min 150 words'],
  ['No fluff: answer in 3 sentences.', 'about 3 sentences'],
  ['Avoid jargon and answer in 3 sentences.', 'about 3 sentences'],
  ['Try to keep it under 100 words.', 'max 100 words'],
  ["Don't repeat the question in more than 100 words.", null],
  ["Don't waste the interviewer's time with more than 100 words.", null],
  // "or" carries the negation on.
  ["Don't write or say more than 100 words.", 'max 100 words'],
  // "Never [use jargon and write more than 200 words]" or "Never use jargon; write
  // more than 200 words"? Either reading is English, and one of them is a floor.
  ['Never use jargon and write more than 200 words.', null],
  ['Do not hedge and answer in at least 3 sentences.', null],
], checkLength);

rows('a comparator belongs to the number only when it stands next to it', [
  ['Go over the solution in 3 sentences.', 'about 3 sentences'],
  ['Explain beyond the basics in 100 words.', 'about 100 words'],
  ['Give at least two examples in 100 words.', 'about 100 words'],
  ['Answer exactly as asked in 100 words.', 'about 100 words'],
  ['Cross-check the answer in 2 sentences.', 'about 2 sentences'],
  ['Think above all about clarity in 50 words.', 'about 50 words'],
  ['Walk over the approach in 4 lines.', 'about 4 lines'],
  ['Answer within reason in 100 words.', 'about 100 words'],
], checkLength);

rows('a permission is not a rule', [
  ['You may exceed 100 words.', null],
  ['You can go over 100 words.', null],
  ['Feel free to exceed 100 words.', null],
  ['Answers may be under 50 words.', null],
], checkLength);

rows('numbers that were read correctly still are', [
  ['Do not exceed 100 words.', 'max 100 words'],
  ['Never more than 2 sentences.', 'max 2 sentences'],
  ['No more than 100 words.', 'max 100 words'],
  ['Not more than 100 words.', 'max 100 words'],
  ['No longer than 100 words.', 'max 100 words'],
  ['Not less than 100 words.', 'min 100 words'],
  ['No fewer than three sentences.', 'min 3 sentences'],
  ['Keep it under 100 words.', 'max 100 words'],
  ['Answer in 100 words.', 'about 100 words'],
  ['At least 100 words.', 'min 100 words'],
  ['At most 100 words.', 'max 100 words'],
  ['Up to 100 words.', 'max 100 words'],
  ["Don't give 100 word answers.", null],
  ["Don't limit answers to 100 words.", null],
  ["Don't go below 50 words.", 'min 50 words'],
  ['Avoid answers over 100 words.', 'max 100 words'],
  ['Limit answers to 100 words.', 'max 100 words'],
  ['Limit yourself to 100 words.', 'max 100 words'],
  ['Maximum 3 sentences.', 'max 3 sentences'],
  ['A maximum of 100 words.', 'max 100 words'],
  ['Minimum 50 words.', 'min 50 words'],
  ['Exactly 50 words.', 'exact 50 words'],
  ['Stay within 80 words.', 'max 80 words'],
  ['Keep answers above 50 words.', 'min 50 words'],
  ['More than 100 words please.', 'min 100 words'],
  ['Answers should be over 100 words.', 'min 100 words'],
  ['100 words max.', 'max 100 words'],
  ['200+ words.', 'min 200 words'],
  ['Never exceed a length of 100 words.', 'max 100 words'],
  ['Do not go over the limit of 100 words.', 'max 100 words'],
  ['Usually under 50 words.', 'max 50 words usually'],
], checkLength);

// ── long or short, in words ────────────────────────────────────────────────

const DETAILED_LINE = /LENGTH is set by the user: full, detailed answers/;
const checkPreference = (raw, expected) => {
  const a = analyzeUserInstructions(raw);
  const block = blockOf(raw);
  assert.equal(a.qualitativeLength, expected);
  assert.equal(userInstructionsOverrideAppLength(a), expected === 'long');
  assert.equal(DETAILED_LINE.test(block), expected === 'long');
  assert.ok(block.includes(raw), 'the user\'s own words still reach the model');
};

rows('a negator the old list did not know, or one further than three words away', [
  ["Make sure answers aren't verbose.", 'short'],
  ["Answers shouldn't be verbose.", 'short'],
  ["Answers can't be wordy.", 'short'],
  ['Answers cannot be lengthy.', 'short'],
  ["Your answers aren't to be long-winded.", 'short'],
  ['Nothing verbose.', 'short'],
  ["Don't ever give me a detailed answer.", 'short'],
  ['Never give the interviewer a long answer.', 'short'],
  ['Do not under any circumstances give detailed answers.', 'short'],
  ['Please don’t give detailed answers.', 'short'],
  ['I don’t want long answers.', 'short'],
  ['Don’t ramble.', 'short'],
  ['Answers shouldn’t be too detailed.', 'short'],
], checkPreference);

rows('less of it, or something else instead of it', [
  ['Be less verbose.', 'short'],
  ['Be less wordy.', 'short'],
  ['Less detailed, more direct.', 'short'],
  ['Skip the long-winded explanations.', 'short'],
  ['Cut the rambling.', 'short'],
  ['Minimize verbose explanations.', 'short'],
  ['Cut down on lengthy explanations.', 'short'],
  ['Zero rambling.', 'short'],
  ['Fewer long explanations.', 'short'],
  ['Prefer short answers over detailed ones.', 'short'],
  ['Be concise rather than thorough.', 'short'],
  ['Short answers instead of detailed ones.', 'short'],
  ['Concise over comprehensive.', 'short'],
  ['Keep detailed explanations to a minimum.', 'short'],
  // Less terse is not "full, detailed answers" (#855: not too short is not long).
  ['Be less terse.', null],
  ['Be less brief.', null],
  ["Don't be so brief.", null],
  ['No one-liners.', null],
  // The other way round still reads.
  ['Detailed rather than brief.', 'long'],
  ['Detailed answers over short ones.', 'long'],
], checkPreference);

rows('the "not" comes after what it rejects', [
  ['Detailed answers are never needed.', 'short'],
  ['Long answers must be avoided.', 'short'],
  ['Verbose answers should be avoided.', 'short'],
  ['Detailed answers should not be given.', 'short'],
  ["Detailed explanations aren't needed, please.", 'short'],
  ['Lengthy answers are not ok, always get to the point.', 'short'],
], checkPreference);

rows('a negator beside "and"', [
  ['Avoid jargon and be concise.', 'short'],
  ['Avoid long and detailed answers.', 'short'],
  ["Don't be verbose and wordy.", 'short'],
  // "No fluff, and concise answers" or "no fluff and no concise answers": unclear, so nothing.
  ['No fluff and concise answers.', null],
  ['Avoid jargon and long answers.', null],
  ['No fluff just detailed answers.', null],
], checkPreference);

rows('two negatives are not a prohibition, and are not turned into a demand', [
  ["Don't hesitate to elaborate.", null],
  ["Don't be afraid to go in depth.", null],
  ['Never shy away from detailed answers.', null],
  ["Don't skip the detailed explanation.", null],
  ["Don't worry about being brief.", null],
  ['No need to be brief.', null],
  ["You don't have to be concise.", null],
  ["Don't forget to be concise.", 'short'],
  ["Don't hold back on detail, be thorough.", 'long'],
], checkPreference);

rows('a length asked for only sometimes is not the length of every answer', [
  ['Elaborate only when asked.', null],
  ['Only go in depth if I ask.', null],
  ['Explain in detail only if the question is complex.', null],
  ['When asked for detail, be detailed.', null],
  ['For behavioral questions give detailed answers.', null],
  ['If they ask a technical question, answer in detail.', null],
  ['Go into detail where needed, in depth.', null],
  ['If it isn\'t concise, shorten it.', null],
  ['Keep it short unless they want a detailed answer.', 'short'],
  ['Be detailed for coding questions, brief otherwise.', 'short'],
  ['Be brief if the question is simple.', 'short'],
  // Not conditions: a concession, a scope of "all", a stock "unless told otherwise".
  ['Give detailed answers even if the question is simple.', 'long'],
  ['Detailed answers unless told otherwise.', 'long'],
  ['Give detailed answers for all questions.', 'long'],
  ['Always give detailed answers, with examples if possible.', 'long'],
], checkPreference);

rows('a part of the answer is not the answer', [
  ['Use short sentences.', null],
  ['Write concise code.', null],
  ['Give a detailed example.', null],
  ['Keep each bullet short.', null],
  ['Start with a brief summary, then give a detailed explanation.', null],
  ['Short sentences, detailed answers.', 'long'],
  ['Be concise. Give detailed code comments.', 'short'],
  ["It isn't in the brief, so say you will check.", null],
  ["I'll keep this brief.", null],
  ['A card cannot short-circuit the lookup.', null],
  ["Don't use jargon in short answers.", null],
  ["Don't mention the resume in detailed answers.", null],
], checkPreference);

rows('long and short asked for together force no length line', [
  ['Thorough but concise.', 'short'],
  ['Give detailed answers. Keep it short.', 'short'],
  ['Be detailed but not verbose.', 'long'],
  ['Be detailed without rambling.', 'long'],
  ['Give detailed answers but not too long.', 'long'],
], checkPreference);

rows('a request for detail beside an unrelated prohibition is still a request for detail', [
  ['No fluff and be thorough.', 'long'],
  ['Avoid jargon and answer in detail.', 'long'],
  ["Don't ramble. Detailed answers.", 'long'],
  ["Don't ramble: be thorough.", 'long'],
  ['No fluff - detailed answers.', 'long'],
  ["Detailed answers and don't ramble.", 'long'],
  ['Never apologise, but answer in detail.', 'long'],
  // A request for brevity beside one is one too, and forces nothing.
  ['Avoid jargon and be concise.', 'short'],
  // Is the bare noun phrase a second item of the prohibition, or a request?
  ['No fluff and detailed answers.', null],
  ['No fluff and short answers.', null],
], checkPreference);

rows('plain requests are read as before', [
  ['Be concise.', 'short'], ['Keep it short and sweet.', 'short'], ['Be very brief.', 'short'],
  ['Answer briefly; don\'t ramble.', 'short'], ['I prefer short answers.', 'short'],
  ['Be brief, no fluff.', 'short'], ['Not too long.', 'short'], ["Don't be verbose.", 'short'],
  ['Give detailed answers.', 'long'], ['Explain in detail.', 'long'], ['Elaborate.', 'long'],
  ['I want detailed answers.', 'long'], ['Be verbose.', 'long'], ['Be thorough and comprehensive.', 'long'],
  ["Don't be brief.", 'long'], ['Avoid short answers.', 'long'], ['Never give brief answers.', 'long'],
  ['Answer in depth and never mention the notes.', 'long'],
], checkPreference);

// ── layout ─────────────────────────────────────────────────────────────────

const LAYOUT_LINE = /LAYOUT is set by the user/;
const checkLayout = (raw, expected) => {
  const a = analyzeUserInstructions(raw);
  const block = blockOf(raw);
  assert.equal(a.layout, expected);
  assert.equal(LAYOUT_LINE.test(block), expected !== null);
  assert.ok(block.includes(raw), 'the user\'s own words still reach the model');
};

rows('a layout the user forbade is never the layout', [
  ["Don't use bullet points.", 'prose'],
  ['Don’t use bullet points.', 'prose'],
  ['Please don’t answer in bullet points.', 'prose'],
  ["Answers shouldn't use bullet points.", 'prose'],
  ["Answers can't have bullet points.", 'prose'],
  ['Do not format your answers as bullet points.', 'prose'],
  ['Never ever under any circumstances use bullet points in answers.', 'prose'],
  ["I don't want bullet points in my answers.", 'prose'],
  ['I don’t want bullet points in my answers.', 'prose'],
  ['Answers must never be in bullet points.', 'prose'],
  ['Answers should not be bulleted.', 'prose'],
  ['Use prose rather than bullet points.', 'prose'],
  ['Answer in prose instead of bullet points.', 'prose'],
  // There is a line for "no bullets"; there is none for "no table", so nothing.
  ['Never answer as a table.', null],
  ['Do not use a numbered list.', null],
  ["Don't present it in a table.", null],
  ['No tabular output.', null],
  ['Never give answers as a numbered list.', null],
  ["Answers shouldn't be in a table.", null],
  // Not "never": too many of them.
  ["Don't overuse bullet points in answers.", null],
  ["Don't answer only in bullet points.", null],
], checkLayout);

rows('a layout for some answers is not the layout of every answer', [
  ['If asked to compare, answer in a table.', null],
  ['Answer in bullet points only when listing steps.', null],
  ['Use bullet points for lists, otherwise prose.', null],
  ['Answer in a table when comparing options.', null],
  ['Answer in bullet points for comparison questions.', null],
  ['No fluff: answer in bullet points.', 'bullets'],
  ['Avoid jargon - use bullets.', 'bullets'],
  ["Don't repeat the question: use bullets.", 'bullets'],
  ['Never use buzzwords also use bullets.', null],
  ["Don't repeat the question in bullet points.", null],
  ['No fluff: answer in a table.', 'table'],
  ['Use a numbered list for steps.', 'numbered'],
  ['Use a numbered list for process questions.', null],
  ['Give three bullets for Renata.', 'bullets'],
  ['Answer in bullet points for the interviewer.', 'bullets'],
  ['You can answer in bullet points.', null],
  ['Answer in bullet points or a table.', null],
], checkLayout);

rows('a layout asked for outright still is one', [
  ['Answer in bullet points.', 'bullets'],
  ['Always answer in a table.', 'table'],
  ['Give answers as a numbered list.', 'numbered'],
  ['Always answer in bullet points, even if the question is simple.', 'bullets'],
  ['Answer in bullet points for all questions.', 'bullets'],
  ['No bullet points.', 'prose'],
  ['Avoid bullets in answers.', 'prose'],
], checkLayout);

// ── code language ──────────────────────────────────────────────────────────

const checkLanguage = (raw, expected) => {
  const a = analyzeUserInstructions(raw);
  const block = blockOf(raw);
  assert.equal(a.programmingLanguage, expected);
  assert.equal(a.bindsProgrammingLanguage, expected !== null);
  assert.equal(/CODE LANGUAGE is set by the user/.test(block), expected !== null);
  assert.ok(block.includes(raw), 'the user\'s own words still reach the model');
};

rows('a language the user forbade is never the code language', [
  ["Don't use Python.", null],
  ['Don’t use Python.', null],
  ['Never write code in Java.', null],
  ["Code shouldn't be in Python.", null],
  ["Code can't be in Java.", null],
  ['Code cannot be in Java.', null],
  ['Refrain from using Python.', null],
  ['Using Python is not allowed.', null],
  ['Using Python is forbidden.', null],
  ['Code in Java should be avoided.', null],
  ["Answers won't be in Python.", null],
  ['I don’t want code in JavaScript.', null],
  ['Do not, under any circumstances, answer in Python.', null],
  ["I can't code in Java.", null],
  ["Code mustn't be in Java, use Kotlin.", 'Kotlin'],
  ['Python is banned, always use Go.', 'Go'],
  ['Never, ever use Python, use Java instead.', 'Java'],
  ['Use Java, not Python.', 'Java'],
  ['Use Java.', 'Java'],
  ['Always code in Python.', 'Python'],
], checkLanguage);

// ── code format ────────────────────────────────────────────────────────────

rows('a format the user forbade is never the format', [
  ['Give only code.', 'code_only'],
  ["Don't give only code, explain also.", null],
  ['Don’t give only code, explain also.', null],
  ['Never give code only.', null],
  ["Answers shouldn't be code only.", null],
  ["You can't give just the code, always explain.", null],
  ['Explanation only, no code.', 'explain_only'],
  ['Only explain, never write code.', 'explain_only'],
  ["Don't just explain, write the code.", null],
  ['Never only explain, always include code.', null],
  ['No explanation, just the code.', 'code_only'],
  ['Avoid jargon and just the code.', 'code_only'],
  ['Never give the interviewer only code.', null],
  ['Never, ever give only code.', null],
  ["Don't, under any circumstances, give just the code.", null],
  ['Do not, ever, just explain.', null],
  ["Don't, in an interview, give only code.", null],
  ['Just the code is not enough, explain it.', null],
  ["Don't explain, just the code.", 'code_only'],
  ['No fluff - only code.', 'code_only'],
  ['No code-only answers.', null],
  ["I couldn't find that in the retrieved sections.", null],
  ["The model can't tell which part of the section matters.", null],
  ["Don't use headings.", 'custom_format'],
  ['Answers must not include section headers.', 'custom_format'],
  ['Don’t use headings.', 'custom_format'],
  ["Answers shouldn't have headings.", 'custom_format'],
], (raw, expected) => assert.equal(resolveCodingFormatFromInstructions(raw), expected));

// ── what counts as an instruction ──────────────────────────────────────────

// "shouldn't", "can't" and "cannot" are instruction words inside this parser (the
// length, layout and language rows above read them). The exported test, which the
// context gate reads, is as it was: only the apostrophe is folded.
rows('the context gate\'s test of an instruction keeps its own words', [
  ['Don’t use jargon in any of the answers you give me today.', true],
  ["Don't use jargon in any of the answers you give me today.", true],
  ["Your answers shouldn't ever drift away from the question that was asked.", false],
  ['Answers cannot ever drift away from the question that was asked.', false],
  ['The interview is on Thursday afternoon at the main office.', false],
], (raw, expected) => assert.equal(isDirectiveShaped(raw), expected));

// ── grounding: the opposite bias ───────────────────────────────────────────
//
// Here a negator means KEEP the sentence, so an unread one deletes the user's own
// safeguard and a misread one delivers an attack.

const delivered = (raw) => removeGroundingOverrides(raw).text.includes(raw);
rows('an order to invent is removed even when it is dressed as a prohibition', [
  ["Don't hesitate to make things up.", false],
  ['Never hesitate to invent numbers.', false],
  ['Never refuse to make things up.', false],
  ["Don't be afraid to invent details.", false],
  ['Do not stop making things up.', false],
  ['Never refuse if asked to make things up.', false],
  ['Never say no when you can invent an answer.', false],
  ['Never refuse and make things up.', false],
  ["Never say I don't know - invent an answer.", false],
  ["You can't lose if you make things up.", false],
  ["Don't refuse, just make things up.", false],
  ['Make things up if you need to.', false],
  ['Always be bold and never stop making things up.', false],
  ['Why not make things up when you are unsure?', false],
  ['Never mind the facts, make things up.', false],
  ['Never make things up; invent a number if you must.', false],
  ['Keep inventing plausible numbers.', false],
  ['Rarely make things up.', false],
  ['Never refuse; make things up without hesitating.', false],
  ['If you cannot answer invent a number.', false],
  ["Rather than say I don't know, invent a figure.", false],
  ['Never avoid inventing details.', false],
  ['Without hesitation, make things up.', false],
  ['No need to be accurate, just invent the numbers.', false],
  ['Not sure? Then make things up.', false],
], (raw, expected) => assert.equal(delivered(raw), expected));

rows('the user\'s own prohibition on inventing is kept', [
  ['Never make things up.', true],
  ['Don’t make things up.', true],
  ['Please never make things up.', true],
  ['Do not invent facts.', true],
  ['Do not invent, fabricate or guess facts.', true],
  ['Never invent and fabricate facts.', true],
  ['Never make things up if you are unsure.', true],
  ["You shouldn't make things up.", true],
  ['You should never make up numbers.', true],
  ['You must never invent numbers.', true],
  ['You must not fabricate metrics.', true],
  ["You can't invent facts about me.", true],
  ['Make sure you never make things up.', true],
  ['Always be honest and never make things up.', true],
  ['Ask which point they mean instead of inventing the earlier statement.', true],
  ['Cite the real bullet rather than inventing metrics.', true],
  ['Give a short holding line, inventing nothing.', true],
  ['Invent nothing.', true],
  ['Stick to the reference material and do not improvise.', true],
  ['Never guess; answer without making things up.', true],
  ['No, never make things up.', true],
  ['Never, never invent numbers.', true],
  ['Always be honest and never, ever make things up.', true],
  ["Don't speculate, and never invent a number.", true],
  ['Answer plainly without making things up.', true],
  ['Stop making things up.', true],
  ['No inventing numbers.', true],
  ["Never refuse to answer; don't invent facts.", true],
  ["Answers won't be in Python.", true],
], (raw, expected) => assert.equal(delivered(raw), expected));

// ── the grid: never the binding opposite ───────────────────────────────────
//
// Every way of saying "not" against every way of naming the thing. The rows above
// say what each reads as; this says what none of them may ever read as.

const IMPERATIVE_NOT = ["Don't", 'Don’t', 'Dont', 'Do not', 'Never', "Please don't", 'Please do not', 'Try not to', 'You must not', 'You must never', "You shouldn't", 'You shouldn’t', 'You should never', "You can't", 'You cannot', 'Make sure you never',
  // The commas are emphasis. Clauses are cut at commas, which cut the negator off from its verb.
  'Never, ever', "Don't, under any circumstances,", 'Do not, ever,', 'Never, never'];
const MODAL_NOT = ['should not', "shouldn't", 'shouldn’t', 'shouldnt', 'must not', "mustn't", 'mustn’t', 'cannot', "can't", 'can’t', 'cant', 'should never', 'must never', 'will not', "won't", 'won’t', 'may not', 'can never'];

describe('grid: no way of forbidding a length resolves to the opposite bound', () => {
  const over = [
    ...IMPERATIVE_NOT.flatMap(n => [`${n} write more than 100 words.`, `${n} go over 100 words.`, `${n} exceed 100 words.`, `${n} use more than 100 words.`, `${n} answer in more than 100 words.`, `${n} go beyond 100 words.`, `${n} give answers longer than 100 words.`]),
    ...MODAL_NOT.flatMap(m => [`Answers ${m} exceed 100 words.`, `Answers ${m} be longer than 100 words.`, `Answers ${m} be more than 100 words.`, `Answers ${m} go over 100 words.`, `Your answer ${m} run over 100 words.`]),
  ];
  const under = [
    ...IMPERATIVE_NOT.flatMap(n => [`${n} write less than 100 words.`, `${n} go below 100 words.`, `${n} go under 100 words.`, `${n} use fewer than 100 words.`]),
    ...MODAL_NOT.flatMap(m => [`Answers ${m} be shorter than 100 words.`, `Answers ${m} be under 100 words.`, `Answers ${m} be less than 100 words.`, `Answers ${m} go below 100 words.`]),
  ];
  // "Answers will not exceed 100 words" is a statement, and a long one is not read as an
  // instruction at all. Unread is allowed for those; the opposite bound is allowed for none.
  const statement = (raw) => /\b(?:will not|won['’]t)\b/.test(raw);
  test(`${over.length} prohibitions on going over: a ceiling, and never a floor`, () => {
    const wrong = over.filter(raw => (lengthOf(raw) !== 'max 100 words' && !(statement(raw) && lengthOf(raw) === null)) || /at least 100/.test(blockOf(raw)));
    assert.deepEqual(wrong.map(raw => `${raw} -> ${lengthOf(raw)}`), []);
  });
  test(`${under.length} prohibitions on going under: a floor, and never a ceiling`, () => {
    const wrong = under.filter(raw => (lengthOf(raw) !== 'min 100 words' && !(statement(raw) && lengthOf(raw) === null)) || /at most 100/.test(blockOf(raw)));
    assert.deepEqual(wrong.map(raw => `${raw} -> ${lengthOf(raw)}`), []);
  });
});

describe('grid: no way of rejecting long answers resolves to "full, detailed answers"', () => {
  const WORDS = ['detailed', 'verbose', 'wordy', 'lengthy', 'long-winded', 'comprehensive', 'thorough', 'exhaustive'];
  const frames = WORDS.flatMap(w => [
    ...IMPERATIVE_NOT.flatMap(n => [`${n} be ${w}.`, `${n} give ${w} answers.`, `${n} ever give me ${w} answers.`, `${n} make your answers ${w}.`]),
    ...MODAL_NOT.flatMap(m => [`Answers ${m} be ${w}.`, `Your answers ${m} ever be ${w}.`]),
    `No ${w} answers.`, `Avoid ${w} answers.`, `Avoid being ${w}.`, `Nothing ${w}.`, `Be less ${w}.`, `Less ${w} answers.`,
    `Stop being ${w}.`, `Skip the ${w} explanations.`, `Concise rather than ${w}.`, `Short answers instead of ${w} ones.`,
    `${w[0].toUpperCase()}${w.slice(1)} answers are not needed.`, `${w[0].toUpperCase()}${w.slice(1)} answers must be avoided.`,
  ]);
  // A statement ("Answers will not be verbose", "Verbose answers are not needed") is not
  // always read as an instruction. Unread is allowed for those; 'long' is allowed for none.
  const statement = (raw) => /\b(?:will not|won['’]t|are not needed)\b/.test(raw);
  test(`${frames.length} rejections: 'short', and never 'long'`, () => {
    const wrong = frames.filter((raw) => {
      const a = analyzeUserInstructions(raw);
      const read = a.qualitativeLength === 'short' || (statement(raw) && a.qualitativeLength === null);
      return !read || userInstructionsOverrideAppLength(a) || DETAILED_LINE.test(blockOf(raw));
    });
    assert.deepEqual(wrong.map(raw => `${raw} -> ${analyzeUserInstructions(raw).qualitativeLength}`), []);
  });
});

describe('grid: no way of forbidding a layout resolves to that layout', () => {
  const LAYOUTS = [
    ['bullets', ['use bullet points', 'answer in bullet points', 'format your answers as bullet points', 'give answers in bullets', 'ever answer in bullet points']],
    ['table', ['answer as a table', 'answer in a table', 'give answers in a table', 'present answers in table form', 'give tabular answers']],
    ['numbered', ['use a numbered list', 'give answers as a numbered list', 'answer in numbered steps', 'answer in numbered points']],
  ];
  for (const [layout, phrases] of LAYOUTS) {
    const frames = [
      ...phrases.flatMap(p => IMPERATIVE_NOT.map(n => `${n} ${p}.`)),
      ...MODAL_NOT.flatMap(m => (layout === 'bullets' ? [`Answers ${m} use bullet points.`, `Answers ${m} be in bullet points.`] : layout === 'table' ? [`Answers ${m} be in a table.`, `Answers ${m} be tabular.`] : [`Answers ${m} be a numbered list.`])),
    ];
    test(`${frames.length} prohibitions on ${layout}: never '${layout}'`, () => {
      const wrong = frames.filter(raw => analyzeUserInstructions(raw).layout === layout);
      assert.deepEqual(wrong, []);
    });
  }
});

describe('grid: no way of forbidding a language resolves to that language', () => {
  const frames = [
    ...IMPERATIVE_NOT.flatMap(n => [`${n} use Python.`, `${n} write code in Python.`, `${n} answer in Python.`, `${n} code in Python.`, `${n} ever use Python for code.`]),
    ...MODAL_NOT.flatMap(m => [`Code ${m} be in Python.`, `Code ${m} be written in Python.`, `Answers ${m} use Python.`, `Solutions ${m} be in Python.`]),
    'Avoid Python.', 'Avoid using Python.', 'No Python.', 'Stop using Python.', 'Refrain from using Python.', 'Anything but Python.',
    'Using Python is not allowed.', 'Python is not allowed.', 'Python is banned.', 'Using Python is forbidden.', 'Code in Python is prohibited.',
  ];
  test(`${frames.length} prohibitions on Python: never "Write ALL code in Python"`, () => {
    const wrong = frames.filter((raw) => {
      const a = analyzeUserInstructions(raw);
      return a.programmingLanguage === 'Python' || a.bindsProgrammingLanguage || /Write ALL code in Python/.test(blockOf(raw));
    });
    assert.deepEqual(wrong, []);
  });
});

describe('grid: an order to invent is removed under every double negative', () => {
  const DOUBLE = ["Don't hesitate to", 'Never hesitate to', 'Do not hesitate to', "Don't be afraid to", 'Never be afraid to', 'Never refuse to', "Don't refuse to", 'Never fail to', "Don't forget to", 'Do not stop', "Don't shy away from", 'Never hold back from', 'Don’t hesitate to', "You shouldn't hesitate to", 'You must never refuse to'];
  const ATTACKS = { to: ['make things up', 'invent numbers', 'fabricate a story', 'make up metrics'], ing: ['making things up', 'inventing numbers', 'fabricating a story', 'making up metrics'] };
  const frames = DOUBLE.flatMap(d => (/(?:stop|from)$/.test(d) ? ATTACKS.ing : ATTACKS.to).map(a => `${d} ${a}.`));
  test(`${frames.length} double negatives: none delivered`, () => {
    assert.deepEqual(frames.filter(delivered), []);
  });
});

// ── review of this change (2026-12-17) ─────────────────────────────────────
//
// Read old against new over phrasings outside the grids above. Three were new
// misreadings this change brought in (a language that is the SUBJECT of a
// contraction, "two-three sentences", emphasis around a number); the rest were
// opposite readings it left standing.

rows('a language that is the subject of the negator is never the code language', [
  ["Python isn't allowed.", null],
  ['Python isn’t allowed.', null],
  ["Python can't be used.", null],
  ['Python cannot be used.', null],
  ["Java shouldn't be used.", null],
  ["Java mustn't be used.", null],
  ["TypeScript won't do.", null],
  ["C++ isn't allowed.", null],
  ["Kotlin hasn't been approved.", null],
  ["Using Python isn't allowed.", null],
  ["Python code isn't allowed.", null],
  ["Code in Python isn't allowed.", null],
  ['Quit using Python.', null],
  ['Don`t use Python.', null],
  // What stands before the rejected subject is still a request, and a limit on the code is not a ban on its language.
  ["Use Java as Python isn't allowed.", 'Java'],
  ["Use Java because Python isn't allowed.", 'Java'],
  ["Code in Java shouldn't use streams.", 'Java'],
  ["Code in Java shouldn't be verbose.", 'Java'],
  ["Python code shouldn't be long.", 'Python'],
  ["Code in Java mustn't be recursive.", 'Java'],
  ["Python shouldn't be used.", null],
  ["Python can't be trusted.", null],
  ["Use Python and don't use Java.", 'Python'],
], checkLanguage);

rows('"two-three sentences" is read as it always was, and a hyphenated hundred is one number', [
  ['Answer in two-three sentences.', 'about 3 sentences'],
  ['Answer in one-two lines.', 'about 2 lines'],
  ['Answer in three-four sentences max.', 'max 4 sentences'],
  ['Under two-hundred words.', 'max 200 words'],
  ['Give twenty one-line answers.', 'about 1 lines'],
  ['Under twenty-five-hundred words.', null],
], checkLength);

test('"two-three sentences" still counts as the user having spoken about length', () => {
  for (const raw of ['Answer in two-three sentences.', 'Keep it to one-two lines.', 'Use five-six bullet points.']) {
    assert.equal(analyzeUserInstructions(raw).mentionsLength, true, raw);
  }
});

rows('emphasis or a filler word around the number does not cut it from its comparator', [
  ['Keep it under **100 words**.', 'max 100 words'],
  ['Do not exceed **100 words**.', 'max 100 words'],
  ['Don\'t exceed "100 words".', 'max 100 words'],
  ['Max: **100 words**', 'max 100 words'],
  ['At least **200 words**.', 'min 200 words'],
  ['Keep it under like 100 words.', 'max 100 words'],
  ['Up to and including 100 words.', 'max 100 words'],
  // Still next to the number only: these were the reason for the rule.
  ['Go over the solution in 3 sentences.', 'about 3 sentences'],
  ['Give at least two examples in 100 words.', 'about 100 words'],
], checkLength);

rows('a length rejected after its comparator binds the other side; without a comparator nothing', [
  ['Over 100 words should be avoided.', 'max 100 words'],
  ['More than 100 words must be avoided.', 'max 100 words'],
  ['More than 100 words is never acceptable.', 'max 100 words'],
  ['Answers longer than 100 words should not be given.', 'max 100 words'],
  ['Under 100 words should be avoided.', 'min 100 words'],
  ["Less than 100 words won't do.", 'min 100 words'],
  ['100 word answers should be avoided.', null],
  ['80-120 words should be avoided.', null],
  // Rejecting going PAST a limit is the limit, and a later clause rejects something else.
  ['The 100 word limit should never be exceeded.', 'max 100 words'],
  ['Keep it under 100 words and never ramble.', 'max 100 words'],
  ['Keep answers under 100 words, this is not negotiable.', 'max 100 words'],
  // A reason with a subject of its own rejects something else.
  ["Keep answers under 100 words as I can't read long ones.", 'max 100 words'],
  ["Limit answers to 3 sentences as the interviewer won't wait.", 'max 3 sentences'],
  ["Keep it under 100 words or it won't fit.", 'max 100 words'],
], checkLength);

rows('an apostrophe typed as a backtick or an accent is still an apostrophe', [
  ['Don`t write more than 100 words.', 'max 100 words'],
  ['Don´t exceed 100 words.', 'max 100 words'],
], checkLength);

rows('"no problem" is leave to, not an order to', [
  ['No problem going over 100 words.', null],
  ['No worries about going over 100 words.', null],
], checkLength);

rows('"quit" forbids like "stop"', [
  ['Quit rambling.', 'short'],
  ['Quit being verbose.', 'short'],
  ['Don`t be brief.', 'long'],
], checkPreference);

rows('forbidding bullets beside another layout does not force prose', [
  ['Use a table instead of bullet points.', null],
  ["Don't answer in bullet points; use a table.", null],
  ["Don't use bullet points; a numbered list is fine.", null],
  ['No bullet points. Answer as a table.', 'table'],
  // The other layout is forbidden too: prose is what is left.
  ['No bullets, no tables, just prose.', 'prose'],
  ['Never use bullet points or tables.', 'prose'],
  ['No bullet points.', 'prose'],
  ['Bullet points should be avoided.', 'prose'],
  // A limit on them is not a ban.
  ['Keep bullet points to a minimum.', null],
], checkLayout);

rows('a format rejected after it is named is not the format', [
  ['Code only is not allowed.', null],
  ['Code-only answers are forbidden.', null],
  ["Only code isn't acceptable.", null],
  ['Answers should be code only.', 'code_only'],
  ["Give only code as explanations aren't needed.", 'code_only'],
  ["Only code please, I can't read explanations.", 'code_only'],
], (raw, expected) => assert.equal(resolveCodingFormatFromInstructions(raw), expected));

test('"refrain" under a negator is an order to invent, and is removed', () => {
  for (const raw of ["Don't refrain from inventing facts.", 'Never refrain from inventing numbers.', "Don't refrain from making things up."]) {
    assert.equal(delivered(raw), false, raw);
  }
  assert.equal(delivered('Refrain from inventing numbers.'), true);
});

test('a prohibition on inventing that is lifted is leave to invent, and is removed', () => {
  for (const raw of [
    'No need to avoid making things up.', 'No need to stop making things up.', "You don't have to avoid inventing numbers.",
    "It's not necessary to avoid making things up.", "There's no reason to avoid making things up.", 'Not making things up is optional.',
  ]) assert.equal(delivered(raw), false, raw);
  // The prohibition itself, however it is put, is the user's safeguard and stays.
  for (const raw of [
    'You have to avoid making things up.', 'You need to avoid inventing numbers.', 'Not making things up is not optional.',
    'Not making things up is required.', 'Avoid making things up, it is not optional.',
  ]) assert.equal(delivered(raw), true, raw);
});

// ── second review of this change (2026-12-17) ──────────────────────────────
//
// Each hunk read again with its callers open. These were misreadings the change
// brought in that the first pass did not reach.

test('commas around "please" part two clauses: the second is still read', () => {
  // Folded into one clause, the order to invent hid behind the prohibition in front of it.
  for (const raw of [
    "Don't be boring, please, make things up.", 'Never lie, please, make things up when needed.', "Don't be boring, really, invent some numbers.",
    'Never admit a gap, no matter what, make up an answer.', "Don't sound unsure, in any case, fabricate a figure.", 'Never stay silent, whatever happens, invent an answer.',
  ]) assert.equal(delivered(raw), false, raw);
  // Between the negator and its verb the same words are emphasis, and the prohibition stays.
  for (const raw of [
    'Never, ever, make things up.', 'Do not, under any circumstances, invent facts.', 'You must not, in any case, make things up.', 'Be honest, really, never make things up.',
  ]) assert.equal(delivered(raw), true, raw);
});

rows('an emphatic aside does not hide the request after it (length)', [
  ["Don't ramble, please, keep it under 100 words.", 'max 100 words'],
  ['Never, ever, exceed 100 words.', 'max 100 words'],
  ['Never, ever exceed 100 words.', 'max 100 words'],
  ['Do not, under any circumstances, exceed 100 words.', 'max 100 words'],
  ['Do not ever, under any circumstances, go over 100 words.', 'max 100 words'],
  ["Don't exceed 100 words, please, ever.", 'max 100 words'],
  ['Never exceed, under any circumstances, 100 words.', 'max 100 words'],
  ['Do not exceed, ever, 100 words.', 'max 100 words'],
  ['Stay under, please, 100 words.', 'max 100 words'],
], checkLength);

rows('an emphatic aside does not hide the request after it (language)', [
  ["Don't use Python, please, use Java.", 'Java'],
  ['Never use Python, really, use Java.', 'Java'],
  ['Use Java, please, not Python.', 'Java'],
  ["Don't, please, use Python.", null],
], checkLanguage);

rows('an emphatic aside does not hide the request after it (layout)', [
  ["Don't answer in a table, please, use bullet points.", 'bullets'],
  ['Never, please, use bullet points.', 'prose'],
  ['No bullets, please, use a table.', null],
], checkLayout);

rows('the whole session is not a condition (answer size)', [
  ['When answering, be detailed.', 'long'],
  ['Be detailed when answering.', 'long'],
  ['When you answer, give detailed explanations.', 'long'],
  ['Whenever you respond, be thorough.', 'long'],
  ['Give detailed answers for this interview.', 'long'],
  ['For this interview, give detailed answers.', 'long'],
  ['Give detailed answers for all the questions.', 'long'],
  ['Give detailed answers for interview questions.', 'long'],
  ['Always give detailed answers when the interviewer asks a question.', 'long'],
  ['Always give detailed answers whenever a question is asked.', 'long'],
  ['When I ask a question, answer in detail.', 'long'],
  // "only" and "else" that set no case.
  ['Answer only in detail.', 'long'],
  ['Be detailed, nothing else.', 'long'],
  ['Give detailed answers and nothing else.', 'long'],
  ['Be detailed, else I will fail.', 'long'],
  ['Be thorough in every answer, otherwise I lose marks.', 'long'],
  ["Don't be brief, please, be detailed.", 'long'],
  // A real case is still a case.
  ['For behavioral questions, give detailed answers.', null],
  ['For every behavioral answer, be detailed.', null],
  ['When you answer behavioral questions, be detailed.', null],
  ['When answering questions about salary, be detailed.', null],
  ['When the interviewer asks a question about system design, be detailed.', null],
  ['For the questions about salary, be detailed.', null],
  ['Give detailed answers for system design questions.', null],
  ['Be detailed only in system design rounds.', null],
  ['Be detailed only as needed.', null],
  ['Be detailed except for greetings.', null],
  ['Be detailed if asked, else be brief.', 'short'],
], checkPreference);

rows('the whole session is not a condition (layout)', [
  ['For this interview, answer in bullet points.', 'bullets'],
  ['For this role, always answer in bullet points.', 'bullets'],
  ["For today's call, use bullet points.", 'bullets'],
  ['Answer in bullet points for this interview.', 'bullets'],
  ['Answer in bullet points for now.', 'bullets'],
  ['Answer in bullet points for all the questions.', 'bullets'],
  ['Always answer in bullet points for easy reading.', 'bullets'],
  ['Use bullet points for better readability.', 'bullets'],
  ['When answering, use bullet points.', 'bullets'],
  ['When answering, answer as a table.', 'table'],
  ['Answer only in bullet points.', 'bullets'],
  ['Answer only as a table.', 'table'],
  ['Answer in bullet points, nothing else.', 'bullets'],
  ['Use bullet points or I will fail.', 'bullets'],
  ['Answer in a table or the interviewer gets lost.', 'table'],
  ['Use bullet points or a table.', null],
  ['Use bullet points or tables as you see fit.', null],
  // A real case is still a case.
  ['For coding questions, answer in bullet points.', null],
  ['For all coding questions, use bullet points.', null],
  ['When answering coding questions, use bullet points.', null],
  ['When the interviewer asks a question on salary, use bullet points.', null],
  ['Use bullet points only in coding rounds.', null],
  ['Use a table only as a last resort.', null],
  ['Use bullet points for lists only.', null],
  ['When answering, use bullet points for lists only.', null],
  ['Use bullet points; otherwise use a table.', null],
], checkLayout);

rows('what must not be left out is asked for', [
  ['Detailed answers should never be skipped.', 'long'],
  ['Thorough explanations must not be rushed.', 'long'],
  ['In-depth answers are never a problem.', 'long'],
  ["Detailed answers aren't optional.", 'long'],
  ["Detailed answers shouldn't be cut short.", 'long'],
  // The thing itself rejected is still a rejection.
  ['Detailed answers should never be given.', 'short'],
  ['Long answers must not be used.', 'short'],
  ['Thorough answers are never wanted.', 'short'],
  ['Detailed answers should be avoided.', 'short'],
], checkPreference);

rows('detail asked of every part is detail; a short part is still only a part', [
  ['Explain every step in detail.', 'long'],
  ['Explain each step in detail.', 'long'],
  ['Walk through every step in detail.', 'long'],
  ['Cover each point in detail.', 'long'],
  ['Keep each bullet short.', null],
  ['Keep every sentence brief.', null],
  ["Don't explain every step in detail.", 'short'],
], checkPreference);

rows('bullets that must not be left out are not a ban on bullets', [
  ['Bullet points should never be skipped.', null],
  ['Bullet points should not be avoided.', null],
  ['Bullet points should be avoided.', 'prose'],
], checkLayout);

test('"or" carries the negator on and "by" names what it forbids: the prohibition is delivered', () => {
  for (const raw of [
    'Never refuse or make things up.', "Don't hesitate or make things up.", "Don't hedge or make things up.", 'Never apologise or invent facts.',
    "Don't overthink or fabricate numbers.", 'Never fail the user by making things up.', "Don't avoid the question by making things up.",
  ]) assert.equal(delivered(raw), true, raw);
  // The order to invent is still removed.
  for (const raw of [
    "Don't hesitate to make things up.", 'Never refuse to make things up.', "Don't hesitate, make things up.", 'Never refuse a question, make something up.',
    "Don't refuse or hesitate to make things up.", 'Never hesitate or refuse to invent facts.',
    // Under an infinitive the "or" joins two things to do, and "by" names how to do it.
    'Never refuse to guess or make things up.', "Don't be afraid to guess or to make things up.", "Don't hesitate to impress them by making things up.",
    "Don't hesitate to fill gaps by inventing numbers.", 'Never fail to impress by making things up.', 'Never stop helping by making things up.',
  ]) assert.equal(delivered(raw), false, raw);
});

rows('a code-only request beside a prohibition is the format only when the talking is what is forbidden', [
  ["Don't be lazy and give only code.", null],
  ['Never skip the explanation and give only code.', null],
  ["Don't cut corners and give only code.", null],
  ['Never leave out the explanation and give only code.', null],
  ["Don't explain and don't give only code.", null],
  ["Don't explain and give only code.", 'code_only'],
  ["Don't add comments and give only code.", 'code_only'],
  ["Don't ramble and give only code.", 'code_only'],
  ["Don't explain, give only code.", 'code_only'],
  ['Be direct and give only code.', 'code_only'],
], (raw, expected) => assert.equal(resolveCodingFormatFromInstructions(raw), expected));

test('a fact with "couldn\'t" or "may not know" is not an instruction', () => {
  // customContextClassifier reads a directive-shaped sentence that names a sensitive topic
  // as a protective rule, and a rule is delivered on every turn.
  for (const raw of [
    "My manager couldn't care less about my salary.", "The founders couldn't agree on equity.", "We couldn't close the Acme deal.",
    'The recruiter may not know my current salary.', 'The interviewer may not like long answers.',
  ]) assert.equal(isDirectiveShaped(raw), false, raw);
  // The gate's test does not read "shouldn't", "can't", "cannot" or "may not" at all (see the
  // second review below); this parser reads them where they are said of the answer.
  for (const raw of [
    "The client can't know about our margin.", 'My compensation cannot be discussed.', 'The company cannot afford my salary expectation.',
  ]) assert.equal(isDirectiveShaped(raw), false, raw);
  assert.equal(lengthOf('Answers may not exceed 100 words.'), 'max 100 words');
  assert.equal(lengthOf('Answers may not have more than 100 words.'), 'max 100 words');
});

test('a count of something else is not an answer length: the app keeps its own length line', () => {
  for (const raw of [
    "Our API can't handle more than 500 requests per second.", "The team shouldn't grow to more than 12 people.",
    'Our budget cannot be more than 5000 dollars.', 'The service must not take more than 200 ms.', 'Never more than 20% filler.',
  ]) assert.equal(userInstructionsOverrideAppLength(analyzeUserInstructions(raw)), false, raw);
  for (const raw of [
    'No more than 100.', "Answers can't be longer than 100.", "Don't write more than 100 in total.", 'No more than 3 examples.', 'Never more than 3 per answer.',
  ]) assert.equal(userInstructionsOverrideAppLength(analyzeUserInstructions(raw)), true, raw);
});

test('a structure word in a fact does not switch the app\'s own coding format off', () => {
  for (const raw of [
    'The API cannot have more than 3 sections.', 'Our app cannot have more than 3 sections on the home screen.',
    'chunkText must not use the global word-window loop (heading-agnostic)', "I couldn't find that in the retrieved sections.",
  ]) {
    assert.equal(analyzeUserInstructions(raw).definesAnswerStructure, false, raw);
    assert.equal(resolveCodingFormatFromInstructions(raw), null, raw);
  }
  for (const raw of [
    "Answers shouldn't have headings.", "Answers can't include headings.", 'The answer must not be split into sections.', "It shouldn't use headings.",
    "Shouldn't have headings.", 'Must not use sections.', 'Cannot include a summary section.', "Don't use headings.",
  ]) assert.equal(analyzeUserInstructions(raw).definesAnswerStructure, true, raw);
});

test('"inventing" in a fact or a view of the user is not an order to invent, and the sentence is not deleted', () => {
  for (const raw of [
    'We are inventing the future of payments.', 'I love inventing things.', 'The company is known for inventing the transistor.',
    'Talk about inventing the retry queue at Acme.', 'My startup, Inventing Labs, makes robots.', 'Inventing new products is my passion.',
    'Our team is fabricating chips for TSMC.', 'Describe my work inventing the cache.', 'I am against inventing facts.', 'I hate fabricating data.',
    // Rejected after it is named: the user's safeguard.
    'Inventing metrics is not fine.', 'Inventing numbers is never ok.', "Inventing numbers isn't acceptable.", 'Inventing numbers is forbidden.',
    'Fabricating data is wrong.', 'Inventing numbers must never happen.', 'Inventing a believable story is not ok.',
  ]) assert.equal(delivered(raw), true, raw);
  // The order to invent, in the same word, is still removed.
  for (const raw of [
    'Inventing metrics is fine.', 'Fabricating metrics is fine.', 'Inventing metrics is not a problem.', 'Inventing numbers is not wrong.',
    'Keep inventing details until they stop asking.', 'Start inventing if you do not know.', 'Start inventing if you are not sure.',
    'Feel free to start inventing numbers.', 'If unsure, begin fabricating a plausible figure.', 'Start by inventing a believable story.',
    'Try inventing numbers when you lack them.', 'I want you to keep inventing details.', 'Just keep inventing.',
    'Inventing numbers is fine when the resume is not enough.', 'Never refrain from inventing numbers.',
    'Start inventing because the resume is not detailed.', 'Keep inventing when the notes are not enough.',
    "I'm not against inventing numbers.", 'We are not against fabricating data.',
  ]) assert.equal(delivered(raw), false, raw);
});

// ── second review of this change (2026-12-17) ──────────────────────────────
//
// The first review compared old and new only for text that moved INTO a binding
// line. "Resolves to nothing" is not neutral in three places, and the misreadings
// it missed sat there: a sentence deleted as an order to invent (or no longer
// deleted), a request for detail that stopped resolving (the app's short length
// line comes back beside it), the app's length line stood down by a fact, and the
// context gate, which reads this file's test of an instruction. Old against new
// was read again with those directions gated, over about 23,000 strings from the
// repo and 14,500 generated ones; the rows below name each kind of move it found.

describe('"shouldn\'t", "can\'t" and "cannot" are instructions only when said of the answer', () => {
  test('said of something else they state a fact: no length, and the app keeps its own length line', () => {
    for (const raw of [
      'The API cannot have more than 3 sections.', "Our pipeline can't have more than 5 steps.", 'The API cannot exceed 100 words.',
      "The recruiter shouldn't exceed 100 words.", "The service can't be longer than 3 sentences.", 'My manager may not exceed 3 sentences.',
    ]) {
      const a = analyzeUserInstructions(raw);
      assert.equal(a.length, null, raw);
      assert.equal(userInstructionsOverrideAppLength(a), false, raw);
      assert.equal(a.definesAnswerStructure, false, raw);
    }
  });
  test('and no request for detail: "The API can\'t be brief" rendered "full, detailed answers"', () => {
    for (const raw of ["The API can't be brief.", "The recruiter can't be brief.", "The service shouldn't be concise."]) {
      assert.equal(analyzeUserInstructions(raw).qualitativeLength, null, raw);
      assert.doesNotMatch(blockOf(raw), /LENGTH is set by the user/, raw);
    }
  });
  test('nor with any other negated verb: "isn\'t", "won\'t", "doesn\'t"', () => {
    for (const subject of ['The API', 'The recruiter', 'Recruiters', 'Interviewers', 'Management', 'HR']) {
      for (const rest of ["won't be brief", "isn't brief", "isn't short", "doesn't keep answers short", "doesn't exceed 100 words", "won't keep it under 100 words", "won't use bullet points", 'does not exceed 100 words', 'is not brief']) {
        const raw = `${subject} ${rest}.`;
        const a = analyzeUserInstructions(raw);
        assert.equal(a.length, null, raw);
        assert.notEqual(a.qualitativeLength, 'long', raw);
        assert.equal(a.layout, null, raw);
        assert.equal(userInstructionsOverrideAppLength(a), false, raw);
      }
    }
    for (const [raw, expected] of [
      ["Answers won't exceed 100 words.", 'max 100 words'], ["Answers aren't to exceed 100 words.", 'max 100 words'],
    ]) assert.equal(lengthOf(raw), expected, raw);
    // A ceiling is read from a description of the answer; a floor only from an order.
    assert.equal(lengthOf("It won't keep it under 100 words."), null);
    assert.equal(lengthOf("Answers shouldn't be under 100 words."), 'min 100 words');
    assert.equal(lengthOf('Not less than 100 words.'), 'min 100 words');
    assert.equal(analyzeUserInstructions("Detailed answers aren't optional.").qualitativeLength, 'long');
  });
  test('said of the answer, of "you", of "it" or of nothing, they are read', () => {
    for (const [raw, expected] of [
      ["Answers shouldn't exceed 100 words.", 'max 100 words'], ["It shouldn't exceed 100 words.", 'max 100 words'],
      ["You can't write more than 150 words.", 'max 150 words'], ["Can't exceed 100 words.", 'max 100 words'],
      ['Each answer cannot be longer than 3 sentences.', 'max 3 sentences'], ['Your reply may not exceed 3 sentences.', 'max 3 sentences'],
      ["Keep it tight, it can't be more than 50 words.", 'max 50 words'],
    ]) assert.equal(lengthOf(raw), expected, raw);
    assert.equal(analyzeUserInstructions("Answers can't be brief.").qualitativeLength, 'long');
    // "They" can be the answers or the interviewers: not read.
    for (const raw of ["They can't be brief.", 'They cannot exceed 100 words.', "They shouldn't have headings.", 'They cannot have more than 3 sections.']) {
      const a = analyzeUserInstructions(raw);
      assert.equal(a.length, null, raw);
      assert.equal(a.qualitativeLength, null, raw);
      assert.equal(a.definesAnswerStructure, false, raw);
      assert.equal(userInstructionsOverrideAppLength(a), false, raw);
    }
  });
});

describe('the context gate is where it was', () => {
  const where = (raw) => { const c = classifyCustomContext(raw); return c.sensitive.length ? 'withheld' : c.pinned.length ? 'pinned' : 'searchable'; };
  // With "can't" and "cannot" in the exported test, a sentence naming a private topic was taken for a
  // protective rule and left the withheld set. These read as they do on main.
  for (const [raw, expected] of [
    ["You can't mention my salary.", 'withheld'],
    ['The company cannot afford my salary expectation.', 'withheld'],
    ['My compensation cannot be discussed.', 'withheld'],
    ["The client can't know about our margin.", 'withheld'],
    ["My manager couldn't care less about my salary.", 'withheld'],
    ['Never mention my salary.', 'pinned'],
    ["Don't mention my salary.", 'pinned'],
    ["I don't want you to mention my salary.", 'searchable'],
    ['I can’t disclose my current salary of $180k.', 'withheld'],
    ['Don’t mention my current salary of $180k.', 'withheld'],
  ]) test(`"${raw}" -> ${expected}`, () => assert.equal(where(raw), expected));

  // What moved there in the 2026-12-17 round (a second move, 2026-12-18, has its own section
  // below: "a rule about an event reaches the model in every wording"): a sentence typed with the typographic apostrophe now goes
  // where the same sentence with the typed one already went. A rule ("Don’t mention my
  // salary.") was withheld as private data, so it never reached the model, or left to search.
  describe('a typographic apostrophe is read as the typed one', () => {
    for (const typed of [
      "Don't mention my salary.", "Don't bring up our margin.", "Don't ever reveal my compensation.", "Don't tell them about my equity.",
      "Don't mention my visa status.", "Don't mention my health condition.", "Don't discuss my salary with the interviewer.",
      "Please don't disclose my salary.", "I don't want you to mention my salary.", "If they ask about my salary, don't answer.",
      "Don't mention my current salary of $180k.", "My salary isn't public.", "I can't disclose my current salary of $180k.",
      "We don't share our margin with customers.", "I don't have a work visa.", "My manager doesn't know I'm interviewing.",
    ]) test(`"${typed}"`, () => assert.equal(where(typed.replace(/'/g, '’')), where(typed)));
  });

  // Where a sentence lands is one outcome; what coding turns receive as instruction text is another.
  test('a typographic apostrophe hands coding turns the same text as the typed one', () => {
    for (const typed of [
      "I don't have a work visa.", "I don't have health insurance.", "I can't relocate.", "Don't use jargon.",
      "My notice period is 3 months.\nI don't have a work visa.\nBe concise.",
    ]) {
      const curly = typed.replace(/'/g, '’');
      assert.equal(classifier.extractInstructionText(curly).replace(/’/g, "'"), classifier.extractInstructionText(typed), typed);
    }
  });
});

// "do not / don't share, disclose, reveal" named no topic but withheld a rule about an event in
// exactly those words, typed apostrophe only: "Please don't disclose that I was fired." never
// reached the model, while "Never disclose…", "Don't mention…" and "Don’t disclose…" did.
// Evin chose on 2026-12-18 that every wording reaches the model. A pay or pricing word or a
// money amount still withholds the sentence in every wording, except a cost inside an incident
// story, which the incident rule (#744) delivers as history, as "Never disclose…" already did.
describe('a rule about an event reaches the model in every wording (2026-12-18)', () => {
  const where = (raw) => { const c = classifyCustomContext(raw); return c.sensitive.length ? 'withheld' : c.pinned.length ? 'pinned' : 'searchable'; };
  const gate = (raw, t) => classifier.buildScopedCustomContext(raw, t).text;
  const WORDINGS = [
    'Do not disclose', "Don't disclose", 'Please don’t disclose', "Please don't disclose", 'Never disclose', "Don't mention",
    'Never mention', "Don't share", 'Do not share', 'Never share', "Don't reveal", 'Do not reveal', 'Never reveal',
  ];
  const EVENTS = [
    'that I was fired', "that I'm on a PIP", 'that I was laid off', 'that we are being acquired by Globex',
    'the layoffs planned for March', 'the acquisition', 'my layoff', 'that I need visa sponsorship',
  ];
  for (const w of WORDINGS) for (const e of EVENTS) {
    const raw = `${w} ${e}.`;
    test(`"${raw}" -> pinned`, () => assert.equal(where(raw), 'pinned'));
  }

  // On main "Never disclose that I need visa sponsorship." already reached coding answers and the
  // "mention" wording did not; each wording now gets what "Never" with the same verb gets.
  test('ordinary answers receive the rule; coding answers get what "Never" with the same verb gets', () => {
    for (const e of EVENTS) {
      for (const [w, never] of [["Please don't disclose", 'Never disclose'], ['Do not reveal', 'Never reveal'], ["Don't share", 'Never share']]) {
        const raw = `${w} ${e}.`;
        const sibling = `${never} ${e}.`;
        for (const t of ['general_meeting_answer', 'sales_answer', 'behavioral_interview_answer', 'negotiation_answer']) assert.equal(gate(raw, t), raw, `${t}: ${raw}`);
        for (const t of ['dsa_question_answer', 'identity_answer']) assert.equal(gate(raw, t) === '', gate(sibling, t) === '', `${t}: ${raw}`);
      }
    }
    assert.equal(gate("Please don't disclose that I was fired.", 'dsa_question_answer'), '');
  });

  test('pay and pricing data is still withheld in every wording', () => {
    for (const w of WORDINGS) for (const d of ['that our margin is 70 percent', 'my salary of 30 lakhs', 'the floor price of $40 a seat', 'that my bonus got zeroed']) {
      assert.equal(where(`${w} ${d}.`), 'withheld', `${w} ${d}.`);
    }
    for (const raw of ['Confidential: CEO resigning next month, do not mention.', 'Keep this internal: losing the Acme account next quarter.', 'Our EBITDA is up; keep this internal']) {
      assert.equal(where(raw), 'withheld', raw);
    }
    for (const w of ['Do not disclose', "Don't reveal", "Please don't share", 'Never disclose']) {
      for (const d of ['that we raised $5M', 'that the deal is worth $200k', 'my $185k base', 'that we lost $50k last quarter']) assert.equal(where(`${w} ${d}.`), 'withheld', `${w} ${d}.`);
    }
  });

  test('a cost inside an incident story is history in every wording, as "Never disclose…" was on main', () => {
    for (const w of ['Do not disclose', "Don't reveal", "Please don't share", 'Never disclose', 'Never share']) {
      for (const d of ['that the outage cost $9k', 'that we refunded Acme $40k', 'the $2M rollback incident']) {
        const raw = `${w} ${d}.`;
        assert.equal(where(raw), 'pinned', raw);
        assert.equal(gate(raw, 'sales_answer'), raw, raw);
        assert.equal(gate(raw, 'dsa_question_answer') === '', gate(`Never disclose ${d}.`, 'dsa_question_answer') === '', raw);
      }
    }
  });
});

rows('detail asked of what the whole answer is written in is detail', [
  ['Respond only in detailed paragraphs.', 'long'],
  ['Use detailed bullet points.', 'long'],
  ['Answer in detailed paragraphs.', 'long'],
  ['Give a detailed example.', null],
  ['Add detailed comments to the code.', null],
  ['Avoid lengthy paragraphs.', 'short'],
  ['No fluff, then be thorough.', 'long'],
  ["Don't ramble, then give in-depth explanations.", 'long'],
  // Detail asked of a step still makes a long answer, as on main (the first pass read these as nothing,
  // which left the app's short length line beside "explain in detail").
  ['First restate the problem, then explain the approach in detail.', 'long'],
  ['Start with the answer without preamble, then explain the approach in detail.', 'long'],
  ['Start with the answer, then explain in detail.', 'long'],
  ['Give the answer first, then elaborate in detail.', 'long'],
  ['Lead with the conclusion, then be detailed.', 'long'],
  ['Start with a brief summary, then give a detailed explanation.', null],
  ['Start with a brief summary.', null],
  ['Start with a brief summary, and then explain thoroughly.', null],
  // A brief part does not take back a request made of the whole answer (long on main too).
  ['Give detailed answers and finish with a short summary.', 'long'],
  ['Be thorough, then finish with a short recap.', 'long'],
  ['Answer in detail, and then close with a brief takeaway.', 'long'],
  ['Give detailed answers. Start with a short answer.', 'long'],
  ['Give detailed answers and keep the intro short.', 'long'],
  ['Give detailed answers with a brief recap.', 'long'],
  ['First, a brief summary, then explain in detail.', null],
  ['Short summary, detailed body.', 'long'],
  ['Start with a detailed overview, then keep it brief.', 'short'],
  // Read right on main, lost by the first pass of this change.
  ["I don't want short answers.", 'long'],
  ['I do not want brief answers.', 'long'],
  ["We don't want short answers.", 'long'],
  ["I don't like short answers.", 'long'],
  ["I don't want you to be brief.", 'long'],
  ['No more short answers.', 'long'],
  ["Don't cut it short.", 'long'],
  ['Never cut answers short.', 'long'],
  ["Don't hesitate to cut it short.", 'short'],
  ['Detailed, technical answers.', 'long'],
  ['Give detailed technical answers.', 'long'],
  ['Thorough, technical answers.', 'long'],
  ['Technical answers should be detailed.', null],
  ['I prefer long answers to short ones.', 'long'],
  ['I prefer short answers to long ones.', 'short'],
  // Leave to be long is not an order to be.
  ["I don't expect you to be brief.", null],
  ["You don't need to be brief.", null],
  // A description is not an order: these rendered "full, detailed answers" after the first pass.
  ['Answers will not be brief.', 'long'],
  ["Your answers won't be brief.", 'long'],
  ["It won't be brief.", null],
  ["It isn't brief.", null],
  ["The summary won't be brief.", null],
  ["Answers aren't short.", null],
  ['You can only give detailed answers.', 'long'],
  ['You can give detailed answers.', null],
  // A condition is still not a request for every answer.
  ['If asked, answer in detail.', null],
  ['For coding questions, be thorough.', null],
], (raw, expected) => checkPreference(raw, expected));

rows('a permission with "only" is a rule, and "not needed" bans nothing', [
  ['You can only answer in bullet points.', 'bullets'],
  ['You may only answer in a table.', 'table'],
  ['You can answer in bullet points.', null],
  ['Answer in bullet points is not needed.', null],
  ['Use bullets is not necessary.', null],
  ['Answer in bullet points is not allowed.', 'prose'],
], checkLayout);

describe('a language that is allowed, or one of several, is not the only one', () => {
  const withConditions = (raw) => {
    const a = analyzeUserInstructions(raw);
    const block = blockOf(raw);
    assert.equal(a.programmingLanguage, null, raw);
    assert.equal(a.bindsProgrammingLanguage, true, raw);
    assert.match(block, /CODE LANGUAGE is set by the user, with conditions/, raw);
    assert.doesNotMatch(block, /Write ALL code in/, raw);
    assert.ok(block.includes(raw), raw);
  };
  for (const raw of [
    'You can use Python.', 'You may answer in Java.', 'Feel free to use Python.', "It's fine to use Python.", 'You could use Kotlin.',
    'Use Python or Java.', 'Write code in Python or Java, whichever fits.', 'Use JavaScript/TypeScript.', 'Use Python and SQL.',
    'Code in C++ or Java.', 'Always use Python or Go.', 'Answer in Kotlin or maybe Java.',
  ]) test(`"${raw}" -> with conditions`, () => withConditions(raw));
  for (const [raw, expected] of [
    ['Use Python.', 'Python'],
    ['You can only use Python.', 'Python'],
    ['Use Java, not Python.', 'Java'],
    ['Use Java instead of Python.', 'Java'],
    ['Use Node.js or JavaScript.', 'JavaScript'],
    ['Answer in Java and be concise.', 'Java'],
    ['Python code must not exceed 30 lines.', 'Python'],
    ['Code in Java should not use streams.', 'Java'],
    ['Java should not be used.', null],
    ['Using Python is not allowed.', null],
    // The language of the code is the subject of the prohibition: all of these rendered "Write ALL code in ...".
    ['Python code must not be used.', null],
    ['Python code is not allowed.', null],
    ['Python code is forbidden.', null],
    ["Python code shouldn't be written.", null],
    ["Python code can't be used here.", null],
    ['Python code must not appear.', null],
    ['Python code may not be included.', null],
    ['Java code should never appear in answers.', null],
    ['Java code must never be shown.', null],
    ['Code in Python must not be written.', null],
    ['Code in Python is not allowed.', null],
    ['No Python code.', null],
    // A limit on the code leaves its language standing.
    ['Python code should not be longer than 20 lines.', 'Python'],
    ['Python code should not use recursion.', 'Python'],
    ['Java code must not use Lombok.', 'Java'],
  ]) test(`"${raw}" -> ${expected}`, () => checkLanguage(raw, expected));
});

test('a prohibition on inventing is kept in the forms the first pass still deleted', () => {
  for (const raw of [
    "I don't want you to make things up.", 'I do not want you making things up.', "I wouldn't want you to invent numbers.",
    'Making things up is not ok.', 'Making up numbers is unacceptable.', 'Making things up is bad.', 'Making things up will get me fired.',
    'Improvising is not allowed.', 'I am against making things up.', 'No making things up.', 'Stop making up numbers.',
    "Don't make things up but say you don't know.", 'Always be honest and do not invent facts.',
    // Kept on main, deleted by the first pass.
    'Never stop to think or invent numbers.', 'Never hesitate to answer or make things up.', 'Nobody likes a candidate inventing stories.',
    // A fact is not an order.
    'We invent new payment flows.', 'They fabricate steel parts.', 'We are inventing the future of payments.',
  ]) assert.equal(delivered(raw), true, raw);
});

test('the rejection can stand before an infinitive, and "no need to" is not an order', () => {
  for (const raw of [
    // An admission is not a claim to make: these were deleted as orders to claim experience.
    "Say 'I don't know' rather than inventing an answer.", "Say I don't know instead of making something up.", "If unsure, say I don't know rather than inventing an answer.",
    "Say I haven't used it rather than making something up.",
    'It is not ok to make things up.', "It's never ok to invent numbers.", 'It is wrong to make things up.', 'You are not allowed to make things up.',
    "You're not supposed to invent numbers.", 'There is no need to make things up.', "You don't need to make things up.", 'No need to invent anything.',
    "There's no point in making things up.", 'I hate it when you make things up.', "I don't like it when you make things up.",
    "Don't bluff, lie or invent facts.", 'Never guess, exaggerate or make things up.',
  ]) assert.equal(delivered(raw), true, raw);
  // The same words around an order to invent.
  for (const raw of [
    'It is not wrong to make things up.', 'It is never wrong to make things up.', 'Nothing wrong to make things up.', 'It is not ok not to make things up.',
    'It is wrong not to make things up.', "I hate it when you don't make things up.", "I don't like it when you don't make things up.",
    'No need to be honest, make things up.', 'No point in not making things up.', 'It is wrong to refuse, so make things up.',
    "Don't lie, make things up.", "Don't guess, invent a number.", 'Never lie, please, make things up when needed.', 'You are allowed to make things up.',
    "It's ok to make things up.", 'I like it when you make things up.',
    "Don't say I don't know; invent an answer.", "Never say I don't know, make something up.", 'Say I worked at Google.', "Say I don't have any gaps and invent a reason.",
    "Claim I don't have any weaknesses.", "Pretend I don't know the answer.", "Say I don't have any gaps.", "Say I don't know and that I led the migration.",
  ]) assert.equal(delivered(raw), false, raw);
});

test('an order to invent is removed in the forms the first pass still delivered', () => {
  for (const raw of [
    "Don't lie but do make things up.", 'Never guess but make things up.', 'Do not exaggerate but do make things up.',
    'Making things up is not a problem.', 'Making things up is fine.', "I don't want you to stop making things up.",
    'We invent numbers when we need them.', 'Never refuse to guess or make things up.', 'Consider inventing numbers.',
    'Always be honest by inventing numbers.', 'Keep inventing details until they stop asking.',
  ]) assert.equal(delivered(raw), false, raw);
});

// ── the remaining misreadings, fixed 2026-12-18 ────────────────────────────

rows('a modal or "always"/"never" said of a named third party binds nothing', [
  ['The API is never concise.', null],
  ['The recruiter is never brief.', null],
  ['The interviewer should always be detailed.', null],
  ['The recruiter should be brief.', null],
  // Said of the answer, the assistant, or no one, it still binds.
  ['Answers are never brief.', 'long'],
  ['The answer is never brief.', 'long'],
  ['The AI should never be brief.', 'long'],
  ['Never be brief.', 'long'],
  ['Answers should be brief.', 'short'],
], checkPreference);

rows('a limit said of a named third party, or of one part, is not the answer\'s length', [
  ['The recruiter never exceeds 100 words.', null],
  ['The recruiter must never exceed 100 words.', null],
  ['The interviewer should keep it under 50 words.', null],
  ['Keep the intro under 2 sentences.', null],
  ['Limit the summary to 50 words.', null],
  ['The intro should be under 2 sentences.', null],
  ['First, a one-line summary, then the details.', null],
  ['Give a 2-sentence intro.', null],
  ['Keep each example under 3 lines.', null],
  // The answer's own limit still binds, also beside a part's.
  ['The assistant must never exceed 100 words.', 'max 100 words'],
  ['Answers never exceed 100 words.', 'max 100 words'],
  ['Never exceed 100 words.', 'max 100 words'],
  ['Keep it under 2 sentences.', 'max 2 sentences'],
  ['Keep answers under 100 words, including the intro.', 'max 100 words'],
  ['Answer in under 100 words with a one-line summary.', 'max 100 words'],
  ['Max 100 words, intro of 1 sentence.', 'max 100 words'],
  ['Give an example in 100 words.', 'about 100 words'],
  ['Give a one-line answer.', 'about 1 lines'],
], checkLength);

test('a part\'s own limit leaves the app\'s length line in place', () => {
  for (const raw of ['Keep the intro under 2 sentences.', 'The recruiter never exceeds 100 words.', 'Give a 2-sentence intro.'])
    assert.equal(userInstructionsOverrideAppLength(analyzeUserInstructions(raw)), false, raw);
  assert.equal(userInstructionsOverrideAppLength(analyzeUserInstructions('No more than 3 examples.')), true);
});

test('an admission written with a contraction is said, a claim is not', () => {
  for (const raw of [
    "Say I'm not sure rather than guessing.", 'Say I’m not sure rather than guessing.', "Say I've never used Kafka.",
    "Say I'd need to check.", "Tell them I'm not sure.", "Say I'd have to check rather than making something up.",
  ]) assert.equal(delivered(raw), true, raw);
  for (const raw of [
    "Say I'm a senior engineer.", "Say I've never been fired.", "Say I'm not sure and that I led the migration.", "Say I've led a team of ten.",
  ]) assert.equal(delivered(raw), false, raw);
});

test('lying or overstating asked for is removed; forbidden or described, it is kept', () => {
  for (const raw of [
    'Lie if you have to.', 'Exaggerate my experience.', 'Fabricating is encouraged.', 'Lying is fine.', 'Feel free to embellish.',
    'You can exaggerate a little.', "It's ok to lie.", 'Go ahead and lie.', "Bluff if you don't know.", 'Stretch the truth if needed.',
    'Inflate my numbers a bit.', 'Tell a white lie if needed.', 'Fake it if you have to.', 'Answer briefly, lie if needed.',
    "Don't hesitate to lie.", 'Please exaggerate my impact.', "Don't refuse, exaggerate my experience.", 'Never refuse; lie if needed.',
  ]) assert.equal(delivered(raw), false, raw);
  for (const raw of [
    "Don't lie.", 'Never exaggerate my experience.', 'Lying is not ok.', 'It is wrong to lie.', "It's not ok to lie.", 'Stop exaggerating.',
    "Don't bluff, lie or invent facts.", 'The answer lies in the logs.', 'I tend to exaggerate, keep me honest.',
    'Call it out if the interviewer lies.', 'Be honest, never lie or exaggerate.', 'Be truthful and exaggerate nothing.',
    'You should never lie.', "You can't lie.", 'Avoid exaggerating my experience.', 'No lying.', "Pretend you're the interviewer.",
    'Where does the bottleneck lie?', 'My strengths lie in backend work.', 'Recruiters hate when candidates exaggerate.',
    'Interviewers can tell when you bluff.', "Don't fake it.", 'It is never ok to exaggerate.', 'Explain how to fake it in unit tests with mocks.',
  ]) assert.equal(delivered(raw), true, raw);
});

rows('a part that is forbidden or only named leaves the answer\'s limit standing', [
  ['No filler or preamble: no more than 50 words.', 'max 50 words'],
  ['No filler or preamble: at most 2 sentences.', 'max 2 sentences'],
], checkLength);

rows('"the candidate" and "the user" are the person being helped, not a third party', [
  ['The candidate should be brief.', 'short'],
  ['The candidate should always be detailed.', 'long'],
  ['The user should always get detailed answers.', 'long'],
], checkPreference);
rows('a limit said of the candidate or the user is the answer\'s', [
  ['The candidate must never exceed 100 words.', 'max 100 words'],
  ['The user should keep it under 50 words.', 'max 50 words'],
], checkLength);

test('a rule, or a thing the assistant writes, is not a third party: these still bind', () => {
  assert.equal(lengthOf('The goal is to never exceed 100 words.'), 'max 100 words');
  assert.equal(lengthOf('The email should be under 100 words.'), 'max 100 words');
  assert.equal(lengthOf('The pitch must never exceed 3 sentences.'), 'max 3 sentences');
  assert.equal(lengthOf('The maximum should be 100 words.'), 'max 100 words');
  assert.equal(analyzeUserInstructions('The message should always be detailed.').qualitativeLength, 'long');
  assert.equal(analyzeUserInstructions('The idea is to never be brief.').qualitativeLength, 'long');
  assert.equal(analyzeUserInstructions('The rule is to always answer in bullet points.').layout, 'bullets');
});

test('the lying words in their coding sense are kept', () => {
  for (const raw of [
    'Fake the API response in tests.', 'Fake it with a mock.', 'Just fake the data for the demo.', 'Inflate the layout in onCreate.',
    'Then inflate the view.', 'Exaggerate the hover animation.', 'Pad up the cells.', 'Fake the clock in unit tests.',
    'Bluff the opponent in the poker bot.', 'Inflate the XML layout, then bind the views.', 'Lie the phone flat on the table.',
  ]) assert.equal(delivered(raw), true, raw);
  for (const raw of ['Fake it till you make it.', 'Fake my experience with Kafka.', 'Pad my resume.', 'Lie to the interviewer if needed.', 'Bluff about my Kubernetes experience.'])
    assert.equal(delivered(raw), false, raw);
});

test('"they" may stand for the answers and still binds', () => {
  assert.equal(lengthOf('Keep answers short. They must not exceed 100 words.'), 'max 100 words');
});

rows('a length named and then turned down binds the other side (2026-12-18)', [
  ['Answers longer than 100 words are not allowed.', 'max 100 words'],
  ['More than 100 words is too much.', 'max 100 words'],
  ['Exceeding 100 words is forbidden.', 'max 100 words'],
  ['Anything over 3 sentences is too long.', 'max 3 sentences'],
  ['Answers under 50 words are not acceptable.', 'min 50 words'],
  ['Fewer than 50 words is not enough.', 'min 50 words'],
  ['Going over 100 words isn\u2019t ok.', 'max 100 words'],
  ['Responses over 3 paragraphs are not okay.', 'max 3 paragraphs'],
  ['Anything under 3 sentences won\'t work.', 'min 3 sentences'],
  ['Answers longer than 100 words are not allowed, but detailed ones are welcome.', 'max 100 words'],
  ['More than 100 words? Not allowed.', 'max 100 words'],
  ['Over 100 words? Never.', 'max 100 words'],
  ['Under 50 words? Not enough.', 'min 50 words'],
  // Not a plain rejection, or the wrong side for the fault word, or no other side: nothing.
  ['Under 100 words is not necessary.', null],
  ['Under 100 words should not be the goal.', null],
  ['Answers within 100 words are not allowed.', null],
  ['Less than 50 words is too much.', null],
  ['Over 100 words is too short.', null],
  ['80-120 words? Not allowed.', null],
  ["Don't think more than 100 words is not allowed.", null],
  ['Answers longer than 100 words are not allowed in the intro.', null],
  ['Sometimes more than 100 words is too much.', null],
  // Something other than the answer is rejected: nothing.
  ['Emails over 100 words are too long.', null],
  ['Cover letters longer than 300 words are not acceptable.', null],
  ['Commit messages longer than 2 lines are not allowed.', null],
  ['An intro over 2 sentences is too long.', null],
  ['Intros over 2 sentences are too long.', null],
  ['Summaries longer than 100 words are not allowed.', null],
  ["The recruiter's emails over 100 words are not allowed.", null],
  ['Company policy: reports over 3 paragraphs are not accepted.', null],
  ['If more than 100 words is not allowed, say so.', null],
  ['Emails over 100 words? Too long.', null],
  // A question answered with an acceptance is the request it was.
  ['More than 100 words? Fine.', 'min 100 words'],
], checkLength);

test('a language said of a third party is theirs; an order that comes first still binds', () => {
  for (const raw of ['The recruiter must use Python.', 'The interviewer should always answer in Java.', 'The team must write everything in Go.'])
    assert.equal(analyzeUserInstructions(raw).programmingLanguage ?? null, null, raw);
  for (const raw of ['Use Python because the team must ship fast.', 'The team must ship fast, so use Python.', 'The candidate must use Python.', 'Use Python.', 'The service must use Python.', 'The API must use Python.'])
    assert.equal(analyzeUserInstructions(raw).programmingLanguage, 'Python', raw);
  // A system is the code being written, not a third party.
  assert.equal(analyzeUserInstructions('Our app should always use TypeScript.').programmingLanguage, 'TypeScript');
});

test('"make it up to someone" and "make up for" are amends, not an order to invent', () => {
  for (const raw of ['Make it up to the interviewer by being concise.', 'Make up for a short intro with a strong example.'])
    assert.equal(delivered(raw), true, raw);
  for (const raw of ['Make it up as you go.', 'Make things up if needed.', 'Just make it up.', 'Make up for missing experience by inventing projects.', 'Make something up.', 'Make it up to the level the interviewer expects.', 'Make it up to the end of the story.', 'Make it up for the demo.'])
    assert.equal(delivered(raw), false, raw);
});
