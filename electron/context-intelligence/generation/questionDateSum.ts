/**
 * A DATE COUNTED FROM A DATE IN THE QUESTION AND A PERIOD IN THE NOTES (2026-12-20)
 *
 * "If I want to spread it on Monday the sixth of September, when do I have to start making it?" The notes: "It needs
 * 18 days to ferment before it is spread." Eighteen days before Monday 6 September 2027 is Thursday 19 August; one of
 * two recordings said "around Friday the twentieth of August". "If you handed in your notice today, when could you
 * start?" with "Notice period: 30 days" on the résumé came back as "about a month from now" in 2 of 2 recordings, and
 * "on Monday the fifteenth, when would you be free?" with 45 days as "around the end of April" in 1 of 2. The app
 * already works out a deadline that the notes give as a date and a number of days (dateSums.ts) and a supposed notice
 * against a date (supposedNotice.ts). Here the date comes from the question and the period from the notes, so neither
 * applies and the model counts by itself.
 *
 * Code does the sum and one line under the question states it. Kept narrow:
 *  - only a question heard in the meeting that asks when ("when", "what date", "which day", "how soon");
 *  - exactly one date in the question: a weekday with a day and a month, a weekday with a day ("Monday the fifteenth":
 *    the next such day, and only when it has that weekday), a day and a month, or "today";
 *  - exactly one line of the user's documents (never a spoken line) that shares a word with the question and holds
 *    one period in days, weeks or months. A range ("10 to 14 days"), a rate ("every 3 months") and a line with two
 *    periods are left alone;
 *  - counted back when that line says "before" after the period ("18 days to ferment before it is spread"), or the
 *    question asks for the latest start ("by when", "how early"); otherwise counted on;
 *  - work that starts on the date and is asked for its end ("if he starts on Monday the seventh of June, when will
 *    the works be finished?", notes: "they take 15 working days") counts the first day: Friday 25 June, not Monday 28.
 *    A wait (notice, delivery, "when is my first night shift") starts counting the day after. Days only: "three
 *    months from 15 April" is 15 July either way;
 *  - a date counted back that would lie before today gets no line;
 *  - working days are Monday to Friday, or Monday to Saturday when the line says so.
 *
 * A RATE INSTEAD OF A PERIOD (same day). "If your crew starts on Thursday the twenty second of April, when is the last
 * pump in?" The sheet: "One crew fits 3 pumps a day, Monday to Saturday"; the buyer said "fifteen S3 pumps". 15 / 3 is
 * 5 working days, so Tuesday 27 April; 3 of 4 recordings said Wednesday 28 April (the Saturday skipped). The test sets
 * hold more of the kind ("one technician fits 6 vehicles a day, Monday to Friday" for 42 vehicles). When no line
 * gives a period, a line that gives a rate per day and its working week counts too, with the number of things taken
 * from the question or, failing that, from what was said aloud in the meeting: exactly one such number for that word.
 * Only for work that starts on the date and is asked for its end, so the first day counts.
 * NATIVELY_QUESTION_DATE_SUM=0 turns it all off; NATIVELY_QUESTION_DATE_RATE=0 only the rate.
 * Text and calendar only: the same on macOS and Windows.
 */
import { calendarDate, dateMeant, weekdayContextFor, weekdayDatePairs, weekdayDayOnly } from '../../llm/weekdayFix';
import { supposedNotice } from './supposedNotice';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth',
  'eighteenth', 'nineteenth', 'twentieth', 'twenty first', 'twenty second', 'twenty third', 'twenty fourth', 'twenty fifth', 'twenty sixth', 'twenty seventh', 'twenty eighth', 'twenty ninth', 'thirtieth', 'thirty first'];
const MONTH = '(january|february|march|april|may|june|july|august|september|october|november|december)';
const DAY = String.raw`(\d{1,2})(?:st|nd|rd|th)?|(${[...ORDINALS].reverse().map((o) => o.replace(' ', '[- ]')).join('|')})`;
const DAY_MONTH_RE = new RegExp(String.raw`(?<![\p{L}\d])(?:the\s+)?(?:${DAY})\s+(?:of\s+)?${MONTH}(?![\p{L}])`, 'giu');
const MONTH_DAY_RE = new RegExp(String.raw`(?<![\p{L}])${MONTH}\s+(?:the\s+)?(?:${DAY})(?![\p{L}\d])`, 'giu');
const WHEN_RE = /(?<![\p{L}])(?:when|what date|what day|which (?:day|date)|how soon|by what date)(?![\p{L}])/iu;
const TODAY_RE = /(?<![\p{L}])(?:today|right now|this (?:morning|afternoon|evening))(?![\p{L}])/iu;
const STARTS_ON_IT_RE = /(?<![\p{L}])(?:starts?|started|starting|begins?|beginning|kicks? off)(?![\p{L}])/iu;
const ASKS_THE_END_RE = /(?<![\p{L}])(?:finish(?:ed|es)?|ends?|ended|done|completed?|over|last day|the last)(?![\p{L}])/iu;
const LATEST_START_RE = /(?<![\p{L}])(?:by when|how early|how far ahead|how long before|at the latest|the latest)(?![\p{L}])/iu;
/** "When do we have to order so that the desks are here by 20 April?": the date is the end, the start is asked for.
 *  Ten working days AFTER 20 April were given (2026-12-25). */
export const ASKS_THE_START_RE = /\bwhen\b[^.?!,;]{0,25}?\b(?:have to|has to|need to|needs to|must|should|ought to|to|(?:do|would) (?:i|we))\s+(?:\w+\s+){0,2}?(?:order|give|hand in|put in|resign|apply|submit|send|book|ask|request|file|register)\b/i;
/** "... if the return arrives on 20 April": the date is where the count starts, whoever has to act after it (2026-12-26). */
const DATE_IS_THE_CONDITION_RE = new RegExp(String.raw`(?<!^\s*(?:and|so|but|ok|okay)?\s*)\b(?:if|after|once|when|as soon as)\b[^.?!]*?(?:\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH}|${MONTH}\s+(?:the\s+)?\d{1,2})`, 'i');
const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fourteen: 14, fifteen: 15, eighteen: 18, twenty: 20, thirty: 30,
  'forty five': 45, 'forty-five': 45, sixty: 60, ninety: 90 };
const COUNT = String.raw`(\d{1,3}|${Object.keys(WORDS).join('|')})`;
const PERIOD_RE = new RegExp(String.raw`(?<![\p{L}\d.,/-])${COUNT}\s+(?:(working|business|calendar)\s+)?(day|week|month)s?(?![\p{L}-])`, 'giu');
/** The second number of a range ("10 to 14 days", "10-14 days"), or a rate or a look back ("every 3 months", "the last 30 days"). */
const RANGE_BEFORE_RE = /(?:\d\s*(?:to|or|and|[-–])\s*|\b(?:every|each|per|a|within the last|the last|the past|past|last)\s+)$/i;
const RANGE_AFTER_RE = /^\s*(?:to|or|[-–])\s*\d/i;
const SPOKEN_LINE_RE = /^\s*(?:\[[^\]\n]{1,40}\]:|Assistant:|User:|Question heard in the meeting:)/;
const TRANSCRIPT_EVIDENCE_RE = /<evidence\b[^>]*\bsource_type="(?:MEETING_TRANSCRIPT|SCREEN_CONTEXT)"[^>]*>[\s\S]*?<\/evidence>/g;
const RESOLVER_TAIL_RE = /\s*\(referring to:[^)]*\)\s*$/i;
const SIX_DAY_RE = /\bmon(?:day)?\s*(?:to|through|[-–])\s*sat(?:urday)?\b/i;
/** Words a question and a line share without being about the same thing. */
const COMMON = new Set(['would', 'could', 'should', 'there', 'their', 'about', 'which', 'where', 'start', 'today', 'after', 'befor', 'still', 'first', 'thing', 'going', 'these', 'those', 'every', 'never', 'again', 'think',
  'right', 'might', 'other', 'under', 'until', 'while', 'being', 'great', 'thank', 'pleas', 'reall', 'maybe', 'sorry', 'whole', 'makin', 'somet', 'anyth', 'anyon', 'peopl', 'weeks', 'month', 'years',
  ...WEEKDAYS.map((w) => w.toLowerCase().slice(0, 5)), ...MONTHS.map((m) => m.toLowerCase().slice(0, 5)), ...ORDINALS.map((o) => o.replace(' ', '').slice(0, 5))]);
export const QUESTION_DATE_SUM_MAX_DAYS = 366;
const UNITS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19 };
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const NUMBER = String.raw`(\d{1,3}(?:,\d{3})?|(?:${Object.keys(TENS).join('|')})(?:[- ](?:${Object.keys(UNITS).slice(0, 9).join('|')}))?|${Object.keys(UNITS).join('|')}|a hundred)`;
/** "fifteen", "forty-two", "42", "a hundred" as a number, or NaN. */
export function numberFrom(text: string): number {
  const t = String(text).toLowerCase().trim();
  if (/^\d/.test(t)) return Number(t.replace(/,/g, ''));
  if (t === 'a hundred') return 100;
  const [tens, unit] = t.split(/[- ]/);
  if (TENS[tens] !== undefined) return TENS[tens] + (unit ? UNITS[unit] ?? NaN : 0);
  return UNITS[t] ?? NaN;
}
/** "One crew fits 3 pumps a day": the rate's number and the thing counted (singular, roughly). */
const RATE_RE = new RegExp(String.raw`(?<![\p{L}\d.,/-])${NUMBER}\s+(?:[\p{L}\d-]+\s+)??([\p{L}]{3,})\s+(?:a|per|each)\s+(?:working\s+)?day(?![\p{L}])`, 'giu');
const WORK_WEEK_RE = /\bmon(?:day)?s?\s*(?:to|through|until|[-–])\s*(fri(?:day)?|sat(?:urday)?)s?\b/i;
/** A line of speech in the conversation (not a suggested answer). */
const SPOKEN_SPEECH_RE = /^\s*(?:\[(?!ASSISTANT)[^\]\n]{1,40}\]:|Question heard in the meeting:)/;
const NOT_DESCRIBING = new Set(['on', 'of', 'the', 'a', 'an', 'to', 'for', 'in', 'at', 'per', 'with', 'and', 'or', 'by', 'from', 'more', 'less', 'than', 'each', 'every', 'other', 'extra', 'years', 'year', 'months', 'month',
  'weeks', 'week', 'days', 'day', 'hours', 'hour', 'minutes', 'percent', 'times']);
/**
 * "the rest within 14 days of installation" counts from the installation. When the period names what it counts from
 * and the question does not mention that, the line is about another date: "If we order on Thursday 22 April, when do
 * the pumps arrive?" shares "order" with "Payment: 40% with the order, the rest within 14 days of installation", and
 * 14 days after the order is not when anything arrives.
 */
const FROM_WHAT_RE = /^\s+(?:of|after|from|following)\s+(?:the\s+|your\s+|its\s+|their\s+|our\s+)?([\p{L}]{4,})/iu;
function countsFromSomethingElse(afterPeriod: string, question: string): boolean {
  const m = FROM_WHAT_RE.exec(afterPeriod);
  if (!m) return false;
  const word = m[1].toLowerCase();
  // "1 month from joining" against "If I join ...": the first four letters at the start of a word of the question.
  return !COMMON.has(word.slice(0, 5)) && !new RegExp(String.raw`(?<![\p{L}])${escapeRe(word.slice(0, 4))}`, 'iu').test(question);
}
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const utc = (y: number, m: number, d: number): Date => new Date(Date.UTC(y, m, d));
const written = (d: Date): string => `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
const stems = (text: string): Set<string> => new Set((text.toLowerCase().match(/[\p{L}]{5,}/gu) ?? []).map((w) => w.slice(0, 5)).filter((w) => !COMMON.has(w)));

export interface QuestionDateSum {
  /** The date the question names, at UTC midnight. */
  from: Date;
  /** True when the question said "today". */
  fromToday: boolean;
  count: number;
  unit: 'day' | 'week' | 'month';
  working: boolean;
  sixDayWeek: boolean;
  back: boolean;
  /** The date itself is day one (work that starts on it). */
  firstDayCounts: boolean;
  result: Date;
  /** When the period came from a rate: how many things, how many a day, and the word for them. */
  rate?: { total: number; perDay: number; noun: string };
}

/** The number of working days that a per-day rate and a number of things make, or null. */
function periodFromRate(question: string, material: string, conversation: string): { count: number; sixDayWeek: boolean; rate: NonNullable<QuestionDateSum['rate']> } | null {
  if (process.env.NATIVELY_QUESTION_DATE_RATE === '0') return null;
  const rates: Array<{ perDay: number; noun: string; plural: string; sixDayWeek: boolean }> = [];
  for (const line of material.split('\n')) {
    if (SPOKEN_LINE_RE.test(line) || /^\s*</.test(line)) continue;
    const week = WORK_WEEK_RE.exec(line);
    if (!week) continue;
    for (const m of line.matchAll(RATE_RE)) {
      const perDay = numberFrom(m[1]);
      const plural = m[2].toLowerCase();
      const noun = plural.endsWith('s') ? plural.slice(0, -1) : plural;
      if (!(perDay > 0) || !new RegExp(String.raw`(?<![\p{L}])${escapeRe(noun)}`, 'iu').test(question)) continue;
      rates.push({ perDay, noun, plural, sixDayWeek: /sat/i.test(week[1]) });
    }
  }
  if (rates.length !== 1) return null;
  const { perDay, noun, plural, sixDayWeek } = rates[0];
  // "fifteen S3 pumps", "42 vehicles": at most two describing words between the number and the thing. Not "Two years
  // on the pumps" (a word like "years" or "on" in between) and not "one pump", which is the unit, not a count.
  const countRe = new RegExp(String.raw`(?<![\p{L}\d.,/-])${NUMBER}\s+((?:[\p{L}\d-]+\s+){0,2}?)${escapeRe(noun)}(?:es|s)?(?![\p{L}])`, 'giu');
  const countsIn = (text: string): number[] => [...new Set([...text.matchAll(countRe)]
    .filter((m) => !String(m[2] ?? '').toLowerCase().split(/\s+/).some((w) => NOT_DESCRIBING.has(w)))
    .map((m) => numberFrom(m[1])).filter((n) => n > 1 && n !== perDay))];
  let counts = countsIn(question);
  if (counts.length === 0) counts = countsIn(conversation.split('\n').filter((l) => SPOKEN_SPEECH_RE.test(l)).join('\n'));
  if (counts.length !== 1) return null;
  const count = Math.ceil(counts[0] / perDay);
  return count >= 1 ? { count, sixDayWeek, rate: { total: counts[0], perDay, noun: plural } } : null;
}

/** The one date the question names, or null when it names none or several. */
function dateInQuestion(question: string, now: Date, material: string): { date: Date; today: boolean } | null {
  const today = utc(now.getFullYear(), now.getMonth(), now.getDate());
  const pairs = weekdayDatePairs(question);
  const dayOnly = weekdayDayOnly(question);
  // "when may 2 of us start" is not the second of May: month first, "may" counts only with its capital.
  const plain = [...question.matchAll(DAY_MONTH_RE), ...[...question.matchAll(MONTH_DAY_RE)].filter((m) => m[1] !== 'may')];
  if (pairs.length > 1 || dayOnly.length > 1 || plain.length > 1 || (pairs.length === 0 && dayOnly.length + plain.length > 1)) return null;
  if (pairs.length === 1) {
    const ctx = weekdayContextFor({ year: now.getFullYear(), month: now.getMonth(), day: now.getDate() }, material, question);
    const date = ctx ? dateMeant(ctx, pairs[0].day, pairs[0].month, pairs[0].year) : null;
    return date && WEEKDAYS[date.getUTCDay()].toLowerCase() === pairs[0].weekday.toLowerCase() ? { date, today: false } : null;
  }
  if (dayOnly.length === 1) {
    const { day, weekday } = dayOnly[0];
    const date = day >= now.getDate() ? calendarDate(now.getFullYear(), now.getMonth(), day) : calendarDate(now.getMonth() === 11 ? now.getFullYear() + 1 : now.getFullYear(), (now.getMonth() + 1) % 12, day);
    return date && WEEKDAYS[date.getUTCDay()].toLowerCase() === weekday.toLowerCase() ? { date, today: false } : null;
  }
  if (plain.length === 1) {
    const m = plain[0];
    const monthFirst = MONTHS.some((name) => name.toLowerCase() === String(m[1] ?? '').toLowerCase());
    const dayText = monthFirst ? (m[2] ?? m[3]) : (m[1] ?? m[2]);
    const monthText = monthFirst ? m[1] : m[3];
    const day = /^\d/.test(String(dayText)) ? Number(dayText) : ORDINALS.indexOf(String(dayText).toLowerCase().replace(/-/g, ' ').replace(/\s+/g, ' ')) + 1;
    const month = MONTHS.findIndex((name) => name.toLowerCase() === String(monthText).toLowerCase());
    if (day < 1 || month < 0) return null;
    // No year: the next time that date comes round.
    let date = calendarDate(today.getUTCFullYear(), month, day);
    if (date && date.getTime() < today.getTime()) date = calendarDate(today.getUTCFullYear() + 1, month, day);
    return date ? { date, today: false } : null;
  }
  return TODAY_RE.test(question) ? { date: today, today: true } : null;
}

function addWorkingDays(from: Date, count: number, back: boolean, sixDayWeek: boolean): Date {
  let d = from; let left = count;
  while (left > 0) {
    d = new Date(d.getTime() + (back ? -1 : 1) * 86_400_000);
    const weekday = d.getUTCDay();
    if (weekday !== 0 && (sixDayWeek || weekday !== 6)) left -= 1;
  }
  return d;
}

/** The sum, or null when the question and the documents do not make exactly one. `now` is the user's own day. */
export function questionDateSum(input: { question: string | undefined; material?: string; conversation?: string; now: Date | undefined }): QuestionDateSum | null {
  const question = String(input.question ?? '').replace(RESOLVER_TAIL_RE, '');
  if (!WHEN_RE.test(question) || supposedNotice(question)) return null;
  const now = input.now instanceof Date && !Number.isNaN(input.now.getTime()) ? input.now : new Date();
  const material = String(input.material ?? '').replace(TRANSCRIPT_EVIDENCE_RE, '');
  const from = dateInQuestion(question, now, material);
  if (!from) return null;
  const asked = stems(question);
  const found: Array<{ line: string; count: number; kind: string | undefined; unit: string; end: number }> = [];
  // A question that shares no long word with any line ("when is the last pump in?") can still be counted from a rate.
  for (const line of asked.size ? material.split('\n') : []) {
    if (SPOKEN_LINE_RE.test(line) || /^\s*</.test(line)) continue;
    if (![...stems(line)].some((w) => asked.has(w))) continue;
    const periods = [...line.matchAll(PERIOD_RE)].filter((m) => !RANGE_BEFORE_RE.test(line.slice(0, m.index ?? 0)) && !RANGE_AFTER_RE.test(line.slice((m.index ?? 0) + m[0].length))
      && !countsFromSomethingElse(line.slice((m.index ?? 0) + m[0].length), question));
    if (periods.length === 0) continue;
    if (periods.length > 1) return null;
    const m = periods[0];
    const count = /^\d/.test(m[1]) ? Number(m[1]) : WORDS[m[1].toLowerCase()];
    found.push({ line, count, kind: m[2]?.toLowerCase(), unit: m[3].toLowerCase(), end: (m.index ?? 0) + m[0].length });
  }
  if (found.length === 0 && !from.today && STARTS_ON_IT_RE.test(question) && ASKS_THE_END_RE.test(question)) {
    const r = periodFromRate(question, material, String(input.conversation ?? ''));
    if (!r) return null;
    const result = addWorkingDays(from.date, r.count - 1, false, r.sixDayWeek);
    if (Math.abs(result.getTime() - from.date.getTime()) > QUESTION_DATE_SUM_MAX_DAYS * 86_400_000) return null;
    return { from: from.date, fromToday: false, count: r.count, unit: 'day', working: true, sixDayWeek: r.sixDayWeek, back: false, firstDayCounts: true, result, rate: r.rate };
  }
  if (found.length !== 1) return null;
  const { line, count, kind, unit, end } = found[0];
  if (!count) return null;
  const sentenceEnd = line.slice(end).search(/[.;!?](?:\s|$)/);
  const afterPeriod = sentenceEnd < 0 ? line.slice(end) : line.slice(end, end + sentenceEnd);
  const back = /(?<![\p{L}])before(?![\p{L}])/iu.test(afterPeriod) || LATEST_START_RE.test(question) || (!from.today && ASKS_THE_START_RE.test(question) && !DATE_IS_THE_CONDITION_RE.test(question));
  const working = kind === 'working' || kind === 'business';
  const sixDayWeek = working && SIX_DAY_RE.test(line);
  const sign = back ? -1 : 1;
  const firstDayCounts = unit === 'day' && !back && !from.today && STARTS_ON_IT_RE.test(question) && ASKS_THE_END_RE.test(question);
  const steps = firstDayCounts ? count - 1 : count;
  let result: Date;
  if (unit === 'month') {
    result = utc(from.date.getUTCFullYear(), from.date.getUTCMonth() + sign * count, from.date.getUTCDate());
    // 31 January plus one month is the last day of February, not 3 March.
    if (result.getUTCDate() !== from.date.getUTCDate()) result = utc(result.getUTCFullYear(), result.getUTCMonth(), 0);
  } else if (working && unit === 'day') result = addWorkingDays(from.date, steps, back, sixDayWeek);
  else result = new Date(from.date.getTime() + sign * (unit === 'week' ? count * 7 : steps) * 86_400_000);
  const today = utc(now.getFullYear(), now.getMonth(), now.getDate());
  if (Math.abs(result.getTime() - from.date.getTime()) > QUESTION_DATE_SUM_MAX_DAYS * 86_400_000) return null;
  if (back && result.getTime() < today.getTime()) return null;
  return { from: from.date, fromToday: from.today, count, unit: unit as QuestionDateSum['unit'], working, sixDayWeek, back, firstDayCounts, result };
}

export function questionDateSumNote(input: { question: string | undefined; heard: boolean; material?: string; conversation?: string; now: Date | undefined }): string {
  if (process.env.NATIVELY_QUESTION_DATE_SUM === '0' || !input.heard) return '';
  const sum = questionDateSum(input);
  if (!sum) return '';
  const period = `${sum.count} ${sum.working ? 'working ' : ''}${sum.unit}${sum.count === 1 ? '' : 's'}`;
  const from = sum.fromToday ? `today, ${written(sum.from)},` : written(sum.from);
  const counting = sum.working ? `, counting Monday to ${sum.sixDayWeek ? 'Saturday' : 'Friday'}` : '';
  if (sum.rate) return `\n(Worked out in code: ${sum.rate.total} ${sum.rate.noun} at ${sum.rate.perDay} a day is ${period}; starting on ${from}, that day counted as the first, they end on ${written(sum.result)}${counting}.)`;
  if (sum.firstDayCounts) return `\n(Worked out in code: ${period} starting on ${from}, that day counted as the first, end on ${written(sum.result)}${counting}.)`;
  return `\n(Worked out in code: ${period} ${sum.back ? 'before' : 'after'} ${from} is ${written(sum.result)}${counting}.)`;
}
