// Direct Assist, 2026-12-25: in a long session the chat (with the text of every
// screenshot in it) kept its place whole, and the resume, the job description
// and the live speech were cut to a fifth to make room, or left out. The oldest
// chat turns give way first now; the newest stay.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const load = () => import(pathToFileURL(path.resolve(root, 'dist-electron/electron/direct-assist/index.js')).href);

const filler = (label, size) => `${label} the quick brown fox. `.repeat(Math.ceil(size / 20)).slice(0, size);
const FILES = [
  { fileName: 'resume.pdf', content: `RESUME-START ${filler('resume', 7_000)} RESUME-END` },
  { fileName: 'job.pdf', content: `JOB-START ${filler('job', 4_500)} JOB-END` },
];
const SPEECH = `[INTERVIEWER]: SPEECH-START\n${'[INTERVIEWER]: tell me how you would shard the cache by tenant.\n'.repeat(150)}[INTERVIEWER]: SPEECH-END`;
const screenshotExchange = (i) => [
  { role: 'user', content: `QUESTION-${i}: solve this`, imageCount: 1, imageDescription: `SCREEN-${i} ${filler('screen', 5_000)}` },
  { role: 'assistant', content: `ANSWER-${i} ${filler('answer', 3_500)}` },
];
const chat = (exchanges, make = screenshotExchange) => Array.from({ length: exchanges }, (_, i) => make(i + 1)).flat();
const NATIVELY = { provider: 'natively', model: 'natively' };
const SMALL_LOCAL = { provider: 'ollama', model: 'llama3.2:3b' }; // runs at 8 192 tokens
const ask = (overrides) => ({
  requestId: 'long-chat',
  source: 'typed',
  selection: NATIVELY,
  currentRequest: 'What did they just ask me, and how does it fit my experience?',
  referenceFiles: FILES,
  meetingTranscript: SPEECH,
  ...overrides,
});

for (const source of ['typed', 'stt', 'screenshot']) {
  test(`${source}: eleven screenshot questions leave the files and the live speech whole`, async () => {
    const { prepareDirectAssistPrompt } = await load();
    const prepared = prepareDirectAssistPrompt(ask({ source, history: chat(11) }));
    for (const mark of ['RESUME-START', 'RESUME-END', 'JOB-START', 'JOB-END', 'SPEECH-START', 'SPEECH-END']) {
      assert.match(prepared.userPrompt, new RegExp(mark), `${mark} is missing`);
    }
    for (const mark of ['QUESTION-11', 'SCREEN-11', 'ANSWER-11']) assert.match(prepared.userPrompt, new RegExp(`${mark}\\b`));
    assert.doesNotMatch(prepared.userPrompt, /QUESTION-1\b/, 'the oldest turn is what gives way');
    assert.deepEqual(prepared.trimmedFields, []);
    assert.deepEqual(prepared.shortenedFields, ['history'], 'and the card says so');
    assert.ok(prepared.userPrompt.length <= prepared.request.maxContextChars);
  });
}

test('an 8k-token local model: the files and the speech get what they get in a short chat, the newest exchange stays', async () => {
  const { prepareDirectAssistPrompt } = await load();
  for (const source of ['typed', 'stt']) {
    const short = prepareDirectAssistPrompt(ask({ source, selection: SMALL_LOCAL, history: screenshotExchange(6) }));
    assert.match(short.userPrompt, /SPEECH-END/);
    for (const exchanges of [2, 3, 6]) {
      const history = [...chat(exchanges - 1), ...screenshotExchange(6)];
      const long = prepareDirectAssistPrompt(ask({ source, selection: SMALL_LOCAL, history }));
      assert.equal(long.userPrompt, short.userPrompt, `${source}, ${exchanges} exchanges`);
    }
  }
});

test('a paste too big for the window goes, not the speech, and its answer stays', async () => {
  const { prepareDirectAssistPrompt } = await load();
  const prepared = prepareDirectAssistPrompt(ask({
    selection: SMALL_LOCAL,
    history: [
      { role: 'user', content: `PASTE ${filler('log', 30_000)}` },
      { role: 'assistant', content: `ANSWER ${filler('answer', 2_000)}` },
    ],
  }));
  assert.doesNotMatch(prepared.userPrompt, /PASTE/);
  assert.match(prepared.userPrompt, /ANSWER/);
  assert.match(prepared.userPrompt, /SPEECH-END/);
  assert.match(prepared.userPrompt, /RESUME-START/);
  assert.deepEqual(prepared.trimmedFields, []);
});

test('a short chat keeps every turn, also beside files that never fit', async () => {
  const { prepareDirectAssistPrompt } = await load();
  const history = chat(4, (i) => [
    { role: 'user', content: `QUESTION-${i}?` },
    { role: 'assistant', content: `ANSWER-${i} ${filler('answer', 900)}` },
  ]);
  for (const selection of [NATIVELY, SMALL_LOCAL]) {
    const prepared = prepareDirectAssistPrompt(ask({
      selection,
      history,
      referenceFiles: [...FILES, { fileName: 'manual.md', content: filler('manual', 300_000) }],
    }));
    for (let i = 1; i <= 4; i += 1) {
      assert.match(prepared.userPrompt, new RegExp(`USER: QUESTION-${i}\\?`), selection.model);
      assert.match(prepared.userPrompt, new RegExp(`ASSISTANT: ANSWER-${i} `), selection.model);
    }
    assert.ok(!prepared.shortenedFields.includes('history'), selection.model);
  }
});
