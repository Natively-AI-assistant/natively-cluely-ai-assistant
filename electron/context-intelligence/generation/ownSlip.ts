/**
 * A FIGURE THE USER SAID WRONG, REPEATED BACK IN A QUESTION (2026-12-20).
 *
 * A job interview. The résumé: "Ran a diary study with 18 participants over 3 weeks on how small shops use cash and
 * transfers." The user, aloud: "Eighteen participants over four weeks, on how small shops use cash and transfers."
 * The interviewer: "Four weeks is a long diary study. How did you keep people going?" Both recordings answered the
 * how and let the four weeks stand. It is not the other side's mistake to correct politely: it is the user's own slip,
 * now built into the next question, and only their documents show it.
 *
 * Code finds it: the question states a number and a unit ("four weeks"), the user said that same number and unit
 * aloud, and a line of the user's documents that shares at least two longer words with what the user said holds that
 * unit with one other number only. One line under the question names both and asks for the correction first. Replayed
 * 24 times at the recorded moment: 24 of 24 put it right in the first sentence, against 15 of 24 without the line.
 * Not when the user has since said the documents' figure aloud (they corrected themself already).
 * NATIVELY_OWN_SLIP_NOTE=0 turns it off.
 */
import { wordFigures } from '../../llm/figureCarriedByMaterial';

const NUM_WORD = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety';
const FIGURE_AND_UNIT_RE = new RegExp(String.raw`(?<![\p{L}\d.,])((?:(?:${NUM_WORD}|hundred|thousand|and)[\s-]+)*(?:${NUM_WORD}|hundred|thousand)|\d[\d,]*(?:\.\d+)?)[\s-]+(\p{L}[\p{L}-]{2,})`, 'giu');
/** Words that follow a number without being what it counts. */
const NOT_A_UNIT = new Set(('and or of the a an to in on at for from with than more less each per times percent point out over about around just only'
  + ' other others extra new old big small first last next same').split(' '));
const COMMON = new Set(('about after again also because before being could every first from have here into just like more most much other over really'
  + ' should since some still than that their them then there these they this those through very were what when where which while with would your yours'
  + ' years months weeks hours days minutes').split(' '));
const TRANSCRIPT_EVIDENCE_RE = /<evidence\b[^>]*\bsource_type="(?:MEETING_TRANSCRIPT|SCREEN_CONTEXT)"[^>]*>[\s\S]*?<\/evidence>/g;
const SPEECH_LINE_RE = /^\s*(?:\[[^\]\n]{1,40}\]:|Question heard in the meeting:|Assistant:)/;

const unitStem = (word: string): string => word.toLowerCase().replace(/ies$/, 'y').replace(/(?<=[a-z]{3})s$/, '');
const digits = (raw: string): number => Number(raw.replace(/,(?=\d{3}(?!\d))/g, ''));
function valueOf(raw: string): number {
  if (/^\d/.test(raw)) return digits(raw.replace(/[.,]$/, ''));
  const figures = wordFigures(raw);
  if (figures.length === 1) return figures[0].v;
  if (figures.length > 1 && figures.every((f, i) => i === 0 || f.v < figures[i - 1].v)) return figures.reduce((sum, f) => sum + f.v, 0);
  return NaN;
}
interface Figure { value: number; unit: string; text: string; raw: string; word: string }
function figuresIn(text: string): Figure[] {
  const out: Figure[] = [];
  for (const m of String(text ?? '').matchAll(FIGURE_AND_UNIT_RE)) {
    const word = m[2].toLowerCase();
    if (NOT_A_UNIT.has(word)) continue;
    const value = valueOf(m[1].trim());
    if (!Number.isFinite(value)) continue;
    out.push({ value, unit: unitStem(word), text: m[0].replace(/\s+/g, ' ').trim(), raw: m[1].trim(), word: m[2] });
  }
  return out;
}
const longStems = (text: string): Set<string> => new Set((String(text ?? '').toLowerCase().match(/\p{L}{5,}/gu) ?? [])
  .filter((w) => !COMMON.has(w)).map((w) => w.slice(0, 5)));

export interface OwnSlip { said: string; has: string }

export function ownSlipConflict(input: { question: string | undefined; conversation?: string; material?: string }): OwnSlip | null {
  const asked = figuresIn(String(input.question ?? ''));
  if (!asked.length) return null;
  const meLines = String(input.conversation ?? '').split('\n').filter((l) => /^\s*\[ME\]:/.test(l)).map((l) => l.replace(/^\s*\[ME\]:\s*/, ''));
  if (!meLines.length) return null;
  const docLines = String(input.material ?? '').replace(TRANSCRIPT_EVIDENCE_RE, ' ').split('\n').filter((l) => l.trim() && !SPEECH_LINE_RE.test(l));
  for (const q of asked) {
    const said = meLines.find((l) => figuresIn(l).some((f) => f.value === q.value && f.unit === q.unit));
    if (!said) continue;
    const words = longStems(said);
    const held = new Map<number, Figure>();
    for (const line of docLines) {
      const shared = [...longStems(line)].filter((w) => words.has(w)).length;
      if (shared < 2) continue;
      for (const f of figuresIn(line)) if (f.unit === q.unit && !held.has(f.value)) held.set(f.value, f);
    }
    if (held.size !== 1 || held.has(q.value)) continue;
    const doc = [...held.values()][0];
    if (meLines.some((l) => figuresIn(l).some((f) => f.value === doc.value && f.unit === q.unit))) continue;
    return { said: q.text.toLowerCase(), has: `${doc.raw} ${doc.word}` };
  }
  return null;
}

export function ownSlipNote(input: { question: string | undefined; heard: boolean; conversation?: string; material?: string }): string {
  if (process.env.NATIVELY_OWN_SLIP_NOTE === '0' || !input.heard) return '';
  const slip = ownSlipConflict(input);
  if (!slip) return '';
  return `\n(Checked for you: the question says "${slip.said}", which the user said earlier, but the user's own record says ${slip.has}. Correct it first, in a few words, then answer.)`;
}
