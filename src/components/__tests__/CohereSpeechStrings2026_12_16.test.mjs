// Settings › Audio › Local Models: the strings the Cohere Transcribe models
// added are translated (2026-12-16). They shipped on the branch in English
// only, so Russian, Chinese, Japanese, Spanish and Portuguese showed the "One
// copy for both channels" row and the family line in English. The family line
// reaches t() through a variable (family.note), so it is read from the family
// table, not only from t('...') literals.
//
// Renderer source and a translation table: nothing here depends on the
// operating system.
//
// Run with: node --experimental-strip-types --test src/components/__tests__/CohereSpeechStrings2026_12_16.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

test('every string of the shared-copy row and the Cohere family line is translated, and the table has no leftover rows', async () => {
  const src = read('components/LocalWhisperModelPanel.tsx');

  // The row: from its condition to the end of the Speech Engine card.
  const start = src.indexOf('{showCohereShared && (');
  const end = src.indexOf("t('Model Library')", start);
  assert.ok(start > 0 && end > start, 'the shared-copy row is in the panel');
  const row = src.slice(start, end);
  const literals = [...row.matchAll(/\bt\((['"])((?:(?!\1)[^\\]|\\.)+)\1\)/g)].map((m) => m[2].replace(/\\'/g, "'"));
  assert.ok(literals.includes('One copy for both channels'));

  // The family line: the note of the family whose id is 'cohere', shown through t(family.note).
  const family = src.match(/\{ id: 'cohere', label: '[^']+', note: '([^']+)'/);
  assert.ok(family, 'the Cohere family has a note');
  assert.match(src, /t\(family\.note\)/, 'family notes go through t()');

  const used = [...new Set([...literals, family[1]])];
  assert.equal(used.length, 4, `found ${used.length} strings: ${used.join(' | ')}`);

  const table = await import(pathToFileURL(path.join(SRC, 'i18n.cohereSpeech.ts')).href);
  const rows = new Set(table.COHERE_SPEECH_EN);
  for (const s of used) assert.ok(rows.has(s), `no translation row for: ${s}`);
  for (const r of rows) assert.ok(used.includes(r), `leftover row: ${r}`);
  const i18n = read('i18n.tables.ts');
  for (const lang of ['RU', 'ZH', 'JA', 'ES', 'PT']) {
    const column = table[`COHERE_SPEECH_${lang}`];
    for (const s of used) assert.ok(column[s] && column[s] !== s, `${lang} missing: ${s}`);
    assert.match(i18n, new RegExp(`\\.\\.\\.COHERE_SPEECH_${lang},`));
  }
});

test('what must not be translated is kept: the variable name, the model name and the figures', async () => {
  const table = await import(pathToFileURL(path.join(SRC, 'i18n.cohereSpeech.ts')).href);
  for (const lang of ['RU', 'ZH', 'JA', 'ES', 'PT']) {
    const column = table[`COHERE_SPEECH_${lang}`];
    assert.match(column['Set by the NATIVELY_COHERE_SHARED_WORKER environment variable'], /NATIVELY_COHERE_SHARED_WORKER/, lang);
    const description = Object.entries(column).find(([en]) => en.startsWith('Microphone and system audio share'))[1];
    assert.match(description, /Nano/, `${lang}: the model name`);
    assert.match(description, /0[.,]5/, `${lang}: 0.5 GB`);
    assert.match(description, /1\s?(GB|ГБ)/, `${lang}: 1 GB`);
    assert.match(column['14 languages with auto detect. Nano is the faster of the two'], /14/, lang);
  }
});
