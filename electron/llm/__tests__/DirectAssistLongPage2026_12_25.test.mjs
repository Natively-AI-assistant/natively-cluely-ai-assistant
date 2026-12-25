// Direct Assist with a captured page longer than the model's window, 2026-12-25: the files, the speech
// and the chat were given up for it, then the page itself, and the model was sent "Solve this" alone
// (87 characters of the 20,768 it had room for). Pure string work, the same on macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { prepareDirectAssistPrompt } = createRequire(import.meta.url)(path.join(root, 'dist-electron/electron/direct-assist/requestBuilder.js'));

const TASK = 'Two Sum II. Find two numbers in a sorted array that add up to a target.';
const page = (length, line = (i) => `user${i}: comment number ${i} of many.`) => {
  let text = TASK;
  for (let i = 0; text.length < length; i += 1) text += `\n${line(i)}`;
  return text.slice(0, length);
};
const speech = Array.from({ length: 90 }, (_, i) => `[INTERVIEWER]: spoken line ${i}, tell me how you would shard the cache by tenant.`).join('\n');
const small = { provider: 'ollama', model: 'llama3.2:3b' };
const prepare = (over = {}) => prepareDirectAssistPrompt({
  requestId: 'r', source: 'typed', selection: small, currentRequest: 'Solve this', pageContext: { title: 'Two Sum II', url: 'https://example.com/two-sum', dom: page(25_000) },
  referenceFiles: [{ fileName: 'resume.pdf', content: `RESUME-TOP ${'worked on caches. '.repeat(400)}` }], meetingTranscript: speech,
  history: [{ role: 'user', content: 'What is a hash map?' }, { role: 'assistant', content: 'A map from keys to values.' }], ...over,
});
const fits = (p) => assert.ok(p.userPrompt.length <= p.request.maxContextChars, `${p.userPrompt.length} of ${p.request.maxContextChars}`);

for (const source of ['typed', 'stt']) {
  test(`${source}: the task on the page, the files, the speech and the chat all arrive`, () => {
    const p = prepare({ source });
    fits(p);
    for (const part of [TASK, 'RESUME-TOP', 'spoken line 89', 'A map from keys to values.', 'Solve this']) assert.ok(p.userPrompt.includes(part), part);
    assert.ok(p.userPrompt.length > p.request.maxContextChars * 0.95, 'the room is used');
    assert.deepEqual([...p.trimmedFields], []);
    assert.deepEqual([...p.shortenedFields].sort(), ['meetingTranscript', 'pageContext', 'referenceContext'], 'and the user is told what was shortened');
  });
}

test('a page alone gets all the room, also one full of < and &', () => {
  for (const line of [undefined, (i) => `<li class="c">${i} && a < b</li>`]) {
    const p = prepare({ referenceFiles: [], meetingTranscript: '', history: [], pageContext: { dom: page(25_000, line) } });
    fits(p);
    assert.ok(p.userPrompt.includes(TASK));
    assert.ok(p.userPrompt.length > p.request.maxContextChars * 0.9, `${p.userPrompt.length} of ${p.request.maxContextChars}`);
    assert.deepEqual([...p.shortenedFields], ['pageContext']);
  }
});

test('a page that leaves room for the rest stays whole, as before', () => {
  const p = prepare({ pageContext: { dom: page(8_000) } });
  fits(p);
  assert.ok(p.userPrompt.includes(page(8_000)));
  assert.ok(!p.shortenedFields.includes('pageContext'));
  const large = prepare({ selection: { provider: 'claude', model: 'claude-opus-5-5' } });
  assert.ok(large.userPrompt.includes(page(25_000)));
  assert.deepEqual([...large.shortenedFields, ...large.trimmedFields], []);
});

test('no room for a useful part of it: the page is left out and the question still goes', () => {
  const words = (length) => 'What does it say about the plan? '.repeat(1_000).slice(0, length).trimEnd();
  const alone = { referenceFiles: [], meetingTranscript: '', history: [] };
  // The room is counted from what is sent: from a request with a long question, as the one below.
  const long = words(prepare({ ...alone, currentRequest: words(12_000) }).request.maxContextChars - 300);
  const p = prepare({ ...alone, currentRequest: long });
  fits(p);
  assert.ok(p.userPrompt.includes(long));
  assert.deepEqual([...p.trimmedFields], ['pageContext']);
});
