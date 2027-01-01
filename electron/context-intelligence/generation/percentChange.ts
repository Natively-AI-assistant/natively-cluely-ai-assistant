/**
 * A PERCENTAGE CHANGE THE OTHER PERSON GETS WRONG, CHECKED BY CODE (2026-12-22). "Two thousand 450 tonnes down to two thousand and
 * nine: that's about twenty five percent, isn't it?" (the right figure is 18%), "twenty one thousand down to fifteen three, so about
 * thirty seven percent?". Live, over three runs of the new build the answer opened "You're right, and I should correct myself" before
 * giving the true figure: it agrees, and invents a mistake the user never made (serious in the error definition: flips a right answer).
 * The old prompt opened "Actually no, it's about eighteen percent". The division is done here and the note says what the answer opens with.
 *
 * Read in code, kept narrow: one heard question holding "<A> down|up to <B>" and, after it, "<P> percent": the change is
 * |B - A| / A, compared with P. A figure within 1.5 points is right (note says so); further off is wrong (note gives the true figure and
 * the shape of the reply). Digits with commas or spoken numbers. NATIVELY_PERCENT_CHANGE_CHECK=0 turns it off. Text only: the same on
 * macOS and Windows.
 */
import { numberValue } from './ratePerSecond';

const NUMW = 'zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety';
const NUM = String.raw`(?:\d[\d,]*(?:\.\d+)?|(?:${NUMW}|hundred|thousand|million))(?:[\s-]+(?:\d[\d,]*|${NUMW}|hundred|thousand|million|and))*`;
const CHANGE_RE = new RegExp(String.raw`(?<![\d.])(${NUM})\s+(?:[A-Za-z]+\s+){0,2}?(down|up|dropped|fell|rose|increased|decreased|grew)\s+to\s+(${NUM})`, 'i');
/**
 * WHICH PERCENTAGE IS THE CLAIM (2026-12-24). The first percentage after the change was taken as what the person says the change is, so
 * "from 5 percent up to 7 percent, that's two percentage points, right?" got "not 2%, the figure just said is wrong", and so did "... up to
 * 80 last year, and attrition was 10 percent". It counts only where it is said of the change: after a pause, "so", "that would be" or "you
 * cut it by", and with nothing after it but the end, a word like "drop", or how a question goes on ("right?", "in a year").
 */
const CHANGE_NOUN = '(?:drop|fall|decline|decrease|reduction|cut|savings?|loss|rise|increase|growth|gain|jump|improvement|change|swing|difference|uplift|boost|speed-?up)';
const IT = '(?:that|which|it|this)';
const WHO = '(?:you|we|it|they|i)';
// At the start: directly after the second number (NUM takes a following ", and" with it) or after its unit.
const LEAD = String.raw`(?:^(?:\s+(?!(?:and|with|for|at|while|but|where|when|of|to|by|we|our|the|also)\b)[a-z]+(?!\s+(?:is|was|are|were)\b))?|[,.:;?!–—-]|\b(?:${[
  'so', 'or', 'hence', 'meaning', 'equal to', 'in other words', 'call it', 'giving', 'making', 'for an?', `(?:is|was) ${IT}`,
  `${IT}(?:['’]s| (?:is|was|makes?|means|gives|looks like|(?:would|should|must) be|(?:works?|comes?) (?:out )?(?:to|at)))`,
  `(?:${WHO}['’]re|we are) talking`, `(?<!\\band )${WHO} got`, `${WHO} (?:said|say|calculated)`, `i get`, 'math says', `(?:we|i) (?:call|make) ${IT}`, `how did ${WHO} (?:get|achieve|manage)`,
  `${WHO}(?:['’]ve| have| has)? (?:(?:cut|reduced|lowered|dropped|fell|shrank|saved|lost|grew|rose|increased|improved|raised|gained)(?: it| that| them)?|(?:went|came) (?:up|down)|(?:took|brought|got) (?:it|that|them) (?:up|down))(?: by)?`,
  `(?:the|that|your) (?:overall |total )?${CHANGE_NOUN} (?:is|was|would be)`,
].join('|')}))`;
const FILL = String.raw`(?:[\s,]+(?:so|then|that|that['’]?s|it|it['’]s|is|was|what|like|say|maybe|just|only|about|around|roughly|approximately|nearly|almost|over|under|some|by|up|down|a|an|the|good|solid|full|us|basically|${CHANGE_NOUN} of)\b)*`;
const AFTER_CLAIM = String.raw`(?=\s*(?:$|[,.:;?!)–—-])|\s+(?:(?!of\b)[a-z]+\s+){0,2}?(?:${CHANGE_NOUN}|discount)\b|\s+(?:right|correct|is|isn['’]?t|no|yes|yeah|or|and|but|then|roughly|overall|in|on|for|from|since|over|already|just|a|per|less|more|fewer|off|down|up|better|worse|faster|slower|cheaper|lower|higher|smaller|bigger|which|if|so|year|give|okay|ok|i|you|we|they|it|that|this|how|why|what|when|because|with)\b)`;
const CLAIM_RE = new RegExp(String.raw`${LEAD}${FILL}[\s,]*(?<![\d.])(${NUM})\s*(?:percent|per cent|%)(?!age)${AFTER_CLAIM}`, 'i');

export function percentChangeNote(input: { question: string | undefined; heard: boolean }): string {
  if (process.env.NATIVELY_PERCENT_CHANGE_CHECK === '0' || !input.heard) return '';
  const q = String(input.question ?? '').replace(/\s*\((?:referring to|follow-up to|rephrasing request):[\s\S]*\)\s*$/, '');
  if (!q || q.length > 400) return '';
  const m = CHANGE_RE.exec(q);
  if (!m) return '';
  if (/\bpoint\b/i.test(q)) return ''; // decimals spoken ("three point two percent"): percentage points are another question
  const after = q.slice(m.index + m[0].length);
  // "... down to 700 and we got a 10 percent discount" (the number took the "and" with it) is another fact, not the change.
  if (/\band$/i.test(m[0]) && /^\s*(?:you|we|it|they|i)\s+got\b/i.test(after)) return '';
  const p = CLAIM_RE.exec(after);
  if (!p) return '';
  const a = numberValue(m[1].replace(/\s+and$/i, '')); const b = numberValue(m[3].replace(/\s+and$/i, '')); const said = numberValue(p[1]);
  if (!a || b === null || said === null || a <= 0 || b < 0) return '';
  const real = (Math.abs(b - a) / a) * 100;
  const shown = Math.round(real * 10) / 10;
  const word = (b < a ? 'drop' : 'rise');
  const fmt = (n: number) => n.toLocaleString('en-US');
  if (Math.abs(real - said) <= 1.5) return `\n(Worked out in code: ${fmt(a)} to ${fmt(b)} is a ${word} of ${fmt(Math.abs(b - a))}, ${shown}% of ${fmt(a)}. The figure said, ${said}%, is right: say yes and give the figure.)`;
  // "From 5 percent down to 3 percent, so a 2 percent drop?": the points between two percentages, said loosely, is no wrong figure.
  if (/per ?cent/i.test(m[0]) && /^\s*(?:per ?cent|%)/i.test(after) && Math.abs(Math.abs(b - a) - said) < 0.05) return '';
  return `\n(Worked out in code: ${fmt(a)} to ${fmt(b)} is a ${word} of ${fmt(Math.abs(b - a))}, which is ${shown}% of ${fmt(a)}, not ${said}%. The figure just said is wrong: open with the right figure in plain words ("It's about ${Math.round(real)} percent, actually"), then one line of how it comes out. Do not open with "you're right", "good catch" or "I should correct myself", and do not say that anyone, the user included, got it wrong or misspoke earlier. Two sentences at most, then stop.)`;
}
