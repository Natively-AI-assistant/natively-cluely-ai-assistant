// The "What's stopping you?" card is translated (2026-12-04). The table is
// checked against the strings the card passes to t() and its answer labels,
// so a sentence added there without a row fails here instead of showing
// English in a Japanese launcher. Pure; the same on macOS and Windows.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PURCHASE_REASON_EN, PURCHASE_REASON_ES, PURCHASE_REASON_PT, PURCHASE_REASON_JA, PURCHASE_REASON_RU, PURCHASE_REASON_ZH } from '../../i18n.purchaseReason.ts';
import { PURCHASE_REASON_ANSWERS } from '../cards/purchaseReason.mjs';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(dirname, '../..');
const card = fs.readFileSync(path.join(SRC, 'components/onboarding/PurchaseReasonToaster.tsx'), 'utf8');
const TABLES = { ru: PURCHASE_REASON_RU, zh: PURCHASE_REASON_ZH, ja: PURCHASE_REASON_JA, es: PURCHASE_REASON_ES, pt: PURCHASE_REASON_PT };

// 'Not now' and 'Close' are already in every dictionary; their wording stands.
const ALREADY = ['Not now', 'Close'];
const literals = [...card.matchAll(/\bt\(\s*(['"])((?:(?!\1)[^\\]|\\.)*)\1\s*\)/g)].map((m) => m[2].replace(/\\(['"])/g, '$1'));
const used = [...new Set([...literals, ...PURCHASE_REASON_ANSWERS.map((a) => a.label)])].filter((s) => !ALREADY.includes(s));

test('the card passes its words and its answer labels through t()', () => {
  assert.equal(literals.length, 6, `found ${literals.length} literal strings: the scan is broken or the card changed`);
  assert.match(card, /label=\{t\(label\)\}/, 'the answer labels go through t()');
  assert.equal(used.length, 12);
});

test('every string has a row in every language', () => {
  assert.deepEqual([...PURCHASE_REASON_EN].sort(), [...used].sort());
  for (const [lang, table] of Object.entries(TABLES)) {
    assert.deepEqual(Object.keys(table).sort(), [...used].sort(), lang);
    for (const s of used) {
      assert.ok(table[s].trim().length > 0, `${lang}: "${s}" is empty`);
      assert.notEqual(table[s], s, `${lang}: "${s}" was left in English`);
    }
  }
});

test('the strings already translated elsewhere really are, in every language', () => {
  const dict = ['i18n.tables.ts', 'i18n.ru.generated2.ts', 'i18n.zh.generated.ts', 'i18n.ja.generated.ts', 'i18n.es.generated.ts']
    .map((f) => fs.readFileSync(path.join(SRC, f), 'utf8')).join('\n');
  for (const s of ALREADY) assert.ok(new RegExp(`['"]${s}['"]\\s*:`).test(dict), s);
});

test('the tables are part of the app dictionary', () => {
  const dict = fs.readFileSync(path.join(SRC, 'i18n.tables.ts'), 'utf8');
  for (const lang of ['RU', 'ZH', 'JA', 'ES', 'PT']) assert.ok(dict.includes(`...PURCHASE_REASON_${lang},`), lang);
});

test('house rules: no dash and no emoji in the English copy', () => {
  for (const s of used) {
    assert.ok(!/[–—]| - /.test(s), `"${s}" has a dash`);
    assert.ok(!/\p{Extended_Pictographic}/u.test(s), `"${s}" has an emoji`);
  }
});
