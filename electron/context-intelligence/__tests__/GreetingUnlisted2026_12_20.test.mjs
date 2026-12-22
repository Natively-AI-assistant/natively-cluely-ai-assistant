// "Jó napot Zsófia, Bence from Hajdú Költöztetés. I have Lajos, our crew foreman, here with me." (2026-12-20).
//
// The line that keeps the answer in English after a greeting in another language worked from a list of greetings, and
// Hungarian was not in it: the answer came back in Hungarian in 3 of 3 recordings, and two of the three meetings then
// stayed in Hungarian to the end. The list is longer now, and an opening it does not know is read by its letters: a
// first word with a letter English does not use, followed by another word. The rest must still be English.
// NATIVELY_GREETING_LANGUAGE_BY_LETTERS=0 turns the letters rule off (the list stays).
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { greetingLanguageNote, GREETING_LANGUAGE_NOTE, FOREIGN_GREETING_RE, UNLISTED_GREETING_RE } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);
const off = (fn) => { process.env.NATIVELY_GREETING_LANGUAGE_BY_LETTERS = '0'; try { return fn(); } finally { delete process.env.NATIVELY_GREETING_LANGUAGE_BY_LETTERS; } };
const REST = ' Could you tell me where the order stands and when you would ship it from your side?';

describe('greetings now in the list', () => {
  test('each one, before an English question', () => {
    for (const g of ['Jó napot Zsófia,', 'Jo napot,', 'Jó reggelt kívánok,', 'Sziasztok,', 'Dobrý večer,', 'Dober dan,', 'Bună dimineața,', 'Kalispera,', 'Günaydın,', 'Merhaba,', 'Marhaba,', 'Boker tov,', 'Gamarjoba,', 'Barev dzez,',
      'Konbanwa,', 'Chào anh,', 'Kumusta,', 'Magandang umaga,', 'Hujambo,', 'Goeie more,', 'God morgon,', 'Hyvää päivää,', 'Tere,', 'Labas,', 'Salve,', 'Grüß Gott,', 'Bon dia,', 'Kaixo,', 'Bore da,', 'Tēnā koe,', 'Akwaaba,', 'Ayubowan,', 'Salom,', 'Mirëdita,']) {
      assert.ok(FOREIGN_GREETING_RE.test(g), g);
      assert.equal(greetingLanguageNote(g + REST, true), GREETING_LANGUAGE_NOTE, g);
      assert.equal(off(() => greetingLanguageNote(g + REST, true)), GREETING_LANGUAGE_NOTE, `${g} (list, not letters)`);
    }
  });
  test('the recorded opening', () => {
    assert.equal(greetingLanguageNote('Jó napot Zsófia, Bence from Hajdú Költöztetés. I have Lajos, our crew foreman, here with me.', true), GREETING_LANGUAGE_NOTE);
  });
});

describe('a greeting no list holds, read by its letters', () => {
  test('a first word with a letter English does not use, then another word, then English', () => {
    for (const g of ['Dzieñ dobri,', 'Şalom aleihem,', 'Ĝis revido,', 'Góðan morgun,', 'Dobré popoludnie,']) {
      assert.ok(!FOREIGN_GREETING_RE.test(g), `${g} is not in the list`);
      assert.ok(UNLISTED_GREETING_RE.test(g), g);
      assert.equal(greetingLanguageNote(g + REST, true), GREETING_LANGUAGE_NOTE, g);
      assert.equal(off(() => greetingLanguageNote(g + REST, true)), '', `${g} with the switch off`);
    }
  });
  test('the question goes on in that language: nothing', () => {
    for (const q of ['Jó napot kívánok, mikor tudnak jönni a költöztetők?', 'Ĝis revido, kiam vi venos al la oficejo morgaŭ matene?', 'Şimdi nerede olduğunu söyleyebilir misiniz, lütfen?'])
      assert.equal(greetingLanguageNote(q, true), '', q);
  });
  test('a name alone before a comma is not an opening of two words: nothing', () => {
    for (const q of ['Zsófia, are you looking forward to living there with your family?', 'Tomáš, could you tell me what you have done about the rota?']) assert.equal(greetingLanguageNote(q, true), '', q);
  });
  test('plain English, or typed: nothing', () => {
    assert.equal(greetingLanguageNote('Hello Thilini, can you see and hear me? Could you tell me about your team?', true), '');
    assert.equal(greetingLanguageNote('Good morning, what would the price be for our two sites and when could you start?', true), '');
    assert.equal(greetingLanguageNote('Jó napot Zsófia,' + REST, false), '');
  });
});
