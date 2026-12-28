/**
 * A WINDOW BEFORE SOMETHING, WORKED OUT IN CODE (2026-12-21).
 *
 * Two recorded cases in a fresh set of nine meetings, both wrong in both recordings or one of two:
 *  - Days before a dated event. The user's notes: "Wedding: Saturday 4 September 2027." and "If we cancel: more than
 *    180 days before the wedding, the EUR 2,000 comes back less EUR 300; from 180 to 60 days before, the EUR 2,000 is
 *    kept". Asked on Thursday 11 March whether they get the 2,000 back if they sign this week and cancel, both
 *    recordings said yes, 1,700 back. 180 days before 4 September 2027 is Monday 8 March: already past.
 *  - Hours before a departure. The sheet: "at least 48 hours before departure, full refund minus THB 100 per ticket;
 *    from 24 to 48 hours before, 50% refund". Asked at 10:00 on Thursday about "Saturday at eight in the morning", one
 *    recording said it was more than 48 hours away. It is 46.
 *
 * The code does the counting and states it under the question; the model still reads the bands. Kept narrow:
 *  - the window line shares a longer word with the question ("cancel") other than the event itself, and is the only
 *    line of the documents with such a window that does;
 *  - days: the event the window counts back from ("before the wedding") is dated in the documents once, with a year;
 *  - hours: the question names the day (a weekday, today or tomorrow) and a clock time, and that moment is ahead.
 * NATIVELY_WINDOW_CHECK=0 turns it off. Calendar arithmetic on local dates and times: the same on macOS and Windows.
 */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const NUM_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };

const TRANSCRIPT_EVIDENCE_RE = /<evidence\b[^>]*\bsource_type="(?:MEETING_TRANSCRIPT|SCREEN_CONTEXT)"[^>]*>[\s\S]*?<\/evidence>/g;
const SPEECH_LINE_RE = /^\s*(?:\[[^\]\n]{1,40}\]:|Question heard in the meeting:|Assistant:)/;
const DAYS_BEFORE_RE = /\b(\d{1,3})\s+(days?|weeks?)\s+before\s+(?:the\s+|your\s+|our\s+|their\s+)?(\p{L}{3,})/giu;
const DAYS_IN_RANGE_RE = /\b(?:from|between)\s+(\d{1,3})\s+(?:to|and|-|–)\s+(\d{1,3})\s+(days?|weeks?)\s+before\b/gi;
const HOURS_BEFORE_RE = /\b(\d{1,3})\s+hours?\s+before\s+(?:the\s+)?(departure|the\s+boat|the\s+flight|the\s+trip|the\s+tour|the\s+appointment|the\s+start|the\s+event|the\s+class|the\s+session|pick-?up|arrival|check-?in)\b/i;
const HOURS_IN_RANGE_RE = /\b(?:from|between)\s+(\d{1,3})\s+(?:to|and|-|–)\s+(\d{1,3})\s+hours?\s+before\b/i;
const FULL_DATE_RE = new RegExp(String.raw`(?:(?:${WEEKDAYS.join('|')}),?\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+(${MONTHS.join('|')}),?\s+(\d{4})`, 'g');
const COMMON = new Set(['about', 'after', 'again', 'before', 'being', 'could', 'every', 'their', 'there', 'these', 'thing', 'which', 'would', 'should', 'where',
  'while', 'hours', 'weeks', 'month', 'today', 'tomorrow']);

const stems = (text: string): Set<string> => new Set((String(text ?? '').toLowerCase().match(/\p{L}{5,}/gu) ?? []).filter((w) => !COMMON.has(w)).map((w) => w.slice(0, 5)));
const label = (d: Date): string => `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
const dayStart = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const hhmm = (d: Date): string => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

/** What the window is for: the words before its first figure ("If we cancel:", "Cancellation by the passenger:"). */
// Names in it ("Fjellnaust Kro needs them") are left out: a question naming the venue is not about the window.
const condition = (line: string): string => line.split(/\d/)[0].replace(/^[\s\-*•]*/, '').replace(/(?<=\s)\p{Lu}\p{L}*/gu, ' ');

function docLines(material: string): string[] {
  return String(material ?? '').replace(TRANSCRIPT_EVIDENCE_RE, ' ').split('\n').filter((l) => l.trim() && !SPEECH_LINE_RE.test(l));
}

/** "eight in the morning", "8am", "08:00", "half past seven", "two in the afternoon". */
export function clockTimeIn(text: string): { h: number; m: number } | null {
  const t = String(text ?? '').toLowerCase();
  // An am/pm time first ("8am", "8.30 pm"), then a 24-hour one. Not a price or a decimal: "the $19.50 ticket" is not
  // 19:50, so no money sign, digit or decimal point may stand before it.
  let m = t.match(/(?<![\p{Sc}\d.,])\b(1[0-2]|[1-9])\s*(?:[:.]?([0-5]\d)\s*)?(a\.?m\.?|p\.?m\.?)(?![\p{L}])/u);
  if (m) { const h = Number(m[1]) % 12 + (m[3].startsWith('p') ? 12 : 0); return { h, m: Number(m[2] ?? 0) }; }
  // "the 19.30 ferry" is a time too, but not with a money sign before it or a currency after it ("19.50 euros").
  m = t.match(/(?<![\p{Sc}\d.,])\b([01]?\d|2[0-3])([:.])([0-5]\d)\b(?![.,]?\d)(?!\s*(?:[a-z]{3}\b(?<=\b(?:eur|usd|gbp|chf|sek|nok|dkk|pln|czk|aud|cad|nzd|inr|jpy))|euros?|dollars?|pounds?|francs?|kronor|kroner|krona|zloty|złoty|rupees?|yen|cents?|pence|percent|%))/u);
  // "3:30" is said of the afternoon, not of the night: read as 03:30, an appointment tomorrow at 3:30 was already
  // inside its 24 hours. Written "03:30", or with "in the morning" or "at night", it is what it says (2026-12-25).
  // So does "the early ferry at 6:15" (2026-12-26).
  if (m) { const h = Number(m[1]); return { h: h >= 1 && h <= 6 && m[1].length === 1 && !/\b(?:morning|night|overnight)\b/.test(t) && !(h >= 4 && /\b(?:early|earliest|first|breakfast|sunrise|dawn)\b/.test(t)) ? h + 12 : h, m: Number(m[3]) }; }
  const word = `(${Object.keys(NUM_WORDS).join('|')}|1[0-2]|[1-9])`;
  m = t.match(new RegExp(String.raw`\b(?:(half|quarter)\s+past\s+)?${word}(?:\s+o'?clock)?\s+(?:in the|at)\s+(morning|afternoon|evening|night)\b`));
  if (m) {
    const n = NUM_WORDS[m[2]] ?? Number(m[2]);
    const pm = m[3] !== 'morning' && !(m[3] === 'night' && n === 12);
    return { h: (n % 12) + (pm ? 12 : 0), m: m[1] === 'half' ? 30 : m[1] === 'quarter' ? 15 : 0 };
  }
  return null;
}

/** A ferry "at 6:15" goes in the morning or in the evening: no sum then. A wrong one said that a limit already past was open. */
const FIVE_OR_SIX_RE = /(?<![\d.,])[56][:.][0-5]\d(?!\d)/;
const LEAVES_RE = /\b(?:flights?|fly(?:ing)?|ferry|ferries|trains?|bus(?:es)?|boats?|coach|sailings?|departures?|shuttle|transfer|pick-?up)\b/i;
const HALF_SAID_RE = /\b(?:morning|afternoon|evening|tonight|night|overnight|early|earliest|first|last|late|breakfast|dinner|sunrise|sunset|dawn)\b|\d\s*[ap]\.?m\b/i;

/**
 * clockTimeIn took a written "6:15" for the afternoon, and it may be the morning: 5 and 6 of anything, 1 to 6 of what
 * leaves. For a time across places, where both can be given (timeZoneCheck.ts, 2026-12-28).
 */
export function mayBeMorning(text: string, time: { h: number; m: number }): boolean {
  const h = time.h - 12;
  if (h < 1 || h > 6 || HALF_SAID_RE.test(text) || !(h >= 5 || LEAVES_RE.test(text))) return false;
  return new RegExp(String.raw`(?<![\d.,:])${h}[:.]${String(time.m).padStart(2, '0')}(?!\d)`).test(text);
}

/** The day the question names: a weekday (the next one, today included when the time is still ahead), today, tomorrow. */
function dayIn(question: string, now: Date): Date | null {
  const q = String(question ?? '').toLowerCase();
  if (/\btomorrow\b/.test(q)) return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (/\b(?:today|this (?:morning|afternoon|evening)|tonight)\b/.test(q)) return dayStart(now);
  const named = WEEKDAYS.map((w, i) => ({ i, at: q.search(new RegExp(String.raw`\b${w.toLowerCase()}\b`)) })).filter((x) => x.at >= 0);
  if (named.length !== 1) return null;
  const ahead = (named[0].i - now.getDay() + 7) % 7;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead);
}

function hoursNote(question: string, lines: string[], now: Date): string {
  const asked = stems(question);
  const windows = lines.filter((l) => (HOURS_BEFORE_RE.test(l) || HOURS_IN_RANGE_RE.test(l)) && [...stems(condition(l))].some((w) => asked.has(w)));
  if (windows.length !== 1) return '';
  const day = dayIn(question, now);
  const time = clockTimeIn(question);
  if (FIVE_OR_SIX_RE.test(question) && LEAVES_RE.test(question) && !HALF_SAID_RE.test(question)) return '';
  if (!day || !time) return '';
  const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), time.h, time.m);
  const hours = (at.getTime() - now.getTime()) / 3_600_000;
  if (!(hours > 0) || hours > 24 * 14) return '';
  // Whole minutes first, then hours and minutes: rounding the fraction alone gave "45 hours and 60 minutes".
  const totalMinutes = Math.round(hours * 60);
  const whole = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const span = minutes ? `${whole} hours and ${minutes} minutes` : `${whole} hours`;
  // The points the bands turn on ("at least 48 hours before"): an answer added "if you had cancelled by eight tomorrow
  // morning" for a point that was 08:00 today. NATIVELY_WINDOW_CHECK_POINTS=0 leaves them out.
  const counts = process.env.NATIVELY_WINDOW_CHECK_POINTS === '0' ? []
    : [...new Set((windows[0].match(/\b\d{1,3}(?=\s*(?:to|-|–)?\s*\d{0,3}\s*hours?\b)/gi) ?? []).map(Number))].filter((n) => n > 0 && n <= 24 * 14).sort((x, y) => y - x);
  const points = counts.map((n) => {
    const p = new Date(at.getTime() - n * 3_600_000);
    const leftMinutes = Math.round((p.getTime() - now.getTime()) / 60_000);
    const lh = Math.floor(leftMinutes / 60); const lm = leftMinutes % 60;
    return `${n} hours before it is ${label(p)} at ${hhmm(p)}, ${leftMinutes <= 0 ? 'already past' : `in ${lh} hours${lm ? ` and ${lm} minutes` : ''}`}`;
  });
  return `\n(Worked out in code: it is now ${label(now)}, ${hhmm(now)}; ${label(at)} at ${hhmm(at)} is ${span} from now.${points.length ? ` ${points.join('; ')}.` : ''})`;
}

function daysNote(question: string, lines: string[], now: Date): string {
  const asked = stems(question);
  // The shared word is the condition ("cancel"), not the event the window counts back from ("wedding"): a question
  // about the wedding's guest list is not about cancelling it.
  const eventOf = (l: string): string => (/\bbefore\s+(?:the\s+|your\s+|our\s+|their\s+)?(\p{L}{3,})/iu.exec(l)?.[1] ?? '').toLowerCase().slice(0, 5);
  const windows = lines.filter((l) => /\b\d{1,3}\s+(?:days?|weeks?)\s+before\b/i.test(l) && [...stems(condition(l))].some((w) => asked.has(w) && w !== eventOf(l)));
  if (windows.length !== 1) return '';
  const line = windows[0];
  const counts = new Set<number>();
  let event = '';
  for (const m of line.matchAll(DAYS_BEFORE_RE)) { counts.add(Number(m[1]) * (/^week/i.test(m[2]) ? 7 : 1)); event ||= m[3].toLowerCase(); }
  for (const m of line.matchAll(DAYS_IN_RANGE_RE)) { const k = /^week/i.test(m[3]) ? 7 : 1; counts.add(Number(m[1]) * k); counts.add(Number(m[2]) * k); }
  if (!event || !counts.size) return '';
  // The event's date: a line of the documents that names the event and one full date.
  // A line that holds a range ("Dates: Friday 9 April to Sunday 11 April 2027") gives no single date for the event: only
  // the end carries a year, and the sum was counted back from 11 April instead of the start on 9 April (2026-12-21, a
  // wrong balance date in 2 of 2 recordings where the original prompt had it right). Any line with two dates is left out.
  const MENTIONS_RE = /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b/gi;
  const dated = lines.filter((l) => l !== line && new RegExp(String.raw`\b${event.slice(0, 5)}`, 'i').test(l) && (l.match(MENTIONS_RE) ?? []).length === 1).map((l) => [...l.matchAll(FULL_DATE_RE)]).filter((ms) => ms.length === 1);
  if (dated.length !== 1) return '';
  const [, d, month, y] = dated[0][0];
  const eventDate = new Date(Number(y), MONTHS.indexOf(month), Number(d));
  const today = dayStart(now);
  if (eventDate <= today) return '';
  const parts = [...counts].sort((a, b) => b - a).map((n) => {
    const at = new Date(eventDate.getFullYear(), eventDate.getMonth(), eventDate.getDate() - n);
    const when = at < today ? 'already past' : at.getTime() === today.getTime() ? 'today' : `${Math.round((at.getTime() - today.getTime()) / 86_400_000)} days from today`;
    return `${n} days before it is ${label(at)}, ${when}`;
  });
  return `\n(Worked out in code: today is ${label(today)}; the ${event} is on ${label(eventDate)}. ${parts.join('; ')}.)`;
}

export function windowCheckNote(input: { question: string | undefined; heard: boolean; material?: string; now: Date | undefined }): string {
  if (process.env.NATIVELY_WINDOW_CHECK === '0' || !input.heard) return '';
  // The live composer is not always handed a time: the user's own clock then, as questionDateSum.ts does.
  const now = input.now instanceof Date && !Number.isNaN(input.now.getTime()) ? input.now : new Date();
  const question = String(input.question ?? '').replace(/\s*\((?:referring to|follow-up to|rephrasing request):[\s\S]*\)\s*$/, '');
  if (!now || !question.trim()) return '';
  const lines = docLines(String(input.material ?? ''));
  return hoursNote(question, lines, now) || daysNote(question, lines, now);
}
