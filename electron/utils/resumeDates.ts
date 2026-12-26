// The dates of a résumé, as months counted from year 0. The extraction asks for "YYYY-MM", but a model
// also writes "2019", "Mar 2019", "03/2019" or "Present", and a single one of those made the total
// experience NaN ("Total Experience: NaN years" in the salary prompt) or dropped the role (2026-12-25).

/** How the months begin in English, German, French, Spanish, Italian, Portuguese, Dutch, the Scandinavian languages and Finnish, whose November begins like March. */
const MONTHS = ['jan|gen|ene|tammi', 'f[eé][bv]|helmi', 'm[aä]r(?!ras)|mrt|maa', 'a[pbv]r|huhti', 'ma[yijg]|mei|touko', 'jui?n|giu|kesä', 'jui?l|lug|heinä', 'aug|ao[uû]|ago|elo(?:kuu|\\b)', 'se[pt]|syys', 'o[ckut]t|loka', 'nov|marras', 'd(?:[ei][cz]|éc|es(?:em|\\.|\\s?\\d))|joulu']
  .map((names) => new RegExp(`(?<!\\p{L})(?:${names})`, 'iu'));
const ONGOING_RE = new RegExp(`^(?:${[
  '(?:(?:up )?to |till? |until )?(?:the )?(?:present|current|now|today)', 'to date', 'till? date', 'ongoing', 'still',
  '(?:bis )?(?:heute|jetzt)', 'aktuell', 'derzeit', 'laufend', 'présent', "(?:jusqu['’]à )?aujourd", 'à ce jour', 'en cours', 'actuel',
  'presente', 'actual', '(?:hasta )?(?:la fecha|la actualidad|hoy|ahora|el presente)', 'en curso', '(?:ad |fino ad )?oggi', 'attual', 'in corso',
  'atual', '(?:até )?(?:hoje|agora|o momento)', 'heden', 'nuvarande', '至今', '现在', '現在', '目前', '현재',
].join('|')})`, 'i');

const month = (year: number, m: number): number | null => (year >= 1900 && year <= 2100 && m >= 1 && m <= 12 ? year * 12 + m - 1 : null);

/**
 * The month a date names. Null when it names none; a bare year counts as its January then, as the extraction
 * writes it, unless the caller says the number to the user: `exact`.
 */
export function resumeMonth(raw: unknown, exact = false): number | null {
  const s = String(raw ?? '').trim();
  let m = /^(\d{4})\s?[-/.年년]\s?(\d{1,2})(?:[-/.]\d{1,2}|월.*|月.*)?(?:T.*)?$/.exec(s);
  // "2019-20" is a school year: read by its year below.
  if (m && !(+m[2] > 12 && +m[2] === (+m[1] + 1) % 100)) return month(+m[1], +m[2]);
  m = /^(?:(\d{1,2})[-/.])?(\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return month(+m[3], +m[2]) ?? (m[1] ? month(+m[3], +m[1]) : null);
  const year = /\b((?:19|20)\d{2})\b/.exec(s);
  if (!year) return null;
  const named = MONTHS.findIndex((name) => name.test(s));
  return named < 0 && exact ? null : month(+year[1], named < 0 ? 1 : named + 1);
}

/** No end date, or a word for "until today": the role still goes on. */
export const isOngoing = (end: unknown): boolean => { const last = String(end ?? '').trim(); return !last || ONGOING_RE.test(last); };

/** First and last month of a role. No end date, or "Present", is a role that still goes on. Null when either cannot be read. */
export function resumePeriod(start: unknown, end: unknown, now: Date = new Date(), exact = false): { from: number; to: number } | null {
  const from = resumeMonth(start, exact);
  const to = isOngoing(end) ? now.getFullYear() * 12 + now.getMonth() : resumeMonth(end, exact);
  return from === null || to === null ? null : { from, to };
}
