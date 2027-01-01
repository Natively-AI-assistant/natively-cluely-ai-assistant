// The "your key was refused" overlay banner is translated (2026-12-02). The
// table is checked against the strings the copy module passes to t(), so a
// sentence added there without a row fails here instead of showing English in
// a Japanese overlay. Pure; the same on macOS and Windows.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OWN_KEY_REFUSED_EN, OWN_KEY_REFUSED_ES, OWN_KEY_REFUSED_PT, OWN_KEY_REFUSED_JA, OWN_KEY_REFUSED_RU, OWN_KEY_REFUSED_ZH } from '../../i18n.ownKeyRefused.ts';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(dirname, '../..');
const copy = fs.readFileSync(path.join(SRC, 'components/overlay/ownKeyRefusedCopy.mjs'), 'utf8');
const TABLES = { ru: OWN_KEY_REFUSED_RU, zh: OWN_KEY_REFUSED_ZH, ja: OWN_KEY_REFUSED_JA, es: OWN_KEY_REFUSED_ES, pt: OWN_KEY_REFUSED_PT };

// 'AI Providers' (the button) is the Settings tab name, already in every dictionary.
const used = [...new Set([...copy.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'\s*\)/g)].map((m) => m[1].replace(/\\'/g, "'")))]
  .filter((s) => s !== 'AI Providers');

test('the copy module passes its sentences through t()', () => {
  assert.equal(used.length, 4, `found ${used.length} strings: the scan is broken or the copy changed`);
});

test('every sentence has a row in every language, with its placeholder and the name kept', () => {
  assert.deepEqual([...OWN_KEY_REFUSED_EN].sort(), [...used].sort());
  for (const [lang, table] of Object.entries(TABLES)) {
    assert.deepEqual(Object.keys(table).sort(), [...used].sort(), lang);
    for (const s of used) {
      assert.ok(table[s].trim().length > 0, `${lang}: "${s}" is empty`);
      assert.notEqual(table[s], s, `${lang}: "${s}" was left in English`);
      if (s.includes('{{provider}}')) assert.ok(table[s].includes('{{provider}}'), `${lang}: "${s}" lost {{provider}}`);
      if (s.includes('Natively')) assert.ok(table[s].includes('Natively'), `${lang}: "${s}" lost the name`);
    }
  }
});

test('the tables are part of the app dictionary', () => {
  const dict = fs.readFileSync(path.join(SRC, 'i18n.tables.ts'), 'utf8');
  for (const lang of ['RU', 'ZH', 'JA', 'ES', 'PT']) assert.ok(dict.includes(`...OWN_KEY_REFUSED_${lang},`), lang);
});
