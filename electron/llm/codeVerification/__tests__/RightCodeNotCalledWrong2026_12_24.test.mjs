// Right code was judged wrong and then "corrected" (setting "Verify coding
// answers", off by default), 2026-12-24:
//
//  - test cases were read out of ordinary sentences: "takes an input string and
//    outputs the reversed string" gave f("string and") = "s the reversed string",
//    and "arr[] = {10, 20}, x = 20" gave a call without the array;
//  - 2.1 ** 3 is 9.261000000000001 and the problem says 9.26100;
//  - "return the answer in any order" was compared in the printed order;
//  - a function that works in place (Move Zeroes) "returned null".
//
// Wrong code must still be found in each of these cases.
//
// Platform: the same code on macOS and Windows. The runs use Node, and Python,
// g++ and sqlite3 where they are installed.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { parseProblemExamples } from '../../../../dist-electron/electron/llm/codeVerification/extractTests.js';
import { valuesEqual } from '../../../../dist-electron/electron/llm/codeVerification/judge.js';
import { runCase, runSqlCase, localLanguageAvailable } from '../../../../dist-electron/electron/llm/codeVerification/localRunner.js';
import { verifyCodingAnswer } from '../../../../dist-electron/electron/llm/codeVerification/verifyCodingAnswer.js';

const needs = async (language) => ({ skip: (await localLanguageAvailable(language)) ? false : `${language} unavailable` });
const cases = (text) => parseProblemExamples(text).map((c) => [c.input, c.expected]);

describe('test cases read from the problem text', () => {
  test('sentences and descriptions are no test case', () => {
    for (const text of [
      'Write a function that takes an input string and outputs the reversed string',
      'The input is a list of numbers and the output is the largest number',
      'It reads user input and writes output to the console',
      'Handle invalid input gracefully and log output errors',
      'Input: a string. Output: the reversed string.',
      'Input: string\nOutput: boolean',
      'Input: root of a binary tree\nOutput: list of values',
      'Input: nums = [1,2,3]\nOutput: the sum of the numbers',
    ]) assert.deepEqual(cases(text), [], text);
  });

  test('a call that would miss an argument is no test case', () => {
    for (const text of ['Input: arr[] = {10, 20, 30}, x = 20\nOutput: 1', 'Input: n = 4\nk = 2\nOutput: 6', 'Input: head = 1->2->3, n = 2\nOutput: [1,3]']) assert.deepEqual(cases(text), [], text);
  });

  test('worked examples are still read, also behind a sentence with the same words', () => {
    assert.deepEqual(cases('Input: nums = [2,7,11,15], target = 9\nOutput: [0,1]\nExplanation: nums[0] + nums[1] == 9'), [[[[2, 7, 11, 15], 9], [0, 1]]]);
    assert.deepEqual(cases('Input nums = [1,2] Output 3'), [[[[1, 2]], 3]]);
    assert.deepEqual(cases('Input: n = 5\r\nOutput: Odd\r\n'), [[[5], 'Odd']]);
    assert.deepEqual(cases('Input\nhello world\nOutput\nworld hello'), [[['hello world'], 'world hello']]);
    assert.deepEqual(cases('It takes an input string and outputs the reversed string.\nInput: "abc"\nOutput: "cba"'), [[['abc'], 'cba']]);
  });

  test('a long gap after the word input takes no time', () => {
    const start = performance.now();
    assert.deepEqual(cases(`input${' '.repeat(300)}and more text`), []);
    assert.ok(performance.now() - start < 100);
  });
});

describe('comparing with the expected answer', () => {
  const free = { orderInsensitive: true };
  test('decimals only when asked for, whole numbers always exact', () => {
    const near = { approximate: true };
    assert.ok(valuesEqual([9.261000000000001], [9.261], near));
    assert.ok(!valuesEqual(9.2611, 9.261, near));
    assert.ok(!valuesEqual(100001, 100000, near));
    assert.ok(!valuesEqual('0.1000001', '0.1', near), 'two texts stay exact');
    assert.ok(!valuesEqual(9.261000000000001, 9.261));
  });
  test('any order: the order inside an entry counts when the entries differ only by it', () => {
    assert.ok(valuesEqual([['eat', 'tea'], ['bat']], [['bat'], ['tea', 'eat']], free));
    assert.ok(valuesEqual([[2, 1], [1, 2]], [[1, 2], [2, 1]], free));
    assert.ok(!valuesEqual([[1, 2], [1, 2]], [[1, 2], [2, 1]], free), 'two times the same permutation');
  });
});

/** The verdict for `code` with only the problem's own examples. */
const verdict = async (question, entry, code, language = 'javascript', spec = {}) => (await verifyCodingAnswer({
  question,
  answer: `\`\`\`${language}\n${code}\n\`\`\`\n<verification_spec>${JSON.stringify({ entry, language, cases: [], ...spec })}</verification_spec>`,
})).verdict;

describe('real runs', async () => {
  const js = await needs('javascript');
  const py = await needs('python');
  const MOVE = 'Move all zeroes to the end in place.\nInput: nums = [0,1,0,3,12]\nOutput: [1,3,12,0,0]\nInput: nums = [0]\nOutput: [0]';
  const ANAGRAMS = 'Group the anagrams. You can return the answer in any order.\nInput: strs = ["eat","tea","bat"]\nOutput: [["bat"],["tea","eat"]]';
  const group = 'const group = (strs) => { const m = {}; for (const s of strs) (m[[...s].sort().join("")] ??= []).push(s); return Object.values(m); };';

  test('decimals', js, async () => {
    const POW = 'Implement pow(x, n).\nInput: x = 2.10000, n = 3\nOutput: 9.26100';
    assert.equal((await verdict(POW, 'pow', 'function pow(x, n) { let r = 1; while (n-- > 0) r *= x; return r; }')).passed, true);
    assert.equal((await verdict(POW, 'pow', 'function pow(x, n) { return x * n; }')).passed, false);
  });

  test('any order, only where the problem says so', js, async () => {
    assert.equal((await verdict(ANAGRAMS, 'group', group)).passed, true);
    assert.equal((await verdict(ANAGRAMS.replace(' You can return the answer in any order.', ''), 'group', group)).passed, false);
    assert.equal((await verdict(ANAGRAMS, 'group', 'const group = (strs) => strs.map((s) => [s]);')).passed, false);
  });

  test('in place (JavaScript)', js, async () => {
    const right = 'function move(a) { let j = 0; for (let i = 0; i < a.length; i++) if (a[i] !== 0) { [a[i], a[j]] = [a[j], a[i]]; j++; } }';
    const good = await verdict(MOVE, 'move', right);
    assert.deepEqual([good.passed, good.total], [true, 2]);
    assert.deepEqual((await verdict(MOVE, 'move', 'function move(a) { a.sort((x, y) => y - x); }')).firstFailure.actual, [12, 3, 1, 0, 0], 'the failure names what the code left');
    assert.equal((await verdict(MOVE, 'move', 'function move(a) { const b = a.filter((x) => x); while (b.length < a.length) b.push(0); }')).firstFailure.actual, null, 'a forgotten return');
    assert.equal((await verdict(MOVE, 'move', 'function move(a) { a.length = 0; return null; }')).firstFailure.actual, null, 'an explicit null is an answer');
  });

  test('in place (Python, also a linked list)', py, async () => {
    assert.equal((await verdict(MOVE, 'move', 'def move(nums):\n    nums.sort(key=lambda x: x == 0)', 'python')).passed, true);
    const LIST = 'Reverse the values in place.\nInput: head = [1,2,3]\nOutput: [3,2,1]';
    const code = (values) => `def rev(head):\n    v, n = [], head\n    while n: v.append(n.val); n = n.next\n    n = head\n    for x in ${values}: n.val = x; n = n.next`;
    assert.equal((await verdict(LIST, 'rev', code('reversed(v)'), 'python', { argTypes: ['list'] })).passed, true);
    assert.equal((await verdict(LIST, 'rev', code('v'), 'python', { argTypes: ['list'] })).passed, false);
  });

  test('a sum of prices in SQL', await needs('sql'), async () => {
    const spec = { schema: ['CREATE TABLE t(p REAL)'], seeds: ['INSERT INTO t VALUES (19.99),(0.03),(5.1)'], expected: [{ total: 25.12 }] };
    assert.equal((await runSqlCase('SELECT SUM(p) AS total FROM t', spec)).status, 'pass');
    assert.equal((await runSqlCase('SELECT MAX(p) AS total FROM t', spec)).status, 'fail');
  });

  test('a decimal with many digits in C++', await needs('cpp'), async () => {
    const tc = (expected) => ({ input: [12345.678], expected, source: 'problem' });
    assert.equal((await runCase('cpp', 'double same(double x) { return x; }', 'same', tc(12345.678))).status, 'pass');
    assert.equal((await runCase('cpp', 'double same(double x) { return x; }', 'same', tc(12345.7))).status, 'fail');
  });
});
