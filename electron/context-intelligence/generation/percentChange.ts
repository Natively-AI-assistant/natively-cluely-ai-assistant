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
const PERCENT_RE = new RegExp(String.raw`(?<![\d.])(${NUM})\s*(?:percent|per cent|%)`, 'i');

export function percentChangeNote(input: { question: string | undefined; heard: boolean }): string {
  if (process.env.NATIVELY_PERCENT_CHANGE_CHECK === '0' || !input.heard) return '';
  const q = String(input.question ?? '').replace(/\s*\((?:referring to|follow-up to|rephrasing request):[\s\S]*\)\s*$/, '');
  if (!q || q.length > 400) return '';
  const m = CHANGE_RE.exec(q);
  if (!m) return '';
  if (/\bpoint\b/i.test(q)) return ''; // decimals spoken ("three point two percent"): percentage points are another question
  const after = q.slice(m.index + m[0].length);
  const p = PERCENT_RE.exec(after);
  if (!p) return '';
  const a = numberValue(m[1].replace(/\s+and$/i, '')); const b = numberValue(m[3].replace(/\s+and$/i, '')); const said = numberValue(p[1]);
  if (!a || b === null || said === null || a <= 0 || b < 0) return '';
  const real = (Math.abs(b - a) / a) * 100;
  const shown = Math.round(real * 10) / 10;
  const word = (b < a ? 'drop' : 'rise');
  const fmt = (n: number) => n.toLocaleString('en-US');
  if (Math.abs(real - said) <= 1.5) return `\n(Worked out in code: ${fmt(a)} to ${fmt(b)} is a ${word} of ${fmt(Math.abs(b - a))}, ${shown}% of ${fmt(a)}. The figure said, ${said}%, is right: say yes and give the figure.)`;
  return `\n(Worked out in code: ${fmt(a)} to ${fmt(b)} is a ${word} of ${fmt(Math.abs(b - a))}, which is ${shown}% of ${fmt(a)}, not ${said}%. The figure just said is wrong: open with the right figure in plain words ("It's about ${Math.round(real)} percent, actually"), then one line of how it comes out. Do not open with "you're right", "good catch" or "I should correct myself", and do not say that anyone, the user included, got it wrong or misspoke earlier. Two sentences at most, then stop.)`;
}
