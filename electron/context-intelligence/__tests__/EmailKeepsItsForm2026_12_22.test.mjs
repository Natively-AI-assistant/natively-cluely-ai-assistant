// "turn that into an email to them (rephrasing request: ... "list the three things ...")" must not get the numbered-list form line.
// Text only: the same on macOS and Windows. Run: npm run build:electron && node --test electron/context-intelligence/__tests__/EmailKeepsItsForm2026_12_22.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { listFormLine } = await import(pathToFileURL(path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence/generation/prompt-composer.js')).href);
const d = (q) => ({ questionTypes: [], resolvedQuestion: q });
const MARK = '(rephrasing request: how to phrase the answer to "list the three things still open with the shop")';

test('an email, message or summary asked for in the user\'s own words keeps the list form off', () => {
  for (const w of ['turn that into an email to them', 'write that as a short message to them', 'make that a two sentence summary', 'put that in a whatsapp text']) assert.equal(listFormLine(d(`${w} ${MARK}`), true), '', w);
});
test('a plain rephrasing of a list answer, and a list asked for outright, still get the list form', () => {
  assert.match(listFormLine(d(`say that again ${MARK}`), true), /numbered list/);
  assert.match(listFormLine(d('list the three things still open with the shop'), true), /list/);
});
test('the switch restores the old behaviour', () => {
  process.env.NATIVELY_LIST_FORM_OWN_FORM = '0';
  try { assert.match(listFormLine(d(`turn that into an email to them ${MARK}`), true), /numbered list/); } finally { delete process.env.NATIVELY_LIST_FORM_OWN_FORM; }
});
