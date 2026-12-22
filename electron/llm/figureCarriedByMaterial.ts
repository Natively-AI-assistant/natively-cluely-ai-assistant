// Is a figure in an answer carried by the material, though the material does not print it in that exact form?
//
// The document check (documentGroundedPrompt.ts) flags every number with a unit, and every "Name 3" shaped token, that
// the notes do not contain letter for letter, and then asks the model to rewrite the answer. Counted over 12,504
// recorded turns (2026-12-19) it asked for 303 rewrites on these two grounds and 3 of them were about an invention
// (a "95%" confidence level the notes never give). The rest were correct answers: "it runs 18 days past the move"
// became "a little over two weeks", "about 330 kg up on last week" lost the figure, a budget line was rewritten
// because the on-screen label abbreviated "$2.4 million" to "2.4m".
//
// A figure is carried when one of these holds, and only then:
//   1. the question itself gives the number ("And if I had fifteen months left?");
//   2. the notes state it: with the same unit; or with the unit a word away ("10 working days", "a 32-hour week");
//      or in a range or a list whose other number carries the unit ("38 to 42 kg", "21 hours before, 21.5 after");
//      or right after the unit as a label ("Hours: 32 a week"); or as "N million" where the answer wrote "Nm".
//      A rate is not a unit: "12 per staff member a month" does not
//      state "12 months", and "3 lorries a day for 4 days" does not state "3 days";
//   3. the answer shows its working: the figure is the difference or product of two figures the answer itself
//      quotes, a percentage change or point difference between them, the rest of a quoted percentage, or the days
//      between two dates it quotes, and the notes or the question state every figure it was worked out from.
// Anything else stays flagged: an altered figure (18 days written as 17), a figure with another unit than the notes
// give it ("96 GB" where they say "96 steps"), a figure worked out from numbers the answer does not quote.
//
// Measured on the same turns: 262 of the 303 rewrites no longer fire and the 3 about the invention still do. 36 of
// 678 altered worked-out figures pass, and 1.4% of made-up whole numbers with a unit (0.3% pass the
// letter-for-letter rule). In 32 recordings, half with the rule and half without: 2 rewrites against 20.
//
// Text only: the same on macOS and Windows.

const UNIT = '(?:gb|gigabytes?|mb|megabytes?|hz|hertz|khz|kilohertz|kg|kilograms?|mm|millimet(?:er|re)s?|m\\/s|m|v|volts?|dof|steps?|episodes?|hours?|hrs?|h|min(?:ute)?s?|sec(?:ond)?s?|ms|milliseconds?|days?|weeks?|wks?|months?|years?|yrs?|fps|w|watts?|percent)';
const NUM = '(?:\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:[.,]\\d+)?)';
// A unit letter that runs on into a longer word is not a unit: "60 vélos" is sixty bikes, not sixty volts.
const NOT_A_LETTER = '(?![a-z\\u00C0-\\u024F])';
const FIGURE_RE = new RegExp(`(?<![\\d.,])(${NUM})(?:(\\s?)(${UNIT}${NOT_A_LETTER}|%))?`, 'gi');
// "12-hour days", "a 30-minute slot": the unit after a hyphen is that number's unit (2026-12-20). Read without it,
// "seven 12-hour days is 84 hours at DKK 245, so DKK 20,580" had no "12 hours" to be the product of, the 84 hours was
// sent to a rewrite, and the rewrite said "I haven't got the seven-day total worked out in front of me".
// NATIVELY_DOC_CHECK_MORE_WORKING=0 reads figures the old way.
const FIGURE_HYPHEN_RE = new RegExp(`(?<![\\d.,])(${NUM})(?:([\\s-]?)(${UNIT}${NOT_A_LETTER}|%))?`, 'gi');
const moreWorking = (): boolean => process.env.NATIVELY_DOC_CHECK_MORE_WORKING !== '0';
// The unit one or two plain words after a bare number: "10 working days", "a 32-hour week". A rate word in between
// ("12 per staff member a month", "3 lorries a day") means the unit is not that number's.
const UNIT_NEARBY_RE = new RegExp(`^[\\s-]*((?:[a-z]+[\\s-]+){0,2}?)(${UNIT})${NOT_A_LETTER}`, 'i');
const RATE_WORD_RE = /\b(?:a|an|per|each|every)\b/i;
const RANGE_NEXT_RE = new RegExp(`^\\s*(?:to|and|or|[-–,])\\s*${NUM}\\s?(${UNIT}${NOT_A_LETTER}|%)`, 'i');
const ELIDED_AFTER_RE = /^\s*(?:$|[,.;:)]|(?:after|before|later|earlier|now|then|previously|today)\b)/i;
// The unit as the label right before the number: "Hours: 32 a week".
const UNIT_LABEL_RE = new RegExp(`(?<![a-z])(${UNIT})\\s*[:=]\\s*$`, 'i');

/** Does this bare number on a line of the notes carry the unit, though the unit is not written right after it? */
function bareCarriesUnit(line: { text: string; figures: Placed[] }, f: Placed, unit: string): boolean {
  const after = line.text.slice(f.at + f.len, f.at + f.len + 48);
  const near = after.match(UNIT_NEARBY_RE);
  if (near && unitKey(near[2]) === unit && !RATE_WORD_RE.test(near[1]) && !/\d/.test(near[1])) return true;
  const label = line.text.slice(0, f.at).match(UNIT_LABEL_RE);
  if (label && unitKey(label[1]) === unit) return true;
  const range = after.match(RANGE_NEXT_RE);
  if (range && unitKey(range[1]) === unit) return true;
  return ELIDED_AFTER_RE.test(after) && line.figures.some((g) => g.at < f.at && g.unit === unit);
}
const THOUSANDS_RE = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const MONTH_INDEX: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const MONTH_AFTER_RE = new RegExp(`^(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b`, 'i');
const MONTH_BEFORE_RE = new RegExp(`${MONTH}\\s+$`, 'i');
const SCRATCH_RE = /\[\[CALC\]\][\s\S]*?\[\[?\/CALC\]\]/g;

export interface Figure { v: number; unit: string; dp: number; scale?: boolean; inDate?: boolean }

/** "1,840" is one thousand eight hundred and forty; "1,4" is one point four (a decimal comma). */
const toNumber = (s: string): number => (THOUSANDS_RE.test(s) ? Number(s.replace(/,/g, '')) : Number(s.replace(',', '.')));
const decimals = (s: string): number => (THOUSANDS_RE.test(s) ? (s.split('.')[1] || '') : (s.split(/[.,]/)[1] || '')).length;

function unitKey(raw: string | undefined): string {
  const u = (raw || '').toLowerCase().trim();
  if (!u) return '';
  if (u === '%' || u === 'percent') return '%';
  if (/^gigabytes?$/.test(u)) return 'gb';
  if (/^megabytes?$/.test(u)) return 'mb';
  if (u === 'hertz') return 'hz';
  if (u === 'kilohertz') return 'khz';
  if (/^kilograms?$/.test(u)) return 'kg';
  if (/^millimet(?:er|re)s?$/.test(u)) return 'mm';
  if (/^volts?$/.test(u)) return 'v';
  if (/^watts?$/.test(u)) return 'w';
  if (/^(?:hours?|hrs?|h)$/.test(u)) return 'h';
  if (/^min(?:ute)?s?$/.test(u)) return 'min';
  if (/^sec(?:ond)?s?$/.test(u)) return 's';
  if (/^(?:ms|milliseconds?)$/.test(u)) return 'ms';
  if (/^days?$/.test(u)) return 'd';
  if (/^(?:weeks?|wks?)$/.test(u)) return 'wk';
  if (/^months?$/.test(u)) return 'mo';
  if (/^(?:years?|yrs?)$/.test(u)) return 'y';
  return u;
}

interface Placed extends Figure { at: number; len: number }

/** Every number in the text, with the unit that follows it, where it stands, and whether it is part of a date. */
export function figuresIn(text: string): Placed[] {
  const t = text || '';
  const out: Placed[] = [];
  for (const m of t.matchAll(moreWorking() ? FIGURE_HYPHEN_RE : FIGURE_RE)) {
    const v = toNumber(m[1]);
    if (!Number.isFinite(v)) continue;
    const at = m.index ?? 0;
    const end = at + m[1].length;
    const after = t.slice(end, end + 16);
    const before = t.slice(Math.max(0, at - 12), at);
    out.push({
      v, unit: unitKey(m[3]), dp: decimals(m[1]), at, len: m[1].length,
      scale: /^\s?(?:million|mn|m\b|bn|billion)/i.test(after),
      inDate: MONTH_AFTER_RE.test(after) || MONTH_BEFORE_RE.test(before) || (/^(?:19|20)\d\d$/.test(m[1]) && !m[3]) || /^:\d\d/.test(after),
    });
  }
  return out;
}

const ONES: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

/** Amounts written as words: "fifteen", "twenty four", "three hundred and ten", "two thousand". */
export function wordFigures(text: string): Figure[] {
  const out: Figure[] = [];
  const w = (text || '').toLowerCase().split(/[^a-z]+/).filter(Boolean);
  for (let i = 0; i < w.length; i++) {
    let v: number | null = null;
    if (w[i] in TENS) { v = TENS[w[i]]; if (w[i + 1] in ONES && ONES[w[i + 1]] < 10) { v += ONES[w[i + 1]]; i++; } }
    else if (w[i] in ONES) v = ONES[w[i]];
    if (v == null) continue;
    if (w[i + 1] === 'hundred') {
      v *= 100; i++;
      if (w[i + 1] === 'and') i++;
      if (w[i + 1] in TENS) { v += TENS[w[i + 1]]; i++; }
      if (w[i + 1] in ONES) { v += ONES[w[i + 1]]; i++; }
    }
    if (w[i + 1] === 'thousand') { v *= 1000; i++; }
    out.push({ v, unit: '', dp: 0 });
  }
  return out;
}

/** Day-and-month dates in the text as month*100+day; the year is not needed to count days between two of them. */
function datesIn(text: string): number[] {
  const t = text || '';
  const out: number[] = [];
  for (const m of t.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b`, 'gi'))) out.push(MONTH_INDEX[m[2].slice(0, 3).toLowerCase()] * 100 + Number(m[1]));
  for (const m of t.matchAll(new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'gi'))) out.push(MONTH_INDEX[m[1].slice(0, 3).toLowerCase()] * 100 + Number(m[2]));
  for (const m of t.matchAll(/\b20\d\d-(\d\d)-(\d\d)\b/g)) out.push((Number(m[1]) - 1) * 100 + Number(m[2]));
  return [...new Set(out.filter((d) => Number.isFinite(d)))];
}

export interface Material {
  /** Each line or sentence of the notes that holds a number, with its figures. */
  lines: Array<{ text: string; figures: Placed[] }>;
  /** Each line of the notes as the set of numbers on it, for "do these two stand together". */
  rows: Array<Set<number>>;
  question: Figure[];
  /** The question asks yes or no ("Is the warranty 3 years?"): a figure in it is supposed, not given. */
  questionSupposes?: boolean;
  values: Set<number>;
  dates: Set<number>;
  year: number;
}

export function readMaterial(block: string, question: string): Material {
  const text = block || '';
  const lines = text.split(/\n+/).flatMap((l) => l.split(/(?<=[.;!?])\s+/)).filter((l) => /\d/.test(l)).map((l) => ({ text: l, figures: figuresIn(l) }));
  const rows = text.split(/\n+/).map((l) => new Set(figuresIn(l).map((f) => f.v))).filter((r) => r.size > 0);
  const q = [...figuresIn(question || ''), ...wordFigures(question || '')];
  return {
    lines, rows, question: q,
    questionSupposes: /^\s*(?:so,?\s+|and\s+|but\s+)?(?:is|are|was|were|does|do|did|will|would|can|could|has|have|had|isn['’]t|aren['’]t|doesn['’]t|don['’]t)\b/i.test(question || ''),
    values: new Set([...lines.flatMap((l) => l.figures.map((f) => f.v)), ...q.map((f) => f.v)]),
    dates: new Set([...datesIn(text), ...datesIn(question || '')]),
    year: Number((text.match(/\b(20\d\d)\b/) || [])[1] || 2001),
  };
}

const near = (x: number, v: number, dp: number): boolean => Math.abs(x - v) <= 0.5 * Math.pow(10, -dp) + 1e-9;
const dayNumber = (md: number, year: number): number => Date.UTC(year, Math.floor(md / 100), md % 100) / 864e5;

/** Two numbers stand together when one line of the notes holds both, or the question gives one of them. */
function standTogether(m: Material, a: number, b: number): boolean {
  const inQuestion = (v: number) => m.question.some((f) => f.v === v);
  const onALine = (v: number) => m.rows.some((r) => r.has(v));
  return (inQuestion(a) && (inQuestion(b) || onALine(b))) || (inQuestion(b) && onALine(a)) || m.rows.some((r) => r.has(a) && r.has(b));
}

/**
 * Why the figure is carried, or null when it is not. `answer` is the whole answer the figure stands in: the figures
 * it was worked out from have to be quoted there.
 */
export function figureCarriedBy(figure: Figure, answer: string, m: Material): string | null {
  const n = figure;
  // A figure the question gives is carried, with its unit: "what is 15% of 2,400?" gives the 15%. Not when the
  // question only supposes it ("Is the warranty 3 years?" with 2 years in the notes): "Yes, it is 3 years" would then
  // ship unchecked (2026-12-21 review). The notes still carry it below when they say it.
  if (!m.questionSupposes && m.question.some((f) => f.v === n.v && (f.unit === n.unit || !f.unit || !n.unit))) return 'question';
  if (m.lines.some((l) => l.figures.some((f) => f.v === n.v
    && (f.unit === n.unit || (!f.unit && !f.inDate && ((n.unit === 'm' && f.scale) || (n.unit !== '' && bareCarriesUnit(l, f, n.unit)))))))) return 'stated';
  const prose = (answer || '').replace(SCRATCH_RE, ' ');
  if (n.unit === 'd' || n.unit === 'wk') {
    const quoted = datesIn(prose).filter((d) => m.dates.has(d));
    for (const a of quoted) for (const b of quoted) {
      let days = dayNumber(a, m.year) - dayNumber(b, m.year);
      if (days < 0) days += 365;
      if (days > 0 && (n.unit === 'd' ? days === n.v : days === n.v * 7)) return 'days between two quoted dates';
    }
  }
  const quoted: Figure[] = [...figuresIn(prose).filter((f) => !(f.v === n.v && f.unit === n.unit) && !f.inDate), ...wordFigures(prose)]
    .filter((f) => m.values.has(f.v));
  for (const x of quoted) for (const y of quoted) {
    if (x === y || x.v === y.v) continue;
    if (n.unit !== '%') {
      const fits = (f: Figure) => !f.unit || f.unit === n.unit;
      if (fits(x) && fits(y) && (x.unit || y.unit) && x.v > y.v && near(x.v - y.v, n.v, n.dp)) return 'difference';
      if (x.unit === n.unit && !y.unit && y.v >= 2 && Number.isInteger(y.v) && near(x.v * y.v, n.v, n.dp)) return 'product';
      continue;
    }
    if (x.unit === '%' && y.unit === '%') {
      if (x.v > y.v && near(x.v - y.v, n.v, n.dp)) return 'point difference';
      // "71% with reminders against 63% with usual care ... roughly 13% higher in relative terms" (2026-12-20): the
      // rewrite of that answer said "we report that as an absolute difference, not a relative one".
      if (moreWorking() && x.v > y.v && y.v > 0 && standTogether(m, x.v, y.v) && near((x.v - y.v) / y.v * 100, n.v, n.dp)) return 'relative change';
      continue;
    }
    if (x.unit === '%' || y.unit === '%' || !y.v || (x.unit && y.unit && x.unit !== y.unit)) continue;
    if (standTogether(m, x.v, y.v) && near(Math.abs(x.v - y.v) / y.v * 100, n.v, n.dp)) return 'change';
    // "We've spent EUR 36,700 of the EUR 48,000 budget, so about 76 percent": one quoted figure as a share of another.
    if (moreWorking() && x.v < y.v && standTogether(m, x.v, y.v) && near(x.v / y.v * 100, n.v, n.dp)) return 'share';
  }
  if (n.unit === '%') for (const x of quoted) if (x.unit === '%' && near(100 - x.v, n.v, n.dp)) return 'rest of a quoted percentage';
  return null;
}

/**
 * The flagged tokens that are carried after all. `matches` are the document check's own matches in the answer (text
 * and position) and `normalize` its own token form, so this reads exactly the figures that check flagged.
 * NATIVELY_DOC_CHECK_CARRIED_FIGURES=0 turns it off.
 */
export function carriedFigureTokens(
  flagged: readonly string[], answer: string, block: string, question: string,
  matches: ReadonlyArray<{ text: string; at: number }>, normalize: (raw: string) => string,
  env: NodeJS.ProcessEnv = process.env,
): Set<string> {
  const carried = new Set<string>();
  if (env.NATIVELY_DOC_CHECK_CARRIED_FIGURES === '0' || flagged.length === 0) return carried;
  const material = readMaterial(block, question);
  const mine = figuresIn(answer || '');
  for (const token of flagged) {
    const places = matches.filter((x) => normalize(x.text) === token);
    if (places.length === 0) continue;
    const ok = places.every((p) => {
      const figure = mine.find((f) => f.at === p.at);
      return figure ? figureCarriedBy(figure, answer, material) !== null : false;
    });
    if (ok) carried.add(token);
  }
  return carried;
}

// ── "The 95", "Cutover 20", "Payout 7" are not product names ─────────────────────────────────────────────────────
//
// The name check reads a capitalised word followed by a number as a model or product name ("Gemma 3", "GPT-4").
// A sentence that opens with an ordinary word and a figure has the same shape: "The 95% interval", "Cutover 20
// March", "Payout 7 to 10 working days", "With 24 stylists". 167 answers in the same recordings were flagged that
// way and none named a product the notes lack.
//
// A "word number" token is not a name when the word is a plain function word, or when the notes or the question use
// that word themselves and also hold the number. "Gemma 3" where the notes never say "gemma" stays flagged, and so
// does every hyphenated, glued or mixed-case name ("GPT-4", "PS4", "NetSuite"): those are left to the old rule.
// NATIVELY_DOC_CHECK_PLAIN_WORD_FIGURE=0 turns it off.

const FUNCTION_WORDS = new Set(('the a an about around roughly approximately nearly almost over under above below at for from with within without on in by to of and or but so then '
  + 'that this these those which what when where who how is are was were be been would will can could should does do did has have had our your their my its his her we you they it i yes no only just '
  + 'also typically usually currently between after before since until up all each every both another other some any than as if per not still now today plus minus past beyond during against across into onto off out down through along among').split(' '));

const CURRENCY_WORDS = new Set(('usd eur gbp inr rs dkk sek nok isk chf pln czk huf ron bgn rsd try aed sar qar kwd bhd omr egp zar ngn kes ghs tzs ugx etb mad xof xaf jpy cny rmb krw twd hkd sgd myr thb vnd idr php pkr bdt lkr npr aud nzd cad mxn brl ars clp cop pen uyu ils rub uah kzt').split(' '));

export function plainWordFigureTokens(flagged: readonly string[], block: string, question: string, env: NodeJS.ProcessEnv = process.env): Set<string> {
  const plain = new Set<string>();
  if (env.NATIVELY_DOC_CHECK_PLAIN_WORD_FIGURE === '0' || flagged.length === 0) return plain;
  let words: Set<string> | null = null;
  let values: Set<number> | null = null;
  for (const token of flagged) {
    const m = token.match(/^([a-z]+)((?: \d[\da-z.,]*)+)$/);
    if (!m) continue;
    if (FUNCTION_WORDS.has(m[1])) { plain.add(token); continue; }
    // A currency code before an amount (2026-12-20). "DKK 20,580", "Rs 50.4 lakh", "EUR 9,000 left" are sums worked out
    // from the notes' own prices, so the notes do not hold the number, and the name check read each as a product called
    // "dkk 20". 55 of the 63 rewrites this check asked for in 1,090 recorded turns were that; none named a product, and
    // three of the rewrites dropped a correct total ("I haven't got the seven-day total worked out in front of me").
    // An amount is not a name, whichever excerpt of the notes was retrieved: whether it is right is the calculation
    // check's and the claim pass's business. NATIVELY_DOC_CHECK_MONEY_NAME=0 turns this off.
    if (env.NATIVELY_DOC_CHECK_MONEY_NAME !== '0' && CURRENCY_WORDS.has(m[1])) { plain.add(token); continue; }
    if (!words) words = new Set(`${block || ''}\n${question || ''}`.toLowerCase().split(/[^a-z\u00C0-\u024F]+/).filter(Boolean));
    if (!words.has(m[1])) continue;
    if (!values) values = readMaterial(block, question).values;
    const numbers = m[2].trim().split(' ').map((p) => toNumber((p.match(/^\d+(?:[.,]\d+)?/) || [''])[0]));
    if (numbers.every((v) => Number.isFinite(v) && values!.has(v))) plain.add(token);
  }
  return plain;
}
