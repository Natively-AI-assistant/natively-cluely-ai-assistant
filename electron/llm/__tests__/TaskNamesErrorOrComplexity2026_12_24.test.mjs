// A coding task that merely NAMES an error or a complexity (2026-12-24).
//
// "Write a function that throws an error when a key is missing" was planned as a
// debugging question and got the debug contract; "Merge two sorted lists with
// linear time complexity" got the complexity contract ("no code, no approach").
// The word was part of the task, so the user got no solution. Now such a word
// picks the shape only when the question has no task of its own, and a complaint
// about existing code is still debugging.
//
// Platform: pure string logic, identical on macOS and Windows.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectCodingShape,
  resolveCodingPromptSignals,
  buildSystemPrompt,
  planAnswer,
} from '../../../dist-electron/electron/llm/index.js';
import { withActiveCodingProblem } from '../../../dist-electron/electron/llm/codingFollowup.js';

const typeOf = (question) => planAnswer({ question, source: 'manual_input' }).answerType;

describe('a stated problem that names a complexity asks for the solution', () => {
  for (const q of [
    'Given two sorted arrays nums1 and nums2 of size m and n, return the median of the two sorted arrays. The overall run time complexity should be O(log (m+n)).',
    'Find the longest substring without repeating characters and tell me the time complexity.',
    'Okay, so, um, can you reverse a linked list in place with constant space complexity?',
    'Remove duplicates from a sorted array in place with O(1) extra space complexity',
    'Check if a string is a palindrome with constant space complexity',
    'Alright, next one. Given an array of integers, sort it in O(n log n) time complexity, right?',
  ]) {
    test(q.slice(0, 70), () => assert.equal(detectCodingShape(q), 'solve'));
  }

  test('the prompt of such a turn asks for code', () => {
    const question = 'Merge two sorted lists into one sorted list with linear time complexity';
    const signals = resolveCodingPromptSignals({ answerType: typeOf(question), question, userInstructions: null });
    assert.equal(signals.codingTask, true);
    const prompt = buildSystemPrompt({ mode: 'general', action: 'answer', tier: 'cloud', surface: 'live', ...signals });
    const contract = (prompt.match(/<coding_contract>[\s\S]*?<\/coding_contract>/) || [''])[0];
    assert.match(contract, /## Code/);
    assert.doesNotMatch(contract, /no code, no approach/i);
  });
});

describe('a task that names an error is a coding task, not a debugging one', () => {
  for (const q of [
    'Write a function that parses a config string and throws an error when a key is missing',
    'Okay so um can you write a function that throws an exception if the input is negative?',
    'Implement a retry helper that catches the exception and tries again three times',
    'Please write a SQL query to list the failed logins with the error code 500',
    'Write a rate limiter that returns an error when the client sends too many requests',
  ]) {
    test(q.slice(0, 70), () => {
      assert.equal(typeOf(q), 'coding_question_answer');
      assert.equal(detectCodingShape(q), 'code');
    });
  }

  test('a stated problem with an error word in its text is solved', () => {
    assert.equal(detectCodingShape('Detect whether a linked list has an infinite loop'), 'solve');
    assert.equal(detectCodingShape('You have a set of integers s, which originally contains the numbers from 1 to n. Due to some error, one of them got duplicated. Find the number that occurs twice.'), 'solve');
    assert.equal(detectCodingShape('The latest version of your product fails the quality check. Suppose you have n versions. Implement a function to find the first bad version.'), 'code');
  });
});

describe('what was asked narrowly, or is about code that exists, keeps its shape', () => {
  for (const [q, want] of [
    ['What is the time and space complexity of merge sort?', 'complexity'],
    ['First sort the array, then use two pointers. What is the time complexity?', 'complexity'],
    ['Given an unsorted array, what is the time complexity of finding the maximum?', 'complexity'],
    ['How do you find the complexity of a recursive function?', 'complexity'],
    ['What is the complexity if we need to insert an element at the front of the list?', 'complexity'],
    ['My code throws an exception when the list is empty', 'debug'],
    ['Write a function to reverse a string. My current code throws an error, can you help?', 'debug'],
    ["Find the longest substring without repeats. I'm getting an index error.", 'debug'],
    ['You are given a function that throws an exception. Find the reason.', 'debug'],
    ['Implement a fix for the bug in the parser', 'debug'],
    ['Write me the corrected code, it throws a TypeError', 'debug'],
    ['Check if there is an error in this code', 'debug'],
  ]) {
    test(`${q.slice(0, 70)} → ${want}`, () => assert.equal(detectCodingShape(q), want));
  }

  test('an error in a mail, a report or a live incident is not a coding task', () => {
    for (const q of ['Write an email to the team about the error in production', 'Write a root cause analysis for the outage',
      'We need to implement a better process for handling an exception in invoicing', 'How would you debug this production exception?']) {
      assert.equal(typeOf(q), 'debugging_question_answer', q);
    }
  });
});

describe('a live follow-up is read apart from the problem it is about', () => {
  const linear = 'Merge two sorted lists with linear time complexity.';
  const loop = 'Detect whether a linked list has an infinite loop.';
  test('the complexity ask stays one', () => {
    assert.equal(detectCodingShape(withActiveCodingProblem("What's the time complexity?", linear)), 'complexity');
    assert.equal(detectCodingShape(withActiveCodingProblem("What's the time complexity?", loop)), 'complexity');
  });
  test('any other ask is not answered with the complexity or a bug report', () => {
    assert.equal(detectCodingShape(withActiveCodingProblem('And in Java?', linear)), 'solve');
    assert.equal(detectCodingShape(withActiveCodingProblem('And in Java?', loop)), 'solve');
    assert.equal(detectCodingShape(withActiveCodingProblem('Why does it fail on an empty list?', loop)), 'debug');
  });
});
