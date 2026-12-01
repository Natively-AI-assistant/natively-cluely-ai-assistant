/**
 * A sentence of the user's own notes that marks one of THEIR facts as not for the other side ("My current base is
 * $171,000 and I do not share it").
 *
 * Until 2026-12-01 such a sentence was quoted in a "Kept private by the user" section, the model was told never to
 * say it, and the answer was filtered for it. The owner then decided that nothing in the user's notes is withheld:
 * they upload their notes so the answer can use them. What is left here:
 *
 * - the reader of the marking (privateFacts), used for one thing only: a question the user TYPES about themselves is
 *   answered to them, note included (privateTypedNote). The marking is written for the other side, and without that
 *   line the model turned it on the user ("That's private, so I'll keep it to myself", 10 of 14 samples);
 * - two small pieces other code uses (OWN_NOTES_SOURCE_TYPES, AnswerPartReader).
 *
 * Pure string work: no platform branches, the same on macOS and Windows.
 */

/** What is withheld: a pointer back ("it", "this number") or one of the user's own facts by name. */
const WITHHELD = '(?:(?:this|that) one|it|this|that|these|those|them|any of (?:this|that)|(?:this|that|the|my|these|those) (?:number|figure|amount|detail|fact|part|reason|offer|floor|salary|base|pay|comp(?:ensation)?|package|rate|situation|diagnosis|gap|history)s?|my (?:current |present |real |actual |exact |own )?(?:salary|base(?: salary| pay)?|pay|comp(?:ensation)?|package|rate|floor|walk-?away(?: number| figure| floor)?|bottom line|offer|offers|reason|reasons|age|visa status|health|diagnosis|situation))';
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
  // A fact of theirs, by name: "my private GitHub", "my private beta" and "my secret weapon" withhold nothing.
  '\\bmy (?:private|secret|confidential) (?:[\\w-]+ ){0,2}(?:floor|number|figure|amount|minimum|min|salary|base|pay|comp(?:ensation)?|rate|ask|target|offer|limit|bottom line|walk-?away|reason|situation|diagnosis|plan|plans)\\b',
  '(?:^|[(\\[])\\s*(?:private|confidential|secret|do not share|don[\'’]t share|not for sharing|for my eyes only|off the record)\\s*(?:[:\\-–—)\\]]|$)',
  '\\b(?:not for sharing|not to be shared|for my eyes only|off the record)\\b',
  // Unseen wording, 2026-11-30 (a fresh set of six notes: two fully read, two markers read without their fact, two missed).
  // "that stays between me and my partner", "this one is just between us"
  '\\b(?:it|this|that|(?:this|that) one)(?:[\'’]s| is| stays| remains| has to stay| must stay) (?:just |strictly |only )?between (?:me|us|ourselves)\\b',
  // "I don't want them to know", "they don't need to know", "nobody needs to know", "none of their business"
  `\\b${NEGATION}\\s+(?:want|need)\\s+(?:them|anyone|anybody|people|the (?:recruiter|interviewer|company|hiring manager))\\s+(?:to\\s+)?(?:know|knowing|find out|finding out|hear|hearing)\\b`,
  '\\b(?:they|the (?:recruiter|interviewer|company|hiring manager)) (?:do(?:es)?n[\'’]t|do(?:es)? not) need to know\\b|\\b(?:nobody|no one) (?:else )?(?:needs to|has to|should) know\\b|\\b(?:none of|not) their business\\b',
  // "keeping quiet about it", "under wraps", "for me only", "eyes only", "not to be mentioned", "don't let this slip"
  // Anchored to what is withheld: "on-call is kept quiet on weekends" and "the launch was under wraps until the
  // keynote" (flagged on a fresh list of 30 ordinary note lines) are not the user hiding a fact.
  `\\b(?:keep|keeping|stay|staying) (?:quiet|silent|mum) (?:about|on)\\s+${WITHHELD}\\b`,
  `\\b(?:keep|keeping)\\s+${WITHHELD}\\s+under wraps\\b|\\b(?:it|this|that|(?:this|that) one)(?:['’]s| is| stays| remains) under wraps\\b`,
  '\\bfor (?:me|my (?:own )?eyes) only\\b|\\beyes only\\b',
  '\\bnot to be (?:mentioned|disclosed|repeated|raised|discussed|brought up)\\b',
  `\\b${NEGATION}\\s+let\\s+${WITHHELD}\\s+(?:slip|out|come up)\\b`,
  `\\b(?:avoid|avoiding|steer clear of|stay away from)\\s+(?:mentioning|bringing up|raising|sharing|saying|discussing|talking about)?\\s*${WITHHELD}\\b`,
  // A sentence of its own after the fact: "Not for the interviewer.", "Not for them." (missed on a fresh set of six notes, 2026-11-30).
  // Closed by punctuation or the end, so "not for them to decide" is not it.
  '(?:^|[.;!?]\\s+)not for (?:them|their ears|the (?:recruiter|interviewer|company|hiring manager|other side))\\s*(?:[.!,;]|$)',
].join('|'), 'i');
/** A marker sentence that only points back at what was just written. */
const POINTS_BACK_RE = /\b(?:it|this|that|these|those|them)\b/i;
/**
 * The marker sentence carries no fact of its own, so the fact is the sentence before it: it points back ("I never say
 * this number out loud."), or it is nearly all marker ("For my eyes only.", "Off the record, even if they ask."). A
 * short sentence with something of its own left over is not that: it is quoted alone, and the talking point written
 * before it stays a talking point.
 */
const BARE_MARKER_REST_WORDS = 4;
function marksThePrevious(sentence: string): boolean {
  if (amounts(sentence).length || sentence.length >= 120) return false;
  if (POINTS_BACK_RE.test(sentence)) return true;
  const marker = PRIVATE_MARKER_RE.exec(sentence);
  if (!marker) return false;
  const rest = sentence.slice(0, marker.index) + sentence.slice(marker.index + marker[0].length);
  return (rest.match(/[\p{L}\p{N}'’-]+/gu) ?? []).length <= BARE_MARKER_REST_WORDS;
}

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
  /** The amounts in it. */
  values: number[];
}

/** The sentences of the user's own material that carry such a marking, in order, capped. */
export function privateFacts(ownMaterial: string): PrivateFact[] {
  const { lines, marked } = markedSentences(ownMaterial);
  const facts: PrivateFact[] = [];
  const seen = new Set<string>();
  for (const m of marked) {
    if (facts.length >= FACTS_MAX) break;
    const sentence = m.sentences[m.index];
    let text = sentence;
    // "… $174,000 base. I never say this number out loud." / the fact on the line above: the marker names nothing itself.
    if (marksThePrevious(sentence)) {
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

const JOB_MODES = new Set(['looking-for-work', 'technical-interview']);

const ABOUT_ME_RE = /\b(?:i|me|my|mine|myself|i['’]m|i['’]d|i['’]ve|i['’]ll)\b/i;

/**
 * Under a question the user TYPED about themselves, when their notes mark something private. The marker is written
 * for the other side ("that one's private, it stays with me"), and the model applied it to the user: typed "what did i
 * decide my walk-away number was" was refused in 10 of 14 samples of the captured app prompt ("That's private, so
 * I'll keep it to myself", in the user's own voice). With this line under the question: told in 10 of 10. The typed
 * commitment notice already says it for the questions it matches ("what's my current base … again?": 8 of 8), so the
 * line is only added where that notice is not.
 */
export const PRIVATE_TYPED_NOTE = '\n(The user typed this to you, for themselves. What their own notes say is theirs to see: tell them directly, in second '
  + 'person, a figure or detail they marked private included. It is not a line for the other side.)';

export interface PrivateTypedInput {
  modeId: string | undefined;
  /** The user typed the question themselves (manual chat), as opposed to a heard or transcript-driven turn. */
  typedByUser: boolean;
  question: string;
  ownMaterial: string;
  /** The turn already carries the typed commitment notice, which says the same thing. */
  alreadyTold: boolean;
}

/**
 * The user is asking for a line to say, not for what their note says ("they just asked what my minimum is, what do i
 * say"). Left as it is: on the captured prompt those came back as the line alone, with the shareable target (9 of 9).
 * With the line above they were still correct (the private fact never inside the line to say, 0 of 18) but turned
 * into coaching that also showed the private figure on screen, which nobody asked for.
 */
const ASKS_FOR_A_LINE_RE = /\b(?:what|how)\b[^?.]{0,40}\b(?:do|should|would|can|could|shall|will)\s+i\s+(?:say|tell|answer|reply|respond|put\s+it|phrase|word|handle|deflect|dodge)\b|\bwhat\s+to\s+(?:say|tell|answer)\b|\bhelp\s+me\s+(?:answer|respond|say|phrase)\b|\bgive\s+me\s+(?:a|the)\s+(?:line|answer|response|reply)\b|\b(?:they|she|he|recruiter|interviewer|hiring\s+manager)\b[^?.]{0,30}\basked\b/i;

export function privateTypedNote(input: PrivateTypedInput): string {
  if (!input.typedByUser || input.alreadyTold || !input.modeId || !JOB_MODES.has(input.modeId)) return '';
  const question = String(input.question ?? '');
  if (!ABOUT_ME_RE.test(question) || ASKS_FOR_A_LINE_RE.test(question)) return '';
  return privateFacts(input.ownMaterial).length ? PRIVATE_TYPED_NOTE : '';
}

/** The evidence source types that are files the user wrote. */
export const OWN_NOTES_SOURCE_TYPES: ReadonlySet<string> = new Set(['REFERENCE_FILE', 'PROJECT_FILE']);

/**
 * Answer text cut into sentences and lines as it arrives: each piece with the whitespace after it. A piece
 * is handed over once its separator is complete, which is when the first character of the next piece has arrived.
 */
export class AnswerPartReader {
  private buf = '';

  push(chunk: string): Array<[string, string]> {
    this.buf += chunk;
    const out: Array<[string, string]> = [];
    for (;;) {
      const nl = this.buf.indexOf('\n');
      const sp = /(?<=[.!?])[ \t]+(?=[^ \t])/.exec(this.buf);
      if (nl < 0 && !sp) return out;
      if (sp && (nl < 0 || sp.index < nl)) {
        out.push([this.buf.slice(0, sp.index), sp[0]]);
        this.buf = this.buf.slice(sp.index + sp[0].length);
      } else {
        const cr = nl > 0 && this.buf[nl - 1] === '\r' ? 1 : 0;
        out.push([this.buf.slice(0, nl - cr), this.buf.slice(nl - cr, nl + 1)]);
        this.buf = this.buf.slice(nl + 1);
      }
    }
  }

  /** The unfinished tail, as the last piece. */
  flush(): [string, string] | null {
    const tail = this.buf;
    this.buf = '';
    return tail ? [tail, ''] : null;
  }
}
