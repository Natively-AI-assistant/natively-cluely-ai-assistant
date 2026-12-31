/**
 * A RANGE OF DAYS IN THE NOTES, COUNTED IN CODE (2026-12-21).
 *
 * questionDateSum.ts counts one period from a date in the question and leaves ranges alone. A fresh set of nine
 * meetings had three questions about a range, each wrong in both recordings or one of two:
 *  - "If we pay on Monday the fifteenth, will it be running by Tuesday the sixth of April?" The sheet: "Installation
 *    time: 12 to 15 working days after the first payment ... holidays up to April 2027: Monday 22 March, Thursday 25
 *    March, Friday 26 March." That is Monday 5 April to Thursday 8 April; both recordings said a plain yes.
 *  - "If I order the away kit on Thursday the twenty fifth, will it be here before we leave?" with "delivered 12 to
 *    15 days after the order": Tuesday 6 April to Friday 9 April, against leaving on Thursday 8 April.
 *  - "When does that money come back? I fly home on Saturday the twentieth." with "Refunds go back to the card ... in
 *    7 to 10 working days": from today, Thursday 11 March, that is Monday 22 to Thursday 25 March; both recordings
 *    said before he flies.
 *
 * Code counts both ends and one line under the question states them. Kept narrow:
 *  - a question that asks when, or whether something happens by or before a time;
 *  - exactly one line of the documents (never a spoken line) holds a range of days or weeks and shares a word with the
 *    question;
 *  - the start: when the range counts from something ("after the first payment", "after the order"), a date in the
 *    question that follows a word for that thing ("pay ... on Monday the fifteenth", "order ... on Thursday the twenty
 *    fifth"); otherwise today;
 *  - a wait: counting starts the day after. Working days are Monday to Friday (Saturday too when the line says so),
 *    and dates the same line names as holidays are skipped;
 *  - another date in the question is set against the two ends (NATIVELY_QUESTION_DATE_RANGE_COMPARE=0 leaves it out).
 * NATIVELY_QUESTION_DATE_RANGE=0 turns it off. Calendar arithmetic on dates: the same on macOS and Windows.
 */
import { ASKS_THE_START_RE } from './questionDateSum';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth',
  'eighteenth', 'nineteenth', 'twentieth', 'twenty first', 'twenty second', 'twenty third', 'twenty fourth', 'twenty fifth', 'twenty sixth', 'twenty seventh', 'twenty eighth', 'twenty ninth', 'thirtieth', 'thirty first'];
const WEEKDAY = `(${WEEKDAYS.join('|')})`;
const MONTH = `(${MONTHS.join('|')})`;
const DAY = String.raw`(\d{1,2}(?:st|nd|rd|th)?|${[...ORDINALS].reverse().map((o) => o.replace(' ', '[- ]')).join('|')})`;
/** "Monday the fifteenth", "Tuesday the sixth of April", "Thursday 25 March", "the 6th of April", "April 6". */
const DATE_RE = new RegExp(String.raw`(?:${WEEKDAY},?\s+(?:the\s+)?${DAY}(?:\s+(?:of\s+)?${MONTH})?)|(?:(?:the\s+)?${DAY}\s+(?:of\s+)?${MONTH})|(?:${MONTH}\s+(?:the\s+)?${DAY})`, 'gi');
const RANGE_RE = /(?<![\d.,])(\d{1,3})\s*(?:to|-|–)\s*(\d{1,3})\s+(?:(working|business|calendar)\s+)?(days?|weeks?)\b/gi;
const AFTER_WHAT_RE = /^\s*(?:after|from|following)\s+(?:the\s+|your\s+|our\s+|their\s+|its\s+)?(?:first\s+|final\s+|last\s+)?(\p{L}{3,})/iu;
/** The question asks when, or whether something happens by a time. */
const TIMING_RE = /\b(?:when|what date|which day|how soon|by|before|in time|will (?:it|they|that|this|the|my|our|we))\b/i;
const TRANSCRIPT_EVIDENCE_RE = /<evidence\b[^>]*\bsource_type="(?:MEETING_TRANSCRIPT|SCREEN_CONTEXT)"[^>]*>[\s\S]*?<\/evidence>/g;
const SPEECH_LINE_RE = /^\s*(?:\[[^\]\n]{1,40}\]:|Question heard in the meeting:|Assistant:|User:)/;
const COMMON = new Set(['would', 'could', 'should', 'there', 'their', 'about', 'which', 'where', 'today', 'after', 'befor', 'still', 'first', 'thing', 'going', 'these', 'those', 'every', 'again', 'think',
  'right', 'might', 'other', 'under', 'until', 'while', 'being', 'thank', 'pleas', 'maybe', 'sorry', 'whole', 'peopl', 'weeks', 'month', 'years', 'worki', 'calen', 'busin',
  ...WEEKDAYS.map((w) => w.toLowerCase().slice(0, 5)), ...MONTHS.map((m) => m.toLowerCase().slice(0, 5)), ...ORDINALS.map((o) => o.replace(' ', '').slice(0, 5))]);

const stems = (text: string): Set<string> => new Set((String(text).toLowerCase().match(/\p{L}{5,}/gu) ?? []).map((w) => w.slice(0, 5)).filter((w) => !COMMON.has(w)));
/** Short words a question and a line share without being about the same thing. */
const SHORT_COMMON = new Set(['that', 'this', 'with', 'from', 'have', 'will', 'when', 'what', 'your', 'they', 'them', 'then', 'than', 'been', 'were', 'into', 'just', 'like', 'some',
  'more', 'also', 'only', 'over', 'here', 'such', 'each', 'very', 'does', 'done', 'make', 'take', 'time', 'days', 'week', 'year', 'next', 'last', 'used', 'goes', 'come', 'came', 'much', 'many',
  'sure', 'well', 'good', 'need', 'want', 'know', 'said', 'tell', 'okay', 'yeah', 'ours', 'mine', 'there', 'their']);
/** "back" in "come back" and "go back", "pay" in "pay" and "payment": the first four letters (three for a word of three). */
const shortStems = (text: string): Set<string> => new Set((String(text).toLowerCase().match(/\p{L}{3,}/gu) ?? [])
  .filter((w) => w.length > 3 || /^(?:pay|buy|fix|fit|fly|cut|run|tax|fee|end)$/.test(w))
  .filter((w) => !SHORT_COMMON.has(w) && !COMMON.has(w.slice(0, 5))).map((w) => w.slice(0, w.length > 3 ? 4 : 3)));
const shares = (question: string, line: string): boolean => {
  const q = shortStems(question);
  return [...shortStems(line)].some((w) => q.has(w) || [...q].some((x) => x.length === 3 && w.startsWith(x)));
};
const written = (d: Date): string => `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
const sameDay = (a: Date, b: Date): boolean => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const dayNumber = (text: string): number => (/^\d/.test(text) ? parseInt(text, 10) : ORDINALS.indexOf(text.toLowerCase().replace(/-/g, ' ').replace(/\s+/g, ' ')) + 1);

/** Every date the text names, with where it stands; a day without a month is the next one with that weekday. */
export function datesIn(text: string, today: Date): Array<{ date: Date; index: number }> {
  const out: Array<{ date: Date; index: number }> = [];
  for (const m of String(text).matchAll(DATE_RE)) {
    const weekday = m[1] ? WEEKDAYS.findIndex((w) => w.toLowerCase() === m[1].toLowerCase()) : -1;
    const dayText = m[2] ?? m[4] ?? m[7];
    const monthText = m[3] ?? m[5] ?? m[6];
    const day = dayNumber(String(dayText ?? ''));
    if (!(day >= 1 && day <= 31)) continue;
    let date: Date | null = null;
    if (monthText) {
      const month = MONTHS.findIndex((x) => x.toLowerCase() === monthText.toLowerCase());
      date = new Date(today.getFullYear(), month, day);
      if (date < today) date = new Date(today.getFullYear() + 1, month, day);
      if (date.getDate() !== day) continue;
    } else {
      for (let k = 0; k < 3 && !date; k += 1) {
        const d = new Date(today.getFullYear(), today.getMonth() + k, day);
        if (d.getDate() === day && d >= today) date = d;
      }
    }
    if (!date || (weekday >= 0 && date.getDay() !== weekday)) continue;
    out.push({ date, index: m.index ?? 0 });
  }
  return out;
}

function step(from: Date, count: number, working: boolean, sixDayWeek: boolean, holidays: Date[]): Date {
  if (!working) return new Date(from.getFullYear(), from.getMonth(), from.getDate() + count);
  let d = from; let left = count;
  while (left > 0) {
    d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    const wd = d.getDay();
    if (wd !== 0 && (sixDayWeek || wd !== 6) && !holidays.some((h) => sameDay(h, d))) left -= 1;
  }
  return d;
}

export function questionDateRangeNote(input: { question: string | undefined; heard: boolean; material?: string; now: Date | undefined }): string {
  if (process.env.NATIVELY_QUESTION_DATE_RANGE === '0' || !input.heard) return '';
  // The live composer is not always handed a time: the user's own clock then, as questionDateSum.ts does.
  const now = input.now instanceof Date && !Number.isNaN(input.now.getTime()) ? input.now : new Date();
  const question = String(input.question ?? '').replace(/\s*\((?:referring to|follow-up to|rephrasing request):[\s\S]*\)\s*$/, '');
  // Asked when to begin, the range from today is no answer (questionDateSum.ts).
  if (!now || !question.trim() || !TIMING_RE.test(question) || ASKS_THE_START_RE.test(question)) return '';
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const lines = String(input.material ?? '').replace(TRANSCRIPT_EVIDENCE_RE, ' ').split('\n')
    .filter((l) => !SPEECH_LINE_RE.test(l) && !/^\s*</.test(l) && /\d\s*(?:to|-|–)\s*\d{1,3}\s+(?:\w+\s+)?(?:days?|weeks?)\b/i.test(l) && shares(question, l));
  if (lines.length !== 1) return '';
  const line = lines[0];
  const ranges = [...line.matchAll(RANGE_RE)];
  if (ranges.length !== 1) return '';
  const r = ranges[0];
  const low = Number(r[1]); const high = Number(r[2]);
  if (!(low > 0 && high > low && high <= 120)) return '';
  const weeks = /^week/i.test(r[4]);
  const working = !weeks && /^(?:working|business)$/i.test(r[3] ?? '');
  const sixDayWeek = working && /\bmon(?:day)?\s*(?:to|through|[-–])\s*sat(?:urday)?\b/i.test(line);
  // What the range counts from, and the date in the question that goes with it.
  const what = AFTER_WHAT_RE.exec(line.slice((r.index ?? 0) + r[0].length))?.[1]?.toLowerCase();
  let start: Date | null = null; let fromToday = false;
  const dates = datesIn(question, today);
  if (what) {
    const stem = what.slice(0, 3);
    const hits = dates.filter((d) => new RegExp(String.raw`(?<![\p{L}])${stem}\p{L}*[^.?!]{0,40}\bon\s+$`, 'iu').test(question.slice(0, d.index)));
    if (hits.length !== 1) return '';
    start = hits[0].date;
  } else {
    start = today; fromToday = true;
  }
  // Holidays the line names, read from the day the range starts, so that a range across New Year finds "Friday 1
  // January" in the year it falls in (read against 1 January of this year, it failed its weekday and was counted as
  // a working day; 2026-12-21 review).
  const holidays = /holiday/i.test(line) ? datesIn(line, start).map((x) => x.date) : [];
  const unit = weeks ? 7 : 1;
  const a = step(start, low * unit, working, sixDayWeek, holidays);
  const b = step(start, high * unit, working, sixDayWeek, holidays);
  const kind = working ? 'working days' : weeks ? 'weeks' : 'days';
  const counting = working ? `, counting Monday to ${sixDayWeek ? 'Saturday' : 'Friday'}${holidays.length ? ' and skipping the holidays that line names' : ''}` : '';
  const from = fromToday ? `from today, ${written(start)},` : `after ${written(start)}`;
  // The other date the question names ("by Tuesday the sixth of April", "I fly home on Saturday the twentieth"),
  // set against the range: the model got the dates right with the line above and still said 22 March comes before 20.
  const others: Array<{ date: Date; index: number }> = process.env.NATIVELY_QUESTION_DATE_RANGE_COMPARE === '0' ? [] : dates.filter((d) => !sameDay(d.date, start as Date));
  // "before we leave": the documents date it ("We leave the academy in Accra on Thursday 8 April 2027").
  const before = /\b(?:before|by the time)\s+(?:we|i|you|they|he|she)\s+(\p{L}{3,})/iu.exec(question)?.[1];
  if (others.length === 0 && before && process.env.NATIVELY_QUESTION_DATE_RANGE_COMPARE !== '0') {
    const stem = before.toLowerCase().slice(0, 4);
    const dated = String(input.material ?? '').replace(TRANSCRIPT_EVIDENCE_RE, ' ').split('\n')
      .filter((l) => l !== line && !SPEECH_LINE_RE.test(l) && new RegExp(String.raw`(?<![\p{L}])${stem}`, 'iu').test(l) && /\b20\d\d\b/.test(l))
      .map((l) => datesIn(l, today)).filter((ds) => ds.length === 1);
    if (dated.length === 1) others.push(dated[0][0]);
  }
  let compare = '';
  if (others.length === 1) {
    const t = others[0].date;
    compare = t < a ? ` ${written(t)} comes before the first of those days.`
      : t < b ? ` ${written(t)} falls inside that range: it may be in time, not certainly.`
        : ` ${written(t)} is on or after the last of those days.`;
  }
  return `\n(Worked out in code: ${low} to ${high} ${kind} ${from} is between ${written(a)} and ${written(b)}${counting}.${compare})`;
}
