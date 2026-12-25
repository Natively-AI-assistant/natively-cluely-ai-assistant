// electron/llm/proseDashes.ts
//
// Long dashes are taken out of answers because they read as written by an AI: "the plan — as agreed"
// becomes "the plan, as agreed". The rule knew no other use of a dash, so "2019–2021" was shown as
// "2019, 2021", "40–50 €" as "40, 50 €", "–5 °C" as ", 5 °C", the empty cell "| — |" broke its table
// row, and a list written with dashes ran together (2026-12-25). Those keep a hyphen now.

const CURRENCY = '$€£¥₹';
const FIGURE_AFTER = new RegExp(`^[${CURRENCY}]?\\d`);
/** A figure with its sign and unit at the end of the text before a dash: "$120k", "5%", "10 AM", "9:00". */
const FIGURE_BEFORE = new RegExp(`(?:([${CURRENCY}])\\s?)?(\\d[\\d.,:]*)\\s?([%°${CURRENCY}]|[A-Za-z]{1,2}\\b|[ap]\\.m\\.)?$`);
const FIGURE_FIRST = new RegExp(`^(?:([${CURRENCY}])\\s?)?(\\d[\\d.,:]*\\d|\\d)\\s?([%°${CURRENCY}]|[A-Za-z]{1,2}\\b|[ap]\\.m\\.)?`);

let names: Set<string> | null = null;
/** Months and weekdays, long and short, in the languages that write a span of them with spaces around the dash. */
function isDateName(word: string): boolean {
  if (!names) {
    names = new Set();
    for (const language of ['en', 'de', 'fr', 'es', 'pt', 'it', 'nl']) {
      for (const form of ['long', 'short'] as const) {
        const month = new Intl.DateTimeFormat(language, { month: form, timeZone: 'UTC' });
        const day = new Intl.DateTimeFormat(language, { weekday: form, timeZone: 'UTC' });
        for (let i = 0; i < 12; i++) names.add(month.format(Date.UTC(2024, i, 1)).toLowerCase().replace(/\.$/, ''));
        for (let i = 0; i < 7; i++) names.add(day.format(Date.UTC(2024, 0, 1 + i)).toLowerCase().replace(/\.$/, ''));
      }
    }
  }
  return names.has(word.toLowerCase());
}
const lastWord = (text: string): string => /(\p{L}+)\.?$/u.exec(text)?.[1] ?? '';
const firstWord = (text: string): string => /^(\p{L}+)/u.exec(text)?.[1] ?? '';

/** "2019 — 2021", "9:00 — 17:00", "$40 — $50": two figures of one kind, not "grew 40% — 3 points more". */
function sameKind(before: string, after: string): boolean {
  const a = FIGURE_BEFORE.exec(before), b = FIGURE_FIRST.exec(after);
  if (!a || !b) return false;
  const year = (n: string) => /^(?:19|20)\d\d$/.test(n);
  return (year(a[2]) && year(b[2])) || (a[2].includes(':') && b[2].includes(':'))
    || (!!a[1] && a[1] === b[1]) || (!!a[3] && a[3].toLowerCase() === b[3]?.toLowerCase());
}

const closed = (before: string): string => before.replace(/[*_]+$/, '');
const YEAR_BEFORE = /(?<!\d)(?:19|20)\d\d$/;
const TO_THIS_DAY = /^(?:present|now|today|current|heute|jetzt|presente|actualidad|oggi|heden|atual)(?!\p{L})/iu;
const QUARTER_BEFORE = /(?<![\p{L}\d])([QH])[1-4]$/u;

/** "**$120k** – **$150k**", "Q1 – Q3", "2021 — present": a span too, shown as two things with a comma (2026-12-26). */
function markedSpan(before: string, after: string): boolean {
  const b = closed(before), a = after.replace(/^[*_]+/, '');
  if (YEAR_BEFORE.test(b) && TO_THIS_DAY.test(a)) return true;
  const quarter = QUARTER_BEFORE.exec(b);
  if (quarter) return a[0] === quarter[1] && /^.[1-4](?![\p{L}\d])/u.test(a);
  return (b !== before || a !== after) && FIGURE_BEFORE.test(b) && sameKindOrBare(b, a);
}
const sameKindOrBare = (b: string, a: string): boolean => sameKind(b, a) || (/(?<![\d.,])\d{1,3}$/.test(b) && /^\d{1,3}(?![\d.,:%°])/.test(a));

/** What stands in for one dash. `before` and `after` are the text around it, `left` and `right` its spaces. */
function standIn(before: string, left: string, dash: string, right: string, after: string): string {
  if (!before || before.endsWith('\n')) return right || !after ? `${left}- ` : FIGURE_AFTER.test(after) ? `${left}-` : left;
  if (before.endsWith('|') && after.startsWith('|')) return `${left}-${right}`;
  if (!after || after.startsWith('\n')) return ',';
  if (/^[,.;:!?)]/.test(after)) return '';
  if (/[,;:]$/.test(before)) return right || ' ';
  const en = dash === '–';
  if (!left && !right) return en || (/\d$/.test(before) && FIGURE_AFTER.test(after)) || sameKind(before, after) ? '-' : ', ';
  if (en && left && !right && /^\d/.test(after)) return `${left}-`;
  if (left && right && markedSpan(before, after)) return ' - ';
  if (en ? FIGURE_AFTER.test(after) : sameKind(before, after)) return ' - ';
  if (en && /\d$/.test(before) && /^\p{Lu}\p{L}{2,}\.?\s\d/u.test(after)) return ' - ';
  if (isDateName(lastWord(before)) && isDateName(firstWord(after))) return ' - ';
  return ', ';
}

/** Inside `inline code` that a stream has opened and not closed yet. */
const inCode = (before: string): boolean => (before.slice(before.lastIndexOf('\n') + 1).split('`').length - 1) % 2 === 1;

const DASH = /([ \t]*)([—–])([ \t]*)/g;

/** Long dashes of prose become commas, or hyphens where they mean "to" or "minus". `context` is the line so far. */
export function replaceProseDashes(text: string, context = ''): string {
  return text.replace(DASH, (whole, left: string, dash: string, right: string, at: number) => {
    const before = context + text.slice(0, at);
    return inCode(before) ? whole : standIn(before, left, dash, right, text.slice(at + whole.length));
  });
}

/**
 * Where a piece of a stream must wait for the next one: at its last dash while what follows does not
 * decide yet, else at its trailing spaces. Returns the length that can be shown now.
 */
export function settledLength(text: string, context = ''): number {
  const last = Math.max(text.lastIndexOf('—'), text.lastIndexOf('–'));
  if (last >= 0) {
    const after = text.slice(last + 1).replace(/^[ \t]+/, '');
    const start = text.slice(0, last).replace(/[ \t]+$/, '').length;
    const before = context + text.slice(0, start);
    const waits = after === ''
      || (new RegExp(`^[${CURRENCY}]?[\\d.,:]*$`).test(after))
      || (/^[$€£¥₹\d]/.test(after) && text[last] === '—' && /^\S*\s?\S{0,2}$/.test(after))
      || (/^[*_]*[$€£¥₹]?[\d.,:]*\s?\p{L}{0,2}[*_]*$/u.test(after) && FIGURE_BEFORE.test(closed(before)))
      || (/^[*_]*\p{L}{0,11}$/u.test(after) && YEAR_BEFORE.test(closed(before)))
      || (/^[*_]*[QH]?[1-4]?$/.test(after) && QUARTER_BEFORE.test(closed(before)))
      || (/\d$/.test(before) && /^\p{Lu}\S*\s?$/u.test(after))
      || (/^\p{L}+$/u.test(after) && after.length < 14 && isDateName(lastWord(before)));
    if (waits) return start;
  }
  return text.replace(/[ \t]+$/, '').length;
}
