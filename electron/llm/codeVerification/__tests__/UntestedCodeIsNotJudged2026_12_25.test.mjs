// "Verify coding answers": code that could not be tested is neither wrong nor verified (2026-12-25).
//
// - Without a test case the function was called with no arguments. Right code failed on
//   that, and a correction was asked for and paid for; code that survived it got
//   "verified · 1/1 test case passed" although nothing had been tested.
// - A package this computer does not have, module or JSX syntax, a class without the
//   guessed function, or an example with another number of values counted as wrong code.
// - A helper written above the solver was tested in its place, or main() and the answer's
//   own test functions were, because nothing uses them.
//
// Runs the real code runner: Node, and Python where there is one.

import test, { before, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (rel) => import(pathToFileURL(path.resolve('dist-electron/electron/llm/codeVerification', rel)).href);
const { verifyCodingAnswer } = await load('verifyCodingAnswer.js');
const { localLanguageAvailable } = await load('localRunner.js');

let python = false;
before(async () => { python = await localLanguageAvailable('python'); });

const answer = (lang, code) => `Here it is.\n\n\`\`\`${lang}\n${code}\n\`\`\`\n`;
const EXAMPLE = { python: '\nInput: s = "abc"\nOutput: "cba"', factors: '\nInput: n = 12\nOutput: 3', twoSum: '\nInput: nums = [2,7,11,15], target = 9\nOutput: [0,1]' };

/** 'passed', 'wrong' or 'not judged', and how often a correction was asked for. */
async function check(lang, code, example = '', correction = '') {
  let asked = 0;
  const { verdict, corrected } = await verifyCodingAnswer({ question: `Write the function.${example}`, answer: answer(lang, code), correct: async () => { asked++; return correction; } });
  return { is: verdict.skipped ? 'not judged' : verdict.passed ? 'passed' : 'wrong', asked, corrected };
}
const lang = (name, lang, fn) => test(name, async (t) => (lang === 'python' && !python ? t.skip('no Python here') : fn()));

describe('without a test case', () => {
  for (const [name, l, code] of [
    ['a Python function with an argument', 'python', 'def rev(s):\n    return s[::-1]'],
    ['a JavaScript function with an argument', 'javascript', "function rev(s) {\n  return s.split('').reverse().join('');\n}"],
    ['a JavaScript function that survives a call without one', 'javascript', 'function rev(s = "") {\n  return s;\n}'],
    ['a class', 'python', 'class LRUCache:\n    def __init__(self, size):\n        self.size = size\n    def get(self, key):\n        return self.items[key]'],
    ['a program that reads what is typed in', 'python', 'n = int(input())\ndef square():\n    return n * n\nprint(square())'],
  ]) lang(`${name} is neither wrong nor verified`, l, async () => assert.deepEqual(await check(l, code), { is: 'not judged', asked: 0, corrected: undefined }));

  lang('code that cannot be read is still corrected', 'python', async () => {
    const { is, asked, corrected } = await check('python', 'def rev(s)\n    return s[::-1]', '', answer('python', 'def rev(s):\n    return s[::-1]'));
    assert.deepEqual([is, asked, corrected?.reVerifiedPassed], ['wrong', 1, true]);
  });
  test('the same in JavaScript', async () => {
    const { is, asked, corrected } = await check('javascript', "function rev(s) {\n  return s.split('').reverse().join('';\n}", '', answer('javascript', "function rev(s) {\n  return s.split('').reverse().join('');\n}"));
    assert.deepEqual([is, asked, corrected?.reVerifiedPassed], ['wrong', 1, true]);
  });
});

describe('with one, what says nothing about the code is not a mistake in it', () => {
  for (const [name, l, code, example] of [
    ['a package this computer does not have (Python)', 'python', 'import nopackageofthisname as np\ndef rev(s):\n    return s[::-1]', EXAMPLE.python],
    ['a package this computer does not have (JavaScript)', 'javascript', "const x = require('no-package-of-this-name');\nfunction rev(s) {\n  return x(s);\n}", EXAMPLE.python],
    ['an import statement', 'javascript', "import x from 'x';\nfunction rev(s) {\n  return x(s);\n}", EXAMPLE.python],
    ['JSX', 'javascript', 'function rev(s) {\n  return <b>{s}</b>;\n}', EXAMPLE.python],
    ['an example with more values than the function takes', 'python', 'def count(edges):\n    return len(edges)', '\nInput: n = 3, edges = [[0,1]]\nOutput: 1'],
  ]) lang(name, l, async () => assert.deepEqual(await check(l, code, example), { is: 'not judged', asked: 0, corrected: undefined }));

  for (const [name, l, code] of [
    ['a wrong result', 'javascript', 'function rev(s) {\n  return s;\n}'],
    ['a crash', 'javascript', "function rev(s) {\n  return s.spliit('');\n}"],
    ['a crash in Python', 'python', 'def rev(s):\n    return s[::-1] + 1'],
    ['a wrong call inside the code', 'python', 'def join(a, b):\n    return a + b\ndef rev(s):\n    return join(s)'],
  ]) lang(`${name} still is one`, l, async () => assert.deepEqual(await check(l, code, EXAMPLE.python), { is: 'wrong', asked: 1, corrected: undefined }));
});

describe('the function no other one uses is tested, wherever its helpers stand', () => {
  const smallest = 'def smallest(n):\n    d = 2\n    while n % d: d += 1\n    return d';
  const count = 'def count(n):\n    c = 0\n    while n > 1:\n        n //= smallest(n)\n        c += 1\n    return c';
  const indent = (text) => text.split('\n').map((line) => `    ${line}`).join('\n').replace(/def (\w+)\(n\)/g, 'def $1(self, n)').replace(/= smallest/g, '= self.smallest');
  for (const [name, l, code, example] of [
    ['helper first', 'python', `${smallest}\n\n${count}`, EXAMPLE.factors],
    ['helper last', 'python', `${count}\n\n${smallest}`, EXAMPLE.factors],
    ['with an example call', 'python', `${smallest}\n\n${count}\n\nprint(count(12))`, EXAMPLE.factors],
    ['methods of a class', 'python', `class Solution:\n${indent(smallest)}\n${indent(count)}`, EXAMPLE.factors],
    ['a function that calls itself', 'python', 'def count(n, d=2):\n    if n == 1: return 0\n    return 1 + count(n // d, d) if n % d == 0 else count(n, d + 1)', EXAMPLE.factors],
    ['JavaScript, helper first', 'javascript', 'function chars(s) {\n  return [...s];\n}\nfunction rev(s) {\n  return chars(s).reverse().join("");\n}', EXAMPLE.python],
    ['a helper that is passed on', 'javascript', 'function same(c) {\n  return c;\n}\nconst rev = (s) => [...s].map(same).reverse().join("");', EXAMPLE.python],
    ['an arrow function without brackets', 'javascript', 'const rev = s => [...s].reverse().join("");', EXAMPLE.python],
  ]) lang(name, l, async () => assert.equal((await check(l, code, example)).is, 'passed'));
});

describe('code that tries the solver out does not take its place', () => {
  const py = 'def two_sum(nums, target):\n    seen = {}\n    for i, n in enumerate(nums):\n        if target - n in seen: return [seen[target - n], i]\n        seen[n] = i\n    return []';
  const js = 'function twoSum(nums, target) {\n  const seen = new Map();\n  for (let i = 0; i < nums.length; i++) {\n    if (seen.has(target - nums[i])) return [seen.get(target - nums[i]), i];\n    seen.set(nums[i], i);\n  }\n  return [];\n}';
  const around = [
    ['main()', 'python', (code) => `${code}\n\ndef main():\n    print(two_sum([2, 7, 11, 15], 9))\n\nif __name__ == "__main__":\n    main()`, py],
    ['a test function', 'python', (code) => `${code}\n\ndef test_two_sum():\n    print(two_sum([3, 3], 6))\n\ntest_two_sum()`, py],
    ['a check that takes the wanted result too', 'python', (code) => `def check(nums, target, want):\n    print(two_sum(nums, target) == want)\n\n${code}\n\ncheck([3, 3], 6, [0, 1])`, py],
    ['a test class', 'python', (code) => `import unittest\n\n${code}\n\nclass TestTwoSum(unittest.TestCase):\n    def test_basic(self):\n        self.assertEqual(two_sum([2, 7, 11, 15], 9), [0, 1])`, py],
    ['typed parameters over several lines', 'python', (code) => `from typing import Dict, List, Tuple\n\n${code.replace('(nums, target)', '(\n    nums: List[int],\n    target: int,\n) -> List[int]')}\n\ndef main() -> None:\n    print(two_sum([2, 7, 11, 15], 9))\n\nmain()`, py],
    ['main() in JavaScript', 'javascript', (code) => `${code}\n\nfunction main() {\n  console.log(twoSum([2, 7, 11, 15], 9));\n}\n\nmain();`, js],
    ['an arrow function that runs tests', 'javascript', (code) => `${code}\n\nconst runTests = () => {\n  console.log(twoSum([3, 3], 6).join());\n};\n\nrunTests();`, js],
    ['a test function above the solver', 'javascript', (code) => `function test(name, args) {\n  console.log(name, twoSum(...args));\n}\n\n${code}\n\ntest("basic", [[2, 7, 11, 15], 9]);`, js],
  ];
  const wrong = (code) => code.replace(/seen\[target - n\], i\]|seen\.get\(target - nums\[i\]\), i\]/, 'i, i]');
  for (const [name, l, wrap, solver] of around) {
    lang(`${name}: right code passes`, l, async () => assert.equal((await check(l, wrap(solver), EXAMPLE.twoSum)).is, 'passed'));
    lang(`${name}: wrong code is found`, l, async () => assert.deepEqual(await check(l, wrap(wrong(solver)), EXAMPLE.twoSum), { is: 'wrong', asked: 1, corrected: undefined }));
  }
});
