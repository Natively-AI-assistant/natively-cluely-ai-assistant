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

// A function that only shows what the solver gives was tested in its place, and right code was
// called wrong; so was code with a second function that builds on the solver.
describe('right code with other functions around it is not called wrong, and wrong code still is', () => {
  const SUM = EXAMPLE.twoSum;
  const FACTORIAL = '\nInput: n = 5\nOutput: 120';
  const PALINDROME = '\nInput: s = "racecar"\nOutput: true';
  const DIAGONAL = '\nInput: matrix = [[1,2],[3,4]]\nOutput: 5';
  const pySum = (back = '[seen[target - n], i]') => `def two_sum(nums, target):\n    seen = {}\n    for i, n in enumerate(nums):\n        if target - n in seen: return ${back}\n        seen[n] = i\n    return []`;
  const jsSum = (back = '[seen.get(target - nums[i]), i]') => `function twoSum(nums, target) {\n  const seen = new Map();\n  for (let i = 0; i < nums.length; i++) {\n    if (seen.has(target - nums[i])) return ${back};\n    seen.set(nums[i], i);\n  }\n  return [];\n}`;
  const pyFactorial = (step = 'n * factorial(n - 1)') => `def factorial(n):\n    return 1 if n <= 1 else ${step}`;
  const SHAPES = [
    ['a function that prints the result', 'python', SUM, pySum, '[i, i]', (code) => `${code}\n\ndef show(nums, target):\n    print(two_sum(nums, target))\n\nshow([2, 7, 11, 15], 9)`],
    ['one that prints a table', 'python', FACTORIAL, pyFactorial, 'n + factorial(n - 1)', (code) => `${code}\n\ndef trace(n):\n    for i in range(n + 1):\n        print(i, factorial(i))\n\ntrace(5)`],
    ['one that measures the time', 'python', FACTORIAL, pyFactorial, 'n + factorial(n - 1)', (code) => `import time\n\n${code}\n\ndef benchmark(n):\n    start = time.time()\n    factorial(n)\n    print(time.time() - start)\n\nbenchmark(100)`],
    ['one that builds on the solver', 'python', FACTORIAL, pyFactorial, 'n + factorial(n - 1)', (code) => `${code}\n\ndef factorial_table(n):\n    return [factorial(i) for i in range(n + 1)]`],
    ['a decorator', 'python', FACTORIAL, pyFactorial, 'n + factorial(n - 1)', (code) => `def memo(fn):\n    cache = {}\n    def wrapper(n):\n        if n not in cache:\n            cache[n] = fn(n)\n        return cache[n]\n    return wrapper\n\n@memo\n${code}`],
    ['a name that begins like "main"', 'python', DIAGONAL, (what = 'matrix[i][i]') => `def main_diagonal_sum(matrix):\n    return sum(${what} for i in range(size(matrix)))`, 'matrix[i][0]', (code) => `${code}\n\ndef size(matrix):\n    return len(matrix)`],
    ['notes in the parameter list', 'python', SUM, (back) => pySum(back).replace('(nums, target)', "(\n    nums,  # the user's numbers, unsorted\n    target,\n)").replace('return [seen', 'return pair(*[seen').replace(', i]', ', i])'), '[i, i]', (code) => `def pair(a, b):\n    return [a, b]\n\n${code}`],
    ['a function that logs the result', 'javascript', SUM, jsSum, '[i, i]', (code) => `${code}\n\nconst print = (nums, target) => console.log(twoSum(nums, target));\n\nprint([2, 7, 11, 15], 9);`],
    ['one that throws', 'javascript', SUM, jsSum, '[i, i]', (code) => `${code}\n\nfunction verify(nums, target) {\n  const [a, b] = twoSum(nums, target);\n  if (nums[a] + nums[b] !== target) throw new Error('bad');\n}`],
    ['a helper above that nothing in a function uses', 'javascript', SUM, jsSum, '[i, i]', (code) => `const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);\n\n${code}\n\nconsole.log(eq(twoSum([3, 3], 6), [0, 1]));`],
  ];
  for (const [name, l, example, solver, mistake, around] of SHAPES) {
    lang(`${name}: right`, l, async () => assert.deepEqual(await check(l, around(solver()), example), { is: 'passed', asked: 0, corrected: undefined }));
    lang(`${name}: wrong`, l, async () => assert.deepEqual(await check(l, around(solver(mistake)), example), { is: 'wrong', asked: 1, corrected: undefined }));
  }

  lang('the correction is told what the solver gave, not what its wrapper gave', 'python', async () => {
    let prompt = '';
    await verifyCodingAnswer({ question: `Add up.${SUM}`, answer: answer('python', SHAPES[0][5](pySum('[i, i]'))), correct: async (p) => { prompt = p; return ''; } });
    assert.match(prompt, /for input \[\[2,7,11,15\],9\] it returned \[1,1\] but the correct output is \[0,1\]/);
  });

  // "true" is what half of all helpers would give.
  lang('when another function gives a plain "true" by chance, nothing is said', 'python', async () => {
    const code = (right) => `def is_palindrome(s):\n    return s ${right ? '==' : '!='} clean(s)[::-1]\n\ndef clean(s):\n    return s.lower()\n\ndef has_letters(s):\n    return any(c.isalpha() for c in s)`;
    assert.equal((await check('python', code(true), PALINDROME)).is, 'passed');
    assert.deepEqual(await check('python', code(false), PALINDROME), { is: 'not judged', asked: 0, corrected: undefined });
  });
});
