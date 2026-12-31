// Two patterns that took seconds on ordinary pasted text (2026-12-24).
//
//  - The kind of an attached file is read from its headings. The patterns also
//    ran over the empty lines around a heading in every combination: a file with
//    1,000 empty lines took 1.4 s, for every answer, and nothing else ran.
//  - The check for "in-order tree traversal" started again at every character,
//    0.7 s for a pasted text of 20,000 characters without a line break.
//
// Both must be fast and still find what they found.
//
// Platform: pure string logic, identical on macOS and Windows (CRLF included).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const load = (p) => import(pathToFileURL(path.join(dist, p)).href);
const { classifyDocShape } = await load('context-intelligence/retrieval/mode-retrieval-port.js');
const { COMMON_CODING_PROBLEM_PATTERNS } = await load('llm/answerPlannerPatterns.js');

/** The best of three runs, so a busy machine does not fail the test. */
const fastest = (run) => Math.min(...[1, 2, 3].map(() => { const t = performance.now(); run(); return performance.now() - t; }));
const isCodingProblem = (text) => COMMON_CODING_PROBLEM_PATTERNS.some((p) => p.test(text));

describe('fast', () => {
  for (const [what, blank] of [['empty lines', '\n'.repeat(1000)], ['Windows line ends', '\r\n'.repeat(500)], ['lines of spaces', '          \n'.repeat(150)], ['one long run of spaces', ' '.repeat(5900)]]) {
    test(`a file with ${what}`, () => {
      const ms = fastest(() => classifyDocShape('terms.md', `Terms${blank}The refund window is 14 days.`));
      assert.ok(ms < 100, `took ${ms.toFixed(0)} ms`);
    });
  }
  test('a pasted text of 60,000 characters without a line break', () => {
    const line = 'so we moved the old service to the new cluster and then the team checked the numbers again '.repeat(700).slice(0, 60_000);
    const ms = fastest(() => isCodingProblem(line));
    assert.ok(ms < 200, `took ${ms.toFixed(0)} ms`);
  });
});

describe('still found', () => {
  const RESUME = ['Experience', 'Education:', '## Technical Skills', '  Projects  ', '\u00a0Professional Summary :', '\ufeffWork Experience'];
  for (const eol of ['\n', '\r\n', '\n\n\n']) {
    test(`résumé headings, lines ended with ${JSON.stringify(eol)}`, () => {
      for (let i = 0; i + 1 < RESUME.length; i++) assert.equal(classifyDocShape('notes.txt', `Ann${eol}${RESUME[i]}${eol}text${eol}${RESUME[i + 1]}${eol}text`), 'resume', RESUME[i]);
    });
    test(`job headings, lines ended with ${JSON.stringify(eol)}`, () => {
      assert.equal(classifyDocShape('notes.txt', `# Job description${eol}Role: engineer${eol}text`), 'job_description');
      assert.equal(classifyDocShape('notes.txt', `### Must-haves:${eol}Go${eol}Compensation range: 90k`), 'job_description');
    });
  }
  test('the same words inside a sentence are no heading', () => {
    assert.equal(classifyDocShape('notes.txt', 'My experience: good\nEducation matters here\n#### Skills\nProjects we ran'), 'other');
  });
  test('a tree traversal on any line, in any word order', () => {
    for (const t of ['print the binary tree in order', 'level order, for a tree', 'First line.\nVisit each node in pre order', 'x\r\nthe bst post order']) assert.equal(isCodingProblem(t), true, t);
    for (const t of ['list your certifications in order of date', 'the tree is old\nplease answer in order']) assert.equal(isCodingProblem(t), false, t);
  });
});
