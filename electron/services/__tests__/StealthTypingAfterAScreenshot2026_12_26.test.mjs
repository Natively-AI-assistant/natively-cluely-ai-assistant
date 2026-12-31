// A screenshot turns stealth typing off while it is taken and on again afterwards. When the meeting ends in
// between (Stop on the phone, the automatic end) the overlay stays hidden, and it must stay off: on macOS
// the key tap starts for a hidden window too, and what is typed in other apps would go there, unseen
// (2026-12-26). The compiled method runs here with stand-in windows; it asks nothing about the platform.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.env.NATIVELY_TEST_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const main = fs.readFileSync(path.join(root, 'dist-electron/electron/main.js'), 'utf8');
const source = /\n( *)restoreWindowsAfterScreenshot\(\w*\) \{[\s\S]*?\n\1\}/.exec(main)?.[0].trim();
assert.ok(source, 'the method is in main.js');
const restore = new Function(`return ({ ${source} }).restoreWindowsAfterScreenshot`)();

const run = ({ before, now, target, notes = false }) => {
  const did = [];
  const note = (what) => (...args) => { did.push([what, ...args].join(' ')); };
  restore.call({
    windowHelper: { getCurrentWindowMode: () => now, switchToOverlay: note('overlay'), switchToLauncher: note('launcher') },
    settingsWindowHelper: { getSettingsWindow: () => null }, modelSelectorWindowHelper: { getWindow: () => null },
    notesWindowHelper: { open: () => did.push('notes') }, restoreStealthTypingAfterScreenshot: note('typing'),
  }, { restoreWithoutFocus: true, wasMainWindowVisible: true, windowMode: before, wasNotesVisible: notes, stealthTypingTarget: target });
  return did;
};

test('the meeting goes on: the overlay comes back, then stealth typing', () => {
  assert.deepEqual(run({ before: 'overlay', now: 'overlay', target: 'overlay' }), ['overlay true', 'typing overlay']);
});
test('the meeting ended meanwhile: the overlay stays hidden and stealth typing stays off', () => {
  assert.deepEqual(run({ before: 'overlay', now: 'launcher', target: 'overlay' }), []);
});
test('typing into the notes window goes on: that one is shown again either way', () => {
  assert.deepEqual(run({ before: 'overlay', now: 'overlay', target: 'notes', notes: true }), ['overlay true', 'notes', 'typing notes']);
  assert.deepEqual(run({ before: 'overlay', now: 'launcher', target: 'notes', notes: true }), ['notes', 'typing notes']);
});
test('it was off before: it stays off', () => {
  assert.deepEqual(run({ before: 'overlay', now: 'overlay', target: null }), ['overlay true']);
});
