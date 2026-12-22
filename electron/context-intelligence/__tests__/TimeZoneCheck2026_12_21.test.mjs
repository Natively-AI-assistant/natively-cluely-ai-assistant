// A clock time asked across two time zones is worked out in code (2026-12-21). The zone rules come from the ICU data
// Electron ships on macOS and Windows alike; the test fixes "now" and names the places, so it does not depend on the
// machine's own zone. NATIVELY_TIME_ZONE_CHECK=0 turns it off.
//
// Run: npm run build:electron && node --test electron/context-intelligence/__tests__/TimeZoneCheck2026_12_21.test.mjs
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dist = path.resolve(process.cwd(), 'dist-electron/electron');
const { timeZoneNote, placesIn } = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/timeZoneCheck.js')).href);
const now = new Date(2027, 2, 11, 10, 0);

describe('time zones worked out in code', () => {
  test('a clock change between now and the day: the US has moved, Lithuania has not', () => {
    const note = timeZoneNote({ question: "Let's talk again on Thursday the twenty fifth, four in the afternoon your time. What time is that for me?", heard: true, material: 'Darius lives in Chicago, normally 8 hours behind Vilnius.', now });
    assert.match(note, /Thursday 25 March 2027/);
    assert.match(note, /16:00 in Vilnius is 09:00 in Chicago/);
    assert.match(note, /16:00 in Chicago is 23:00 in Vilnius/);
    assert.match(note, /today Chicago is 8 hours behind Vilnius, on that day 7 hours behind/);
  });
  test('a spoken time, a city by another name, and both changing on the same day', () => {
    const note = timeZoneNote({ question: 'Our stand-up is at nine thirty Berlin time. What time is that for you in Cluj, and does it change when the clocks go forward?', heard: true, material: '', now });
    assert.match(note, /09:30 in Berlin is 10:30 in Cluj/);
    assert.match(note, /same day \(Sunday 28 March 2027\), so the gap stays 1 hour/);
  });
  test('a bare hour after "at", and cities that are not zone names', () => {
    assert.match(timeZoneNote({ question: 'Our stand-up is at nine in San José. What time is that for you in Quito?', heard: true, material: '', now }), /09:00 in San José is 10:00 in Quito/);
    assert.match(timeZoneNote({ question: 'Our daily stand-up is at nine thirty Dubai time. What time is that for you in Lahore?', heard: true, material: '', now }), /09:30 in Dubai is 10:30 in Lahore/);
  });
  test('a place and a time with no time question: nothing', () => {
    assert.equal(timeZoneNote({ question: 'Forgive me if I sound half asleep. We only got back from a week in Madeira at two this morning.', heard: true, material: 'Riga office', now }), '');
  });
  test('the day changes across the date line', () => {
    const note = timeZoneNote({ question: 'If I call at eleven in the evening my time in London, what time is that for you in Tokyo?', heard: true, material: '', now });
    assert.match(note, /23:00 in London is 08:00 in Tokyo on Friday 12 March 2027/);
  });
  test('not without a clock time, without a second zone, with three zones, or switched off', () => {
    assert.equal(timeZoneNote({ question: 'What time works for you?', heard: true, material: 'Chicago and Vilnius', now }), '');
    assert.equal(timeZoneNote({ question: 'Is four in the afternoon your time all right?', heard: true, material: 'We are both in Vilnius.', now }), '');
    assert.equal(timeZoneNote({ question: 'Is four in the afternoon your time all right?', heard: true, material: 'Chicago, Vilnius, Tokyo', now }), '');
    assert.equal(timeZoneNote({ question: 'Is four in the afternoon your time all right?', heard: false, material: 'Chicago and Vilnius', now }), '');
    const before = process.env.NATIVELY_TIME_ZONE_CHECK; process.env.NATIVELY_TIME_ZONE_CHECK = '0';
    try { assert.equal(timeZoneNote({ question: 'Is four in the afternoon your time all right?', heard: true, material: 'Chicago and Vilnius', now }), ''); } finally { if (before === undefined) delete process.env.NATIVELY_TIME_ZONE_CHECK; else process.env.NATIVELY_TIME_ZONE_CHECK = before; }
  });
  test('places: "Panama City" in Florida and "New Jersey" are not zones', () => {
    assert.deepEqual(placesIn('the cleanest storage place in Panama City, and my cousin in New Jersey').map((p) => p.name), []);
  });
});

const pc = await import(pathToFileURL(path.join(dist, 'context-intelligence/generation/prompt-composer.js')).href);
describe('a question put by name to someone else, the name written with accents (2026-12-21)', () => {
  test('"Rūta," after the user greeted Rūta is put to Rūta', () => {
    const conv = "[INTERVIEWER]: Can you both hear me?\n[ME]: Hi Rūta, hi Darius. Yes, I can hear you both.\n[INTERVIEWER]: Rūta, have you decided what cake you're making?";
    assert.match(pc.namedAddresseeNote("Rūta, have you decided what cake you're making?", true, conv, '', { userName: 'Gintarė', modeId: 'general' }), /It opens with "Rūta,"/);
  });
  test('"everyone\'s here" shows a meeting of several people', () => {
    const conv = "[INTERVIEWER]: Okay, everyone's here. Oyunaa, the trip is first on the list.\n[ME]: Thank you.\n[INTERVIEWER]: Petr, can you send the bus quote?";
    assert.match(pc.namedAddresseeNote('Petr, can you send the bus quote?', true, conv, '', { userName: 'Oyunaa', modeId: 'team-meet' }), /It opens with "Petr,"/);
  });
  test('the user said the named person is here with them', () => {
    const conv = "[ME]: Hello, Lucas, yes. I'm Aino Kallio, I run the farm, and Jussi Rantanen, our head guide, is here with me.\n[INTERVIEWER]: Jussi, how long are the tours, usually?";
    assert.match(pc.namedAddresseeNote('Jussi, how long are the tours, usually?', true, conv, '', { userName: 'Aino', modeId: 'recruiting' }), /It opens with "Jussi,"/);
    assert.equal(pc.userIntroducesAnother('Aino', "[ME]: Aino here, is everyone with me?"), false);
  });
  test('an honorific after the name: "Ishida-san," is a person, and "Fujita-san," calls the user', () => {
    const conv = "[INTERVIEWER]: Good morning, everyone. Fujita-san, the open day first, please.\n[ME]: Good morning. Yes, let's start with the open day.\n[INTERVIEWER]: Ishida-san, which sake are we pouring this year?";
    assert.match(pc.namedAddresseeNote('Ishida-san, which sake are we pouring this year?', true, conv, '', { userName: 'Fujita Emi', modeId: 'team-meet' }), /"Ishida" is not the user/);
    assert.equal(pc.namedAddresseeNote('Fujita-san, which sake are we pouring this year?', true, conv, '', { userName: 'Fujita Emi', modeId: 'team-meet' }), '');
  });
});

