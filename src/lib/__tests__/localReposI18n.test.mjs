// Settings > Retrieval > Local Git folders is translated. The table is checked against the strings the panel passes
// to t(), so a sentence added there without a row fails here instead of showing English in a Japanese app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCAL_REPOS_EN, LOCAL_REPOS_ES, LOCAL_REPOS_JA, LOCAL_REPOS_PT, LOCAL_REPOS_RU, LOCAL_REPOS_ZH } from '../../i18n.localRepos.ts';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const panel = fs.readFileSync(path.join(SRC, 'components/settings/LocalRepositoriesSettings.tsx'), 'utf8');
const TABLES = { RU: LOCAL_REPOS_RU, ZH: LOCAL_REPOS_ZH, JA: LOCAL_REPOS_JA, ES: LOCAL_REPOS_ES, PT: LOCAL_REPOS_PT };
const meeting = fs.readFileSync(path.join(SRC, 'components/MeetingDetails.tsx'), 'utf8');
const between = (from, to) => panel.slice(panel.indexOf(from), panel.indexOf(to, panel.indexOf(from)));
const used = [...new Set([
  ...[...panel.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1]),
  ...[...between('const PROBLEMS', '};').matchAll(/: '((?:[^'\\]|\\.)*)',/g)].map((m) => m[1]),
  ...[...between('const GOOD_TO_KNOW', '];').matchAll(/^\s*'((?:[^'\\]|\\.)*)',$/gm)].map((m) => m[1]),
  ...[...meeting.matchAll(/\bt\('([^']*local folders[^']*)'\)/g)].map((m) => m[1]),
])];
const slots = (s) => (s.match(/\{\w+\}/g) ?? []).sort();

test('every string has a row in every language, with the same names left to fill in', () => {
  assert.ok(used.length >= 18, `found ${used.length}: the scan is broken or the panel changed`);
  assert.deepEqual([...LOCAL_REPOS_EN].sort(), [...used].sort());
  for (const [lang, table] of Object.entries(TABLES)) {
    for (const s of used) {
      assert.ok(table[s]?.trim(), `${lang}: "${s}" is empty`);
      assert.notEqual(table[s], s, `${lang}: "${s}" was left in English`);
      assert.deepEqual(slots(table[s]), slots(s), `${lang}: "${s}"`);
    }
  }
});

test('the tables are part of the app dictionary', () => {
  const dict = fs.readFileSync(path.join(SRC, 'i18n.tsx'), 'utf8');
  for (const lang of Object.keys(TABLES)) assert.ok(dict.includes(`...LOCAL_REPOS_${lang},`), lang);
});

test('house rules: no dash and no emoji in the English copy', () => {
  for (const s of used) {
    assert.ok(!/[–—]| - /.test(s), `"${s}" has a dash`);
    assert.ok(!/\p{Extended_Pictographic}/u.test(s), `"${s}" has an emoji`);
  }
});
