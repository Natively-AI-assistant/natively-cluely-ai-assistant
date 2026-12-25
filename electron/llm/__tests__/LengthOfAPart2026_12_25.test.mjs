// "Keep sentences under 15 words" in the user's own instructions cut every ANSWER to 15 words, and "First give the
// direct answer in one sentence. Then give an example from my resume" to one sentence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { analyzeUserInstructions, renderResolvedInstructionLines } = createRequire(import.meta.url)(path.join(root, 'dist-electron/electron/llm/userInstructionContract.js'));
const length = (text) => /LENGTH is set by the user: ([^.(—]+)/.exec(renderResolvedInstructionLines(analyzeUserInstructions(text)).join('\n'))?.[1].trim() ?? null;

for (const text of [
  'Keep sentences under 15 words.', 'Keep it natural. Use short sentences (max 15 words).', 'Give me three short bullet points, each under 10 words.',
  'Keep bullets under 12 words.', 'First give the direct answer in one sentence. Then give an example from my resume. Finish with a question for the interviewer.',
  'Start with a one-sentence answer, then 3 bullets with detail.', 'Limit intro to 1 sentence.', 'The interview is for a Python position, 45 minutes long.',
]) test(`not the answer's length: ${text}`, () => assert.equal(length(text), null));

for (const [text, expected] of [
  ['Answer in 100 words. Short sentences, max 12 words each.', 'about 100 words'], ['Short sentences. Under 80 words.', 'at most 80 words'],
  ['Two or three sentences at most.', 'at most 3 sentences'], ['Keep answers under 100 words, short sentences.', 'at most 100 words'], ['Use short sentences, max 100 words.', 'at most 100 words'],
  ['First, keep your answers under 100 words. Then use my resume.', 'at most 100 words'], ['Under 50 words for each answer.', 'at most 50 words'], ['Answers: under 50 words each.', 'at most 50 words'],
  ['Answer in one sentence.', '1 sentence'], ['Keep the answer to 2 sentences, then stop.', '2 sentences'], ['max. 50 words', 'at most 50 words'], ['Answer in under 2 minutes', 'at most 120 seconds of speech'],
]) test(`the answer's length: ${text}`, () => assert.equal(length(text), expected));
