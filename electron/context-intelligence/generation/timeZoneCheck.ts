/**
 * A clock time asked across two time zones, worked out in code (2026-12-21).
 *
 * "Let's talk again on Thursday the twenty fifth, four in the afternoon your time. What time is that for me?", with
 * the user in Vilnius, the other side in Chicago, and the notes saying "normally 8 hours behind": on 25 March 2027 the
 * US has already moved its clocks and Lithuania has not, so the gap is 7 hours and the answer is 09:00. One of two
 * recorded answers said 08:00 from the notes' usual gap. The model does not know when each country changes its clocks;
 * the time-zone database does.
 *
 * Read in code, kept narrow:
 *  - the question names a clock time and asks it across places ("your time", "for me", "local time", "in Chicago");
 *  - the question, the evidence and the conversation name places in exactly two time zones that differ on that day;
 *  - the day is the one the question names (a date or a weekday), else today.
 * The note gives the time each way ("16:00 in Vilnius is 09:00 in Chicago, and 16:00 in Chicago is 23:00 in Vilnius")
 * so the model only has to pick whose time was meant, and says when that day's gap differs from today's.
 * NATIVELY_TIME_ZONE_CHECK=0 turns it off. The zone rules come from the ICU data that Electron ships on macOS and
 * Windows alike; nothing here reads the computer's own zone setting except "today".
 */

import { clockTimeIn, mayBeMorning } from './windowCheck';
import { datesIn } from './questionDateRange';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Places people name that are not themselves zone names. */
const ALIASES: Record<string, string> = {
  'Kolkata': 'Asia/Kolkata', 'Mumbai': 'Asia/Kolkata', 'Delhi': 'Asia/Kolkata', 'New Delhi': 'Asia/Kolkata', 'Bengaluru': 'Asia/Kolkata', 'Bangalore': 'Asia/Kolkata',
  'Hyderabad': 'Asia/Kolkata', 'Chennai': 'Asia/Kolkata', 'Pune': 'Asia/Kolkata', 'Kyiv': 'Europe/Kyiv', 'Beijing': 'Asia/Shanghai', 'Shenzhen': 'Asia/Shanghai',
  'Ho Chi Minh City': 'Asia/Ho_Chi_Minh', 'Saigon': 'Asia/Ho_Chi_Minh', 'Hanoi': 'Asia/Bangkok', 'Osaka': 'Asia/Tokyo', 'Abu Dhabi': 'Asia/Dubai',
  'San Francisco': 'America/Los_Angeles', 'Seattle': 'America/Los_Angeles', 'San Diego': 'America/Los_Angeles', 'Portland': 'America/Los_Angeles',
  'Boston': 'America/New_York', 'Washington, D.C.': 'America/New_York', 'Washington DC': 'America/New_York', 'Miami': 'America/New_York', 'Atlanta': 'America/New_York', 'Philadelphia': 'America/New_York',
  'Dallas': 'America/Chicago', 'Houston': 'America/Chicago', 'Austin': 'America/Chicago', 'Minneapolis': 'America/Chicago', 'Salt Lake City': 'America/Denver',
  'Montreal': 'America/Toronto', 'Montréal': 'America/Toronto', 'Ottawa': 'America/Toronto', 'Calgary': 'America/Edmonton',
  'Munich': 'Europe/Berlin', 'Frankfurt': 'Europe/Berlin', 'Hamburg': 'Europe/Berlin', 'Cologne': 'Europe/Berlin', 'Barcelona': 'Europe/Madrid', 'Milan': 'Europe/Rome',
  'Manchester': 'Europe/London', 'Edinburgh': 'Europe/London', 'Glasgow': 'Europe/London', 'Birmingham': 'Europe/London', 'Kaunas': 'Europe/Vilnius',
  'Kraków': 'Europe/Warsaw', 'Krakow': 'Europe/Warsaw', 'Porto': 'Europe/Lisbon', 'Gothenburg': 'Europe/Stockholm', 'Rotterdam': 'Europe/Amsterdam',
  'Geneva': 'Europe/Zurich', 'Quito': 'America/Guayaquil', 'San José': 'America/Costa_Rica', 'Cali': 'America/Bogota', 'Cusco': 'America/Lima', 'Arequipa': 'America/Lima', 'Monterrey': 'America/Mexico_City', 'Valparaíso': 'America/Santiago', 'Rosario': 'America/Argentina/Buenos_Aires', 'Brasília': 'America/Sao_Paulo', 'Kumasi': 'Africa/Accra', 'Mombasa': 'Africa/Nairobi', 'Cape Town': 'Africa/Johannesburg', 'Durban': 'Africa/Johannesburg', 'Marrakesh': 'Africa/Casablanca', 'Chiang Mai': 'Asia/Bangkok', 'Surabaya': 'Asia/Jakarta', 'Bandung': 'Asia/Jakarta', 'Da Nang': 'Asia/Ho_Chi_Minh', 'Lahore': 'Asia/Karachi', 'Islamabad': 'Asia/Karachi', 'Chittagong': 'Asia/Dhaka', 'Almaty': 'Asia/Almaty', 'Tbilisi': 'Asia/Tbilisi', 'Yerevan': 'Asia/Yerevan', 'Tallinn': 'Europe/Tallinn', 'Riga': 'Europe/Riga', 'Cluj': 'Europe/Bucharest', 'Cluj-Napoca': 'Europe/Bucharest', 'Timișoara': 'Europe/Bucharest', 'Gdańsk': 'Europe/Warsaw', 'Wrocław': 'Europe/Warsaw', 'Brno': 'Europe/Prague', 'Seville': 'Europe/Madrid', 'Valencia': 'Europe/Madrid', 'Lyon': 'Europe/Paris', 'Marseille': 'Europe/Paris', 'Thessaloniki': 'Europe/Athens', 'Izmir': 'Europe/Istanbul', 'İzmir': 'Europe/Istanbul', 'Ankara': 'Europe/Istanbul', 'Alexandria': 'Africa/Cairo', 'Doha': 'Asia/Qatar', 'Abuja': 'Africa/Lagos', 'Medellín': 'America/Bogota', 'Medellin': 'America/Bogota', 'Guadalajara': 'America/Mexico_City', 'Cebu': 'Asia/Manila', 'Penang': 'Asia/Kuala_Lumpur', 'Auckland': 'Pacific/Auckland', 'Wellington': 'Pacific/Auckland', 'Antwerp': 'Europe/Brussels', 'Rio de Janeiro': 'America/Sao_Paulo', 'São Paulo': 'America/Sao_Paulo', 'Perth': 'Australia/Perth', 'San Juan': 'America/Puerto_Rico', 'Bratislava': 'Europe/Bratislava', 'Žilina': 'Europe/Bratislava', 'Zilina': 'Europe/Bratislava', 'Košice': 'Europe/Bratislava', 'Kosice': 'Europe/Bratislava', 'Ostrava': 'Europe/Prague', 'Plzeň': 'Europe/Prague', 'Poznań': 'Europe/Warsaw', 'Łódź': 'Europe/Warsaw', 'Katowice': 'Europe/Warsaw', 'Debrecen': 'Europe/Budapest', 'Graz': 'Europe/Vienna', 'Salzburg': 'Europe/Vienna', 'Basel': 'Europe/Zurich', 'Bern': 'Europe/Zurich', 'Nice': 'Europe/Paris', 'Turin': 'Europe/Rome', 'Naples': 'Europe/Rome', 'Florence': 'Europe/Rome', 'Bilbao': 'Europe/Madrid', 'Málaga': 'Europe/Madrid', 'Malaga': 'Europe/Madrid', 'Bergen': 'Europe/Oslo', 'Aarhus': 'Europe/Copenhagen', 'Tartu': 'Europe/Tallinn', 'Daugavpils': 'Europe/Riga', 'Cork': 'Europe/Dublin', 'Leeds': 'Europe/London', 'Bristol': 'Europe/London', 'Samarkand': 'Asia/Samarkand', 'Bishkek': 'Asia/Bishkek', 'Baku': 'Asia/Baku', 'Nairobi': 'Africa/Nairobi', 'Kampala': 'Africa/Kampala', 'Accra': 'Africa/Accra',
};
/** Zone names that are also ordinary words or a country, or whose city name is shared ("New Jersey", "Panama City, Florida"). */
const SKIP = new Set(['Jersey', 'Guernsey', 'Panama', 'Jamaica', 'Monaco', 'Malta', 'Mauritius', 'Cayman', 'Canary', 'Chatham', 'Cordoba', 'Mendoza', 'Juneau', 'Eucla', 'Easter', 'Galapagos', 'Midway', 'Wake', 'Christmas', 'Faroe', 'Reunion', 'Victoria', 'Marengo', 'Knox', 'Center', 'Beulah', 'Salem', 'Tell City', 'Winamac', 'Petersburg', 'Vevay', 'Monticello', 'Regina', 'Creston', 'Nome', 'Sitka', 'Thule', 'Danmarkshavn', 'Troll', 'Casey', 'Davis', 'Mawson', 'Palmer', 'Rothera', 'Vostok', 'Macquarie', 'McMurdo', 'Syowa', 'DumontDUrville', 'Lord Howe', 'Darwin', 'Stanley', 'Dawson', 'Lindeman', 'Washington']);

let PLACES: Array<{ name: string; zone: string }> | null = null;
function places(): Array<{ name: string; zone: string }> {
  if (PLACES) return PLACES;
  const out = new Map<string, string>();
  let zones: string[] = [];
  try { zones = (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone'); } catch { zones = []; }
  for (const z of zones) {
    if (!/^(?:Africa|America|Asia|Atlantic|Australia|Europe|Indian|Pacific)\//.test(z)) continue;
    const city = z.split('/').pop()!.replace(/_/g, ' ');
    if (SKIP.has(city) || city.length < 4) continue;
    if (!out.has(city)) out.set(city, z);
  }
  for (const [name, zone] of Object.entries(ALIASES)) if (zoneOk(zone)) out.set(name, zone);
  PLACES = [...out].map(([name, zone]) => ({ name, zone })).sort((a, b) => b.name.length - a.name.length);
  return PLACES;
}

function zoneOk(zone: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true; } catch { return false; }
}

/** Minutes the zone is ahead of UTC at the instant t. */
function offsetMinutes(zone: string, t: number): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(t));
  const get = (k: string) => Number(parts.find((p) => p.type === k)?.value ?? 0);
  return Math.round((Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute')) - Math.floor(t / 60000) * 60000) / 60000);
}

/** The instant a wall-clock time in a zone falls on. */
function instantOf(zone: string, y: number, mo: number, d: number, h: number, mi: number): number {
  const guess = Date.UTC(y, mo, d, h, mi);
  let t = guess - offsetMinutes(zone, guess) * 60000;
  t = guess - offsetMinutes(zone, t) * 60000;
  return t;
}

function wall(zone: string, t: number): { y: number; mo: number; d: number; h: number; mi: number } {
  const x = new Date(t + offsetMinutes(zone, t) * 60000);
  return { y: x.getUTCFullYear(), mo: x.getUTCMonth(), d: x.getUTCDate(), h: x.getUTCHours(), mi: x.getUTCMinutes() };
}

/** Capitalised words before "time" that name no place. */
const NOT_A_PLACE = new Set(['local', 'summer', 'winter', 'lunch', 'bed', 'dinner', 'closing', 'opening', 'break', 'standard', 'daylight', 'eastern', 'pacific', 'central', 'mountain', 'atlantic', 'gmt', 'utc', 'cet', 'cest', 'est', 'edt', 'pst', 'pdt', 'cst', 'mst', 'bst', 'ist', 'jst', 'aest', 'my', 'your', 'our', 'their', 'what', 'which', 'same', 'that', 'this', 'every', 'any', 'some', 'no', 'one', 'first', 'next', 'last', 'good', 'quality', 'real', 'full', 'part', 'play', 'story', 'show', 'meeting', 'call', 'stand']);
const hhmm = (h: number, mi: number) => `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
const dayLabel = (y: number, mo: number, d: number) => `${WEEKDAYS[new Date(Date.UTC(y, mo, d)).getUTCDay()]} ${d} ${MONTHS[mo]} ${y}`;

const NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const MIN: Record<string, number> = { "o'clock": 0, oclock: 0, fifteen: 15, thirty: 30, 'forty five': 45, 'forty-five': 45 };
/** "nine thirty", "ten o'clock": a spoken time with no morning or afternoon, read as working hours (7 to 11 in the morning, 12 to 6 after noon). */
function spokenClock(text: string): { h: number; m: number } | null {
  const m = String(text).toLowerCase().match(new RegExp(String.raw`\b(${Object.keys(NUM).join('|')}|1[0-2]|[1-9])\s+(${Object.keys(MIN).join('|')})\b`));
  if (!m) return null;
  const n = NUM[m[1]] ?? Number(m[1]);
  return { h: n >= 7 && n <= 11 ? n : n === 12 ? 12 : n + 12, m: MIN[m[2]] };
}
/** "at nine in San José": a bare hour after "at", read as working hours like the spoken form above. */
function bareHour(text: string): { h: number; m: number } | null {
  const m = String(text).toLowerCase().match(new RegExp(String.raw`\bat (${Object.keys(NUM).join('|')}|1[0-2]|[1-9])(?![\p{L}\d:.,]|\s+(?:percent|per|days?|weeks?|months?|years?|hours?|minutes?|people|of|kilos?|euros?|dollars?))`, 'u'));
  if (!m) return null;
  const n = NUM[m[1]] ?? Number(m[1]);
  return { h: n >= 7 && n <= 11 ? n : n === 12 ? 12 : n + 12, m: 0 };
}

/** The next day each zone moves its clocks, within a year of the given instant. */
function nextChange(zone: string, from: number): number | null {
  const start = offsetMinutes(zone, from);
  for (let k = 1; k <= 366; k += 1) {
    const t = from + k * 86400000;
    if (offsetMinutes(zone, t) === start) continue;
    // The day found holds the change; find its instant to the minute. Read back at a daily sample, a zone at UTC+12/13
    // (changing on Sunday at 02:00 local, Saturday afternoon in UTC) came out on the Monday.
    let lo = t - 86400000; let hi = t;
    while (hi - lo > 60000) { const mid = lo + Math.floor((hi - lo) / 2); if (offsetMinutes(zone, mid) === start) lo = mid; else hi = mid; }
    return hi;
  }
  return null;
}

const CLOCKS_RE = /\b(?:clocks? (?:go|goes|change|changes|move|moves|went|go forward|go back)|summer time|daylight saving|winter time|DST)\b/i;

// A time asked across places. "for you" / "for me" alone is how any meeting is scheduled ("Would 9am Monday work for
// you?"), so it counts only after "what time" (below).
const ACROSS_RE = /\b(?:your time|my time|our time|their time|local time|where you are|on your end|on my end|your end|time difference|time zones?)\b/i;
const WHAT_TIME_RE = /\b(?:what time|which time|time (?:is|would) (?:that|it) be)\b/i;
const FOR_PERSON_RE = /\bfor (?:me|you|them|him|her|us)\b/i;

/** Places named in a text, longest names first, each span counted once. */
export function placesIn(text: string): Array<{ name: string; zone: string }> {
  const s = String(text ?? '');
  const found: Array<{ name: string; zone: string }> = [];
  const taken: Array<[number, number]> = [];
  for (const p of places()) {
    const re = new RegExp(String.raw`(?<![\p{L}])${p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\p{L}])(?!\s+City)`, 'gu');
    for (const m of s.matchAll(re)) {
      const a = m.index ?? 0; const b = a + p.name.length;
      if (taken.some(([x, y]) => a < y && b > x)) continue;
      taken.push([a, b]);
      if (!found.some((f) => f.name === p.name)) found.push(p);
    }
  }
  return found;
}

export function timeZoneNote(input: { question: string | undefined; heard: boolean; material: string; conversation?: string; now?: Date }): string {
  if (process.env.NATIVELY_TIME_ZONE_CHECK === '0' || !input.heard) return '';
  const question = String(input.question ?? '');
  const clock = clockTimeIn(question) ?? spokenClock(question) ?? bareHour(question);
  if (!clock) return '';
  // A place name said as the person spoken to ("Sydney, what time is 3pm your time for me?") is a person.
  const spokenTo = question.match(/^\s*(\p{Lu}[\p{L}'’-]+),/u)?.[1];
  const named = placesIn(question).filter((p) => p.name !== spokenTo);
  // A time asked across places: "your time", "for me", or "what time ... in <place>". A place and a time alone are not enough ("we got back from Madeira at two this morning").
  if (!ACROSS_RE.test(question) && !(WHAT_TIME_RE.test(question) && (named.length > 0 || FOR_PERSON_RE.test(question)))) return '';
  // "nine Žilina time": a place named in the question that is not known must not be swapped for whichever other place
  // the documents mention (Brno), which gave the winter difference in April.
  const knownWords = new Set(placesIn(question).flatMap((p) => p.name.split(/\s+/)));
  for (const m of question.matchAll(/(?<![\p{L}])(\p{Lu}[\p{L}-]{2,})(?:\s+(?:local\s+)?time)\b/gu)) {
    if (!knownWords.has(m[1]) && !NOT_A_PLACE.has(m[1].toLowerCase())) return '';
  }
  const now = input.now ?? new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let day = datesIn(question, today)[0]?.date ?? null;
  if (!day) {
    const w = WEEKDAYS.findIndex((x) => new RegExp(String.raw`\b${x}\b`, 'i').test(question));
    // "... in April": the month asked about (the clocks may differ there), not the next such weekday from today.
    const inMonth = new RegExp(String.raw`\b(?:in|during|for|from|by)\s+(${MONTHS.join('|')})\b`, 'i').exec(question)?.[1];
    if (inMonth) {
      const mi = MONTHS.findIndex((m) => m.toLowerCase() === inMonth.toLowerCase());
      const year = mi < today.getMonth() ? today.getFullYear() + 1 : today.getFullYear();
      const first = new Date(year, mi, 1);
      day = w >= 0 ? new Date(year, mi, 1 + ((w - first.getDay() + 7) % 7)) : new Date(year, mi, mi === today.getMonth() ? today.getDate() : 15);
    } else day = w >= 0 ? new Date(today.getFullYear(), today.getMonth(), today.getDate() + ((w - today.getDay() + 7) % 7)) : /\btomorrow\b/i.test(question) ? new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1) : today;
  }
  const y = day.getFullYear(); const mo = day.getMonth(); const d = day.getDate();
  const noon = Date.UTC(y, mo, d, 12);
  // One place per zone that differs on that day or today; the question's own places first.
  // Two places named in the question itself are the two asked about. Live (fr8 technical interview, both builds): "Our stand-up is
  // at nine in San José. What time is that for you in Quito?" got no note because the documents also mention Nice (a third zone), and
  // both answers gave the wrong hour (7 and 8, right: 10). NATIVELY_TIME_ZONE_QUESTION_PLACES=0 restores the old mix.
  const askedZones = new Set(named.map((p) => p.zone));
  const all = (process.env.NATIVELY_TIME_ZONE_QUESTION_PLACES !== '0' && askedZones.size === 2 ? [...named]
    : [...named, ...placesIn(input.material), ...placesIn(input.conversation ?? '')]).filter((p) => p.name !== spokenTo);
  const zones: Array<{ name: string; zone: string }> = [];
  for (const p of all) {
    const same = zones.find((z) => offsetMinutes(z.zone, noon) === offsetMinutes(p.zone, noon) && offsetMinutes(z.zone, now.getTime()) === offsetMinutes(p.zone, now.getTime()));
    if (!same) zones.push(p);
  }
  if (zones.length !== 2) return '';
  const [a, b] = zones;
  const gapThen = offsetMinutes(a.zone, noon) - offsetMinutes(b.zone, noon);
  if (gapThen === 0) return '';
  const say = (from: { name: string; zone: string }, to: { name: string; zone: string }, h = clock.h) => {
    const t = instantOf(from.zone, y, mo, d, h, clock.m);
    const w = wall(to.zone, t);
    const other = w.d !== d || w.mo !== mo ? ` on ${dayLabel(w.y, w.mo, w.d)}` : '';
    return `${hhmm(h, clock.m)} in ${from.name} is ${hhmm(w.h, w.mi)} in ${to.name}${other}`;
  };
  const gapNow = offsetMinutes(a.zone, now.getTime()) - offsetMinutes(b.zone, now.getTime());
  const hours = (m: number) => { const x = Math.abs(m) / 60; return `${Number.isInteger(x) ? x : x.toFixed(1)} hour${x === 1 ? '' : 's'}`; };
  const isToday = y === today.getFullYear() && mo === today.getMonth() && d === today.getDate();
  const change = !isToday && gapNow !== gapThen
    ? ` A clock change falls in between: today ${a.name} is ${hours(gapNow)} ${gapNow > 0 ? 'ahead of' : 'behind'} ${b.name}, on that day ${hours(gapThen)} ${gapThen > 0 ? 'ahead' : 'behind'}.`
    : '';
  // Which way the gap runs, said plainly: with only the times, answers got the time right and then explained it backwards
  // ("10:30 in Lahore, since Dubai is an hour ahead").
  const ahead = gapThen > 0 ? a : b; const behind = gapThen > 0 ? b : a;
  const direction = change ? '' : ` ${ahead.name} is ${hours(gapThen)} ahead of ${behind.name}.`;
  let clocks = '';
  if (CLOCKS_RE.test(question)) {
    const label = (p: { name: string; zone: string }) => { const t = nextChange(p.zone, noon); if (t === null) return `${p.name} does not change its clocks in the coming year`; const w = wall(p.zone, t); return `${p.name} changes on ${dayLabel(w.y, w.mo, w.d)}`; };
    const ta = nextChange(a.zone, noon); const tb = nextChange(b.zone, noon);
    const localDay = (zone: string, t: number) => { const w = wall(zone, t); return dayLabel(w.y, w.mo, w.d); };
    const sameDay = ta !== null && tb !== null && localDay(a.zone, ta) === localDay(b.zone, tb);
    clocks = sameDay ? ` Both change their clocks on the same day (${label(a).replace(`${a.name} changes on `, '')}), so the gap stays ${hours(gapThen)}.` : ` Next clock change: ${label(a)}; ${label(b)}.`;
  }
  // "The flight leaves at 6:15": neither half said, so both are given. One alone was 12 hours off for the other.
  const both = mayBeMorning(question, clock)
    ? `${say(a, b, clock.h - 12)}, and ${say(b, a, clock.h - 12)}; if the afternoon or evening is meant, ${say(a, b)}, and ${say(b, a)}`
    : `${say(a, b)}, and ${say(b, a)}`;
  return `\n(Worked out in code: on ${dayLabel(y, mo, d)}, ${both}.${direction}${change}${clocks})`;
}
