// electron/services/__tests__/CalendarDropoutsAndZones2026_12_24.test.mjs
//
// Review 2026-12-24:
//   - one failed request for the list of calendars dropped every calendar but the
//     primary one, with its meetings and reminders, until the next fetch;
//   - pressing Disconnect while the sign-in was being refreshed connected again;
//   - a calendar link whose events use a time zone the feed defines itself (Outlook
//     does) was worked out from the year 1601 for every event: 500 events took
//     over 3 seconds of the main thread, about every minute;
//   - Windows time zone names the table did not know were read in this machine's
//     zone when the feed had no rules for them.
// CalendarManager runs against a stubbed electron and fetch, with the platform
// passed to init(); no request leaves the machine.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => path.join(REPO, 'dist-electron/electron/services', p);
const { readIcsCalendar } = require(dist('calendar/providers/icsParser.js'));
const { resolveTimeZoneName } = require(dist('calendar/providers/zonedTime.js'));
const MIN = 60_000;
const DAY = 86_400_000;
const tempDirs = [];
after(() => { for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true }); });

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });

/** A CalendarManager signed in to Google with a primary and a team calendar. */
function loadGoogle({ expiresIn = 3600_000 } = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-test-caldrop-'));
  tempDirs.push(userData);
  const originalLoad = Module._load;
  const originalFetch = globalThis.fetch;
  const savedSettings = globalThis.__nativelySettingsManagerV1__;
  const savedEnv = { ...process.env };
  process.env.GOOGLE_CALENDAR_CLIENT_ID = 'test-desktop-client.apps.googleusercontent.com';
  process.env.GOOGLE_CALENDAR_CLIENT_SECRET = 'test-desktop-secret';
  Module._load = function (request, ...args) {
    if (request === 'electron') {
      return {
        app: { getPath: () => userData, isPackaged: false, isReady: () => true },
        safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => b.toString().slice(4) },
        shell: { openExternal: async () => {} },
        net: {},
        Notification: class { static isSupported() { return true; } on() {} show() {} close() {} },
      };
    }
    return originalLoad.call(this, request, ...args);
  };
  globalThis.__nativelySettingsManagerV1__ = { get: () => undefined };
  const tokens = path.join(userData, 'calendar_tokens.enc');
  fs.writeFileSync(tokens, `enc:${JSON.stringify({ accessToken: 'at', refreshToken: 'rt', expiryDate: Date.now() + expiresIn, email: 'me@example.com' })}`);
  const LIST = { items: [{ id: 'me@example.com', primary: true, selected: true }, { id: 'team@group.calendar.google.com', selected: true }] };
  const net = { list: () => reply(LIST), token: () => reply({ access_token: 'at2', expires_in: 3600 }) };
  const start = Date.now() + 30 * MIN;
  const event = (id) => ({ id, iCalUID: `${id}@x`, summary: id, start: { dateTime: new Date(start).toISOString() }, end: { dateTime: new Date(start + 30 * MIN).toISOString() } });
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('oauth2.googleapis.com/token')) return net.token();
    if (u.includes('/users/me/calendarList')) return net.list();
    if (u.includes('/calendars/me%40example.com/events') || u.includes('/calendars/primary/events')) return reply({ items: [event('own')] });
    if (u.includes('/calendars/team%40group.calendar.google.com/events')) return reply({ items: [event('team')] });
    throw new Error(`unexpected fetch ${u}`);
  };
  const compiled = dist('CalendarManager.js');
  delete require.cache[require.resolve(compiled)];
  const { CalendarManager } = require(compiled);
  const cm = CalendarManager.getInstance();
  return {
    cm, net, tokens,
    restore() {
      cm.clearReminderTimers();
      Module._load = originalLoad;
      globalThis.fetch = originalFetch;
      globalThis.__nativelySettingsManagerV1__ = savedSettings;
      for (const k of ['GOOGLE_CALENDAR_CLIENT_ID', 'GOOGLE_CALENDAR_CLIENT_SECRET']) {
        if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k];
      }
      delete require.cache[require.resolve(compiled)];
    },
  };
}
const ids = (events) => events.map((e) => e.id).sort();

for (const platform of ['darwin', 'win32']) {
  test(`(${platform}) no answer for the calendar list: every calendar synced so far is still fetched`, async () => {
    const { cm, net, restore } = loadGoogle();
    try {
      cm.init(platform);
      assert.deepEqual(ids(await cm.getUpcomingEvents(true)), ['own', 'team']);
      for (const [what, answer] of [
        ['a timeout', () => { throw new Error('The operation was aborted due to timeout'); }],
        ['a server error', () => reply({ error: { status: 'UNAVAILABLE' } }, 503)],
        ['too many requests', () => reply({ error: { errors: [{ reason: 'rateLimitExceeded' }], message: 'Rate Limit Exceeded' } }, 403)],
      ]) {
        net.list = answer;
        assert.deepEqual(ids(await cm.getUpcomingEvents(true)), ['own', 'team'], what);
        assert.equal(cm.pendingReminderKeys().length, 2, `reminders after ${what}`);
      }
    } finally { restore(); }
  });
}

test('the calendar-list permission not given: the primary calendar alone, as before', async () => {
  const { cm, net, restore } = loadGoogle();
  try {
    cm.init('darwin');
    net.list = () => reply({ error: { errors: [{ reason: 'insufficientPermissions' }], message: 'Request had insufficient authentication scopes.' } }, 403);
    assert.deepEqual(ids(await cm.getUpcomingEvents(true)), ['own']);
  } finally { restore(); }
});

test('Disconnect while the sign-in is being refreshed stays disconnected', async () => {
  const { cm, net, tokens, restore } = loadGoogle({ expiresIn: 30_000 }); // due for a refresh
  try {
    cm.init('win32');
    let answer;
    net.token = () => new Promise((r) => { answer = r; });
    const fetching = cm.getUpcomingEvents(true);
    for (let i = 0; i < 50 && !answer; i++) await new Promise((r) => setImmediate(r));
    assert.ok(answer, 'the refresh is out');
    await cm.disconnect();
    answer(reply({ access_token: 'at2', expires_in: 3600 }));
    await fetching;
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(cm.getConnectionStatus().connected, false, 'it connected again');
    assert.equal(fs.existsSync(tokens), false, 'and saved the tokens again');
  } finally { restore(); }
});

const p2 = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}T${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}00`;
const part = (kind, onset, from, to, rule) => `BEGIN:${kind}\r\nDTSTART:${onset}\r\nTZOFFSETFROM:${from}\r\nTZOFFSETTO:${to}\r\n${rule ? `RRULE:${rule}\r\n` : ''}END:${kind}\r\n`;
const NEW_YORK_BY_HAND = 'BEGIN:VTIMEZONE\r\nTZID:Customized Time Zone\r\n'
  + part('STANDARD', '16010101T020000', '-0400', '-0500', 'FREQ=YEARLY;BYDAY=1SU;BYMONTH=11')
  + part('DAYLIGHT', '16010101T020000', '-0500', '-0400', 'FREQ=YEARLY;BYDAY=2SU;BYMONTH=3')
  + 'END:VTIMEZONE\r\n';
const feed = (zone, rules, starts) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${rules}${starts.map((d, i) => `BEGIN:VEVENT\r\nUID:e${i}\r\nSUMMARY:M${i}\r\nDTSTART;TZID=${zone}:${stamp(d)}\r\nDTEND;TZID=${zone}:${stamp(new Date(d.getTime() + 30 * MIN))}\r\nEND:VEVENT\r\n`).join('')}END:VCALENDAR\r\n`;

test('a time zone the feed defines gives the same times as the real one, through both changes of two years', () => {
  const from = Date.UTC(2026, 0, 1);
  const starts = Array.from({ length: 730 }, (_, i) => new Date(from + i * DAY + ((i * 7) % 24) * 60 * MIN));
  const read = (text) => readIcsCalendar(text, from - 2 * DAY, from + 732 * DAY).events.map((e) => [e.title, e.startTime, e.endTime]);
  const byHand = read(feed('Customized Time Zone', NEW_YORK_BY_HAND, starts));
  assert.equal(byHand.length, 730);
  assert.deepEqual(byHand, read(feed('America/New_York', '', starts)));
});

test('its rules are worked out once a year, not once an event', () => {
  const from = Date.UTC(2026, 11, 24);
  const starts = Array.from({ length: 1500 }, (_, i) => new Date(from - i * 12 * 60 * MIN));
  const text = feed('Customized Time Zone', NEW_YORK_BY_HAND, starts);
  const t0 = performance.now();
  readIcsCalendar(text, from, from + 7 * DAY);
  const ms = performance.now() - t0;
  // About 25 ms on this Mac; it was 9 to 11 seconds.
  assert.ok(ms < 1500, `1,500 events took ${Math.round(ms)} ms`);
});

test('a rule that ended long ago leaves its last offset in force', () => {
  const rules = 'BEGIN:VTIMEZONE\r\nTZID:Customized Time Zone\r\n'
    + part('DAYLIGHT', '20000402T020000', '+0200', '+0300', 'FREQ=YEARLY;BYDAY=1SU;BYMONTH=4;UNTIL=20140406T000000Z')
    + part('STANDARD', '20001029T030000', '+0300', '+0200', 'FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10;UNTIL=20131027T000000Z')
    + 'END:VTIMEZONE\r\n';
  const from = Date.UTC(2026, 11, 24);
  const [event] = readIcsCalendar(feed('Customized Time Zone', rules, [new Date(from + 9 * 60 * MIN)]), from, from + DAY).events;
  assert.equal(new Date(event.startTime).toISOString(), '2026-12-24T06:00:00.000Z', 'summer time (+3) stayed from 2014 on');
});

test('Windows time zone names Outlook writes are known', () => {
  for (const [name, zone] of [
    ['Egypt Standard Time', 'Africa/Cairo'],
    ['W. Central Africa Standard Time', 'Africa/Lagos'],
    ['Pacific Standard Time (Mexico)', 'America/Tijuana'],
    ['Tasmania Standard Time', 'Australia/Hobart'],
    ['Nepal Standard Time', 'Asia/Katmandu'],
    ['E. Africa Standard Time', 'Africa/Nairobi'],
    ['Eastern Standard Time', 'America/New_York'],
  ]) assert.equal(resolveTimeZoneName(name), zone);
  const src = fs.readFileSync(path.join(REPO, 'electron/services/calendar/providers/zonedTime.ts'), 'utf8');
  const table = src.slice(src.indexOf('const WINDOWS_ZONES'), src.indexOf('};', src.indexOf('const WINDOWS_ZONES')));
  const zones = [...table.matchAll(/'[^']+': '([^']+)'/g)].map((m) => m[1]);
  assert.ok(zones.length > 130);
  for (const timeZone of zones) assert.doesNotThrow(() => new Intl.DateTimeFormat('en', { timeZone }), timeZone);
});
