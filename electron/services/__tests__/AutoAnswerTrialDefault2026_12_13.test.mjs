// During the free trial Auto Answer is on unless the user switched it (Evin 2026-12-13).
// electron/services/autoAnswerTrialDefault.ts + its wiring in main.ts and ipcHandlers.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { trialTurnsAutoAnswerOn, trialAutoAnswerStandsDown } = await import(pathToFileURL(path.join(root, 'dist-electron/electron/services/autoAnswerTrialDefault.js')).href);

test('a trial user who never touched the toggle gets Auto Answer on', () => {
  assert.equal(trialTurnsAutoAnswerOn({ stored: undefined, trialActive: true, available: true }), true);
});

test('a user who switched it off keeps it off, also in the trial', () => {
  assert.equal(trialTurnsAutoAnswerOn({ stored: false, trialActive: true, available: true }), false);
});

test('already on, no trial, or no Auto Answer in this build: nothing to do', () => {
  assert.equal(trialTurnsAutoAnswerOn({ stored: true, trialActive: true, available: true }), false);
  assert.equal(trialTurnsAutoAnswerOn({ stored: undefined, trialActive: false, available: true }), false);
  assert.equal(trialTurnsAutoAnswerOn({ stored: undefined, trialActive: true, available: false }), false);
});

test('the only writers of autoAnswerEnabled: the user toggle, the trial default, the offer card button', () => {
  const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
  const ipc = fs.readFileSync(path.join(root, 'electron/ipcHandlers.ts'), 'utf8');
  const writes = [...main.matchAll(/set\('autoAnswerEnabled'/g)].length;
  assert.equal(writes, 1, 'one settings write, inside setAutoAnswerEnabled');
  const src = main + ipc;
  const callers = [...src.matchAll(/\.setAutoAnswerEnabled\((?!enabled)([^)]*)\)/g)].map((m) => m[1]).sort();
  assert.deepEqual(callers, ['Boolean(enabled', 'false', 'false', 'true', 'true'], 'set-auto-answer-enabled (the user), the own-keys reset of the trial switch, the stand-down after the trial, maybeTurnOnAutoAnswerForTrial, acceptAutoAnswerOffer');
  assert.match(main, /if \(event === 'own_keys_chosen' && SettingsManager\.getInstance\(\)\.get\('autoAnswerOnByTrial'\) && !this\.getAutoAnswerAccess\(\)\.allowed\) \{\s*this\.setAutoAnswerEnabled\(false\);/, 'only the trial\'s own switch, only when it can no longer run');
  assert.match(main, /if \(!on \|\| !this\.setAutoAnswerEnabled\(true\)\) return false;\s*SettingsManager\.getInstance\(\)\.set\('autoAnswerOnByTrial', true\);/);
  assert.match(main, /if \(plan\.turnOn && !this\.setAutoAnswerEnabled\(true\)\)/);
});

test('the trial marks its own switch; any other switch clears the mark; the meeting-start prompt skips it', () => {
  const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
  const set = main.slice(main.indexOf('public setAutoAnswerEnabled(enabled: boolean): boolean {'));
  assert.match(set.slice(0, 900), /this\._autoAnswerEnabled = enabled;[\s\S]{0,200}set\('autoAnswerOnByTrial', false\)/);
  assert.match(main, /if \(this\._autoAnswerEnabled && !SettingsManager\.getInstance\(\)\.get\('autoAnswerOnByTrial'\) && !this\.getAutoAnswerAccess\(\)\.allowed\)/);
});

test('asked at launch and when a trial starts', () => {
  const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
  const ipc = fs.readFileSync(path.join(root, 'electron/ipcHandlers.ts'), 'utf8');
  assert.match(main, /setTimeout\(\(\) => \{ this\.standDownTrialAutoAnswer\('launch'\); this\.maybeTurnOnAutoAnswerForTrial\('launch'\); \}, 3_000\)/);
  assert.match(ipc, /win\.webContents\.send\('trial-started'[\s\S]{0,400}try \{ appState\.maybeTurnOnAutoAnswerForTrial\?\.\('trial_started'\); \} catch/);
  assert.match(main, /stored: SettingsManager\.getInstance\(\)\.get\('autoAnswerEnabled'\),\s*trialActive: !trialTimeIsUp\(\),/);
});


test('after the trial, Auto Answer only the trial switched on goes back to off when nothing allows it (review 2026-12-14)', () => {
  const d = (o) => trialAutoAnswerStandsDown({ enabled: true, onByTrial: true, trialActive: false, allowed: false, ...o });
  assert.equal(d({}), true, 'trial over, not paid, not sharing: off, no prompt every meeting');
  assert.equal(d({ trialActive: true }), false, 'the trial still runs');
  assert.equal(d({ allowed: true }), false, 'paid or sharing: stays on');
  assert.equal(d({ onByTrial: false }), false, 'the user switched it on: their choice, the share-or-upgrade prompt asks instead');
  assert.equal(d({ enabled: false }), false);
  const main = fs.readFileSync(path.join(root, 'electron/main.ts'), 'utf8');
  const at = main.indexOf('private standDownTrialAutoAnswer(reason: string): boolean {');
  const body = main.slice(at, main.indexOf('\n  }\n', at));
  assert.match(body, /wasExistingStoreUnreadable\?\.\(\) === true\) return false;/, 'an unreadable credential store never switches a paying user off');
  assert.match(body, /onByTrial: SettingsManager\.getInstance\(\)\.get\('autoAnswerOnByTrial'\) === true,\s*trialActive: !trialTimeIsUp\(\),\s*allowed: this\.getAutoAnswerAccess\(\)\.allowed,/);
  assert.match(body, /if \(!down \|\| !this\.setAutoAnswerEnabled\(false\)\) return false;/);
  assert.match(main, /this\.standDownTrialAutoAnswer\('meeting_start'\);\s*\/\/[^\n]*\n\s*if \(this\._autoAnswerEnabled && !SettingsManager\.getInstance\(\)\.get\('autoAnswerOnByTrial'\)/, 'before the meeting-start prompt');
});
