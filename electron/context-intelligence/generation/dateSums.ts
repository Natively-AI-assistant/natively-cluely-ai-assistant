/**
 * A DEADLINE THE NOTES GIVE AS A DATE AND A NUMBER OF DAYS (2026-12-20).
 *
 * The notes: "Sanitary licence: inspection booked for Thursday 29 April; the result comes within 5 working days."
 * Asked "Is the sanitary licence through yet?", the answer said "not yet" and left the result at "early May" or "the
 * end of April at the earliest": the date was worked out in 6 of 24 replays. With the sum done here and given beside
 * today's date, in 23 of 24 ("so by Thursday 6 May at the latest, two days before we open").
 *
 * Only what can be counted without guessing: a line of the user's documents that holds exactly ONE date and exactly
 * ONE period of the form "within N (working) days" or "N (working) days after / later" (after an event only when the
 * line names that event before: "confirmed on 8 March ... 14 days after confirmation"). Not "within 30 days of the
 * sending date" (the count starts at another event), not a date in another sentence of the line unless the event is named, not "takes twelve working days" from a start date (whether the
 * first day counts depends on the work), not a spoken line of the meeting. A date without a year needs its weekday
 * written, which fixes the year. Working days are Monday to Friday, or Monday to Saturday when the line says so;
 * public holidays are not known here and the line says how it counted.
 * NATIVELY_DATE_SUMS=0 turns it off. Date arithmetic only: the same on macOS and Windows.
 */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const WEEKDAY = '(sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?)';
const DMY_RE = new RegExp(String.raw`(?:\b${WEEKDAY}\.?,?\s+)?(?:the\s+)?\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH}\b\.?(?:,?\s+((?:19|20)\d{2}))?`, 'gi');
const MDY_RE = new RegExp(String.raw`(?:\b${WEEKDAY}\.?,?\s+)?\b${MONTH}\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+((?:19|20)\d{2}))?`, 'gi');
const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fourteen: 14, fifteen: 15, twenty: 20, thirty: 30, sixty: 60, ninety: 90 };
const COUNT = String.raw`(\d{1,3}|${Object.keys(WORDS).join('|')})`;
const KIND = String.raw`(?:(working|business|calendar)\s+)?`;
const PERIOD_RE = new RegExp(String.raw`\bwithin\s+${COUNT}\s+${KIND}days?\b(?!\s+(?:of|before|prior)\b)|\b${COUNT}\s+${KIND}days?\s+(?:after|later)\b`, 'gi');
const SPOKEN_LINE_RE = /^\s*(?:\[[^\]\n]{1,40}\]:|Assistant:|User:|Question heard in the meeting:)/;
const SIX_DAY_RE = /\bmon(?:day)?\s*(?:to|through|[-–])\s*sat(?:urday)?\b/i;
export const DATE_SUMS_MAX_ITEMS = 3;
export const DATE_SUMS_MAX_DAYS = 120;

const monthIndex = (name: string): number => MONTHS.findIndex((m) => m.toLowerCase().startsWith(name.toLowerCase().slice(0, 3)));
const weekdayIndex = (name: string): number => WEEKDAYS.findIndex((w) => w.toLowerCase().startsWith(name.toLowerCase().slice(0, 3)));
const real = (year: number, month: number, day: number): Date | null => {
  if (month < 0 || month > 11 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month, day));
  return d.getUTCMonth() === month && d.getUTCDate() === day ? d : null;
};
const label = (d: Date): string => `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;

/** The one date a line holds, or null when it holds none, several, or one whose year cannot be told. */
function oneDate(line: string, thisYear: number): Date | null {
  const found = new Map<string, Date | null>();
  const add = (weekday: string | undefined, day: number, month: number, year: string | undefined): void => {
    const key = `${day}-${month}`;
    let date: Date | null = null;
    if (year) {
      date = real(Number(year), month, day);
      if (date && weekday && date.getUTCDay() !== weekdayIndex(weekday)) date = null;
    } else if (weekday) {
      const fits = [thisYear, thisYear + 1, thisYear - 1].map((y) => real(y, month, day)).filter((d): d is Date => Boolean(d) && (d as Date).getUTCDay() === weekdayIndex(weekday));
      date = fits.length === 1 ? fits[0] : null;
    }
    if (!found.has(key) || (date && !found.get(key))) found.set(key, date);
  };
  for (const m of line.matchAll(DMY_RE)) add(m[1], Number(m[2]), monthIndex(m[3]), m[4]);
  for (const m of line.matchAll(MDY_RE)) add(m[1], Number(m[3]), monthIndex(m[2]), m[4]);
  return found.size === 1 ? [...found.values()][0] : null;
}

/** Each sum a document line allows, as a sentence: "5 working days after Thursday 29 April 2027 is Thursday 6 May 2027, counting Monday to Friday". */
export function dateSums(now: Date, documents: string | undefined): string[] {
  if (process.env.NATIVELY_DATE_SUMS === '0') return [];
  const d0 = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const out: string[] = [];
  for (const line of String(documents ?? '').split('\n')) {
    if (out.length >= DATE_SUMS_MAX_ITEMS) break;
    if (!line.trim() || SPOKEN_LINE_RE.test(line)) continue;
    const periods = [...line.matchAll(PERIOD_RE)];
    if (periods.length !== 1) continue;
    const p = periods[0];
    const raw = (p[1] ?? p[3] ?? '').toLowerCase();
    const n = /^\d+$/.test(raw) ? Number(raw) : WORDS[raw];
    const kind = (p[2] ?? p[4] ?? '').toLowerCase();
    if (!n || n < 1 || n > DATE_SUMS_MAX_DAYS) continue;
    // "14 days after confirmation": the event must be the one the line dates ("confirmed on 8 March"). "30 days after
    // delivery" on a line that dates the order counts from something else.
    const event = /^\s+(?:the\s+|that\s+|this\s+)?(\p{L}{4,})/u.exec(line.slice((p.index ?? 0) + p[0].length));
    if (event && /(?:after|later)$/i.test(p[0]) && !/^(?:that|then|this|which|when)$/i.test(event[1])
      && !line.slice(0, p.index ?? 0).toLowerCase().includes(event[1].toLowerCase().slice(0, 6))) continue;
    const from = oneDate(line, d0.getFullYear());
    if (!from) continue;
    // Without the event named, the date must stand in the period's own sentence: "Claims within 30 days. Next review
    // on Friday 5 March 2027." are two things.
    const named = Boolean(event) && /(?:after|later)$/i.test(p[0]) && !/^(?:that|then|this|which|when)$/i.test((event as RegExpExecArray)[1]);
    if (!named) {
      const at = p.index ?? 0;
      const start = Math.max(line.lastIndexOf('. ', at), line.lastIndexOf('? ', at), line.lastIndexOf('! ', at)) + 1;
      const stop = line.slice(at).search(/[.?!](?:\s|$)/);
      if (!oneDate(line.slice(start, stop < 0 ? line.length : at + stop), d0.getFullYear())) continue;
    }
    const working = kind === 'working' || kind === 'business';
    const sixDays = working && SIX_DAY_RE.test(line);
    const to = new Date(from.getTime());
    for (let left = n; left > 0;) {
      to.setUTCDate(to.getUTCDate() + 1);
      const dow = to.getUTCDay();
      if (!working || (dow !== 0 && (sixDays || dow !== 6))) left -= 1;
    }
    const said = `${n} ${working ? 'working ' : ''}day${n === 1 ? '' : 's'} after ${label(from)} is ${label(to)}${working ? `, counting Monday to ${sixDays ? 'Saturday' : 'Friday'}` : ''}`;
    if (!out.includes(said)) out.push(said);
  }
  return out;
}

/** Joins the sums onto the "(Worked out in code: ...)" remark that follows today's date, or opens one. */
export function withDateSums(distances: string, now: Date, documents: string | undefined): string {
  const sums = dateSums(now, documents);
  if (!sums.length) return distances;
  return distances.endsWith('.)') ? `${distances.slice(0, -2)}. ${sums.join('; ')}.)` : `${distances} (Worked out in code: ${sums.join('; ')}.)`;
}
