// "Pieter Wouters, how long will you need for the floor itself?": a first name and a surname before the comma, a person who joined the call.
// Text only: the same on macOS and Windows. Run: npm run build:electron && node --test electron/context-intelligence/__tests__/NamedAddresseeFullName2026_12_22.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { namedAddresseeNote } = await import(pathToFileURL(path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence/generation/prompt-composer.js')).href);
const CONV = "[INTERVIEWER]: Goedemiddag, Lotte. Pieter Claes from Immo Leie here, and Pieter Wouters, the tiler, has joined too.\n[ME]: Hello, Pieter, and hello, Pieter. Margaux is on her phone.\n[INTERVIEWER]: Good. Shall we do the lease first, then the floor?";
const known = { userName: 'Lotte', modeId: 'general' };
const note = (q, conv = CONV, material = '') => namedAddresseeNote(q, true, conv, material, known);

test('a full name of a person who joined the call is not the user', () => {
  const n = note('Pieter Wouters, how long will you need for the floor itself?');
  assert.match(n, /It opens with "Pieter Wouters,"/);
  assert.match(n, /The user is "Lotte"/);
  assert.match(n, /leaves it with them/);
});
test('with no user name known on the call, the sentence that said the full name joined is the proof', () => {
  const n = namedAddresseeNote('Pieter Wouters, how long will you need for the floor itself?', true, CONV, '', { modeId: 'general' });
  assert.match(n, /The others said "Pieter Wouters" is on the call/);
});
test('two capitalised words that are a company, a street or a product get nothing', () => {
  for (const q of ['Castle Flour, what do you pay them a month?', 'Harbour Mutual, can you confirm the cover?', 'Mill Lane, should we send the card reader there first?']) assert.equal(note(q), '', q);
});
test('the switch turns it off', () => {
  process.env.NATIVELY_NAMED_ADDRESSEE_FULL_NAME = '0';
  try { assert.equal(note('Pieter Wouters, how long will you need for the floor itself?'), ''); } finally { delete process.env.NATIVELY_NAMED_ADDRESSEE_FULL_NAME; }
});
