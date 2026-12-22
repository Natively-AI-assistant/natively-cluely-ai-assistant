/**
 * A WEEKDAY THE QUESTION SAYS WITH A DATE, AND THE CALENDAR HAS ANOTHER (2026-12-20).
 *
 * "So we begin on Tuesday the tenth of May, is that still right?" The user's notes: "Start: Monday 10 May 2027". The
 * tenth is right and the weekday is not, and 2 of 22 recorded answers agreed to it ("the tenth of May 2027 falls on a
 * Tuesday, so we're aligned"). The weekday check that runs before an answer is shown leaves this one alone on purpose:
 * the other person said that pair, and what is quoted is not corrected. So the wrong weekday reaches the model with
 * nothing against it but the model's own recall of the calendar, which is what slips.
 *
 * The weekday of a date is not an opinion, so code works it out and one line under the question says it. The line
 * states the calendar and nothing else: whether the date or the weekday is the one meant is for the answer to settle
 * from the notes ("Monday the fourth of May?" when the notes have Monday 3 May: the fourth is a Tuesday, and the start
 * is still the third).
 *
 * WITHOUT A MONTH (2026-12-20). "Can we do the operation on Tuesday the twenty fourth?" The clinic's sheet: "Free
 * surgery slots left in March 2027: Tuesday 23, Thursday 25, Tuesday 30." The 24th of March is a Wednesday. Both
 * recordings offered the right slots and never said so ("Tuesday the 24th isn't one of our free slots"), and 0 of 24
 * replays did; with the line 23 of 24 say the 24th falls on a Wednesday. The with-month case above slipped rarely
 * (2 of 22, then 0 of 40); this one never comes out right, because nothing names the month to look up.
 * The month is taken only where it cannot be argued about:
 *  - never when the next such day from today, or the last one before today, has the weekday said: the speaker may
 *    mean that one ("we met on Tuesday the second"; "if we paid the deposit on Monday the fifteenth", said four days
 *    before Monday 15 March in notes that only name April);
 *  - the user's documents name exactly one month with a year ("March 2027"): that month, when it is near today;
 *  - they name none: the next such day from today;
 *  - they name several: no line. "So we start on Monday the thirteenth?" eight weeks before a shoot in April, in
 *    notes that also hold a May date, is not for code to place.
 * An ordinal only ("the 24th", "twenty fourth"): "Tuesday 2 pm" is not a date.
 * NATIVELY_STATED_WEEKDAY_NO_MONTH=0 turns this part off.
 *
 * Kept narrow:
 *  - only a question heard in the meeting, with a weekday straight before a day and a month (or, as above, a day);
 *  - the year comes from the same rule as the weekday check (written, or the one year the material gives that date,
 *    or the occurrence near today); a date that could be in two years gets no line;
 *  - not when one of the user's own documents writes that weekday with that date: then it is the document against
 *    the calendar, and the app does not rule on the user's documents;
 *  - at most two dates.
 * NATIVELY_STATED_WEEKDAY_NOTE=0 turns it off. String and calendar work only: the same on macOS and Windows.
 */
import { calendarDate, dateMeant, monthsWithYear, weekdayContextFor, weekdayDatePairs, weekdayDayOnly, WEEKDAY_FIX_AHEAD_DAYS, WEEKDAY_FIX_BACK_DAYS } from '../../llm/weekdayFix';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const TRANSCRIPT_EVIDENCE_RE = /<evidence\b[^>]*\bsource_type="(?:MEETING_TRANSCRIPT|SCREEN_CONTEXT)"[^>]*>[\s\S]*?<\/evidence>/g;
// Every tail the resolver adds: "(follow-up to: \"<the previous question>\")" carries the previous question's dates.
const RESOLVER_TAIL_RE = /\s*\((?:follow-up to|referring to|rephrasing request):[\s\S]*\)\s*$/i;
const MAX_DATES = 2;

export interface StatedWeekdayConflict {
  /** "10 May 2027" */
  date: string;
  /** The weekday the calendar gives, capitalised. */
  is: string;
  /** The weekday the question said, capitalised. */
  said: string;
}

const cap = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();

/** The dates the question pairs with a weekday the calendar does not give them. `now` is the user's own day. */
export function statedWeekdayConflicts(input: { question: string | undefined; material?: string; conversation?: string; now: Date; env?: NodeJS.ProcessEnv }): StatedWeekdayConflict[] {
  const question = String(input.question ?? '').replace(RESOLVER_TAIL_RE, '');
  const pairs = weekdayDatePairs(question);
  const dayOnly = (input.env ?? process.env).NATIVELY_STATED_WEEKDAY_NO_MONTH === '0' ? [] : weekdayDayOnly(question);
  if (pairs.length + dayOnly.length === 0 || pairs.length + dayOnly.length > MAX_DATES) return [];
  const now = input.now instanceof Date && !Number.isNaN(input.now.getTime()) ? input.now : new Date();
  const material = String(input.material ?? '');
  const ctx = weekdayContextFor({ year: now.getFullYear(), month: now.getMonth(), day: now.getDate() }, material, input.conversation, question);
  if (!ctx) return [];
  const documents = material.replace(TRANSCRIPT_EVIDENCE_RE, '');
  const inDocuments = new Set(weekdayDatePairs(documents).map((p) => `${p.weekday.toLowerCase()}|${p.day}|${p.month}`));
  const out: StatedWeekdayConflict[] = [];
  for (const p of pairs) {
    const date = dateMeant(ctx, p.day, p.month, p.year);
    if (!date) continue;
    const is = WEEKDAYS[date.getUTCDay()];
    if (is.toLowerCase() === p.weekday.toLowerCase()) continue;
    if (inDocuments.has(`${p.weekday.toLowerCase()}|${p.day}|${p.month}`)) continue;
    const label = `${p.day} ${MONTHS[p.month]} ${date.getUTCFullYear()}`;
    if (!out.some((o) => o.date === label)) out.push({ date: label, is, said: cap(p.weekday) });
  }
  if (dayOnly.length) {
    const months = new Map<string, [number, number]>();
    for (const [year, month] of monthsWithYear(documents)) months.set(`${year}-${month}`, [year, month]);
    for (const p of weekdayDatePairs(documents)) { const d = dateMeant(ctx, p.day, p.month, p.year); if (d) months.set(`${d.getUTCFullYear()}-${d.getUTCMonth()}`, [d.getUTCFullYear(), d.getUTCMonth()]); }
    // The documents write that weekday with that day, with or without a month ("Maya is out on Friday 24 October").
    const writtenInDocuments = new Set([...weekdayDayOnly(documents), ...weekdayDatePairs(documents)].map((p) => `${p.weekday.toLowerCase()}|${p.day}`));
    const said = (date: Date | null, weekday: string): boolean => Boolean(date) && WEEKDAYS[date!.getUTCDay()].toLowerCase() === weekday.toLowerCase();
    const y = now.getFullYear(); const m = now.getMonth(); const today = now.getDate();
    for (const p of dayOnly) {
      if (months.size > 1 || writtenInDocuments.has(`${p.weekday.toLowerCase()}|${p.day}`)) continue;
      // The next such day from today and the last one before it: when either has the weekday said, the speaker may
      // mean that one ("if we paid the deposit on Monday the fifteenth", four days before Monday 15 March, in notes
      // that only name April), and there is nothing to correct.
      const next = p.day >= today ? calendarDate(y, m, p.day) : calendarDate(m === 11 ? y + 1 : y, (m + 1) % 12, p.day);
      const before = p.day < today ? calendarDate(y, m, p.day) : calendarDate(m === 0 ? y - 1 : y, (m + 11) % 12, p.day);
      if (said(next, p.weekday) || said(before, p.weekday)) continue;
      let date = next;
      if (months.size === 1) {
        const [year, month] = [...months.values()][0];
        date = calendarDate(year, month, p.day);
        const days = date ? Math.round((date.getTime() - Date.UTC(y, m, today)) / 86_400_000) : NaN;
        if (!(days >= -WEEKDAY_FIX_BACK_DAYS && days <= WEEKDAY_FIX_AHEAD_DAYS)) continue;
      }
      if (!date || said(date, p.weekday)) continue;
      const label = `${p.day} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
      if (!out.some((o) => o.date === label)) out.push({ date: label, is: WEEKDAYS[date.getUTCDay()], said: cap(p.weekday) });
    }
  }
  return out;
}

export function statedWeekdayNote(input: { question: string | undefined; heard: boolean; material?: string; conversation?: string; now: Date }): string {
  if (process.env.NATIVELY_STATED_WEEKDAY_NOTE === '0' || !input.heard) return '';
  const found = statedWeekdayConflicts(input);
  if (!found.length) return '';
  const a = (weekday: string): string => `a ${weekday}`;
  // "Can we do the operation on Tuesday the twenty fourth?" with the note in place, both recordings answered "Tuesday
  // the 24th isn't a surgery day" (Tuesday is one): the weekday was never corrected. Asked to open with it, 24 of 24
  // replays say Wednesday first (without: 22 say it, 17 first). NATIVELY_STATED_WEEKDAY_OPEN=0 turns this off.
  const open = process.env.NATIVELY_STATED_WEEKDAY_OPEN === '0' ? '' : ' The answer opens by saying so.';
  return `\n(Checked for you: ${found.map((f) => `${f.date} is ${a(f.is)}, not ${a(f.said)}`).join('; ')}.${open})`;
}
