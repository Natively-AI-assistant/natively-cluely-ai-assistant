// The correction of a coding answer (setting "Verify coding answers", off by
// default), run through the real engine (2026-12-24).
//
// When the shown code fails its test cases, a corrected answer REPLACES it on
// the screen. The stream was stopped at 1,200 characters, often inside the code,
// and the result was shown even when its code had failed the same cases again: a
// whole answer made way for a cut one. Now a whole coding answer fits, and only
// one whose code passed and whose code blocks are closed is shown.
//
// Platform: the same code on macOS and Windows; the code under test runs in Node.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const compiled = (p) => require(path.resolve(process.cwd(), 'dist-electron/electron', p));
const { IntelligenceEngine } = compiled('IntelligenceEngine.js');
const { SessionTracker } = compiled('SessionTracker.js');
const { localLanguageAvailable } = compiled('llm/codeVerification/localRunner.js');

const SPEC = `<verification_spec>${JSON.stringify({ entry: 'double', language: 'javascript', cases: [{ input: [2], expected: 4 }, { input: [5], expected: 10 }] })}</verification_spec>`;
const block = (body) => ['```javascript', 'function double(x) {', `  ${body}`, '}', '```'].join('\n');
const talk = (n) => 'Walk the values once and keep what was seen, so every step is constant time. '.repeat(n);
const answer = ({ body, before = 0, after = '## Complexity\n\nO(1) time.' }) => `## Approach\n\n${talk(before)}\n\n## Code\n\n${block(body)}\n\n${after}\n\n${SPEC}`;
const WRONG = answer({ body: 'return x + 2;' });

/** What the screen is sent after `corrected` came back for the wrong answer. */
async function corrections(corrected) {
  let pulled = 0;
  const helper = {
    setNegotiationCoachingHandler() {},
    async *streamChat() { for (let i = 0; i < corrected.length; i += 40) { pulled += 40; yield corrected.slice(i, i + 40); } },
  };
  const engine = new IntelligenceEngine(helper, new SessionTracker());
  const shown = [];
  engine.on('code_correction', (info) => shown.push(info));
  await engine.maybeVerifyCoding(WRONG, 'Write double', undefined, { mark() {} }, engine.currentGenerationId, new AbortController().signal);
  return { shown, pulled };
}

describe('the correction of a coding answer', { skip: (await localLanguageAvailable('javascript')) ? false : 'node unavailable' }, () => {
  test('a whole answer whose code starts after 1,200 characters is shown complete', async () => {
    const { shown } = await corrections(answer({ body: 'return x * 2;', before: 20, after: `## Complexity\n\nO(1) time. ${talk(10)}The end.` }));
    assert.equal(shown.length, 1);
    assert.equal(shown[0].reVerified, true);
    assert.match(shown[0].note, /^Corrected: /);
    assert.ok(shown[0].answer.includes('return x * 2;'));
    assert.match(shown[0].answer, /The end\.$/);
    assert.doesNotMatch(shown[0].answer, /verification_spec/);
  });

  test('one whose code is still wrong never replaces the answer', async () => {
    assert.deepEqual((await corrections(answer({ body: 'return x + 1;' }))).shown, []);
  });

  test('one that ends inside a second code block never replaces the answer', async () => {
    const cut = `## Code\n\n${block('return x * 2;')}\n\n## With a test\n\n\`\`\`javascript\nconsole.log(double(`;
    assert.deepEqual((await corrections(cut)).shown, []);
  });

  test('a runaway is still stopped, at the size of a whole coding answer', async () => {
    const { shown, pulled } = await corrections(talk(1000));
    assert.deepEqual(shown, []);
    assert.ok(pulled > 8000 && pulled < 8200, `read ${pulled} characters`);
  });
});
