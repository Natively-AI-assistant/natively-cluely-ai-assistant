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
    "Merge two sorted lists, what's the time complexity?",
    "Search an element in a rotated sorted array, what's the complexity?",
    "Find the kth largest element in an array, what's the complexity?",
    "Find the shortest path in a maze using BFS, what's the complexity?",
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
    // It says WHEN it throws: that is what the code is to do.
    'Implement a config reader. It throws an exception when a key is missing.',
    'Implement a retry helper: if it fails, try again up to three times and then throw the last error',
    'Implement a circuit breaker which opens once the call fails five times',
    'Implement a logger with three levels: info, warning and error',
    // The sentence after the task says when it fails, or what to do then (2026-12-25).
    'Write a retry helper. When the request fails, wait and try again',
    'Implement a cache. If the backend fails, serve the old value',
    'Implement a bank account class. Withdrawing too much raises an error.',
    'Implement a parser. On a syntax error, report the line',
  ]) {
    test(q.slice(0, 70), () => {
      assert.equal(typeOf(q), 'coding_question_answer');
      assert.equal(detectCodingShape(q), 'code');
    });
  }

  test('a stated problem with an error word in its text is solved', () => {
    assert.equal(detectCodingShape('Implement a stack class. It throws an exception when it is empty.'), 'code');
    assert.equal(detectCodingShape('Implement a stack. Pop on an empty stack throws an error'), 'code');
    assert.equal(detectCodingShape('Implement a queue. Dequeue should throw an exception when it is empty'), 'code');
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
    // What the code does is told, with "it" or without a subject: that code exists.
    ['Reverse a linked list, it crashes on the last node', 'debug'],
    ['Merge two sorted lists. It throws a null pointer exception on the empty list.', 'debug'],
    ['Find the longest palindrome, it fails for even lengths', 'debug'],
    ['Sort an array with quicksort, but it goes into an infinite loop', 'debug'],
    ['Sort an array with merge sort. It gets a stack overflow.', 'debug'],
    ['Count the number of islands, stack overflow on large grids', 'debug'],
    ['Remove duplicates from a sorted array. The output is broken.', 'debug'],
    ['Rotate a matrix, throws index out of range exception', 'debug'],
    ['Detect a cycle in a linked list. Fails on test 14.', 'debug'],
    ['Invert a binary tree. RecursionError exception', 'debug'],
    ['Implement a queue with two stacks. Throws on the second pop.', 'debug'],
    ['Write the function again, it throws an error on empty input', 'debug'],
    ['Write the code again because it crashes with a null pointer exception', 'debug'],
    ['Can you write the query again? It returns an error.', 'debug'],
    ['Implement the function again without the exception', 'debug'],
    // A sentence after the task tells of a failure, whatever its subject (2026-12-25).
    ['Implement merge sort. One test fails', 'debug'],
    ['Write a function to parse a date. Runtime error', 'debug'],
    ['Implement an LRU cache. The get method crashes when the cache is empty', 'debug'],
    ['Implement quicksort. Stack overflow on sorted input', 'debug'],
    ['Find the k largest numbers. Three tests fail', 'debug'],
    ['Write a SQL query for the top customers. Syntax error near GROUP', 'debug'],
    ['Implement a rate limiter. Under load it crashes', 'debug'],
    ['Create a login form component. The console shows an error', 'debug'],
    ['Implement an LRU cache. put() throws an error', 'debug'],
    ['Implement binary search, keeps failing on the last element', 'debug'],
    ['Implement a parser. A test fails after the last change', 'debug'],
    ['Write a sort function. Some of the hidden tests fail', 'debug'],
    ['Implement a queue. The code crashes and returns nothing', 'debug'],
    ['Write a query for the second highest salary. The query fails on an empty table', 'debug'],
    // The piece of code by its name, and input that breaks it: nobody writes that as a rule (2026-12-25).
    ['Implement binary search. The function fails on an empty list', 'debug'],
    ['Write a CSV parser in Python. The parser fails silently', 'debug'],
    ['Write a React component for a search box. The handler fails after two calls', 'debug'],
    ['Write a regex for email addresses. The regex fails and returns null', 'debug'],
    ['Implement a hash map. Put fails after 16 entries', 'debug'],
    ['Implement two sum. Two equal numbers fail', 'debug'],
    ['Implement matrix multiplication. A 3x2 matrix crashes', 'debug'],
    ['Write a date parser. Some dates crash it', 'debug'],
    ['Implement the coin change problem. Large amounts crash', 'debug'],
    ['Write an API client. The upload fails randomly', 'debug'],
    ['Write an API client. Uploads fail about 5% of the time and I do not know why', 'debug'],
    // A sentence that says when something fails is a rule for the new code (2026-12-25).
    ['Implement a job queue. A job fails after 30 seconds', 'code'],
    ['Write a program that simulates a network. Every tenth packet fails', 'code'],
    ['Implement a robot on a grid. The robot crashes if it hits a wall', 'code'],
    ['Implement leader election. Nodes crash at random', 'code'],
    ['Implement a bank account class. A withdrawal fails if the balance is too low.', 'code'],
    ['Implement a booking system. Booking fails if it overlaps with an existing one.', 'code'],
    ['Implement a login function. Login fails after three wrong passwords.', 'code'],
    ['Implement a stack. Pop fails and returns null when it is empty', 'code'],
    ['Implement a job scheduler. Jobs fail with a probability of 10 percent and are retried.', 'code'],
    ['Write a script that watches a process. The process crashes sometimes and has to be started again.', 'code'],
    ['Write a Python function that calls an API. Requests fail about 5% of the time.', 'code'],
    // A textbook operation and the question for its complexity: nothing is to be solved.
    ["Insert an element into a heap, what's the complexity?", 'complexity'],
    ['Insert a node at the head of a linked list, time complexity?', 'complexity'],
    ['Delete a node from a linked list: what is the time complexity?', 'complexity'],
    ['Search an element in a hash map, time complexity?', 'complexity'],
    ["Sort an array with merge sort, what's the time complexity?", 'complexity'],
    ['Sort an array of n elements using quicksort, worst case complexity?', 'complexity'],
    ["Traverse a graph with BFS, what's the complexity?", 'complexity'],
    ['Copy an array, what is the complexity?', 'complexity'],
    ["Say you want to find an element in a sorted array, what's the complexity?", 'complexity'],
    ['How fast can you find an element in a sorted array? big O please', 'complexity'],
    ['Given a list, get the last element, complexity?', 'complexity'],
  ]) {
    test(`${q.slice(0, 70)} → ${want}`, () => assert.equal(detectCodingShape(q), want));
  }

  test('a request to write code again because it fails is planned as debugging', () => {
    for (const q of ['Write the function again, it throws an error on empty input', 'Write the query again, it throws a syntax error', 'Implement it again, it throws an exception']) {
      assert.equal(typeOf(q), 'debugging_question_answer', q);
    }
  });

  test('a very long line is read at once', () => {
    const start = performance.now();
    for (const line of ['it throws '.repeat(3_000), `Implement a stack. ${'the runtime '.repeat(3_000)}`, `Implement a stack. ${'tests fail when '.repeat(3_000)}`, `Find a, ${'x'.repeat(30_000)}`, `Sort an array${' of n'.repeat(6_000)}, complexity?`, 'and it, '.repeat(4_000), `Insert ${'the last '.repeat(4_000)}node, big o`]) detectCodingShape(line);
    assert.ok(performance.now() - start < 1500, `${Math.round(performance.now() - start)} ms`);
  });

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
