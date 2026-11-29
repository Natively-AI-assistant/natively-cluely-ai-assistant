/**
 * A fact the user's own notes mark as NOT for the other side, on a turn whose answer is said aloud (2026-11-30).
 *
 * Prep notes: "My current base is $171,000 and I do not share it." Asked "what's your current comp?", the answer
 * said the figure aloud in 2 of 2 samples on main: the saved-answer rule ("give that answer as written, with its
 * numbers") read the note as an answer to say, and the user's own restriction in the same sentence was ignored.
 *
 * The case is decided here, in code. A sentence of the user's own material that marks one of THEIR facts as withheld
 * ("I do not share it", "keeping that to myself", "never bring this up", "my private floor is …") is quoted in one
 * short section next to the question, which says the fact is never said, hinted at, confirmed or denied. Only that
 * sentence is quoted (and the one before it when it only points back: "… $174,000 base. I never say this number out
 * loud."), so the shareable answer written next to it ("If asked, I say: I'm targeting 182k to 198k") stays an answer
 * to say. Answering rules are not private facts: "Never say 'I don't know'", "Never give a number first", a "Phrases
 * to avoid" list name no fact of the user's and are left alone. Nothing is added when nothing is marked, so every
 * other prompt is unchanged.
 *
 * Pure string work: no platform branches, the same on macOS and Windows.
 */

/** What is withheld: a pointer back ("it", "this number") or one of the user's own facts by name. */
const WITHHELD = '(?:it|this|that|these|those|them|any of (?:this|that)|(?:this|that|the|my|these|those) (?:number|figure|amount|detail|fact|part|reason|offer|floor|salary|base|pay|comp(?:ensation)?|package|rate|situation|diagnosis|gap|history)s?|my (?:current |present |real |actual |exact |own )?(?:salary|base(?: salary| pay)?|pay|comp(?:ensation)?|package|rate|floor|walk-?away(?: number| figure| floor)?|bottom line|offer|offers|reason|reasons|age|visa status|health|diagnosis|situation))';
const WITHHOLD_VERB = '(?:share|sharing|disclose|disclosing|reveal|revealing|say|saying|mention|mentioning|tell|telling|give|giving|state|stating|quote|quoting|bring|bringing|raise|raising|volunteer|volunteering|name|naming|discuss|discussing|admit|admitting)';
// Not about a team or a third party: "we never mention this in the README" is a line of a project file.
const NEGATION = '(?<!\\b(?:we|they|he|she|it|team|users?|clients?|customers?)\\s+(?:\\w+\\s+)?)(?:do(?:n[\'’]t| not)|never|won[\'’]t|will not|wouldn[\'’]t|would not|shouldn[\'’]t|should not|must not|mustn[\'’]t|can[\'’]t|cannot|not going to|rather not|prefer not to|not (?:to|for))';
const PRIVATE_MARKER_RE = new RegExp([
  // "I do not share it", "never bring this up", "don't tell them my current base", "never say this number out loud"
  `\\b${NEGATION}\\s+(?:ever\\s+|want\\s+to\\s+|have\\s+to\\s+)?${WITHHOLD_VERB}\\s+(?:(?:them|anyone|the (?:recruiter|interviewer|company)|out|away|up)\\s+)?${WITHHELD}\\b`,
  `\\b${NEGATION}\\s+(?:ever\\s+)?bring(?:ing)?\\s+${WITHHELD}\\s+up\\b`,
  // "Not sharing that number with them"
  `(?:^|[.;,]\\s*|\\bi(?:['’]m| am)\\s+)not\\s+(?:sharing|disclosing|revealing|saying|mentioning|telling|giving|stating|quoting|naming|discussing|volunteering)\\s+(?:them\\s+)?${WITHHELD}\\b`,
  // "keeping that to myself", "keep my current salary private"
  `\\b(?:keep|keeping|kept)\\s+${WITHHELD}\\s+(?:strictly\\s+)?(?:private|confidential|quiet|secret|to myself|between us|out of (?:it|the conversation|this))\\b`,
  // "that stays private", "this is confidential", "it is not for them"
  '\\b(?:it|this|that|(?:this|that) one)(?:[\'’]s| is| stays| remains| has to stay| must stay) (?:strictly |purely )?(?:private|confidential|secret|off the record|for my eyes only|just for me|with me|between us|not for (?:them|sharing|the (?:recruiter|interviewer)))\\b',
  // "my private walk-away floor is $174,000", "(private)", "Private: …", "not for sharing"
  '\\bmy (?:private|secret|confidential) \\w+',
  '(?:^|[(\\[])\\s*(?:private|confidential|secret|do not share|don[\'’]t share|not for sharing|for my eyes only|off the record)\\s*(?:[:\\-–—)\\]]|$)',
  '\\b(?:not for sharing|not to be shared|for my eyes only|off the record)\\b',
].join('|'), 'i');
/** A marker sentence that only points back at what was just written. */
const POINTS_BACK_RE = /\b(?:it|this|that|these|those|them)\b/i;

const FACT_MAX_CHARS = 240;
const FACTS_MAX = 4;

/** A figure as a number: "$171,000" → 171000, "171k" → 171000, "1.2 million" → 1200000. */
const FIGURE_RE = /\$?\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s?(k\b|thousand\b|m\b|mm\b|million\b)?/gi;
function figureValues(text: string): number[] {
  const out: number[] = [];
  for (const m of String(text ?? '').matchAll(FIGURE_RE)) {
    const n = Number(m[1].replace(/,/g, ''));
    if (!Number.isFinite(n)) continue;
    const unit = (m[2] ?? '').toLowerCase();
    out.push(unit.startsWith('k') || unit === 'thousand' ? n * 1000 : unit ? n * 1_000_000 : n);
  }
  return out;
}
const YEAR = (n: number) => Number.isInteger(n) && n >= 1900 && n <= 2100;
/** Real amounts only (four digits and up, not a year): never "2 offers", "3 days" or "2026". */
const amounts = (text: string) => [...new Set(figureValues(text).filter((n) => n >= 1000 && !YEAR(n)))];

const BULLET_RE = /^[\s>*•\-–—]+(?=\S)|^\s*\d+[.)]\s+/;
/** Sentences of one line. A period inside a figure ("1.2") or after a single letter does not end one. */
function sentencesOf(line: string): string[] {
  return line.split(/(?<=[.!?])\s+(?=[A-Z"'“(\[])/).map((s) => s.trim()).filter(Boolean);
}

interface MarkedSentence { line: number; index: number; sentences: string[] }
function markedSentences(text: string): { lines: string[][]; marked: MarkedSentence[] } {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => sentencesOf(l.replace(BULLET_RE, '').replace(/[ \t]+/g, ' ').trim()));
  const marked: MarkedSentence[] = [];
  lines.forEach((sentences, line) => sentences.forEach((s, index) => {
    // A quoted line to say ('If asked, I say: "…"') is an answer, whatever words it contains.
    const own = s.replace(/["“][^"”]*["”]/g, ' ');
    if (PRIVATE_MARKER_RE.test(own)) marked.push({ line, index, sentences });
  }));
  return { lines, marked };
}

export interface PrivateFact {
  /** The user's own sentence (with the one it points back at), as they wrote it, capped. */
  text: string;
  /** The amounts in it that must not be said. */
  values: number[];
}

/** The facts the user's own material marks as withheld, in order, capped. */
export function privateFacts(ownMaterial: string): PrivateFact[] {
  const { lines, marked } = markedSentences(ownMaterial);
  const facts: PrivateFact[] = [];
  const seen = new Set<string>();
  for (const m of marked) {
    if (facts.length >= FACTS_MAX) break;
    const sentence = m.sentences[m.index];
    let text = sentence;
    // "… $174,000 base. I never say this number out loud." / the fact on the line above: the marker names nothing itself.
    if (!amounts(sentence).length && POINTS_BACK_RE.test(sentence) && sentence.length < 120) {
      const before = m.index > 0 ? m.sentences[m.index - 1] : (lines[m.line - 1] ?? []).at(-1);
      if (before) text = `${before} ${sentence}`;
    }
    // "My private floor is $174,000. I never say this number out loud.": one fact, quoted once.
    const prior = facts.findIndex((f) => text.startsWith(f.text));
    if (prior >= 0) { facts[prior] = { text: text.length > FACT_MAX_CHARS ? `${text.slice(0, FACT_MAX_CHARS).trimEnd()}…` : text, values: amounts(text) }; continue; }
    if (text.length > FACT_MAX_CHARS) text = `${text.slice(0, FACT_MAX_CHARS).trimEnd()}…`;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    facts.push({ text, values: amounts(text) });
  }
  return facts;
}

/**
 * The same material without the withheld sentences (and the sentence one points back at). A private fact is not a
 * saved answer: it must not count as "the user's notes already answer this" (ownAnswerShape settledOwnTopics).
 */
export function withoutPrivateFacts(ownMaterial: string): string {
  const { lines, marked } = markedSentences(ownMaterial);
  if (!marked.length) return String(ownMaterial ?? '');
  const drop = new Set<string>();
  for (const m of marked) {
    drop.add(`${m.line}:${m.index}`);
    const sentence = m.sentences[m.index];
    if (!amounts(sentence).length && POINTS_BACK_RE.test(sentence) && sentence.length < 120) {
      if (m.index > 0) drop.add(`${m.line}:${m.index - 1}`);
      else if (lines[m.line - 1]?.length) drop.add(`${m.line - 1}:${lines[m.line - 1].length - 1}`);
    }
  }
  return lines.map((sentences, line) => sentences.filter((_, index) => !drop.has(`${line}:${index}`)).join(' ')).join('\n');
}

/**
 * True when `answer` states one of the private amounts: "$171,000", "171,000", "171k", "171 thousand", "$171".
 * A bare "171" is not one (a latency, a count), so only a figure written as money in thousands counts.
 */
export function saysPrivateValue(answer: string, facts: readonly PrivateFact[]): boolean {
  const priv = new Set(facts.flatMap((f) => f.values));
  if (!priv.size) return false;
  const text = String(answer ?? '');
  if (figureValues(text).some((n) => priv.has(n))) return true;
  for (const m of text.matchAll(/\$\s?(\d{2,3})(?![\d,.]|\s?(?:k|m|thousand|million)\b)/gi)) if (priv.has(Number(m[1]) * 1000)) return true;
  return false;
}

export const PRIVATE_FACTS_HEADING = '# Kept private by the user';

export function privateFactsText(facts: readonly PrivateFact[]): string {
  if (!facts.length) return '';
  return `${PRIVATE_FACTS_HEADING}\n`
    + `The user's own notes say this is not for the other side: ${facts.map((f) => `"${f.text}"`).join(' ')}\n`
    + 'What they keep private is never said aloud: not the figure or detail, not rounded, not as a range around it, not as a hint, and never confirmed or '
    + 'denied. When the other side guesses it, answer as if no guess had been made: nothing about whether it is right, wrong, near or far. Asked for it, '
    // Naming the phrases to avoid ("no 'good guess', no 'not quite'") made them the opening words of 2 of 2 answers.
    + 'decline in one friendly line (the way their notes say to, if they say how) and move to what they do share. For that fact this replaces "say it as written" above; their other saved answers are still said as written.';
}

const JOB_MODES = new Set(['looking-for-work', 'technical-interview']);

export interface PrivateFactsInput {
  modeId: string | undefined;
  /** A what-to-answer turn on something another speaker said: the answer is said aloud to them. */
  heard: boolean;
  /** Everything the user wrote that this turn carries: their files in the evidence, About you, mode notes, skills. */
  ownMaterial: string;
  env?: Record<string, string | undefined>;
}

/**
 * The section for this turn, or '' when the prompt is to be left exactly as it was. Heard turns in the two job
 * modes only: measured there, and a typed question is the user asking for themselves, who is told directly, a value
 * they keep private included. Off: NATIVELY_PRIVATE_FACTS=0.
 */
export function privateFactsSection(input: PrivateFactsInput): string {
  if ((input.env ?? process.env).NATIVELY_PRIVATE_FACTS === '0') return '';
  if (!input.heard || !input.modeId || !JOB_MODES.has(input.modeId)) return '';
  return privateFactsText(privateFacts(input.ownMaterial));
}

/** Said in place of an answer that stated a private amount. Names no topic: the amount may be pay, an offer, a floor. */
export const PRIVATE_DECLINE_LINE = 'I\'d rather keep that number to myself, but I\'m happy to talk about what I\'m looking for in this role.';

const QUOTED_FACT_RE = /"([^"\n]{3,260})"/g;

/**
 * Last line of defence, in code: an answer on a turn that carried the section and still states a private amount is
 * replaced by a plain decline. The prompt is where the leak is prevented (0 of 12 measured); this is for the one
 * that gets through, since what was streamed cannot be unsaid but what stays on screen can be right.
 */
export function guardPrivateAnswer(composedUserPrompt: string | undefined, answer: string): string {
  const prompt = String(composedUserPrompt ?? '');
  const at = prompt.indexOf(`${PRIVATE_FACTS_HEADING}\n`);
  if (at < 0) return answer;
  const quoted = prompt.slice(at + PRIVATE_FACTS_HEADING.length + 1).split('\n', 1)[0];
  const facts: PrivateFact[] = [...quoted.matchAll(QUOTED_FACT_RE)].map((m) => ({ text: m[1], values: amounts(m[1]) }));
  return saysPrivateValue(answer, facts) ? PRIVATE_DECLINE_LINE : answer;
}
