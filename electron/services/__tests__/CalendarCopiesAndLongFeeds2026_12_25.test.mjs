// Calendars, 2026-12-25.
//
// 1. One invite on two Google calendars that write their times in different time zones,
//    or in two accounts of Apple Calendar, was two meetings: listed twice, reminded
//    twice, and a meeting started at that time belonged to neither ("ambiguous").
// 2. A calendar link with more than 5,000 events, oldest first as most feeds are,
//    listed nothing to come and gave no reminder: the old ones used up the limit.
//
// The real CalendarManager, EventKit mapping and feed reader with a stand-in electron and
// fetch, the platform passed to init(); no request leaves the machine.
//
// Run: npm run build:electron && node --test electron/services/__tests__/CalendarCopiesAndLongFeeds2026_12_25.test.mjs

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dist = (p) => path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/services', p);
const { mapEventKitEvents } = require(dist('calendar/providers/appleEventKit.js'));
const { readIcsCalendar } = require(dist('calendar/providers/icsParser.js'));
const { matchEventForSession } = require(dist('calendar/calendarSessionMatch.js'));
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

/** An instant as a calendar in this zone writes it. */
const written = (ms, offsetHours) => {
  const sign = offsetHours < 0 ? '-' : '+';
  const abs = Math.abs(offsetHours);
  const zone = `${sign}${String(Math.floor(abs)).padStart(2, '0')}:${String((abs % 1) * 60).padStart(2, '0')}`;
  return `${new Date(ms + offsetHours * HOUR).toISOString().slice(0, 19)}${zone}`;
};

/** Google with one calendar per offset; `items(i)` are its events. */
async function googleEvents(platform, count, items) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-test-calcopies-'));
  dirs.push(userData);
  const load = Module._load;
  const { fetch } = globalThis;
  const settings = globalThis.__nativelySettingsManagerV1__;
  const env = { id: process.env.GOOGLE_CALENDAR_CLIENT_ID, secret: process.env.GOOGLE_CALENDAR_CLIENT_SECRET };
  process.env.GOOGLE_CALENDAR_CLIENT_ID = 'test-desktop-client.apps.googleusercontent.com';
  process.env.GOOGLE_CALENDAR_CLIENT_SECRET = 'test-desktop-secret';
  globalThis.__nativelySettingsManagerV1__ = { get: () => undefined };
  Module._load = function (request, ...args) {
    if (request !== 'electron') return load.call(this, request, ...args);
    return {
      app: { getPath: () => userData, isPackaged: false, isReady: () => true },
      safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => b.toString().slice(4) },
      shell: { openExternal: async () => {} },
      net: {},
      Notification: class { static isSupported() { return true; } on() {} show() {} close() {} },
    };
  };
  fs.writeFileSync(path.join(userData, 'calendar_tokens.enc'), `enc:${JSON.stringify({ accessToken: 'at', refreshToken: 'rt', expiryDate: Date.now() + HOUR, email: 'me@example.com' })}`);
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/calendarList')) return new Response(JSON.stringify({ items: Array.from({ length: count }, (_, i) => ({ id: `cal${i}`, primary: i === 0, selected: true })) }));
    const i = Number(/calendars\/cal(\d)\/events/.exec(u)?.[1] ?? -1);
    if (i < 0) throw new Error(`unexpected request ${u}`);
    return new Response(JSON.stringify({ items: items(i) }));
  };
  const compiled = dist('CalendarManager.js');
  delete require.cache[require.resolve(compiled)];
  let cm;
  try {
    cm = require(compiled).CalendarManager.getInstance();
    cm.init(platform);
    const events = await cm.getUpcomingEvents(true);
    return { events, reminders: cm.pendingReminderKeys().length };
  } finally {
    cm?.clearReminderTimers?.();
    Module._load = load;
    globalThis.fetch = fetch;
    globalThis.__nativelySettingsManagerV1__ = settings;
    for (const [name, value] of [['GOOGLE_CALENDAR_CLIENT_ID', env.id], ['GOOGLE_CALENDAR_CLIENT_SECRET', env.secret]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    delete require.cache[require.resolve(compiled)];
  }
}

const nextHour = Math.ceil(Date.now() / HOUR) * HOUR + HOUR;

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: one invite on two Google calendars in different time zones is one meeting`, async () => {
    const offsets = [5.5, -5];
    const { events, reminders } = await googleEvents(platform, 2, (i) => [{
      id: 'evt1', iCalUID: 'evt1@google.com', summary: 'Interview',
      start: { dateTime: written(nextHour, offsets[i]) }, end: { dateTime: written(nextHour + HOUR, offsets[i]) },
    }]);
    assert.deepEqual([events.length, reminders], [1, 1]);
    assert.equal(events[0].startTime, written(nextHour, 5.5), 'the primary calendar\'s copy');
    assert.equal(matchEventForSession(events, nextHour).kind, 'linked');
  });

  test(`${platform}: two occurrences of a series, and two meetings at one time, stay two`, async () => {
    const at = (id, uid, ms) => ({ id, iCalUID: uid, summary: id, start: { dateTime: written(ms, 1) }, end: { dateTime: written(ms + HOUR, 1) } });
    const { events } = await googleEvents(platform, 1, () => [at('a1', 'a', nextHour), at('a2', 'a', nextHour + 2 * HOUR), at('b', 'b', nextHour)]);
    assert.deepEqual(events.map((e) => e.id).sort(), ['a1', 'a2', 'b']);
  });
}

const eventKit = (account, over = {}) => ({
  eventIdentifier: `${account}:evt1`, externalId: 'evt1@google.com', title: 'Interview', startMs: nextHour, endMs: nextHour + HOUR,
  occurrenceMs: nextHour, isAllDay: false, status: 1, hasRecurrence: false, isDetached: false, ...over,
});
const answered = (status) => ({ attendees: [{ name: 'Me', url: 'mailto:me@example.com', status, kind: 1, isCurrentUser: true }] });

test('Apple Calendar: one invite in two accounts is one meeting', () => {
  const events = mapEventKitEvents([eventKit('icloud'), eventKit('exchange')]);
  assert.deepEqual(events.map((e) => e.id), ['apple:icloud:evt1']);
  assert.equal(matchEventForSession(events, nextHour).kind, 'linked');
});

test('Apple Calendar: declined in one account and accepted in the other, the accepted copy counts', () => {
  for (const copies of [[eventKit('a', answered(3)), eventKit('b', answered(2))], [eventKit('b', answered(2)), eventKit('a', answered(3))]]) {
    assert.deepEqual(mapEventKitEvents(copies).map((e) => [e.id, e.selfResponse]), [['apple:b:evt1', 'accepted']]);
  }
});

test('Apple Calendar: occurrences of a series, meetings at one time and events without a UID stay apart', () => {
  const later = { startMs: nextHour + DAY, endMs: nextHour + DAY + HOUR, occurrenceMs: nextHour + DAY };
  const events = mapEventKitEvents([
    eventKit('s', { hasRecurrence: true }), eventKit('s', { hasRecurrence: true, ...later }),
    eventKit('x', { externalId: 'other' }), eventKit('y', { externalId: null }), eventKit('z', { externalId: null }),
  ]);
  assert.equal(events.length, 5);
});

const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
const vevent = (uid, start, extra = [], end = start + HOUR) => ['BEGIN:VEVENT', `UID:${uid}`, `DTSTART:${stamp(start)}`, ...(end ? [`DTEND:${stamp(end)}`] : []), `SUMMARY:${uid}`, ...extra, 'END:VEVENT'];
const feed = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flat(), 'END:VCALENDAR'].join('\r\n');
const now = Date.parse('2026-12-28T09:00:00Z');
const titles = (text, from = now, to = now + 7 * DAY) => readIcsCalendar(text, from, to).events.map((e) => e.title);
const past = (n) => Array.from({ length: n }, (_, i) => vevent(`old${i}`, now - (n - i + 3) * 20 * HOUR));

test('a feed with 6,000 past events, oldest first, lists what is to come', () => {
  assert.deepEqual(titles(feed(...past(6000), vevent('next', now + HOUR))), ['next']);
});

test('what began long ago and is not over stays: series, moved occurrences, long events, no end', () => {
  const old = now - 400 * DAY;
  const text = feed(
    vevent('daily', old, ['RRULE:FREQ=DAILY']),
    vevent('dates', old, [`RDATE:${stamp(now + 2 * HOUR)}`]),
    vevent('weekly', old, ['RRULE:FREQ=WEEKLY']),
    // Its one occurrence of this week was moved to last month: that empties the slot.
    vevent('weekly', now - 30 * DAY, [`RECURRENCE-ID:${stamp(old + 58 * 7 * DAY)}`]),
    vevent('long', now - 20 * DAY, [], now + HOUR),
    vevent('duration', now - HOUR, ['DURATION:PT3H'], null),
    vevent('single', old),
  );
  const listed = titles(text);
  assert.deepEqual([...new Set(listed)].sort(), ['daily', 'dates', 'duration', 'long']);
  assert.equal(listed.filter((t) => t === 'daily').length, 7);
  assert.equal(titles(text.replace(/BEGIN:VEVENT\r\nUID:weekly\r\nDTSTART:[^\r]+\r\nDTEND:[^\r]+\r\nSUMMARY:weekly\r\nRECURRENCE[\s\S]*?END:VEVENT\r\n/, '')).includes('weekly'), true, 'without the move it is this week');
});

test('an event that ended today or yesterday is still read for a window that asks for it', () => {
  const text = feed(vevent('yesterday', now - DAY), vevent('today', now - 3 * HOUR));
  assert.deepEqual(titles(text, now - 2 * DAY), ['yesterday', 'today']);
  assert.deepEqual(titles(text), []);
});
