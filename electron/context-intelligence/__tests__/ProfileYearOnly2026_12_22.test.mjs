// A résumé that says "2020 to now" comes back from the reader as "2020-01": the answer then said "since January 2020".
// Text only: the same on macOS and Windows. Run: npm run build:electron && node --test electron/context-intelligence/__tests__/ProfileYearOnly2026_12_22.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { renderProfileSections } = await import(pathToFileURL(path.resolve(process.cwd(), 'dist-electron/electron/context-intelligence/retrieval/profile-retrieval-port.js')).href);
const resume = {
  identity: { name: 'Dilnoza Rakhimova', summary: 'Process engineer.' },
  experience: [
    { company: 'Bozsuv Water Works', role: 'Process Engineer', start_date: '2020-01', end_date: null, bullets: ['Cut coagulant use.'] },
    { company: 'Bozsuv Water Works', role: 'Laboratory Analyst', start_date: '2016-01', end_date: '2020-01', bullets: [] },
    { company: 'Other Co', role: 'Intern', start_date: '2015-06', end_date: '2015-09', bullets: [] },
  ],
  education: [{ institution: 'Tashkent University', degree: 'BSc', start_date: '2011-01', end_date: '2015-01' }],
};
const render = () => renderProfileSections('resume', resume).map((s) => s.text).join('\n');

test('a month-01 date is shown as the year alone, in the history and the index', () => {
  const t = render();
  assert.match(t, /Process Engineer at Bozsuv Water Works \(2020\)/);
  assert.match(t, /Laboratory Analyst at Bozsuv Water Works \(2016 to 2020\)/);
  assert.doesNotMatch(t, /2020-01|2016-01|2011-01/);
});
test('a real month other than January is kept', () => {
  assert.match(render(), /Intern at Other Co \(2015-06 to 2015-09\)/);
});
test('the switch keeps the stored month', () => {
  process.env.NATIVELY_PROFILE_YEAR_ONLY_JAN = '0';
  try { assert.match(render(), /\(2020-01\)/); } finally { delete process.env.NATIVELY_PROFILE_YEAR_ONLY_JAN; }
});
