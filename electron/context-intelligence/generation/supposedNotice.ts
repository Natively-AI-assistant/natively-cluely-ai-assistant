/**
 * "IF IT TURNED OUT TO BE THREE MONTHS, COULD YOU STILL START ON MONDAY THE SECOND OF AUGUST?" (2026-12-20)
 *
 * The length of the user's notice is something only they know, and a question about it gets two options to choose
 * from. This one supplies the length itself, so what is left is a sum: today plus three months against the date. It
 * was still answered with two options, and useless ones ("If three months is workable: Yes ... If three months is too
 * long: No"): 16 of 16 replays. Taking the two-option section off the turn was not enough: 11 of 16 then said yes, the
 * others said it would run past the date or that they could not say. With the sum done in code and put under the
 * question, 16 of 16 said yes and gave June.
 *
 * Only this shape: a supposed length in days, weeks or months, a start ("start", "join", "begin", "be with us"; not
 * "be here", which a delivery question also says), and a date with its month. Counted from today,
 * which is the earliest the notice can begin. NATIVELY_SUPPOSED_NOTICE=0 turns it off.
 */
const ONES: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth',
  'eighteenth', 'nineteenth', 'twentieth', 'twenty first', 'twenty second', 'twenty third', 'twenty fourth', 'twenty fifth', 'twenty sixth', 'twenty seventh', 'twenty eighth', 'twenty ninth', 'thirtieth', 'thirty first'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH = '(january|february|march|april|may|june|july|august|september|october|november|december)';
const DAY = String.raw`(\d{1,2})(?:st|nd|rd|th)?|(${[...ORDINALS].reverse().map((o) => o.replace(' ', '[- ]')).join('|')})`;
const DAY_MONTH_RE = new RegExp(String.raw`(?<![\p{L}\d])(?:the\s+)?(?:${DAY})\s+(?:of\s+)?${MONTH}(?![\p{L}])`, 'iu');
const MONTH_DAY_RE = new RegExp(String.raw`(?<![\p{L}])${MONTH}\s+(?:the\s+)?(?:${DAY})(?![\p{L}\d])`, 'iu');
const SUPPOSED_LENGTH_RE = new RegExp(String.raw`(?<![\p{L}])(?:if|suppose|supposing|say|assuming|let['’]?s say|what if|with)(?![\p{L}])[^?.]{0,60}?(?<![\p{L}\d])(\d{1,3}|${Object.keys(ONES).join('|')})\s+(day|week|month)s?(?![\p{L}])`, 'iu');
const OTHER_PERIOD_RE = /(?<![\p{L}])(?:\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)[\s-]+(?:day|week|month)s?[\s-]+(?:probation|handover|hand-over|trial|training|course|contract|lease|holiday|leave|warranty|delivery|induction|onboarding|notice of termination)(?![\p{L}])/iu;
const COULD_START_RE = /(?<![\p{L}])(?:could|can|would|will)\s+(?:you|I|she|he|they|we)\s+(?:still\s+)?(?:be able to\s+)?(?:start|join|begin|be (?:with us|on board|in post|available))(?![\p{L}])/iu;
const STARTS_RE = /(?<![\p{L}])(?:start|starting|join|joining|begin|beginning|be (?:with us|on board|in post|available))(?![\p{L}])/iu;

export interface SupposedNotice { count: number; unit: 'day' | 'week' | 'month'; month: number; day: number }

/** The supposed length and the date asked about, or null when the question is not of this shape. */
export function supposedNotice(question: string | undefined): SupposedNotice | null {
  const q = String(question ?? '');
  const length = q.match(SUPPOSED_LENGTH_RE);
  if (!length || !STARTS_RE.test(q)) return null;
  // Only "could you (still) start on <date>?" with the length supposed ("... and when?" may follow): not a question
  // asking when something ends ("If we start on 2 August, when does the 3 month probation end?"), nor a length of the
  // something other than the notice ("with a 2 week handover"), which got a yes/no about the notice and lost the date
  // sum (2026-12-21 review).
  if (OTHER_PERIOD_RE.test(q) || !COULD_START_RE.test(q)) return null;
  if (/^with$/i.test(length[0].trim().split(/\s+/)[0]) && !/\bnotice\b/i.test(q)) return null;
  const count = /^\d/.test(length[1]) ? Number(length[1]) : ONES[length[1].toLowerCase()];
  if (!count || count > 366) return null;
  const dm = q.match(DAY_MONTH_RE); const md = dm ? null : q.match(MONTH_DAY_RE);
  const dayText = dm ? (dm[1] ?? dm[2]) : md ? (md[2] ?? md[3]) : null;
  const monthText = dm ? dm[3] : md ? md[1] : null;
  if (!dayText || !monthText) return null;
  const day = /^\d/.test(dayText) ? Number(dayText) : ORDINALS.indexOf(dayText.toLowerCase().replace(/-/g, ' ').replace(/\s+/g, ' ')) + 1;
  const month = MONTH_NAMES.findIndex((m) => m.toLowerCase() === monthText.toLowerCase());
  if (day < 1 || day > 31 || month < 0) return null;
  return { count, unit: length[2].toLowerCase() as SupposedNotice['unit'], month, day };
}

const utc = (y: number, m: number, d: number): Date => new Date(Date.UTC(y, m, d));
const written = (d: Date): string => `${WEEKDAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

export function supposedNoticeNote(input: { question: string | undefined; heard: boolean; now: Date | undefined }): string {
  if (process.env.NATIVELY_SUPPOSED_NOTICE === '0' || !input.heard) return '';
  const found = supposedNotice(input.question);
  if (!found) return '';
  const d0 = input.now instanceof Date && !Number.isNaN(input.now.getTime()) ? input.now : new Date();
  const today = utc(d0.getFullYear(), d0.getMonth(), d0.getDate());
  // The date asked about has no year: the next time it comes round.
  let target = utc(today.getUTCFullYear(), found.month, found.day);
  if (target.getUTCMonth() !== found.month) return '';
  if (target.getTime() < today.getTime()) target = utc(today.getUTCFullYear() + 1, found.month, found.day);
  let end: Date;
  if (found.unit === 'month') {
    end = utc(today.getUTCFullYear(), today.getUTCMonth() + found.count, today.getUTCDate());
    // 30 November plus three months is the last day of February, not 2 March.
    if (end.getUTCDate() !== today.getUTCDate()) end = utc(end.getUTCFullYear(), end.getUTCMonth(), 0);
  } else end = new Date(today.getTime() + found.count * (found.unit === 'week' ? 7 : 1) * 86400000);
  const length = `${found.count <= 12 ? WORDS[found.count] : found.count} ${found.unit}${found.count === 1 ? '' : 's'}`;
  const how = end.getTime() < target.getTime() ? 'before' : end.getTime() === target.getTime() ? 'the same day as' : 'after';
  return `\n(Worked out in code: ${length} from today, ${written(today)}, is ${written(end)}, which is ${how} ${written(target)}. So on what the question supposes, the answer is ${how === 'after' ? 'no' : 'yes'}.)`;
}
