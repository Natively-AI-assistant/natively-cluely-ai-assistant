// "Would your family come to Žilina with you?" vs "Not decided: whether my husband and our daughter move to Slovakia".
// Text only: the same on macOS and Windows. Run: npm run build:electron && node --test electron/context-intelligence/__tests__/NotDecidedFamily2026_12_22.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { notDecidedNote } = await import(pathToFileURL(path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence/generation/notDecidedYet.js')).href);
const MATERIAL = '<evidence source_type="RESUME">\n- Not decided: whether my husband and our daughter move to Slovakia with me at the start.\n- Not decided: whether the company opens an office in Brno in 2028.\n</evidence>';
const note = (question, extra = {}) => notDecidedNote({ question, heard: true, modeId: 'looking-for-work', material: MATERIAL, ...extra });

test('a family word on the question and on the line, with a word of moving on both, reaches the line', () => {
  assert.match(note('Would your family come to Žilina with you?'), /husband and our daughter move to Slovakia/);
  assert.match(note('Is your wife joining you in the first months?'), /husband and our daughter/);
});
test('a family question that is not about moving gets nothing', () => {
  assert.equal(note('How does your family feel about shift work?'), '');
  assert.equal(note('Does your family know you are applying?'), '');
});
test('no family word on the line: the family match does not apply', () => {
  const m = '<evidence source_type="RESUME">\n- Not decided: whether the company opens an office in Brno in 2028.\n</evidence>';
  assert.equal(notDecidedNote({ question: 'Would your family come with you?', heard: true, modeId: 'looking-for-work', material: m }), '');
});
test('only the two job modes, only heard questions, and the switch', () => {
  assert.equal(note('Would your family come to Žilina with you?', { modeId: 'general' }), '');
  assert.equal(note('Would your family come to Žilina with you?', { heard: false }), '');
  process.env.NATIVELY_NOT_DECIDED_FAMILY = '0';
  try { assert.equal(note('Would your family come to Žilina with you?'), ''); } finally { delete process.env.NATIVELY_NOT_DECIDED_FAMILY; }
});
