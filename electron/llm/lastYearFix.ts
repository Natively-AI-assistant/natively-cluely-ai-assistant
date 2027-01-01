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
 *
 * ONE FIGURE AND ITS THING (2026-12-20). "Ran 36 fabric supplier audits in 2025." became "Last year I also ran 36
 * fabric supplier audits" and "36 audits last year" in a meeting in March 2027, and was then repeated in two later
 * answers of the same recording. One figure alone ties a sentence to nothing; a figure with the thing it counts does
 * ("36 ... audits" in both). So a sentence is also tied to a line when a figure of at least 10 is followed, within a
 * few words, by the same word in both. Not for a line whose year opens or closes a period ("since 2021", "2021 to
 * now"): what holds since 2021 also held last year. NATIVELY_LAST_YEAR_ONE_FIGURE=0 turns this part off.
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
  /** A figure with the words that follow it, on a line that gives one year and no period. */
  counted?: Array<{ year: number; figure: number; things: Set<string> }>;
}

const NOT_A_THING = new Set(('the and for per each new more than with from that this our his her its all any other over under about year month week day hour minute percent cent'
  + ' million billion thousand hundred usd eur gbp lkr czk dollar euro pound time point').split(' '));
const PERIOD_YEAR_RE = /(?:since|from|until|till|to|through|–|-)\s*(?:19|20)\d{2}|(?:19|20)\d{2}\s*(?:to|until|till|through|onwards?|–|-|\+)/i;
const thing = (word: string): string => { const w = word.toLowerCase(); return w.length > 5 ? w.slice(0, 5) : w.replace(/s$/, ''); };
/** Each figure written in digits, with the things named in the few words after it: "36 fabric supplier audits" -> fabri, suppl, audit. */
export function countedThings(text: string): Array<{ figure: number; things: Set<string> }> {
  const out: Array<{ figure: number; things: Set<string> }> = [];
  for (const m of text.matchAll(NUMBER_RE)) {
    const v = Number(m[0].replace(/,(?=\d{3}(?!\d))/g, '').replace(/,$/, ''));
    if (!Number.isFinite(v) || !telling(v)) continue;
    // "ISO 9001", "No. 36", "#40": a number in a name counts nothing.
    if (/(?:\p{Lu}{2,}|#|\bNo\.?)\s*$/u.test(text.slice(0, m.index ?? 0))) continue;
    const after = text.slice((m.index ?? 0) + m[0].length).split(/[.,;:()!?\n]|\s[-–]\s/)[0];
    const things = new Set(after.trim().split(/\s+/).slice(0, 4).map((w) => w.replace(/[^\p{L}]/gu, '')).filter((w) => w.length >= 3 && !NOT_A_THING.has(w.toLowerCase()) && !NOT_A_THING.has(w.toLowerCase().replace(/s$/, ''))).map(thing).filter((w) => w.length >= 3));
    if (things.size) out.push({ figure: v, things });
  }
  return out;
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
  const counted: NonNullable<LastYearFixContext['counted']> = [];
  const saidLastYear = new Set<number>();
  // A sentence or a bullet, not a physical line: evidence often arrives as one long line of " - " bullets, and
  // "Trading since March 2023. ... - Turnover last year: $412,000." would tie the turnover to 2023.
  // The app's own earlier answers ("Assistant: ...") are not the user's wording: a "last year" that slipped through
  // once would otherwise excuse the next one (2026-12-20: "36 audits last year" in three answers of one recording).
  const own = process.env.NATIVELY_LAST_YEAR_ONE_FIGURE === '0' ? text : text.replace(/^Assistant:.*$/gm, '');
  for (const line of own.replace(TODAY_YEAR_RE, '').split(/\n|\s+[-•]\s+(?=\p{Lu})|(?<=[.;!?])\s+/u)) {
    if (/(?<![\p{L}])(?:last|past)\s+year(?![\p{L}])/iu.test(line)) { numbersIn(line).filter(telling).forEach((v) => saidLastYear.add(v)); continue; }
    if (line.length > 600 || /Worked out in code/.test(line)) continue;
    const years = new Set([...line.matchAll(YEAR_RE)].map((m) => Number(m[1])));
    if (years.size !== 1) continue;
    const numbers = new Set(numbersIn(line).filter(telling));
    if (numbers.size >= 2) lines.push({ year: [...years][0], numbers });
    if (!PERIOD_YEAR_RE.test(line)) for (const c of countedThings(line.replace(YEAR_RE, ' '))) counted.push({ year: [...years][0], ...c });
  }
  return { year: Number(t[1]), lines, saidLastYear, counted };
}

/** What to do with the phrase in this sentence: the year to write, 'drop', or null to leave it. */
export function lastYearVerdict(sentence: string, ctx: LastYearFixContext | null): number | 'drop' | null {
  if (!ctx) return null;
  const figures = [...new Set(numbersIn(sentence).filter(telling))];
  const oneFigure = process.env.NATIVELY_LAST_YEAR_ONE_FIGURE !== '0' && (ctx.counted?.length ?? 0) > 0;
  if (figures.length < (oneFigure ? 1 : 2) || figures.some((v) => ctx.saidLastYear.has(v))) return null;
  const years = new Set<number>(); const dated = new Set<number>();
  // The phrase dates its own part of the sentence: "We cut churn from 18% to 11%, and last year we also opened a second
  // office" became "in 2023 we also opened a second office" (2026-12-26). A part that only points back ("..., and that
  // was last year") is about what stands before it.
  const part = datedPart(sentence);
  const own = new Set(numbersIn(part));
  const pointsBack = own.size === 0 && part.trim().split(/\s+/).length <= 7
    && (/\b(?:that|this|it|both|which)\b/i.test(part) || ASIDE_AT_THE_END_RE.test(sentence.slice(sentence.lastIndexOf(part)).replace(PHRASE_RE, ' ')));
  for (const line of ctx.lines) {
    const shared = figures.filter((v) => line.numbers.has(v));
    if (shared.length < 2 || !(pointsBack || shared.some((v) => own.has(v)))) continue;
    years.add(line.year); shared.forEach((v) => dated.add(v));
  }
  // Only the part of the sentence the phrase stands in: "36 audits last year, plus my ISO 9001 internal auditor
  // training" says nothing about when the training was.
  if (oneFigure) for (const said of saidCounts(sentence)) for (const c of ctx.counted ?? []) {
    if (c.figure !== said.figure || ![...said.things].some((w) => c.things.has(w))) continue;
    years.add(c.year); dated.add(c.figure);
  }
  if (years.size !== 1) return null;
  const year = [...years][0];
  if (year === ctx.year - 1 || year >= ctx.year) return null;
  return figures.every((v) => dated.has(v)) ? year : 'drop';
}

/** What the part of the sentence with the phrase counts. "I run the fabric supplier audits, 36 of them last year": the things stand before the comma. */
function saidCounts(sentence: string): Array<{ figure: number; things: Set<string> }> {
  const clause = clauseOfPhrase(sentence);
  const out = countedThings(clause);
  const m = /(\d[\d,.]*)\s+of\s+(?:them|those|these)\b/i.exec(clause);
  const at = sentence.indexOf(clause);
  if (m && at > 0) out.push(...countedThings(`${m[1]} ${sentence.slice(0, at).replace(/[,;:\s]+$/, '').split(/\s+/).slice(-4).join(' ')}`));
  return out;
}

/** As below, but "and" only where somebody new is spoken of: in "We cut cover from 41 days to 26 and reached 95% last year" the phrase dates both. */
const OWN_PART_CUT = /,(?!\d|\s*(?:which|whose|where)\s)|;|\s(?:but|while|whereas)\s|\s(?:and|plus)\s+(?=(?:last|past|over|in|i|we|they|he|she|it|you|my|our|the|that|this)\b)/gi;

/** "Last year at Brightwell", "So last year", "In my current role last year": it says when or where, and nothing of its own. */
const OPENS_ONLY_RE = /^[\s*_"'(-]*(?:(?:so|and|but|well|yes|yeah|okay|ok|for example|for instance|just|only|then|actually|in fact)[\s*_]+)*(?:(?:at|in|on|for|with|during|as|under|within|across|alone|back)(?![\p{L}])(?!.*\s(?:i|we|they|he|she|it|you|was|were|is|are|had|has|have|did)\s).*)?$/iu;
/** ", last year.", ", my biggest win last year.", ", mostly over the last year.": no statement of its own, and nothing after it. */
const ASIDE_AT_THE_END_RE = /^(?!.*(?<![\p{L}])(?:i|we|they|he|she|you|was|were|is|are|had|has|have|did)(?![\p{L}]))[^,;:.!?\d]*[\s*_"'.!?)]*$/iu;
/** Somebody or something new is spoken of: what stands before is over. */
const NEW_SUBJECT_RE = /^[\s*_"'(-]*(?:i|we|they|he|she|it|you|my|our|their|his|her|the|this|that|there|\p{Lu}[\p{L}-]+)(?![\p{L}])/iu;

/** The part of the sentence the phrase dates. An opening without a statement of its own dates what follows it:
 *  "Last year at Brightwell, I cut cover from 41 days to 26" was left with the wrong year (2026-12-26). */
function datedPart(sentence: string): string {
  const part = clauseOfPhrase(sentence, OWN_PART_CUT);
  const from = sentence.indexOf(part);
  if (from < 0 || !OPENS_ONLY_RE.test(part.replace(PHRASE_RE, ' '))) return part;
  let to = from + part.length;
  // At the end, or before "and opened an office", it points back.
  const rest = (): string => sentence.slice(to).replace(/^[,;:]\s*/, '');
  if (!rest().trim() || (numbersIn(sentence.slice(0, from)).length > 0 && !NEW_SUBJECT_RE.test(rest()))) return part;
  for (let guard = 0; guard < 4 && to < sentence.length; guard++) {
    const skip = /^[,;:]\s*/.exec(sentence.slice(to))?.[0].length ?? 0;
    const next = [...sentence.matchAll(OWN_PART_CUT)].find((c) => (c.index ?? 0) >= to + Math.max(skip, 1));
    const until = next?.index ?? sentence.length;
    const piece = sentence.slice(to + skip, until);
    to = until;
    if (!OPENS_ONLY_RE.test(piece)) break;
  }
  return sentence.slice(from, to);
}

/** The stretch between commas (or "and", "plus", "but") that holds the phrase. The whole sentence when the phrase is not found. */
function clauseOfPhrase(sentence: string, CUT = /,(?!\d)|;|:(?!\d)|\s(?:and|plus|but|while|whereas)\s/gi): string {
  const m = PHRASE_RE.exec(sentence);
  if (!m) return sentence;
  let from = 0; let to = sentence.length;
  for (const c of sentence.matchAll(CUT)) { const at = c.index ?? 0; if (at + c[0].length <= m.index) from = at + c[0].length; else if (at >= m.index + m[0].length) { to = at; break; } }
  return sentence.slice(from, to);
}

const capitalised = (s: string): string => s.replace(/^((?:\*\*)?)(\p{Ll})/u, (_, stars: string, ch: string) => stars + ch.toUpperCase());

/** Rewrites the phrase at [at, at+len) of `sentence`; `opens` says the phrase is the sentence's first words. */
function rewrite(sentence: string, at: number, len: number, verdict: number | 'drop'): string | null {
  const before = sentence.slice(0, at); const phrase = sentence.slice(at, at + len); const after = sentence.slice(at + len);
  // A word before the phrase that ties it into the sentence: "more than last year", "since last year", "for the past
  // year", "throughout the last year". Neither "in 2025" nor taking the phrase out reads right there ("For the in 2025",
  // "more than in 2025" turns the comparison round), so the sentence is left as it is (2026-12-21 review).
  if (/(?<![\p{L}])(?:than|since|until|till|from|of|by|for|the|this|that|all|throughout|across|as of|compared (?:to|with)|versus|vs\.?)\s*$/iu.test(before)) return null;
  const opens = /^[\s*_>"'(-]*$/.test(before);
  const upper = /^\p{Lu}/u.test(phrase);
  if (verdict !== 'drop') return before + (upper ? 'In ' : 'in ') + verdict + after;
  if (opens) {
    const rest = after.replace(/^,?\s+/, '');
    return rest === after ? null : before + capitalised(rest);
  }
  // "... and last year we cut" / "... cut it last year." / "... cut it last year, and ..."
  if (/[\s]$/.test(before) && /^,?\s+\p{L}/u.test(after) && /(?:^|[\s,])(?:and|but|so|where|when|while|then)\s+$/iu.test(before)) return before + after.replace(/^,?\s+/, '');
  // "... **36 audits last year**, plus ...": the closing bold marks may stand between the phrase and the comma.
  if (/^(?:\*\*)?(?:[.,;!?]|\s+(?:and|but|so)\b|\s*$)/.test(after)) return before.replace(/\s+$/, '') + after;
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
