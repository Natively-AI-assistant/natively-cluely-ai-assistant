// One answer in the wrong language, then six more (2026-12-20). An English residents' meeting opened with "Dzień
// dobry everyone"; the opening answer came back in Polish once, and six later answers to plain English questions were
// Polish too: the only Polish on the page was the app's own earlier suggestion. When a heard question is English and an
// earlier suggested line is not, one line says the question was asked in English. NATIVELY_LANGUAGE_DRIFT_NOTE=0 turns
// it off. Text only: the same on macOS and Windows. Run: npm run build:electron, then node --test this file.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { languageDriftNote, suggestedLineNotEnglish, LANGUAGE_DRIFT_NOTE } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);
const POLISH = 'Question heard in the meeting: Dzień dobry everyone, Dariusz Kowal from Zarząd Łyna.\nAssistant: Dzień dobry, panie Dariuszu. Dziękuję, że pan przyszedł, i panu Sikorze za przyjście. Zanim zaczniemy, chciałabym potwierdzić ofertę.\n';
const ENGLISH = 'Question heard in the meeting: How much is in the fund?\nAssistant: The repair fund stood at **PLN 61,300** on 28 February, so that is the latest figure I have.\n';
const Q = "Mr Sikora's quote has four items. If we sign in time for his discount, what does the whole roof come to, VAT included?";

describe('an earlier suggestion in another language', () => {
  test('the recorded meeting', () => {
    assert.equal(languageDriftNote(Q, true, POLISH), LANGUAGE_DRIFT_NOTE);
    assert.equal(LANGUAGE_DRIFT_NOTE, '\n(This was asked in English. An earlier suggested line in another language does not change the language to answer in.)');
  });
  test('lines read as another language', () => {
    for (const line of ['Esa pregunta es para Mariana, así que la dejo con ella.', 'God morgen, Laura. Velkommen. Før vi går i gang, kan du fortelle meg litt om bakgrunnen din.', 'Még nem döntöttem el, hogy kell-e egy hét raktározás. Attól függ, időben átadják-e a lakást.'])
      assert.ok(suggestedLineNotEnglish(line), line);
  });
});

describe('left alone', () => {
  test('English suggestions, also ones with figures, accents or code', () => {
    for (const line of ['Sign-up completion is at **61%** against a **70%** target, so we\'re nine points off.', 'Carbon dioxide is **44 grams per mole**. One carbon at 12 plus two oxygens at 16 each.', '120 farms in each group. We randomised by village, 24 villages in all.',
      '```python def second_largest(nums): largest = None second = None for n in nums: pass```', 'No, that\'s Mr Jabłoński in flat six, the top floor, at 104 metres.', 'Dzień dobry, thank you for coming. I\'m here for flat four and the roof quote.'])
      assert.equal(suggestedLineNotEnglish(line), false, line);
    assert.equal(languageDriftNote(Q, true, ENGLISH), '');
  });
  test('a question that is not English, a question with its own greeting line, a typed question, the switch', () => {
    assert.equal(languageDriftNote('Ile mamy w funduszu remontowym?', true, POLISH), '');
    assert.equal(languageDriftNote('Dzień dobry everyone, is the roofer here with us?', true, POLISH), '');
    assert.equal(languageDriftNote(Q, false, POLISH), '');
    process.env.NATIVELY_LANGUAGE_DRIFT_NOTE = '0';
    try { assert.equal(languageDriftNote(Q, true, POLISH), ''); } finally { delete process.env.NATIVELY_LANGUAGE_DRIFT_NOTE; }
  });
});
