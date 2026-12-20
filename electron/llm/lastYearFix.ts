/**
 * "LAST YEAR" FOR SOMETHING THE USER'S MATERIAL DATES TO ANOTHER YEAR (2026-12-20).
 *
 * The résumé: "Cut finished-goods stock from 41 days of cover to 26 days in 2024." The meeting is in March 2027. Asked
 * what the current job involves, the answer said "Last year that work cut finished-goods cover from 41 days to 26" in
 * 14 of 16 replays. A sentence in the prompt saying what "last year" means did not move it (9 of 16), nor did the
 * years counted out next to today's date (10 of 16). So it is checked in the stream, before the text is shown, the
 * way a weekday is (weekdayFix.ts).
 *
 * A sentence of the answer that says "last year" is read with its figures. When two or more of them stand on a line of
 * the material that gives one year, and that year is not the one before today's, the phrase is wrong:
 *  - every figure of the sentence is on such a line: "last year" becomes "in 2024";
 *  - the sentence holds other figures too, which the material does not date: the phrase is taken out, so nothing is
 *    dated that the material leaves undated ("Last year that work cut ... and lifted on-time shipments from 86% to
 *    95%" becomes "That work cut ... and lifted ...").
 * Nothing else is touched: "last year" where the material itself says "last year" for one of the figures, with no figures, with figures the material does not date, in "last year's" or
 * "than last year", or when the material's year IS last year. The stream holds back only from the phrase to the end
 * of its sentence. No "# Today" line in the prompt: nothing is checked. NATIVELY_LAST_YEAR_FIX=0 turns it off.
 */
import { wordFigures } from './figureCarriedByMaterial';

const TODAY_YEAR_RE = /# Today\nIt is [A-Za-z]+ \d{1,2} [A-Za-z]+ ((?:19|20)\d{2}) where the user is\./;
const YEAR_RE = /(?<![\d.,])((?:19|20)\d{2})(?![\d])/g;
const NUMBER_RE = /(?<![\d.,])\d[\d,]*(?:\.\d+)?/g;
const PHRASES = ['last year', 'past year', ...['over', 'in', 'during', 'within'].flatMap((p) => [`${p} the last year`, `${p} the past year`])];
const PHRASE_RE = /(?<![\p{L}])(?:(?:over|in|during|within)\s+the\s+)?(?:last|past)\s+year(?![\p{L}'’])/iu;
const SENTENCE_END_RE = /[.!?](?=["')\]*]*(?:\s|$))|\n/;
export const LAST_YEAR_FIX_HOLD_CHARS = 400;

export interface LastYearFixContext {
  year: number;
  /** Each sentence or bullet of the material that gives one year, with its figures. */
  lines: Array<{ year: number; numbers: Set<number> }>;
  /** Figures the material itself puts next to "last year": the user's own wording, left alone. */
  saidLastYear: Set<number>;
}

const numbersIn = (text: string): number[] => {
  const out: number[] = [];
  for (const m of text.matchAll(NUMBER_RE)) { const v = Number(m[0].replace(/,(?=\d{3}(?!\d))/g, '').replace(/,$/, '')); if (Number.isFinite(v)) out.push(v); }
  for (const f of wordFigures(text)) out.push(f.v);
  return out;
};
/** A figure that can tie a sentence to a line: not a year, and not a small count that any line may hold. */
const telling = (v: number): boolean => (v >= 10 || !Number.isInteger(v)) && !(Number.isInteger(v) && v >= 1900 && v <= 2099);

export function lastYearFixContext(...material: Array<string | undefined>): LastYearFixContext | null {
  if (process.env.NATIVELY_LAST_YEAR_FIX === '0') return null;
  const text = material.filter((m): m is string => typeof m === 'string' && m.length > 0).join('\n');
  const t = TODAY_YEAR_RE.exec(text);
  if (!t) return null;
  const lines: LastYearFixContext['lines'] = [];
  const saidLastYear = new Set<number>();
  // A sentence or a bullet, not a physical line: evidence often arrives as one long line of " - " bullets, and
  // "Trading since March 2023. ... - Turnover last year: $412,000." would tie the turnover to 2023.
  for (const line of text.replace(TODAY_YEAR_RE, '').split(/\n|\s+[-•]\s+(?=\p{Lu})|(?<=[.;!?])\s+/u)) {
    if (/(?<![\p{L}])(?:last|past)\s+year(?![\p{L}])/iu.test(line)) { numbersIn(line).filter(telling).forEach((v) => saidLastYear.add(v)); continue; }
    if (line.length > 600 || /Worked out in code/.test(line)) continue;
    const years = new Set([...line.matchAll(YEAR_RE)].map((m) => Number(m[1])));
    if (years.size !== 1) continue;
    const numbers = new Set(numbersIn(line).filter(telling));
    if (numbers.size >= 2) lines.push({ year: [...years][0], numbers });
  }
  return { year: Number(t[1]), lines, saidLastYear };
}

/** What to do with the phrase in this sentence: the year to write, 'drop', or null to leave it. */
export function lastYearVerdict(sentence: string, ctx: LastYearFixContext | null): number | 'drop' | null {
  if (!ctx) return null;
  const figures = [...new Set(numbersIn(sentence).filter(telling))];
  if (figures.length < 2 || figures.some((v) => ctx.saidLastYear.has(v))) return null;
  const years = new Set<number>(); const dated = new Set<number>();
  for (const line of ctx.lines) {
    const shared = figures.filter((v) => line.numbers.has(v));
    if (shared.length < 2) continue;
    years.add(line.year); shared.forEach((v) => dated.add(v));
  }
  if (years.size !== 1) return null;
  const year = [...years][0];
  if (year === ctx.year - 1 || year >= ctx.year) return null;
  return figures.every((v) => dated.has(v)) ? year : 'drop';
}

const capitalised = (s: string): string => s.replace(/^((?:\*\*)?)(\p{Ll})/u, (_, stars: string, ch: string) => stars + ch.toUpperCase());

/** Rewrites the phrase at [at, at+len) of `sentence`; `opens` says the phrase is the sentence's first words. */
function rewrite(sentence: string, at: number, len: number, verdict: number | 'drop'): string | null {
  const before = sentence.slice(0, at); const phrase = sentence.slice(at, at + len); const after = sentence.slice(at + len);
  const opens = /^[\s*_>"'(-]*$/.test(before);
  const upper = /^\p{Lu}/u.test(phrase);
  if (verdict !== 'drop') return before + (upper ? 'In ' : 'in ') + verdict + after;
  if (opens) {
    const rest = after.replace(/^,?\s+/, '');
    return rest === after ? null : before + capitalised(rest);
  }
  // "... and last year we cut" / "... cut it last year." / "... cut it last year, and ..."
  if (/[\s]$/.test(before) && /^,?\s+\p{L}/u.test(after) && /(?:^|[\s,])(?:and|but|so|where|when|while|then)\s+$/iu.test(before)) return before + after.replace(/^,?\s+/, '');
  if (/^(?:[.,;!?]|\s+(?:and|but|so)\b|\s*$)/.test(after)) return before.replace(/\s+$/, '') + after;
  return null;
}

/** One finished sentence (with what came before it in that sentence, already shown, as `shown`). */
export function fixLastYearInSentence(shown: string, rest: string, ctx: LastYearFixContext | null): { text: string; fixed: number } {
  if (!ctx) return { text: rest, fixed: 0 };
  const m = PHRASE_RE.exec(rest);
  if (!m) return { text: rest, fixed: 0 };
  const verdict = lastYearVerdict(shown + rest, ctx);
  if (verdict === null) return { text: rest, fixed: 0 };
  const whole = rewrite(shown + rest, shown.length + m.index, m[0].length, verdict);
  if (whole === null || !whole.startsWith(shown)) return { text: rest, fixed: 0 };
  return { text: whole.slice(shown.length), fixed: 1 };
}

/** A whole text at once (tests, and answers that do not stream). */
export function fixLastYear(text: string, ctx: LastYearFixContext | null): { text: string; fixed: number } {
  const f = new StreamingLastYearFixer(ctx);
  const out = f.feed(text) + f.finish();
  return { text: out, fixed: f.fixed };
}

export class StreamingLastYearFixer {
  private buf = '';
  /** The part of the current sentence that has already gone out: read for its figures, never shown again. */
  private shown = '';
  private fences = 0;
  public fixed = 0;

  constructor(private readonly ctx: LastYearFixContext | null) {}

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

  private emit(text: string): string {
    if (!text) return '';
    this.fences += text.split('```').length - 1;
    const whole = this.shown + text;
    let cut = -1;
    for (const m of whole.matchAll(new RegExp(SENTENCE_END_RE.source, 'g'))) cut = (m.index ?? 0) + m[0].length;
    this.shown = cut < 0 ? whole : whole.slice(cut);
    if (this.shown.length > 1200) this.shown = this.shown.slice(-1200);
    return text;
  }

  /** Where a phrase that is still arriving starts at the end of the buffer, or -1. */
  private partialFrom(): number {
    const buf = this.buf; const max = Math.min(buf.length, 20);
    for (let k = max; k >= 1; k--) {
      const tail = buf.slice(-k).toLowerCase().replace(/\s+/g, ' ');
      const prev = buf.length > k ? buf[buf.length - k - 1] : '';
      if (prev && /\p{L}/u.test(prev)) continue;
      if (PHRASES.some((p) => p.length > tail.length ? p.startsWith(tail) : p === tail)) return buf.length - k;
    }
    return -1;
  }

  private drain(final: boolean): string {
    let out = '';
    for (;;) {
      if (this.fences % 2 === 1) { const close = this.buf.indexOf('```'); if (close < 0) { if (!final && this.buf.endsWith('`')) { const keep = /`+$/.exec(this.buf)![0].length; out += this.emit(this.buf.slice(0, -keep)); this.buf = this.buf.slice(-keep); } else { out += this.emit(this.buf); this.buf = ''; } return out; } out += this.emit(this.buf.slice(0, close + 3)); this.buf = this.buf.slice(close + 3); continue; }
      const m = PHRASE_RE.exec(this.buf);
      const fence = this.buf.indexOf('```');
      if (fence >= 0 && (!m || fence < m.index)) { out += this.emit(this.buf.slice(0, fence + 3)); this.buf = this.buf.slice(fence + 3); continue; }
      if (!m) {
        // The spaces before a phrase go with it: "... on time last year." loses them when the phrase is taken out.
        let hold = final ? -1 : this.partialFrom();
        if (!final) { const upTo = hold < 0 ? this.buf.length : hold; const spaces = /[ \t]+$/.exec(this.buf.slice(0, upTo)); if (spaces) hold = upTo - spaces[0].length; }
        out += this.emit(hold < 0 ? this.buf : this.buf.slice(0, hold));
        this.buf = hold < 0 ? '' : this.buf.slice(hold);
        return out;
      }
      const afterPhrase = m.index + m[0].length;
      const from = m.index - (/[ \t]+$/.exec(this.buf.slice(0, m.index))?.[0].length ?? 0);
      const end = SENTENCE_END_RE.exec(this.buf.slice(afterPhrase));
      // "last year's" may still be arriving: the phrase has to be followed by something before it is read.
      if (!end && !final && this.buf.length - from < LAST_YEAR_FIX_HOLD_CHARS) { out += this.emit(this.buf.slice(0, from)); this.buf = this.buf.slice(from); return out; }
      const stop = end ? afterPhrase + end.index + end[0].length : this.buf.length;
      const head = this.emit(this.buf.slice(0, from));
      const r = fixLastYearInSentence(this.shown, this.buf.slice(from, stop), this.ctx);
      this.fixed += r.fixed;
      out += head + this.emit(r.text);
      this.buf = this.buf.slice(stop);
      if (!this.buf) return out;
    }
  }
}
