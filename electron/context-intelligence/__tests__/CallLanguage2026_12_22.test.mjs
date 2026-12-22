// An English call that opens with a greeting in another language keeps its answers in English.
// Text only: the same on macOS and Windows. Run: npm run build:electron && node --test electron/context-intelligence/__tests__/CallLanguage2026_12_22.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { callLanguageNote, CALL_LANGUAGE_NOTE } = await import(pathToFileURL(path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence/generation/callLanguage.js')).href);
const EN = "[INTERVIEWER]: Zdravo Amra, welcome! I'm Nikola Petrovic, engineering lead, and Jelena is with me.\n[ME]: Zdravo Nikola, zdravo Jelena. Thanks for having me.\n[INTERVIEWER]: Let's start with the ETA design. How would you work out the arrival time for a courier, and what would you do when the data is late?";
const ES = '[INTERVIEWER]: Hola Carlos, bienvenido. Soy Marta, la responsable del equipo, y con nosotros está Luis.\n[ME]: Hola Marta, hola Luis. Gracias por recibirme hoy.\n[INTERVIEWER]: Empecemos por el diseño del sistema. Cómo calcularías el tiempo de llegada de un repartidor, y qué harías cuando los datos llegan tarde?';

test('an English call with a foreign greeting gets the English note, typed or heard', () => {
  assert.equal(callLanguageNote({ question: 'write a two line thank you note to nikola and jelena', conversation: EN, heard: false }), CALL_LANGUAGE_NOTE);
  assert.equal(callLanguageNote({ question: 'What would you do when the data is late?', conversation: EN, heard: true }), CALL_LANGUAGE_NOTE);
});
test('a Spanish call, a request for another language, a translation, or too little talk gets nothing', () => {
  assert.equal(callLanguageNote({ question: 'Cómo calcularías el tiempo de llegada?', conversation: ES, heard: true }), '');
  assert.equal(callLanguageNote({ question: 'write a thank you note in Serbian', conversation: EN, heard: false }), '');
  assert.equal(callLanguageNote({ question: 'translate that for Nikola', conversation: EN, heard: false }), '');
  assert.equal(callLanguageNote({ question: 'write a thank you note', conversation: '[ME]: Hello.', heard: false }), '');
});
test('the switch turns it off', () => {
  process.env.NATIVELY_CALL_LANGUAGE = '0';
  try { assert.equal(callLanguageNote({ question: 'write a thank you note', conversation: EN, heard: false }), ''); } finally { delete process.env.NATIVELY_CALL_LANGUAGE; }
});
