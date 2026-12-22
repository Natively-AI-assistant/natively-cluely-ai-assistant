// "How old will Timur be on the first day of each session?" with a birth date in the notes. Text only: the same on macOS and Windows.
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/AgeOnDate2026_12_22.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { ageOnDateNote } = await import(pathToFileURL(path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence/generation/ageOnDate.js')).href);
const MAT = '- Timur: born 14 July 2013. Plays the violin\n- Aruzhan: born 3 August 2018.';
const NOW = new Date(2027, 2, 11, 10, 0, 0);
const note = (q, material = MAT, now = NOW) => ageOnDateNote({ question: q, heard: true, material, now });

test('lists the age today and the next two birthdays', () => {
  const n = note('How old will Timur be on the first day of each session?');
  assert.match(n, /Timur \(born 14 July 2013\) is 13 today, is 14 from 14 July 2027 \(a date up to 13 July 2027 still has 13\), and is 15 from 14 July 2028/);
});
test('after the birthday this year, the next birthday is next year', () => {
  assert.match(note('How old is Aruzhan?', MAT, new Date(2027, 8, 1)), /Aruzhan \(born 3 August 2018\) is 9 today, is 10 from 3 August 2028/);
});
test('month-first dates and "born on" are read', () => {
  assert.match(note('How old is Mira going to be?', 'Mira was born on July 4, 2015.', NOW), /Mira \(born 4 July 2015\) is 11 today/);
});
test('nothing for a question that is not about age, no named person, two people, or no birth date', () => {
  assert.equal(note('When does Timur play?'), '');
  assert.equal(note('How old will they be?'), '');
  assert.equal(note('How old are Timur and Aruzhan?'), '');
  assert.equal(note('How old is Timur?', 'Timur plays the violin.'), '');
});
test('the switch turns it off', () => {
  process.env.NATIVELY_AGE_ON_DATE = '0';
  try { assert.equal(note('How old is Timur?'), ''); } finally { delete process.env.NATIVELY_AGE_ON_DATE; }
});
