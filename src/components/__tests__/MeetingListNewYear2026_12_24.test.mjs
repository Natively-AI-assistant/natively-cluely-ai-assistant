// The launcher's day headings have no year ("Wed, Dec 30"). The list was put in order by
// reading them back as dates, which all fall in one year: every January, last December
// stood above the new meetings (2026-12-24).

import test from 'node:test';
import assert from 'node:assert/strict';
import { bundle, start } from './mountInFakeDom.mjs';

test('in January the newest meetings stand on top, above those of December', async () => {
  const at = (...day) => new Date(...day, 12).toISOString();
  const meeting = (id, date) => ({ id, title: id, date, duration: '10:00', summary: '' });
  const meetings = [
    meeting('today', at(2027, 0, 5)), meeting('yesterday', at(2027, 0, 4)), meeting('new year', at(2027, 0, 2)),
    meeting('last of december', at(2026, 11, 30)), meeting('december', at(2026, 11, 12)), meeting('november', at(2026, 10, 20)),
  ];
  const code = await bundle(`export { default as Launcher } from './src/components/Launcher';`);
  const app = start(code, { now: new Date(2027, 0, 5, 15).getTime(), api: { getRecentMeetings: async () => meetings } });
  await app.show('Launcher', { onStartMeeting() {}, onOpenSettings() {} });
  await app.pass(200);
  const days = app.all('h3').map((h) => h.textContent).filter((text) => /^(Today|Yesterday|\w{3}, \w{3} \d+)$/.test(text));
  assert.deepEqual(days, ['Today', 'Yesterday', 'Sat, Jan 2', 'Wed, Dec 30', 'Sat, Dec 12', 'Fri, Nov 20']);
  await app.close();
});
