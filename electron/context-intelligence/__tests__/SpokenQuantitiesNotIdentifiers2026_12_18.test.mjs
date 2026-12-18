// A spoken price, a range or two numbers is not one identifier (2026-12-18).
//
// The spoken-identifier rule ("DEBUG two oh six" -> "DEBUG 206") fired after ANY ordinary word once the run had two
// number words, and rewrote the question before the model saw it: "quoted us twelve fifty a seat" -> "quoted us 1250
// a seat", "between ten and twenty people" -> "between 1020 people", "takes two three weeks" -> "takes 23 weeks",
// "do questions three and four" -> "do questions 34". It also swallowed an "and" after a number: "DEBUG two oh six
// and ARCH one oh four" -> "DEBUG 206 ARCH 104".
// Recorded twice each in a sales call, all 12 answers were right before and after the change (the heard words also
// stand in the transcript part of the request). What changes is the question text the model, the routing decision
// and the retrieval query are given.
// The first form of the change also left TRUE identifiers after an ordinary lowercase word as words ("bug twelve
// fifty", "build fifteen twenty failed"). The second describe block pins those, so a later attempt meets them first.
// Pattern work only: no platform branch.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/SpokenQuantitiesNotIdentifiers2026_12_18.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { canonicalizeSttSpellings, stripSttFillers, readsAsAmount, joinsTwoNumbers } = await import(pathToFileURL(path.join(dist, 'context-intelligence/question/turn-classifier.js')).href);

const SWITCH = 'NATIVELY_SPOKEN_QUANTITIES';
const withSwitch = (value, fn) => {
  const before = process.env[SWITCH];
  if (value === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = value;
  try { return fn(); } finally { if (before === undefined) delete process.env[SWITCH]; else process.env[SWITCH] = before; }
};
const on = (q) => withSwitch(undefined, () => canonicalizeSttSpellings(q));
const off = (q) => withSwitch('0', () => canonicalizeSttSpellings(q));

describe('an amount, a range or two numbers stays as heard', () => {
  const AS_HEARD = [
    // a price or a range after a word that takes an amount
    ['I could do fifteen twenty if you sign for twenty four months.', 'I could do 1520 if you sign for twenty four months.'],
    ['We charge nineteen ninety nine a month.', 'We charge 1999 a month.'],
    ['That costs twelve fifty a seat.', 'That costs 1250 a seat.'],
    ['Another vendor quoted us twelve fifty a seat. Can you match that?', 'Another vendor quoted us 1250 a seat. Can you match that?'],
    ['Could you do eleven ninety if we sign today?', 'Could you do 1190 if we sign today?'],
    ['We pay fourteen fifty with our current tool.', 'We pay 1450 with our current tool.'],
    ['They quoted thirty five ninety per licence.', 'They quoted 3590 per licence.'],
    ['Do we get twenty four seven support on that plan?', 'Do we get 247 support on that plan?'],
    ['And the rollout takes two three weeks, right?', 'And the rollout takes 23 weeks, right?'],
    // "and" between two number words, after any word
    ['We are between ten and twenty people. Which plan fits us?', 'We are between 1020 people. Which plan fits us?'],
    ['do questions three and four for Monday', 'do questions 34 for Monday'],
    ['it is on page ten and eleven', 'it is on page 1011'],
    ['compare step two and three', 'compare step 23'],
  ];
  test('the question goes out with the words that were said', () => {
    for (const [q, was] of AS_HEARD) {
      assert.equal(off(q), was, `before: ${q}`);
      assert.equal(on(q), q, q);
      assert.equal(withSwitch(undefined, () => stripSttFillers(q)), q, `the model's question line: ${q}`);
    }
  });

  test('an "and" after a converted number is kept', () => {
    for (const [q, want, was] of [
      ['question three and the next one', 'question 3 and the next one', 'question 3 the next one'],
      ['look at ticket twenty six oh one and tell me', 'look at ticket 2601 and tell me', 'look at ticket 2601 tell me'],
      ['DEBUG two oh six and ARCH one oh four', 'DEBUG 206 and ARCH 104', 'DEBUG 206 ARCH 104'],
    ]) { assert.equal(off(q), was, `before: ${q}`); assert.equal(on(q), want, q); }
  });

  test('the shapes', () => {
    for (const run of ['ten and twenty', 'three and four', 'forty four and seventy one']) assert.equal(joinsTwoNumbers(run), true, run);
    for (const run of ['one hundred and four', 'one hundred and fifty', 'three and', 'two oh six', 'twelve fifty']) assert.equal(joinsTwoNumbers(run), false, run);
    for (const run of ['two three', 'twelve fifty', 'fifteen twenty', 'nineteen ninety nine', 'twenty four seven', 'thirty five ninety']) assert.equal(readsAsAmount(run), true, run);
    for (const run of ['two oh six', 'twenty six oh one', 'one hundred four', 'two fifteen', 'four twelve', 'two four nine', 'ninety five', 'six hundred', 'three', 'five five five one two']) assert.equal(readsAsAmount(run), false, run);
  });
});

describe('identifiers and single numbers are rewritten exactly as before', () => {
  const SAME = [
    // a record key in ordinary lower case before a price-shaped run: these ARE identifiers
    ['what caused inc forty four seventy one', 'what caused inc 4471'],
    ['debug forty four seventy one is still open', 'debug 4471 is still open'],
    ['did pr forty four seventy one get merged', 'did pr 4471 get merged'],
    ['is bug twelve fifty fixed', 'is bug 1250 fixed'],
    ['where is order fourteen ninety', 'where is order 1490'],
    ['did you send invoice nineteen ninety nine', 'did you send invoice 1999'],
    ['build fifteen twenty failed last night', 'build 1520 failed last night'],
    ['alert twenty four eleven fired again', 'alert 2411 fired again'],
    ['release twenty three ten is out', 'release 2310 is out'],
    ['jira twelve forty is blocked', 'jira 1240 is blocked'],
    // an identifier-shaped word before the run
    ['from the debugging set, DEBUG two oh six. what would your first step be', 'from the debugging set, DEBUG 206. what would your first step be'],
    ['PR forty four seventy one broke it', 'PR 4471 broke it'],
    ['the redis pool one, INC twenty six oh one, we raised the pool', 'the redis pool one, INC 2601, we raised the pool'],
    ['What caused incident forty-four seventy-one?', 'What caused incident 4471?'],
    ['look at case fourteen ninety', 'look at case 1490'],
    ['ticket one hundred and four is open', 'ticket 104 is open'],
    ['question three on the sheet', 'question 3 on the sheet'],
    ['Why did the forty-four seventy-one outage happen?', 'Why did the 4471 outage happen?'],
    ['the twenty twenty five release', 'the 2025 release'],
    ['i n c forty four seventy one what caused it', 'i n c 4471 what caused it'],
    // after a word that takes an amount: digit by digit, a leading single digit, "hundred", one two-digit number
    ['do two oh six first', 'do 206 first'],
    ['we pay nine fifty a month', 'we pay 950 a month'],
    ['by nine thirty tomorrow', 'by 930 tomorrow'],
    ['They quoted us six hundred a month though.', 'They quoted us 600 a month though.'],
    ['If I take one hundred millilitres of a two molar solution', 'If I take 100 millilitres of a two molar solution'],
    ['a car travels one hundred and fifty kilometres in two hours', 'a car travels 150 kilometres in two hours'],
    ['She scored ninety five on the test.', 'She scored 95 on the test.'],
    ['what about debug two fifteen', 'what about debug 215'],
    ['flight ba two four nine is late', 'flight ba 249 is late'],
    ['Room four twelve is free.', 'Room 412 is free.'],
    // never rewritten, before or after
    ['I have two kids and the two of us went', 'I have two kids and the two of us went'],
    ['take one more look at mode two', 'take one more look at mode two'],
    ['forty four people and seventy one tickets', 'forty four people and seventy one tickets'],
    ['We open at nine thirty.', 'We open at nine thirty.'],
  ];
  test('same text with the change on and off', () => {
    for (const [q, want] of SAME) {
      assert.equal(on(q), want, q);
      assert.equal(off(q), want, `off: ${q}`);
    }
  });
});
