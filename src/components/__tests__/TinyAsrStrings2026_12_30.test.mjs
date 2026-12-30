// Settings › Audio: the strings the TinyASR packs added are used where they
// should be and translated (2026-12-30). The family line reaches t() through a
// variable (family.note), so a search for t('...') would not find it.
//
// Run with: node --experimental-strip-types --test src/components/__tests__/TinyAsrStrings2026_12_30.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

test('the TinyASR strings are on screen and translated into all five languages', async () => {
  const table = await import(pathToFileURL(path.join(SRC, 'i18n.tinyAsr.ts')).href);
  const [note, hint] = table.TINY_ASR_EN;
  assert.equal(table.TINY_ASR_EN.length, 2);
  assert.ok(read('components/LocalWhisperModelPanel.tsx').includes(`label: 'TinyASR', note: "${note}"`));
  assert.ok(read('components/SettingsOverlay.tsx').includes(`t("${hint}")`));
  const i18n = read('i18n.tables.ts');
  for (const lang of ['RU', 'ZH', 'JA', 'ES', 'PT']) {
    const column = table[`TINY_ASR_${lang}`];
    for (const s of [note, hint]) assert.ok(column[s] && column[s] !== s, `${lang} missing: ${s}`);
    assert.match(column[note], /Telegram/);
    assert.match(i18n, new RegExp(`\\.\\.\\.TINY_ASR_${lang},`));
  }
});

test('Whisper takes every model without a family of its own, and TinyASR keeps its rows', () => {
  const src = read('components/LocalWhisperModelPanel.tsx');
  const rules = [...src.matchAll(/\{ id: '(\w+)', label: .*? test: \(n\) => (!?)(\/.+?\/i)\.test\(n\) \}/g)]
    .map(([, id, not, re]) => ({ id, test: (n) => new RegExp(re.slice(1, -2), 'i').test(n) !== (not === '!') }));
  assert.equal(rules.length, 7);
  const familyOf = (name) => rules.find((r) => r.test(name))?.id;
  assert.equal(familyOf('Tiny English'), 'whisper');
  assert.equal(familyOf('Base Multilingual'), 'whisper');
  assert.equal(familyOf('TinyASR Japanese'), 'tinyasr');
  assert.equal(familyOf('Cohere Transcribe 2'), 'cohere');
});
