// "Buenos días, everyone is on. Daniela, the shoot plan is yours." (2026-12-20).
//
// The line that keeps the answer in English after a greeting in another language asked for three different small
// English words in what follows. This opening has nine words and only "the" among them, so no line was given: the
// opening answer came back in Spanish in 2 of 2 recordings, and one of the two meetings stayed in Spanish for 11 of
// its 19 answers. A short sentence has few small words, so more words that only English has count, and two different
// ones are enough. NATIVELY_GREETING_LANGUAGE_SHORT=0 goes back to three of the first list.
// Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { greetingLanguageNote, GREETING_LANGUAGE_NOTE } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);
const off = (fn) => { process.env.NATIVELY_GREETING_LANGUAGE_SHORT = '0'; try { return fn(); } finally { delete process.env.NATIVELY_GREETING_LANGUAGE_SHORT; } };

describe('a short English opening after a greeting in another language', () => {
  test('the recorded opening', () => {
    const q = 'Buenos días, everyone is on. Daniela, the shoot plan is yours.';
    assert.equal(greetingLanguageNote(q, true), GREETING_LANGUAGE_NOTE);
    assert.equal(off(() => greetingLanguageNote(q, true)), '', 'switch off: as before');
  });
  test('other short openings', () => {
    for (const q of ['Buenos días everyone, shall we start?', 'Bonjour, can everyone hear me?', 'Guten Morgen, welcome everybody.', 'Dzień dobry, good to see you.', 'Hola, ready when you are.', 'Namaste, shall we begin with the budget?', 'Goedemorgen Elif, can you hear us?'])
      assert.equal(greetingLanguageNote(q, true), GREETING_LANGUAGE_NOTE, q);
  });
  test('a question that goes on in the greeting\'s language gets nothing', () => {
    for (const q of ['Buenos días, ¿me puede decir cuándo llega el pedido?', 'Buenos días a todos, vamos a empezar con el plan de rodaje.', 'Bonjour, est-ce que tout le monde est là ?', 'Guten Morgen, können wir mit dem Budget anfangen?', 'Hola Daniela, ¿ya tienes el plan?', 'Buenos días, Daniela.'])
      assert.equal(greetingLanguageNote(q, true), '', q);
  });
  test('one English-looking word is not enough, and a typed question gets nothing', () => {
    assert.equal(greetingLanguageNote('Hola, start?', true), '');
    assert.equal(greetingLanguageNote('Buenos días, everyone is on. Daniela, the shoot plan is yours.', false), '');
  });
});
