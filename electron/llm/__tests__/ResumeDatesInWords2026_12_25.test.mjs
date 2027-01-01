// The dates of a résumé in words (2026-12-25).
//
// "Dez 2019" to "Mai 2021" was read as January to January and given to the model as a computed
// "2 years and 1 month" to say in the interview; it is 1 year and 6 months. A role whose end could
// not be read counted as going on until today, and a total left out the roles it could not read.
// The model gets a number only when it is exact, and the dates themselves in any case.
//
// No platform branch. Run: npm run build:electron && node --test electron/llm/__tests__/ResumeDatesInWords2026_12_25.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const load = (rel) => require(path.resolve(import.meta.dirname, '../../../dist-electron/electron', rel));
const { resumeMonth, resumePeriod } = load('utils/resumeDates.js');
const { selectManualProfileEvidence } = load('llm/manualProfileIntelligence.js');
const at = (y, m) => y * 12 + m - 1;

test('the months of the languages résumés here are written in', () => {
  // Written the way the computer itself writes them, short and long.
  for (const language of ['en', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'sv', 'da', 'nb', 'fi']) for (const style of ['short', 'long']) for (let m = 1; m <= 12; m++) {
    const text = new Intl.DateTimeFormat(language, { month: style, year: 'numeric', timeZone: 'UTC' }).format(Date.UTC(2019, m - 1, 15));
    for (const raw of [text, text.toUpperCase(), text.normalize('NFD').normalize('NFC')]) assert.equal(resumeMonth(raw, true), at(2019, m), `${language}: ${raw}`);
  }
  for (const [raw, m] of [['2019年3月', 3], ['2019年 12月', 12], ['2019년 3월', 3], ['2019. 3', 3], ['Sept. 2019', 9], ['1er août 2019', 8]]) assert.equal(resumeMonth(raw, true), at(2019, m), raw);
});

test('"2019-20" is a school year, not the twentieth month: its year counts, and no exact number is said (2026-12-27)', () => {
  assert.equal(resumeMonth('2019-20'), at(2019, 1));
  assert.equal(resumeMonth('2019-20', true), null);
  assert.deepEqual(resumePeriod('2019-20', '2023-05'), { from: at(2019, 1), to: at(2023, 5) });
  assert.equal(resumeMonth('2019-12'), at(2019, 12));
  assert.equal(resumeMonth('2012-13'), at(2012, 1));
  assert.equal(resumeMonth('2019-13'), null, 'no month and no school year');
});

test('a word that is no month gives no month: the year for a total, nothing for a number that is said', () => {
  for (const raw of ['2019', 'Summer 2019', 'Fall 2019', 'Q3 2019', 'since 2019', 'seit 2019', 'desde 2019', 'fin des années 2019', 'depuis 2019', 'dal 2019', 'Anfang 2019', 'Début 2019', 'Mitte 2019', 'Ende 2019', 'approx. 2019', 'around 2019', 'mid 2019', 'Autumn 2019', 'Automne 2019', 'Otoño 2019', 'Herbst 2019', 'Eylül 2019', 'grudzień 2019', 'июнь 2019']) {
    assert.equal(resumeMonth(raw), at(2019, 1), raw);
    assert.equal(resumeMonth(raw, true), null, raw);
  }
});

test('a role that goes on says so in many words; "until 2021" does not', () => {
  const now = new Date(2026, 11, 25);
  for (const end of ['Present', 'current', 'Currently', 'to present', 'until now', 'till date', 'to date', 'heute', 'bis heute', 'laufend', 'présent', "aujourd'hui", "jusqu'à aujourd'hui", 'en cours', 'presente', 'actualidad', 'hasta la fecha', 'oggi', 'in corso', 'atual', 'até o momento', 'heden', '至今', '現在', '현재']) assert.deepEqual(resumePeriod('2024-12', end, now, true), { from: at(2024, 12), to: at(2026, 12) }, end);
  for (const end of ['until 2021', 'bis 2021', 'hasta 2021', 'até 2021', 'unknown']) assert.equal(resumePeriod('2019-12', end, now, true), null, end);
});

const roles = (...list) => ({ identity: { name: 'Jane Doe' }, experience: list.map(([company, start_date, end_date]) => ({ company, role: 'Engineer', start_date, end_date, bullets: ['did things'] })), skills: {}, projects: [], education: [] });
const computed = (question, profile) => (selectManualProfileEvidence({ question, profile, source: 'manual_input' })?.items ?? []).filter((i) => /duration_text$/.test(i.field)).map((i) => i.value);
const NORTHWIND = ['Northwind', '2022-01', '2023-12'];

test('how long, in total, and the gap: right in German too', () => {
  const profile = roles(['Contoso', 'Dez 2019', 'Mai 2021'], NORTHWIND);
  assert.deepEqual(computed('How long were you at Contoso?', profile), ['1 year and 6 months']);
  assert.deepEqual(computed("What's your total experience?", profile), ['3 years and 6 months']);
  assert.deepEqual(computed('What is the gap between Contoso and Northwind?', profile), ['7 months']);
});

test('no number where a month is not known, and none that leaves a role out', () => {
  for (const dates of [['2018', '2020'], ['Summer 2019', 'Fall 2020'], ['grudzień 2019', 'maj 2021'], ['2019-03', 'grudzień 2021'], ['2019-03', 'unknown']]) {
    const profile = roles(['Contoso', ...dates], NORTHWIND);
    assert.deepEqual(computed('How long were you at Contoso?', profile), [], dates.join());
    assert.deepEqual(computed("What's your total experience?", profile), [], dates.join());
    assert.deepEqual(computed('What is the gap between Contoso and Northwind?', profile), [], dates.join());
    assert.deepEqual(computed('How long were you at Northwind?', profile), ['2 years'], 'the other role still has its number');
  }
  // Two roles that can be read, both named: a third one without a month does not matter.
  const three = roles(['Fabrikam', '2015', '2016'], ['Contoso', '2019-12', '2021-05'], NORTHWIND);
  assert.deepEqual(computed('What is the gap between Contoso and Northwind?', three), ['7 months']);
  assert.deepEqual(computed('What is the gap between Fabrikam and Northwind?', three), []);
});
