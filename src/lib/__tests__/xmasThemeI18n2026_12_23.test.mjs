// The Christmas theme's Settings row is translated (2026-12-23). The table is
// checked against the row's own strings, so a changed sentence without a row
// fails here instead of showing English in a Japanese app. Pure; the same on
// macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { XMAS_THEME_EN, XMAS_THEME_ES, XMAS_THEME_JA, XMAS_THEME_PT, XMAS_THEME_RU, XMAS_THEME_ZH } from '../../i18n.xmasTheme.ts';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TABLES = { ru: XMAS_THEME_RU, zh: XMAS_THEME_ZH, ja: XMAS_THEME_JA, es: XMAS_THEME_ES, pt: XMAS_THEME_PT };
const settings = fs.readFileSync(path.join(SRC, 'components/SettingsOverlay.tsx'), 'utf8');
const block = settings.slice(settings.indexOf('{xmas.inSeason && ('), settings.indexOf('{/* Language */}'));
const used = [...new Set([...block.matchAll(/\bt\('((?:[^'\\]|\\.)*)'\)/g)].map((m) => m[1]))];

test('every string in the row is translated in every language', () => {
  assert.equal(used.length, 2, `found ${used.length} strings: the scan is broken or the row changed`);
  assert.deepEqual([...XMAS_THEME_EN].sort(), [...used].sort());
  for (const [lang, table] of Object.entries(TABLES)) {
    for (const s of used) {
      assert.ok(table[s]?.trim(), `${lang}: "${s}" is empty`);
      assert.notEqual(table[s], s, `${lang}: "${s}" was left in English`);
    }
  }
});

test('the tables are part of the app dictionary', () => {
  const dict = fs.readFileSync(path.join(SRC, 'i18n.tables.ts'), 'utf8');
  for (const lang of ['RU', 'ZH', 'JA', 'ES', 'PT']) assert.ok(dict.includes(`...XMAS_THEME_${lang},`), lang);
});

test('house rules: no dash and no emoji in the English copy', () => {
  for (const s of used) {
    assert.ok(!/[–—]| - /.test(s), `"${s}" has a dash`);
    assert.ok(!/\p{Extended_Pictographic}/u.test(s), `"${s}" has an emoji`);
  }
});
