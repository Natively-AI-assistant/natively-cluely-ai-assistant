// Which percentage is the claim about a change (2026-12-24).
//
// percentChangeNote took the first percentage after "from A down to B" as what
// the person says the change is. "Conversion went from 5 percent up to 7
// percent, that's two percentage points, right?" and "...up to 80 last year, and
// attrition was 10 percent" were both answered with "the figure just said is
// wrong": the user was told to correct someone who was right.
//
// Platform: pure string logic, identical on macOS and Windows.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const base = path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence/generation');
const { percentChangeNote } = await import(pathToFileURL(path.join(base, 'percentChange.js')).href);
const note = (question) => percentChangeNote({ question, heard: true });

describe('a percentage that is not said of the change gets no note', () => {
  for (const q of [
    "So conversion went from 5 percent up to 7 percent, that's two percentage points, right?",
    'Churn went from 5 percent down to 3 percent, so a 2 percent drop?',
    'Headcount grew from 50 up to 80 last year, and attrition was 10 percent. Why?',
    'You took latency from 800 down to 200 milliseconds and error rate fell to 1 percent. How?',
    'You brought p95 from 900 milliseconds down to 200 milliseconds for 95 percent of requests?',
    'Revenue went from 2 million up to 3 million with 80 percent gross margin, is that right?',
    "It went from 100 down to 25, so that's 25 percent of what it was?",
    'The price goes from 40 down to 30 euros if we commit, and VAT is 19 percent, right?',
    'Seats went from 100 up to 120 with a 15 percent discount, correct?',
    'The price went from 40 down to 36 euros, could you do 15 percent?',
    'The bill went from 1000 down to 700 and we got a 10 percent discount',
  ]) test(q, () => assert.equal(note(q), ''));
});

describe('a claim about the change is still checked', () => {
  for (const [q, says] of [
    ["Revenue went from 100 up to 150, so that's 40 percent, right?", /50% of 100, not 40%/],
    ['Latency dropped from 800 milliseconds down to 200 milliseconds last quarter, which is a 60 percent improvement, right?', /75% of 800, not 60%/],
    ['From 1,200 down to 900, that is a 30 percent cost reduction, no?', /25% of 1,200, not 30%/],
    ['You brought it from 90 down to 60 minutes, so you cut it by 50 percent?', /33\.3% of 90, not 50%/],
    ['Seats went from 20 up to 30. Thirty percent?', /50% of 20, not 30%/],
    ['Load times went from 800 down to 200, that works out to 60 percent, no?', /75% of 800, not 60%/],
    ["Tickets went from 500 down to 300 a week, so we're talking 30 percent fewer tickets, right?", /40% of 500, not 30%/],
    ['Latency went from 800 down to 200. How did you get 60 percent?', /75% of 800, not 60%/],
    ["So we went from 40 down to 30, that's 25 percent, right?", /25%, is right: say yes/],
    ['Accuracy rose from 80 percent up to 85 percent, so 5 percent better?', /5%, is right: say yes/],
  ]) test(q, () => assert.match(note(q), says));

  test('the claim is found behind another percentage', () => {
    assert.match(note("It went from 800 down to 200 and errors are at 1 percent, so that's 60 percent less, right?"), /75% of 800, not 60%/);
  });
});
