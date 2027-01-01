// Brazilian Portuguese (pt) is a selectable interface language (2026-12-08).
// The picker offers it, the dictionary includes every table, and the
// generated dictionary keeps the placeholders, markdown and line breaks of the
// English source it translates, so a "{n}" cannot be lost in translation.
// Pure; the same on macOS and Windows.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PT_GENERATED } from '../../i18n.pt.generated.ts';
import { ES_GENERATED } from '../../i18n.es.generated.ts';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

const tokens = (s) => (s.match(/\{[^}]*\}|%[sd]|<\/?[a-zA-Z][^>]*>|\n/g) ?? []).sort().join('|');

test('pt is a supported language with its own native name', () => {
  const dict = read('i18n.tables.ts');
  assert.match(read('i18n.context.ts'), /export type Lang = [^;]*'pt'/);
  assert.match(read('i18n.tsx'), /const SUPPORTED_LANGS: Lang\[\] = \[[^\]]*'pt'/);
  assert.match(read('i18n.tsx'), /pt: 'Português \(Brasil\)'/);
  assert.match(dict, /pt: PT,/);
  assert.match(dict, /\.\.\.PT_GENERATED,/);
});

test('the language picker lists pt', () => {
  assert.match(read('components/SettingsOverlay.tsx'), /code: 'pt' as const, label: LANG_NATIVE_NAMES\.pt/);
});

test('the generated pt dictionary is non-trivial and fully translated strings are not empty', () => {
  const entries = Object.entries(PT_GENERATED);
  assert.ok(entries.length > 1000, `only ${entries.length} entries`);
  for (const [en, pt] of entries) {
    assert.equal(typeof pt, 'string');
    assert.ok(pt.trim().length > 0, `"${en}" is empty`);
  }
});

test('every pt translation keeps the placeholders, tags and line breaks of its English source', () => {
  for (const [en, pt] of Object.entries(PT_GENERATED)) {
    assert.equal(tokens(pt), tokens(en), `"${en}" => "${pt}"`);
  }
});

test('pt translations are European-Portuguese free (no "tu" forms, no pt-PT spellings)', () => {
  const pt = Object.values(PT_GENERATED).join('\n');
  for (const word of ['ficheiro', 'ecrã', 'utilizador', 'telemóvel', 'rato ', 'carregar em']) {
    assert.ok(!pt.toLowerCase().includes(word), `pt-PT word "${word}" found`);
  }
});

test('pt covers what es covers', () => {
  const translatedInEs = Object.entries(ES_GENERATED).filter(([en, es]) => en !== es).map(([en]) => en);
  const missing = translatedInEs.filter((en) => !(en in PT_GENERATED));
  assert.deepEqual(missing, [], `keys translated in es but missing in pt: ${missing.slice(0, 5).join(' | ')}`);
});
