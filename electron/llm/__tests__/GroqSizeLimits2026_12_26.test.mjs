// electron/llm/__tests__/GroqSizeLimits2026_12_26.test.mjs
//
// 81 answers of six users failed on 3.3.3 in two days because Groq's free tier
// refused the request for its size: 7,000 tokens in and 1,000 out a minute for
// qwen3.8-27b, 8,000 together for gpt-oss. One user lost 18 answers in a row. Groq names the limit and what was asked for, so the answer is
// asked again within it; the next ones fit from the start.
//
// Only for live answers: meeting notes go to the next provider instead, since
// cutting a transcript to fit would drop most of the meeting without a word.
//
// Platform note: pure request shaping, the same on macOS and Windows.
// Run: npm run build:electron, then node --test on this file.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const { groqSizeLimit, fitGroqRequest, sendWithinGroqLimits, forgetGroqLimits } =
  await import(pathToFileURL(path.resolve(dir, '../../../dist-electron/electron/llm/groqLimits.js')).href);

const QWEN = 'qwen/qwen3.8-27b';
/** Groq's own words, as the SDK's error carries them. */
const refusal = (status, kind, limit, requested, model = QWEN) => Object.assign(new Error(
  `${status} {"error":{"message":"Request too large for model \`${model}\` in organization \`org_x\` service tier \`on_demand\` on ${kind}: Limit ${limit}, Requested ${requested}, please reduce your message size and try again.","type":"tokens","code":"rate_limit_exceeded"}}`), { status });
const input = (requested) => refusal(413, 'input tokens per minute (ITPM)', 7000, requested);
const output = (requested) => refusal(429, 'output tokens per minute (OTPM)', 1000, requested);
const total = (requested) => refusal(413, 'tokens per minute (TPM)', 8000, requested, 'openai/gpt-oss-120b');

const lines = (n) => Array.from({ length: n }, (_, i) => `[ME ${i}] we talked about the third quarter plan and who owns it`).join('\n');
const request = (chars, extra = {}) => {
  const question = '\nCURRENT REQUEST:\nWhat did they ask about the budget?';
  return { model: QWEN, max_tokens: 8192, messages: [{ role: 'system', content: 'S'.repeat(8000) }, { role: 'user', content: lines(2000).slice(0, chars - 8000 - question.length) + question }], ...extra };
};
const chars = (r) => r.messages.reduce((n, m) => n + m.content.length, 0);

beforeEach(() => forgetGroqLimits());

test('the limit and what was asked for are read from each of Groq\'s three refusals', () => {
  assert.deepEqual(groqSizeLimit(input(8744)), { kind: 'input', limit: 7000, requested: 8744 });
  assert.deepEqual(groqSizeLimit(output(1463)), { kind: 'output', limit: 1000, requested: 1463 });
  assert.deepEqual(groqSizeLimit(total(14656)), { kind: 'input', limit: 8000, requested: 14656 });
});

test('a used-up minute, a refused key and a stop are not size refusals', () => {
  for (const e of [
    Object.assign(new Error('429 {"error":{"message":"Rate limit reached for model `x` on tokens per minute (TPM): Limit 8000, Used 7600, Requested 3000. Please try again in 19s."}}'), { status: 429 }),
    Object.assign(new Error('401 invalid api key'), { status: 401 }), new Error('Request was aborted.'), null, undefined,
  ]) assert.equal(groqSizeLimit(e), null);
});

test('too much output asked for: the same prompt, with a cap under the limit', () => {
  const r = request(20000);
  const next = fitGroqRequest(r, groqSizeLimit(output(1463)));
  assert.equal(next.max_tokens, 950);
  assert.equal(next.messages, r.messages);
  assert.equal(fitGroqRequest({ ...r, max_tokens: 900 }, groqSizeLimit(output(1463))), null, 'already under it: asking again would not help');
  assert.equal(fitGroqRequest({ model: QWEN, messages: r.messages, max_completion_tokens: 8192 }, groqSizeLimit(output(1100))).max_completion_tokens, 950);
});

test('too long: the oldest lines go, the instructions and the question stay', () => {
  const r = request(35000); // 35,000 characters for 8,744 tokens
  const next = fitGroqRequest(r, groqSizeLimit(input(8744)));
  assert.equal(next.messages[0].content, r.messages[0].content);
  assert.ok(next.messages[1].content.endsWith('What did they ask about the budget?'));
  assert.ok(!next.messages[1].content.includes('[ME 0]'));
  const tokens = chars(next) / (35000 / 8744);
  assert.ok(tokens <= 7000 * 0.93 && tokens > 7000 * 0.88, `about ${Math.round(tokens)} tokens`);
  assert.ok(r.messages[1].content.includes('[ME 0]'), 'the caller\'s request is untouched');
});

test('when the instructions alone fill the limit, or there is a picture, it is not cut to nothing', () => {
  const r = request(35000); r.messages[0].content = 'S'.repeat(33000);
  assert.equal(fitGroqRequest(r, groqSizeLimit(input(17000))), null);
  const pic = { model: QWEN, max_tokens: 8192, messages: [{ role: 'user', content: [{ type: 'text', text: 'x' }, { type: 'image_url', image_url: {} }] }] };
  assert.equal(fitGroqRequest(pic, groqSizeLimit(input(9000))), null);
  assert.equal(fitGroqRequest(pic, groqSizeLimit(output(1200))).max_tokens, 950);
});

test('an answer refused for both its limits still comes, and the next one fits at once', async () => {
  const sent = [];
  const groq = async (r) => {
    sent.push(r); const tokens = Math.round(chars(r) / 4);
    if (tokens > 7000) throw input(tokens);
    if (r.max_tokens > 1000) throw output(1329);
    return 'answer';
  };
  assert.equal(await sendWithinGroqLimits(request(35000), groq), 'answer');
  assert.equal(sent.length, 3);
  assert.equal(await sendWithinGroqLimits(request(36000), groq), 'answer');
  assert.equal(sent.length, 4, 'no refused request the second time');
  assert.equal(await sendWithinGroqLimits(request(9000), groq), 'answer');
  assert.equal(chars(sent.at(-1)), 9000, 'a short prompt is not cut');
});

test('what was learned is per model and ends: an upgraded account is not held to the old limit', async () => {
  let now = 1_000_000; const clock = () => now; const sent = [];
  let limited = true;
  const groq = async (r) => { sent.push(r); if (limited && r.max_tokens > 1000) throw output(1100); return 'ok'; };
  await sendWithinGroqLimits(request(9000), groq, clock);
  limited = false;
  await sendWithinGroqLimits({ ...request(9000), model: 'openai/gpt-oss-20b' }, groq, clock);
  assert.equal(sent.at(-1).max_tokens, 8192);
  await sendWithinGroqLimits(request(9000), groq, clock);
  assert.equal(sent.at(-1).max_tokens, 950);
  now += 11 * 60_000;
  await sendWithinGroqLimits(request(9000), groq, clock);
  assert.equal(sent.at(-1).max_tokens, 8192);
});

test('any other error comes back at once, and a refusal that never ends is not asked for ever', async () => {
  let n = 0;
  await assert.rejects(sendWithinGroqLimits(request(9000), async () => { n++; throw Object.assign(new Error('401 invalid api key'), { status: 401 }); }), /401/);
  assert.equal(n, 1);
  n = 0;
  await assert.rejects(sendWithinGroqLimits(request(60000), async () => { n++; throw input(20000); }), /Request too large/);
  assert.ok(n <= 3, `${n} requests`);
});

test('live answers use it; notes and spare providers do not', () => {
  const src = fs.readFileSync(path.resolve(dir, '../../LLMHelper.ts'), 'utf8');
  // The user's own pick, Fast Response, the Background Model and Direct Assist.
  assert.equal(src.match(/this\.streamWithGroq\([^;\n]*\{ fitToLimits: true \}\)/g)?.length, 4);
  assert.match(src, /opts\?\.fitToLimits \? sendWithinGroqLimits\(/);
  // Notes: createGroqCompletion without the option.
  const notes = src.slice(src.indexOf('Attempting Groq for summary'), src.indexOf('"Groq Summary"'));
  assert.ok(notes.length > 100 && !notes.includes('fitToLimits'));
  // A new key can have other limits.
  const setKey = src.slice(src.indexOf('public setGroqApiKey('), src.indexOf('public setOpenaiApiKey('));
  assert.match(setKey, /forgetGroqLimits\(\)/);
});
