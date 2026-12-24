// The dates of a résumé, as months counted from year 0. The extraction asks for "YYYY-MM", but a model
// also writes "2019", "Mar 2019", "03/2019" or "Present", and a single one of those made the total
// experience NaN ("Total Experience: NaN years" in the salary prompt) or dropped the role (2026-12-25).

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ONGOING_RE = /^(?:present|current|now|today|ongoing|to date|till date|till now|until now|heute|aktuell|presente|actual|présent|aujourd|atual)/i;

const month = (year: number, m: number): number | null => (year >= 1900 && year <= 2100 && m >= 1 && m <= 12 ? year * 12 + m - 1 : null);

/** The month a date names; a bare year counts as its January, as the extraction writes it. Null when it names none. */
export function resumeMonth(raw: unknown): number | null {
  const s = String(raw ?? '').trim();
  let m = /^(\d{4})[-/.](\d{1,2})(?:[-/.]\d{1,2})?(?:T.*)?$/.exec(s);
  if (m) return month(+m[1], +m[2]);
  m = /^(?:(\d{1,2})[-/.])?(\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return month(+m[3], +m[2]) ?? (m[1] ? month(+m[3], +m[1]) : null);
  const year = /\b((?:19|20)\d{2})\b/.exec(s);
  if (!year) return null;
  const named = MONTHS.findIndex((name) => new RegExp(`\\b${name}`, 'i').test(s));
  return month(+year[1], named < 0 ? 1 : named + 1);
}

/** First and last month of a role. No end date, or "Present", is a role that still goes on. Null when either cannot be read. */
export function resumePeriod(start: unknown, end: unknown, now: Date = new Date()): { from: number; to: number } | null {
  const from = resumeMonth(start);
  const last = String(end ?? '').trim();
  const to = !last || ONGOING_RE.test(last) ? now.getFullYear() * 12 + now.getMonth() : resumeMonth(last);
  return from === null || to === null ? null : { from, to };
}
