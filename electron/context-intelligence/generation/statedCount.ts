/**
 * A COUNT THE QUESTION STATES AND THE USER'S MATERIAL GIVES DIFFERENTLY (2026-12-20).
 *
 * "And the toilets come on top of that, twenty units at ninety five, so nineteen hundred?" The notes: "Toilets: 16 units
 * ordered at EUR 95 each", already inside the committed figure. Two things are wrong in the question, and the answer
 * caught the bigger one and let the count stand: replayed 48 times at two recorded moments, 40 agreed to the EUR 1,900
 * ("Yes, EUR 1,900 for the 16 units at EUR 95 each": the right count with the question's sum). A question with ONE
 * wrong figure is corrected without help (24 of 24 on three other recorded questions), so this is for the case where
 * something else in the question draws the correction.
 *
 * Code finds it: the question says a number and a thing ("twenty units"), the material holds that thing with one
 * number only, and it is a different one. One line under the question names both. With it, 24 of 24 gave 16 and EUR
 * 1,520. The line says "the user has", not "the notes have": a wording with "notes" in it was said aloud ("The notes
 * have 16 units") in 9 of 12.
 *
 * Kept narrow, because a number next to the same word is not always the same quantity:
 *  - only a question that asks for agreement ("..., right?", "so nineteen hundred?"), never "what would sixty meals
 *    cost?" or anything with if / would / what / how;
 *  - not when the material gives the thing as a bound ("at most 32 hook-ups", "for 20 staff or more", "minimum 3");
 *  - not when the material holds two different numbers for the thing;
 *  - outside Team meeting, not when the speaker is counting their own ("we have thirty staff").
 * NATIVELY_STATED_COUNT_NOTE=0 turns it off.
 */
import { wordFigures } from '../../llm/figureCarriedByMaterial';

const NUM_WORD = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety';
const COUNT_AND_THING_RE = new RegExp(String.raw`(?<![\p{L}\d.,])((?:(?:${NUM_WORD}|hundred|thousand|and)[\s-]+)*(?:${NUM_WORD}|hundred|thousand)|\d[\d,]*(?:\.\d+)?)\s+(\p{L}[\p{L}-]{2,})`, 'giu');
/** Units and filler: "ten days" against "30 days notice" is two different things far more often than one. */
const NOT_A_THING = new Set(('day days week weeks month months year years hour hours minute minutes second seconds percent per cent euro euros dollar dollars pound pounds cents pence'
  + ' kilo kilos kilometre kilometres kilometer kilometers metre metres meter meters mile miles litre litres liter liters gram grams tonne tonnes ton tons degree degrees'
  + ' times and for the from that this with more less each point points thousand hundred million billion people percentage half quarter other others extra new old big small'
  + ' out off down back away ago later earlier before after now then here there too also not yes was were are has have had will would').split(' '));
const BOUND_BEFORE_RE = /(?:at most|up to|at least|minimum(?: of)?|min\.?|maximum(?: of)?|max\.?|more than|fewer than|less than|over|under|above|below|first|every|per|limit(?: of)?|cap(?: of)?|for|within|about|around|roughly|nearly|almost)\s*$/i;
const BOUND_AFTER_RE = /^\s*(?:or (?:more|fewer|less|over|under|above)|and (?:over|above|up|more)|minimum|maximum|max\b|min\b|\+|at (?:most|least))/i;
const ASKS_AGREEMENT_TAIL_RE = /(?:\bright|\bcorrect|\byes|\bno|\bis(?:n['’]t)? (?:that|it)(?: right| correct| so)?|\bdid(?:n['’]t)? (?:you|we|they)|\bwas(?:n['’]t)? (?:it|that)|\bare(?:n['’]t)? (?:they|we|you)|\bhave(?:n['’]t)? (?:you|we))\s*\?\s*$/i;
const STATEMENT_LEAD_RE = /^\s*(?:so|and|and so|so then|then|but)\b/i;
const OPEN_OR_SUPPOSED_RE = /\b(?:what|how|when|where|why|which|who|whose|if|would|could|can|should|suppose|supposing|might|may|imagine|assuming|unless)\b/i;
const OWN_COUNT_RE = /(?<![\p{L}])(?:i|my|we|our|us|i['’]m|i['’]ve|we['’]re|we['’]ve|mine|ours)(?![\p{L}])/iu;
const TRANSCRIPT_EVIDENCE_RE = /<evidence\b[^>]*\bsource_type="(?:MEETING_TRANSCRIPT|SCREEN_CONTEXT)"[^>]*>[\s\S]*?<\/evidence>/g;

const stem = (word: string): string => word.toLowerCase().replace(/ies$/, 'y').replace(/(?<=[a-z]{3})s$/, '');
const digits = (raw: string): number => Number(raw.replace(/,(?=\d{3}(?!\d))/g, ''));
function valueOf(raw: string): number {
  if (/^\d/.test(raw)) return digits(raw.replace(/[.,]$/, ''));
  const figures = wordFigures(raw);
  if (figures.length === 1) return figures[0].v;
  // "one thousand five hundred" comes back as 1000 and 500.
  if (figures.length > 1 && figures.every((f, i) => i === 0 || f.v < figures[i - 1].v)) return figures.reduce((sum, f) => sum + f.v, 0);
  return NaN;
}

interface Stated { value: number; thing: string; text: string; raw: string; at: number; end: number }
function countsIn(text: string): Stated[] {
  const out: Stated[] = [];
  for (const m of String(text ?? '').matchAll(COUNT_AND_THING_RE)) {
    const word = m[2].toLowerCase();
    if (NOT_A_THING.has(word)) continue;
    const value = valueOf(m[1]);
    if (!Number.isFinite(value)) continue;
    const at = m.index ?? 0;
    out.push({ value, thing: stem(word), text: m[0].replace(/\s+/g, ' '), raw: m[1], at, end: at + m[0].length });
  }
  return out;
}

/** The clause of the question the count stands in: between commas, semicolons and full stops. */
const clauseAround = (question: string, at: number, end: number): string => {
  const from = Math.max(question.lastIndexOf(',', at), question.lastIndexOf(';', at), question.lastIndexOf('.', at)) + 1;
  const stops = [question.indexOf(',', end), question.indexOf(';', end), question.indexOf('.', end)].filter((i) => i >= 0);
  return question.slice(from, stops.length ? Math.min(...stops) : question.length);
};

export interface StatedCountConflict { said: string; has: string }

/** The first count in the question that the material gives, as its only number for that thing, differently. */
export function statedCountConflict(question: string | undefined, material: string | undefined, modeId?: string): StatedCountConflict | null {
  const q = String(question ?? '').trim();
  if (!q || !/\?\s*$/.test(q) || OPEN_OR_SUPPOSED_RE.test(q)) return null;
  if (!ASKS_AGREEMENT_TAIL_RE.test(q) && !STATEMENT_LEAD_RE.test(q)) return null;
  const asked = countsIn(q);
  if (!asked.length) return null;
  const notes = String(material ?? '').replace(TRANSCRIPT_EVIDENCE_RE, ' ');
  const held = new Map<string, { values: Map<number, string>; bound: boolean }>();
  for (const c of countsIn(notes)) {
    const entry = held.get(c.thing) ?? { values: new Map<number, string>(), bound: false };
    if (BOUND_BEFORE_RE.test(notes.slice(Math.max(0, c.at - 14), c.at)) || BOUND_AFTER_RE.test(notes.slice(c.end, c.end + 14))) entry.bound = true;
    if (!entry.values.has(c.value)) entry.values.set(c.value, c.raw);
    held.set(c.thing, entry);
  }
  for (const c of asked) {
    const entry = held.get(c.thing);
    if (!entry || entry.bound || entry.values.size !== 1 || entry.values.has(c.value)) continue;
    if (modeId !== 'team-meet' && OWN_COUNT_RE.test(clauseAround(q, c.at, c.end))) continue;
    return { said: c.text.toLowerCase(), has: [...entry.values.values()][0] };
  }
  return null;
}

export function statedCountNote(input: { question: string | undefined; heard: boolean; material: string | undefined; modeId?: string }): string {
  if (process.env.NATIVELY_STATED_COUNT_NOTE === '0' || !input.heard) return '';
  const found = statedCountConflict(input.question, input.material, input.modeId);
  return found ? `\n(The question says "${found.said}"; the user has ${found.has} for that. Give ${found.has} and work from it.)` : '';
}
