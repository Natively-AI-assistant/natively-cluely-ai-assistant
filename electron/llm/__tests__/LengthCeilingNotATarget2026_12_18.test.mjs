// A length the user caps is a ceiling, not a target (2026-12-18).
//
// Found live on macOS: with the Real-time prompt "Don’t write more than 100
// words.", the rendered line read "LENGTH is set by the user: at most 100
// words. … Do not stop short of it and do not run past it". "Do not stop short
// of it" turns a ceiling into a target: one of two answers to an in-depth
// question ran to 106 words, aiming at 100 and passing it. A cap now reads as a
// cap (stay within it, shorter is fine); a floor keeps "do not stop short of
// it"; an exact, approximate or ranged length keeps both sides.
//
// Pure: no platform branches. Runs on the built dist-electron bundles.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dist = (p) => pathToFileURL(path.resolve(__dirname, '../../../dist-electron/electron/', p)).href;
const uic = await import(dist('llm/userInstructionContract.js'));

const lengthLine = (text) => {
  const a = uic.analyzeUserInstructions(text);
  assert.ok(a.length, `no length resolved for: ${text}`);
  const line = uic.renderResolvedInstructionLines(a).find((l) => l.includes('LENGTH is set by the user'));
  assert.ok(line, `no LENGTH line for: ${text}`);
  return { a, line };
};

describe('a cap reads as a ceiling', () => {
  for (const text of [
    'Don\u2019t write more than 100 words.',
    "Don't write more than 100 words.",
    'Keep answers under 100 words.',
    'Answers shouldn\'t exceed 60 words.',
    'Keep it under 3 sentences.',
    'No more than 5 lines.',
  ]) {
    test(text, () => {
      const { a, line } = lengthLine(text);
      assert.equal(a.length.bound, 'max');
      assert.match(line, /at most \d+/);
      assert.doesNotMatch(line, /stop short/i);
      assert.match(line, /never run past it/);
      assert.match(line, /shorter is fine/i);
      assert.match(line, /check the count before you finish/);
    });
  }
});

describe('a floor still says not to stop short', () => {
  for (const text of ['Write at least 200 words.', 'Use at least 5 sentences.']) {
    test(text, () => {
      const { a, line } = lengthLine(text);
      assert.equal(a.length.bound, 'min');
      assert.match(line, /at least \d+/);
      assert.match(line, /do not stop short of it/i);
      assert.doesNotMatch(line, /shorter is fine/i);
    });
  }
});

describe('an exact, approximate or ranged length keeps both sides', () => {
  for (const text of ['Answer in exactly 50 words.', 'Answer in about 150 words.', 'Answer in 80 to 120 words.']) {
    test(text, () => {
      const { line } = lengthLine(text);
      assert.match(line, /Do not stop short of it and do not run past it/);
      assert.doesNotMatch(line, /shorter is fine/i);
    });
  }
});
