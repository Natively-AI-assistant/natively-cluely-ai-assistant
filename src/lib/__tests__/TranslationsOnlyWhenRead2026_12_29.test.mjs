// The five translation tables are loaded by whoever reads one of them (2026-12-29). Everybody had all of them in the
// launcher and in the overlay, 9 and 6 MB, in English too, where not a word of them is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { translations } = await import('../../i18n.load.ts');
const tables = { ru: { Settings: 'Настройки' }, zh: {}, ja: {}, es: { Settings: 'Ajustes' }, pt: {} };

test('English asks for nothing', async () => {
  let asked = 0;
  const words = translations(async () => { asked++; return { TRANSLATIONS: tables }; });
  assert.equal(words.ready('en'), true);
  await words.load('en');
  assert.equal(words.say('en', 'Settings'), 'Settings');
  assert.equal(asked, 0);
});

test('another language is there once it is loaded, and loaded once', async () => {
  let asked = 0;
  const words = translations(async () => { asked++; return { TRANSLATIONS: tables }; });
  assert.equal(words.ready('ru'), false);
  assert.equal(words.say('ru', 'Settings'), 'Settings', 'never a raw key, never a throw');
  await Promise.all([words.load('ru'), words.load('ru')]); await words.load('es');
  assert.equal(asked, 1);
  assert.equal(words.ready('es'), true);
  assert.equal(words.say('ru', 'Settings'), 'Настройки');
  assert.equal(words.say('es', 'Not translated'), 'Not translated');
});

test('a file that cannot be read leaves the app in English, and is asked for again the next time', async () => {
  let asked = 0;
  const words = translations(async () => { if (++asked === 1) throw new Error('gone'); return { TRANSLATIONS: tables }; });
  await words.load('ru');
  assert.equal(words.say('ru', 'Settings'), 'Settings');
  await words.load('ru');
  assert.equal(words.say('ru', 'Settings'), 'Настройки');
});

test('no file of the interface brings the tables along; they are loaded before the first picture', () => {
  const files = fs.readdirSync(src, { recursive: true }).map(String).filter((f) => /\.(tsx?|mjs)$/.test(f) && !/__tests__|^dev[\\/]/.test(f));
  const bring = files.filter((f) => !/i18n\.tables\.ts$/.test(f) && /^import [^;]*from ['"][^'"]*i18n\.(tables|(ru|zh|ja|es|pt)\.generated2?)['"]/m.test(fs.readFileSync(path.join(src, f), 'utf8')));
  assert.deepEqual(bring, []);
  assert.match(fs.readFileSync(path.join(src, 'main.tsx'), 'utf8'), /import\('\.\/i18n'\)\.then\(async \(words\) => \{ await words\.loadStoredLanguage\(\); return words; \}\)/);
});
