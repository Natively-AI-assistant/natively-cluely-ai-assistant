/**
 * A WEEKDAY SAID NEXT TO A DATE IS CHECKED AGAINST THE CALENDAR, BEFORE IT IS SHOWN (2026-12-19).
 *
 * Asked "we need final numbers ten days before, what date would that be for you?" with the dinner on Saturday
 * 17 April 2027, the answer was now and then "Tuesday 7 April". 7 April 2027 is a Wednesday (7 April 2026 was a
 * Tuesday: the model recalls a calendar instead of counting). It happened in 2 of 14 recordings of that meeting and
 * in 2 of 24 replays of one of them; a sentence telling the model to count the weekday changed nothing (1 of 48
 * wrong with it, 0 of 48 without, on another recording's request). The weekday of a date is not a matter of opinion,
 * so code decides it: where an answer writes a weekday straight before a day and a month, and that weekday is wrong
 * for the year the date belongs to, the weekday word is replaced. Nothing else in the answer is touched.
 *
 * WHICH YEAR. The one written after the date; else the one the prompt's own material gives that day and month,
 * when it gives exactly one; else the occurrence that lies from 90 days back to 180 days ahead of today. Any other
 * date is left alone: "Tuesday 5 October" said in March may be last autumn or the next, and a wrong correction is
 * worse than none. (The slip itself is the weekday of the year before, so "right for some year" cannot be the test.)
 * LEFT ALONE ON PURPOSE. A weekday and date that the prompt's material itself pairs (a document, a line someone
 * said): the answer is quoting, and the app does not correct the user's documents or the other person. Text inside
 * a code fence. Any prompt without the "# Today" line: without it the app has not told the model the date either.
 *
 * IN THE STREAM. The text is corrected before the first paint, never after: the filter holds back at most the few
 * words from a weekday name to the end of its date, and nothing when no weekday name is in sight.
 * NATIVELY_WEEKDAY_FIX=0 turns it off. String and calendar work only: the same on macOS and Windows.
 */
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'Jun', 'Jul', 'Aug', 'Sep', 'Sept', 'Oct', 'Nov', 'Dec'];
const ORDINALS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12,
  thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20,
  'twenty-first': 21, 'twenty-second': 22, 'twenty-third': 23, 'twenty-fourth': 24, 'twenty-fifth': 25, 'twenty-sixth': 26,
  'twenty-seventh': 27, 'twenty-eighth': 28, 'twenty-ninth': 29, thirtieth: 30, 'thirty-first': 31,
};
const ORDINAL_WORDS = Object.keys(ORDINALS).sort((a, b) => b.length - a.length);
const WD = `(${WEEKDAYS.join('|')})`;
const MONTH = `(${[...MONTHS, ...MONTH_SHORT].sort((a, b) => b.length - a.length).join('|')})\\b\\.?`;
const DAY = `(\\d{1,2}(?:st|nd|rd|th)?|${ORDINAL_WORDS.map((w) => w.replace('-', '[- ]')).join('|')})`;
/** Between the weekday and the date: a comma, spaces, bold marks. */
const GAP = '((?:\\*\\*)?,?\\s+(?:\\*\\*)?)';
const YEAR = '(?:(,?\\s+)((?:19|20)\\d{2})\\b)?';
/** "Tuesday 7 April", "Tuesday the seventh of April 2027". */
const DAY_FIRST = `\\b${WD}${GAP}((?:the\\s+)?)${DAY}((?:\\s+of)?\\s+)${MONTH}${YEAR}`;
/** "Tuesday, April 7", "Tuesday April the 7th, 2027". */
const MONTH_FIRST = `\\b${WD}${GAP}${MONTH}(\\s+(?:the\\s+)?)${DAY}\\b${YEAR}`;
const DAY_FIRST_RE = (): RegExp => new RegExp(DAY_FIRST, 'gi');
const MONTH_FIRST_RE = (): RegExp => new RegExp(MONTH_FIRST, 'gi');
const TODAY_RE = new RegExp(`# Today\\nIt is ${WD} (\\d{1,2}) (${MONTHS.join('|')}) ((?:19|20)\\d{2}) where the user is\\.`);
const FULL_DMY_RE = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH},?\\s+((?:19|20)\\d{2})\\b`, 'gi');
const FULL_MDY_RE = new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+((?:19|20)\\d{2})\\b`, 'gi');
export const WEEKDAY_FIX_BACK_DAYS = 90;
export const WEEKDAY_FIX_AHEAD_DAYS = 180;
/** The longest run the stream holds back while a date may still be arriving. */
export const WEEKDAY_FIX_HOLD_CHARS = 48;

const monthIndex = (name: string): number => MONTHS.findIndex((m) => m.toLowerCase().startsWith(name.toLowerCase().replace(/\.$/, '').slice(0, 3)));
const dayNumber = (token: string): number => (/^\d/.test(token) ? parseInt(token, 10) : ORDINALS[token.toLowerCase().replace(/\s+/g, '-')] ?? 0);
const realDate = (year: number, month: number, day: number): Date | null => {
  if (month < 0 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month, day));
  return d.getUTCMonth() === month && d.getUTCDate() === day ? d : null;
};
const likeOriginal = (name: string, original: string): string => (original === original.toUpperCase() ? name.toUpperCase() : original === original.toLowerCase() ? name.toLowerCase() : name);

export interface WeekdayFixContext {
  /** Midnight UTC of the user's "today", as the prompt states it. */
  today: number;
  /** day-month -> the years the prompt's material writes for it. */
  years: Map<string, Set<number>>;
  /** weekday|day|month pairs the prompt's material itself writes. */
  quoted: Set<string>;
}

/** Reads the date and the material from the prompt the model was given. No "# Today" line: no context, nothing is corrected. */
export function weekdayFixContext(...material: Array<string | undefined>): WeekdayFixContext | null {
  if (process.env.NATIVELY_WEEKDAY_FIX === '0') return null;
  const text = material.filter((m): m is string => typeof m === 'string' && m.length > 0).join('\n');
  const t = TODAY_RE.exec(text);
  if (!t) return null;
  const today = realDate(Number(t[4]), MONTHS.indexOf(t[3]), Number(t[2]));
  if (!today) return null;
  return contextFrom(today, text);
}

/** The same context from a known "today" (year, month from 0, day) and the material, for the note at the question. */
export function weekdayContextFor(today: { year: number; month: number; day: number }, ...material: Array<string | undefined>): WeekdayFixContext | null {
  const date = realDate(today.year, today.month, today.day);
  return date ? contextFrom(date, material.filter((m): m is string => typeof m === 'string' && m.length > 0).join('\n')) : null;
}

/** Every weekday written straight before a day and a month, in the order written. */
export function weekdayDatePairs(text: string): Array<{ weekday: string; day: number; month: number; year?: string }> {
  const found: Array<{ at: number; weekday: string; day: number; month: number; year?: string }> = [];
  for (const m of text.matchAll(DAY_FIRST_RE())) found.push({ at: m.index ?? 0, weekday: m[1], day: dayNumber(m[4]), month: monthIndex(m[6]), year: m[8] });
  for (const m of text.matchAll(MONTH_FIRST_RE())) found.push({ at: m.index ?? 0, weekday: m[1], day: dayNumber(m[5]), month: monthIndex(m[3]), year: m[7] });
  return found.filter((p) => p.day > 0 && p.month >= 0).sort((a, b) => a.at - b.at).map(({ at: _at, ...p }) => p);
}

/**
 * A weekday straight before a day with NO month: "on Tuesday the twenty fourth", "Monday the 13th". Only an ordinal
 * ("24th", "twenty fourth"): "Tuesday 2 pm" and "Monday 3 people" are not dates. Not when a month follows (that is a
 * pair above).
 */
export function weekdayDayOnly(text: string): Array<{ weekday: string; day: number }> {
  const ord = `(\\d{1,2}(?:st|nd|rd|th)|${ORDINAL_WORDS.map((w) => w.replace('-', '[- ]')).join('|')})`;
  const re = new RegExp(`\\b${WD}${GAP}(?:the\\s+)?${ord}\\b(?!(?:\\s+of)?\\s+${MONTH})`, 'gi');
  return [...text.matchAll(re)].map((m) => ({ weekday: m[1], day: dayNumber(m[3]) })).filter((p) => p.day > 0);
}

/** Every month the text gives with a year ("March 2027", "2 March 2027"), as [year, month from 0]. */
export function monthsWithYear(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const m of text.matchAll(new RegExp(`\\b${MONTH},?\\s+((?:19|20)\\d{2})\\b`, 'gi'))) { const month = monthIndex(m[1]); if (month >= 0) out.push([Number(m[2]), month]); }
  return out;
}

/** A real calendar date at UTC midnight, or null ("31 April"). */
export function calendarDate(year: number, month: number, day: number): Date | null { return realDate(year, month, day); }

function contextFrom(today: Date, text: string): WeekdayFixContext {
  const years = new Map<string, Set<number>>();
  const addYear = (day: number, month: number, year: number): void => {
    if (!realDate(year, month, day)) return;
    const key = `${day}-${month}`;
    if (!years.has(key)) years.set(key, new Set());
    years.get(key)?.add(year);
  };
  for (const m of text.matchAll(FULL_DMY_RE)) addYear(Number(m[1]), monthIndex(m[2]), Number(m[3]));
  for (const m of text.matchAll(FULL_MDY_RE)) addYear(Number(m[2]), monthIndex(m[1]), Number(m[3]));
  const quoted = new Set<string>();
  // The Today line itself is the app's, and right by construction: it is not a quotation to protect.
  const rest = text.replace(TODAY_RE, '');
  for (const m of rest.matchAll(DAY_FIRST_RE())) quoted.add(`${m[1].toLowerCase()}|${dayNumber(m[4])}|${monthIndex(m[6])}`);
  for (const m of rest.matchAll(MONTH_FIRST_RE())) quoted.add(`${m[1].toLowerCase()}|${dayNumber(m[5])}|${monthIndex(m[3])}`);
  return { today: today.getTime(), years, quoted };
}

function rightWeekday(ctx: WeekdayFixContext, said: string, day: number, month: number, yearSaid: string | undefined): string | null {
  if (month < 0 || !day) return null;
  if (ctx.quoted.has(`${said.toLowerCase()}|${day}|${month}`)) return null;
  const date = dateMeant(ctx, day, month, yearSaid);
  if (!date) return null;
  const right = WEEKDAYS[date.getUTCDay()];
  return right.toLowerCase() === said.toLowerCase() ? null : likeOriginal(right, said);
}

/** WHICH YEAR (see the top of the file). Null when the date could be in more than one. */
export function dateMeant(ctx: WeekdayFixContext, day: number, month: number, yearSaid: string | undefined): Date | null {
  if (month < 0 || !day) return null;
  let date: Date | null = null;
  if (yearSaid) date = realDate(Number(yearSaid), month, day);
  else {
    const known = ctx.years.get(`${day}-${month}`);
    if (known && known.size === 1) date = realDate([...known][0], month, day);
    else if (!known) {
      const y0 = new Date(ctx.today).getUTCFullYear();
      for (const y of [y0 - 1, y0, y0 + 1]) {
        const d = realDate(y, month, day);
        if (!d) continue;
        const days = Math.round((d.getTime() - ctx.today) / 86400000);
        if (days >= -WEEKDAY_FIX_BACK_DAYS && days <= WEEKDAY_FIX_AHEAD_DAYS) { date = d; break; }
      }
    }
  }
  return date;
}

/** Corrects every wrong weekday in a finished answer, outside fenced code. Returns the text and how many were corrected. */
export function fixWeekdays(text: string, ctx: WeekdayFixContext | null): { text: string; fixed: number } {
  if (!ctx || !text) return { text, fixed: 0 };
  let fixed = 0;
  const parts = text.split('```').map((part, i) => {
    if (i % 2 === 1) return part;
    const r = fixProse(part, ctx);
    fixed += r.fixed;
    return r.text;
  });
  return { text: parts.join('```'), fixed };
}

function fixProse(text: string, ctx: WeekdayFixContext | null): { text: string; fixed: number } {
  if (!ctx || !text) return { text, fixed: 0 };
  let fixed = 0;
  const dayFirst = text.replace(DAY_FIRST_RE(), (whole: string, wd: string, _gap: string, _the: string, day: string, _of: string, month: string, _ysep: string | undefined, year: string | undefined) => {
    const right = rightWeekday(ctx, wd, dayNumber(day), monthIndex(month), year);
    if (!right) return whole;
    fixed++;
    return right + whole.slice(wd.length);
  });
  const out = dayFirst.replace(MONTH_FIRST_RE(), (whole: string, wd: string, _gap: string, month: string, _the: string, day: string, _ysep: string | undefined, year: string | undefined) => {
    const right = rightWeekday(ctx, wd, dayNumber(day), monthIndex(month), year);
    if (!right) return whole;
    fixed++;
    return right + whole.slice(wd.length);
  });
  return { text: out, fixed };
}

const WEEKDAY_WORD_RE = new RegExp(`\\b${WD}\\b`, 'gi');
const PARTIAL_WEEKDAY_RE = /(?:^|[^A-Za-z])([A-Za-z]{1,8})$/;
const DATE_WORDS = ['the', 'of', ...ORDINAL_WORDS.flatMap((w) => w.split('-')), ...MONTHS.map((m) => m.toLowerCase()), ...MONTH_SHORT.map((m) => m.toLowerCase())];
const NUMERIC_DAY_RE = /^\d{1,2}(?:st|nd|rd|th)?$/;
const YEAR_COMING_RE = /^,?\s*(?:\d{0,3})?$/;

/** May the text after a weekday name still turn into a date? Only date words so far, and the last one may be unfinished. */
function mayBecomeDate(afterWeekday: string): boolean {
  if (/[.?!;:\n()[\]"]/.test(afterWeekday.replace(/\b(?:jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\./gi, ''))) return false;
  const endsOpen = !/\s$/.test(afterWeekday);
  const words = afterWeekday.replace(/\*\*/g, ' ').replace(/,/g, ' ').toLowerCase().split(/[\s-]+/).filter(Boolean);
  if (words.length > 6) return false;
  return words.every((w, i) => {
    const last = i === words.length - 1 && endsOpen;
    if (/^\d/.test(w)) return last ? /^\d{1,2}[a-z]{0,2}$/.test(w) || /^\d{1,4}$/.test(w) : NUMERIC_DAY_RE.test(w) || /^(?:19|20)\d{2}$/.test(w);
    return last ? DATE_WORDS.some((d) => d.startsWith(w)) : DATE_WORDS.includes(w);
  });
}

/**
 * The stream form. feed() returns what may be shown now; finish() returns the rest. A fenced code block passes
 * through uncorrected.
 */
export class StreamingWeekdayFixer {
  private buf = '';
  private inFence = false;
  /** How many weekdays this stream corrected. */
  public fixed = 0;

  constructor(private readonly ctx: WeekdayFixContext | null) {}

  feed(chunk: string): string {
    if (!this.ctx) return chunk;
    if (!chunk) return '';
    this.buf += chunk;
    return this.drain(false);
  }

  finish(): string {
    if (!this.ctx) return '';
    return this.drain(true);
  }

  /** Where the held-back tail starts, or -1 when everything may go. */
  private holdFrom(): number {
    const buf = this.buf;
    let last: RegExpExecArray | null = null;
    WEEKDAY_WORD_RE.lastIndex = 0;
    for (let m = WEEKDAY_WORD_RE.exec(buf); m; m = WEEKDAY_WORD_RE.exec(buf)) last = m;
    if (last) {
      const tail = buf.slice(last.index);
      const after = tail.slice(last[0].length);
      const whole = new RegExp(`^(?:${DAY_FIRST}|${MONTH_FIRST})`, 'i').exec(tail);
      if (whole) {
        // The date is complete; a year may still follow it.
        const rest = tail.slice(whole[0].length);
        if (YEAR_COMING_RE.test(rest) && !/(?:19|20)\d{2}$/.test(whole[0])) return last.index;
      } else if (tail.length <= WEEKDAY_FIX_HOLD_CHARS && mayBecomeDate(after)) return last.index;
    }
    // A weekday name cut in two by the chunk boundary: "Wednes" + "day 7 April".
    const partial = PARTIAL_WEEKDAY_RE.exec(buf);
    if (partial) {
      const word = partial[1].toLowerCase();
      if (WEEKDAYS.some((w) => w.toLowerCase().startsWith(word) && w.length > word.length)) return buf.length - partial[1].length;
    }
    return -1;
  }

  private drain(final: boolean): string {
    const hold = final ? -1 : this.holdFrom();
    const ready = hold < 0 ? this.buf : this.buf.slice(0, hold);
    this.buf = hold < 0 ? '' : this.buf.slice(hold);
    if (!ready) return '';
    // A fence mark cut by the chunk boundary stays with the next piece.
    let text = ready;
    if (!final) {
      const ticks = /(?:^|[^`])(`{1,2})$/.exec(text);
      if (ticks) { text = text.slice(0, -ticks[1].length); this.buf = ticks[1] + this.buf; }
    }
    const parts = text.split('```');
    const out = parts.map((part, i) => {
      if (i > 0) this.inFence = !this.inFence;
      if (this.inFence) return part;
      const r = fixProse(part, this.ctx);
      this.fixed += r.fixed;
      return r.text;
    });
    return out.join('```');
  }
}
