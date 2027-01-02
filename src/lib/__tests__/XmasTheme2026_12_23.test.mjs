// The launcher's Christmas theme (docs/superpowers/specs/2026-12-23-christmas-theme-design.md):
// on from 1 December 2026 to the end of 6 January 2027 by the computer's own
// clock, with a switch in Settings › General. Pure; the same on macOS and Windows.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { XMAS_PREF_KEY, readXmasPref, writeXmasPref, xmasSeasonOn } from '../xmasTheme.mjs';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

test('the season runs from 1 December to the end of 6 January, once', () => {
  assert.equal(xmasSeasonOn(new Date(2026, 10, 30, 23, 59, 59)), false);
  assert.equal(xmasSeasonOn(new Date(2026, 11, 1)), true);
  assert.equal(xmasSeasonOn(new Date(2026, 11, 25)), true);
  assert.equal(xmasSeasonOn(new Date(2027, 0, 6, 23, 59, 59)), true);
  assert.equal(xmasSeasonOn(new Date(2027, 0, 7)), false);
  // Fixed dates: it does not relabel itself next year.
  assert.equal(xmasSeasonOn(new Date(2027, 11, 24)), false);
});

test('only "off" turns it off', () => {
  for (const [stored, on] of [[null, true], ['on', true], ['', true], ['junk', true], ['off', false]]) {
    assert.equal(readXmasPref({ getItem: () => stored }), on, String(stored));
  }
});

test('the switch writes what the reader reads', () => {
  const kept = new Map();
  const storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) };
  writeXmasPref(storage, false);
  assert.equal(kept.get(XMAS_PREF_KEY), 'off');
  assert.equal(readXmasPref(storage), false);
  writeXmasPref(storage, true);
  assert.equal(readXmasPref(storage), true);
});

test('storage that throws or is missing leaves the theme on and never crashes', () => {
  const denied = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  assert.equal(readXmasPref(denied), true);
  assert.doesNotThrow(() => writeXmasPref(denied, false));
  assert.equal(readXmasPref(null), true);
  assert.doesNotThrow(() => writeXmasPref(undefined, true));
});

test('the hook looks again on focus (the last night) and on storage (the switch)', () => {
  const hook = read('hooks/useXmasTheme.ts');
  for (const event of ['focus', 'storage']) {
    assert.ok(hook.includes(`addEventListener('${event}'`), event);
    assert.ok(hook.includes(`removeEventListener('${event}'`), event);
  }
  assert.ok(hook.includes("dispatchEvent(new Event('storage'))"), 'setOn tells the launcher in the same window');
});

test('the Settings row sits just above Theme, and only in season', () => {
  const s = read('components/SettingsOverlay.tsx');
  const season = s.indexOf('{xmas.inSeason && (');
  const row = s.indexOf("{t('Christmas theme')}");
  const theme = s.indexOf("{t('Theme')}");
  const language = s.indexOf("{t('Interface language for Natively')}");
  assert.ok(season > 0 && season < row && row < theme && theme < language, `${season} ${row} ${theme} ${language}`);
  assert.equal((s.slice(season, row).match(/settings-title/g) || []).length, 1, 'the season check wraps this row, no other');
  assert.match(s.slice(row, theme), /onChange=\{\(\) => xmas\.setOn\(!xmas\.on\)\}/);
});
