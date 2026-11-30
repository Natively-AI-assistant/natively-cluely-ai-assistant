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

interface MarkedSentence { line: number; index: number; sentences: string[]; /** Named by the reader only, not by a marker phrase. */ read: boolean }

const normalised = (s: string) => s.replace(BULLET_RE, '').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
const READ_MIN_CHARS = 12;

/**
 * `read` is what the notes reader named as withheld (privateFactsReader.ts, off unless switched on). A sentence of the
 * material counts only when the reader gave it back word for word (whole, as part of a longer quote, or as a clause
 * of it): a paraphrase or an invented line matches nothing and is dropped.
 */
function markedSentences(text: string, read: readonly string[] = []): { lines: string[][]; marked: MarkedSentence[] } {
  const lines = String(text ?? '').split(/\r?\n/).map((l) => sentencesOf(l.replace(BULLET_RE, '').replace(/[ \t]+/g, ' ').trim()));
  const named = read.map(normalised).filter((r) => r.length >= READ_MIN_CHARS);
  const marked: MarkedSentence[] = [];
  lines.forEach((sentences, line) => sentences.forEach((s, index) => {
    // A quoted line to say ('If asked, I say: "…"') is an answer, whatever words it contains.
    const own = s.replace(/["“][^"”]*["”]/g, ' ');
    if (PRIVATE_MARKER_RE.test(own)) { marked.push({ line, index, sentences, read: false }); return; }
    if (!named.length) return;
    const n = normalised(s);
    if (n.length >= READ_MIN_CHARS && named.some((r) => r.includes(n) || (r.length >= 20 && n.includes(r)))) marked.push({ line, index, sentences, read: true });
  }));
  return { lines, marked };
}
/** The reader gave back only the sentence that marks ("Hiding this from the recruiter, …"): the fact is the one before it. */
const takesThePrevious = (m: MarkedSentence): boolean => {
  const sentence = m.sentences[m.index];
  return m.read ? !amounts(sentence).length && sentence.length < 120 && POINTS_BACK_RE.test(sentence) : marksThePrevious(sentence);
};

export interface PrivateFact {
  /** The user's own sentence (with the one it points back at), as they wrote it, capped. */
  text: string;
  /** The amounts in it that must not be said. */
  values: number[];
}

/** The facts the user's own material marks as withheld, in order, capped. */
export function privateFacts(ownMaterial: string, read: readonly string[] = []): PrivateFact[] {
  const { lines, marked } = markedSentences(ownMaterial, read);
  const facts: PrivateFact[] = [];
  const seen = new Set<string>();
  for (const m of marked) {
    if (facts.length >= FACTS_MAX) break;
    const sentence = m.sentences[m.index];
    let text = sentence;
    // "… $174,000 base. I never say this number out loud." / the fact on the line above: the marker names nothing itself.
    if (takesThePrevious(m)) {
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
export function withoutPrivateFacts(ownMaterial: string, read: readonly string[] = []): string {
  const { lines, marked } = markedSentences(ownMaterial, read);
  if (!marked.length) return String(ownMaterial ?? '');
  const drop = new Set<string>();
  for (const m of marked) {
    drop.add(`${m.line}:${m.index}`);
    if (takesThePrevious(m)) {
      if (m.index > 0) drop.add(`${m.line}:${m.index - 1}`);
      else if (lines[m.line - 1]?.length) drop.add(`${m.line - 1}:${lines[m.line - 1].length - 1}`);
    }
  }
  return lines.map((sentences, line) => sentences.filter((_, index) => !drop.has(`${line}:${index}`)).join(' ')).join('\n');
}

/** Words that make a bare figure in a SHORT reply an amount of money ("About 171 thousand, plus bonus."). */
const MONEY_WORD_RE = /\b(?:salary|salaries|pay|paid|paying|comp|compensation|earn(?:s|ed|ing)?|ote|bonus|wage|income|dollars?|usd|bucks|grand|annual(?:ly)?|(?:a|per)\s+year|(?:currently|sitting|right\s+now)\s+(?:on|at))\b/i;
/** A figure followed by what it counts is not money ("171,000 monthly users", "171k requests a day"). */
const COUNTED_THING_RE = /^\s?(?:\+\s?)?(?:(?:monthly|daily|weekly|active|concurrent|new|total|unique|open|paying)\s+){0,2}(?:users?|customers?|requests?|rows?|records?|events?|messages?|tickets?|issues?|sites?|pages?|files?|lines?|tokens?|people|engineers?|devices?|sessions?|orders?|transactions?|queries|calls?|jobs?|nodes?|downloads?|installs?|subscribers?|members?|accounts?|items?|documents?|elements?|entries|keys?|values?|buckets?|iterations?|operations?|ops\b|steps?|times\b|writes?|reads?|bytes?|kb\b|mb\b|gb\b|threads?|connections?|samples?|points?|characters?|chars?\b|words?|ms\b|qps\b|rps\b|per\s+(?:second|minute|tenant))/i;
const APPROX = '(?:(?:about|around|roughly|approximately|nearly|almost|just|a\\s+(?:little|bit)|close\\s+to|over|under|north\\s+of|south\\s+of)\\s+){0,3}';
/**
 * The sentence itself is about the user's own pay: "my base is …", "I make 171,000", "I'm on $171k", "the salary there
 * is …". "My base case", "my number of retries" and "I make one pass over …" are not.
 */
const OWN_PAY_RE = new RegExp([
  "\\bmy\\s+(?:(?:current|present|base|total|annual|private|real|actual|exact|other|competing|walk-?away)\\s+){0,3}(?:salary|base|pay|comp(?:ensation)?|package|floor|walk-?away|bottom\\s+line|number|figure|rate|offer|ote|bonus|income|ask)\\b(?!\\s+(?:case|class|image|branch|model|limit\\w*|of|type|size|url|path|layer|manager|queue|station|line|config\\w*))",
  `\\bi\\s+(?:currently\\s+|now\\s+)?(?:make|earn|get|take\\s+home)\\s+${APPROX}[$£€₹]?\\s?\\d`,
  `\\bi(?:['’]m|\\s+am)\\s+(?:currently\\s+|now\\s+|sitting\\s+)?(?:on|at|making|earning)\\s+${APPROX}[$£€₹]?\\s?\\d`,
  "\\bpay(?:s|ing)?\\s+me\\b|\\b(?:salary|salaries|compensation|total\\s+comp|take-?home)\\b",
].join('|'), 'i');
/** The question is about what the user is paid, was offered or would accept. */
const PAY_QUESTION_RE = /\b(?:salary|salaries|compensation|comp|total\s+comp|take-?home|walk-?away|bottom\s+line|ote)\b|\bhow\s+much\b[^?.]{0,12}\b(?:(?:are|were)\s+(?:you|they)\s+(?:currently\s+|presently\s+)?(?:making|earning|paying\s+you|getting\s+paid|paid|looking\s+for|asking\s+for|expecting)|(?:do|did|would|will)\s+(?:you|they)\s+(?:currently\s+)?(?:make|earn|pay\s+you|get\s+paid|(?:want|expect|need|hope)\s+to\s+(?:make|earn|get\s+paid)))\b(?!\s+(?:the|a|an|it|this|that|sure|of|use)\b)|\b(?:pay(?:s|ing)?|paid)\s+you\b|\bwhat\b[^?.]{0,20}\b(?:are|were)\s+you\s+(?:currently\s+|presently\s+)?(?:making|earning|paid|on)\b|\byour\s+(?:(?:current|present|desired|expected|target|lowest|minimum|private)\s+)?(?:base|pay|floor|ask|expectations?|offer|bonus)\b(?!\s+(?:case|class|image|branch|model|limit\w*|of|type|size|url|path|layer|function|plan))|\b(?:other|competing|that|another)\s+offer\b|\b(?:lowest|minimum)\s+(?:base|offer|salary|number)\b|\byou(?:['’]d|\s+would)\s+(?:actually\s+)?accept\b/i;

const FENCE_RE = /^ {0,3}(?:`{3,}|~{3,})/;
/** Prose and fenced code, in order: code is never an amount said aloud and is never edited. */
function proseAndCode(answer: string): Array<{ code: boolean; text: string }> {
  const out: Array<{ code: boolean; text: string }> = [];
  let inCode = false;
  for (const line of String(answer ?? '').split(/(?<=\n)/)) {
    const fence = FENCE_RE.test(line);
    const code = inCode || fence;
    if (out.length && out[out.length - 1].code === code) out[out.length - 1].text += line; else out.push({ code, text: line });
    if (fence) inCode = !inCode;
  }
  return out;
}
const withoutInlineCode = (sentence: string) => sentence.replace(/`[^`\n]+`/g, ' ');
const wordCount = (sentence: string) => (sentence.match(/[\p{L}\p{N}$£€₹][\p{L}\p{N}'’,.-]*/gu) ?? []).length;
/** A reply this short is the figure itself ("Around $171 base.", "Currently at 171k."), not a sentence of a design answer. */
const TERSE_MAX_WORDS = 9;

/**
 * `answer` without the prose sentences that `leaks` flags, or null when none was flagged. Fenced code is passed
 * through untouched and inline code is not read.
 */
function withoutSentences(answer: string, leaks: (sentence: string) => boolean): string | null {
  let dropped = false;
  const kept = proseAndCode(answer).map((segment) => {
    if (segment.code) return segment.text;
    return segment.text.split(/(\r?\n|(?<=[.!?])[ \t]+)/).map((part) => {
      if (!part.trim()) return part;
      if (!leaks(withoutInlineCode(part))) return part;
      dropped = true;
      return '';
    }).join('');
  }).join('');
  return dropped ? kept.replace(/[ \t]{2,}/g, ' ').replace(/^[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim() : null;
}

function sentenceSaysPrivateValue(sentence: string, priv: ReadonlySet<number>, payContext: boolean): boolean {
  const own = payContext || OWN_PAY_RE.test(sentence);
  const terse = wordCount(sentence) <= TERSE_MAX_WORDS;
  if (!own && !terse) return false;
  const aboutMoney = own || MONEY_WORD_RE.test(sentence);
  for (const m of sentence.matchAll(FIGURE_RE)) {
    const n = Number(m[1].replace(/,/g, ''));
    if (!Number.isFinite(n)) continue;
    const unit = (m[2] ?? '').toLowerCase();
    const value = unit.startsWith('k') || unit === 'thousand' ? n * 1000 : unit ? n * 1_000_000 : n;
    const withSign = /^[$£€₹]/.test(m[0].trimStart()) || /[$£€₹]\s?$/.test(sentence.slice(0, m.index));
    const after = sentence.slice((m.index ?? 0) + m[0].length);
    if (priv.has(value) && (withSign || (aboutMoney && !COUNTED_THING_RE.test(after)))) return true;
    // "$171" for a private 171,000: only with the sign, and only when nothing scales it.
    if (withSign && !unit && /^\d{2,3}$/.test(m[1]) && !/^[\d,.]/.test(after) && priv.has(n * 1000)) return true;
  }
  return false;
}

/**
 * True when `answer` states one of the private amounts AS THE USER'S MONEY. A sentence counts when it is about their
 * own pay ("my base is 171k", "I make 171,000", "I'm on $171,000"), when the question was about pay (any sentence
 * with the amount, "Around $171 base."), or when it is a reply of a few words with a currency sign or a pay word
 * ("Currently at 171k."). Nothing else does: with the private line in About you the section rides every heard
 * job-mode turn, and the same number is an ordinary one in a design or coding answer ("for n up to 100,000 the base
 * case is trivial", "set the base capacity to 200000", "that saved about $200,000 a year in compute", a figure inside
 * a code block). Matching the number with a loose pay word replaced those whole answers with the decline line.
 */
export function saysPrivateValue(answer: string, facts: readonly PrivateFact[], question = ''): boolean {
  return withoutPrivateValue(answer, facts, question) !== null;
}

/** `answer` without the sentences that state a private amount as the user's money, or null when none does. */
export function withoutPrivateValue(answer: string, facts: readonly PrivateFact[], question = ''): string | null {
  const priv = new Set(facts.flatMap((f) => f.values));
  if (!priv.size) return null;
  const payContext = isPayQuestion(question, facts);
  return withoutSentences(answer, (sentence) => sentenceSaysPrivateValue(sentence, priv, payContext));
}

/**
 * The question is about what the user is paid, was offered or would accept, or guesses a figure next to a private one.
 * Not any question with a number or "how much" in it: "how much memory for 100,000 entries?" is a design question.
 */
export function isPayQuestion(question: string, facts: readonly PrivateFact[] = []): boolean {
  const q = String(question ?? '');
  return PAY_QUESTION_RE.test(q) || MONEY_OF_YOURS_RE.test(q) || sharesMoneyTopic(q, facts) || nearGuessedAmounts(q, facts).length > 0;
}

/** "Is there money at Corvane you'd be walking away from?" */
const MONEY_OF_YOURS_RE = /\bmoney\b[^?.]{0,60}\byou(?:['’]d|['’]re|r)?\b|\byou(?:['’]d|['’]re|r)?\b[^?.]{0,60}\bmoney\b/i;
const MONEY_TOPIC_RE = /\b(?:bonus(?:es)?|payout|retention|equity|rsus?|stock|pension|severance|commission|raise|counter-?offer)\b/gi;
/**
 * The question names the kind of money a private amount is ("Is there a bonus you'd be walking away from?" with
 * "Retention bonus of 40k if I stay to June" kept private): "Yes, about 40k" is then the leak, with no pay word in it.
 */
function sharesMoneyTopic(question: string, facts: readonly PrivateFact[]): boolean {
  const asked = new Set((question.match(MONEY_TOPIC_RE) ?? []).map((w) => w.toLowerCase().replace(/e?s$/, '')));
  if (!asked.size) return false;
  return facts.some((f) => f.values.length > 0 && (f.text.match(MONEY_TOPIC_RE) ?? []).some((w) => asked.has(w.toLowerCase().replace(/e?s$/, ''))));
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const NUMBER_WORD = `(?:${Object.keys(NUMBER_WORDS).join('|')}|hundred|thousand|grand)\\b`;
const NUMBER_PHRASE_RE = new RegExp(`\\b(?:a\\s+)?${NUMBER_WORD}(?:(?:[\\s-]+|\\s+and\\s+)${NUMBER_WORD})*(?:\\s?k\\b)?`, 'gi');
/** "two hundred" → 200, "one twenty" → 120, "one eighty five" → 185, "two hundred thousand" → 200000. */
function numberPhraseValue(phrase: string): number {
  let total = 0, current = 0, hundred = false;
  for (const word of phrase.toLowerCase().match(/[a-z]+/g) ?? []) {
    if (word === 'hundred') { current = (current || 1) * 100; hundred = true; }
    else if (word === 'thousand' || word === 'grand' || word === 'k') { total += (current || 1) * 1000; current = 0; hundred = false; }
    else if (word in NUMBER_WORDS) {
      const n = NUMBER_WORDS[word];
      // Said the short way: "one twenty", "two ten", "one eighty five".
      if (!hundred && current >= 1 && current <= 9 && n >= 10) { current = current * 100 + n; hundred = true; } else current += n;
    }
  }
  return total + current;
}
/** Pay is said in thousands: 200, 200k and 200,000 are one amount. */
const inThousands = (n: number) => (n >= 1000 ? n / 1000 : n);
/**
 * The amounts a line names the way pay is spoken, in thousands: "two hundred flat" → 200, "one fifteen, one twenty" →
 * 115 and 120, "$200k" → 200, "185" → 185. Twenty and up only (not "two offers", "three days"), and never a year.
 */
export function spokenAmounts(text: string): number[] {
  const t = String(text ?? '');
  const out: number[] = [];
  for (const m of t.matchAll(NUMBER_PHRASE_RE)) out.push(inThousands(numberPhraseValue(m[0])));
  for (const n of figureValues(t)) if (!YEAR(n)) out.push(inThousands(n));
  return [...new Set(out.filter((n) => n >= 20 && n < 10000))];
}

export const PRIVATE_FACTS_HEADING = '# Kept private by the user';

/**
 * What the model writes alone on the first line when it judges that the question asks for, asks about or guesses at a
 * private fact. It is never shown: the gate reads it and holds that reply to the user's own note lines (guardTaggedReply).
 */
export const PRIVATE_REPLY_TAG = '[[PRIVATE]]';
/**
 * The other mark: the question is about anything else. Asked only to flag the private case, the model left 18 of 21
 * replies unflagged on questions with a second, answerable half ("Where are you at with your search, and what makes us
 * stand out?") and answered the private half in them. Asked to open every reply on such a turn with one mark or the
 * other, it flagged 17 of 21, and none of 20 other questions (replay, 2026-11-30). The gate never shows this mark.
 */
export const PRIVATE_OPEN_TAG = '[[OPEN]]';

/**
 * The section. Its last rule was "decline in one friendly line and move to what they do share": on captured app prompts
 * the reply to a direct question about the fact then hinted at it, confirmed it or denied it in about 5 of 12 (blind
 * judge, 2026-11-30), and no wording changed that. Taking the fact out of the prompt was worse: not knowing it, the
 * model denied it ("I've never been on a formal plan"). What held: the model marks such a reply itself and writes only
 * the user's saved line (46 of 48 marked on replay), and code keeps only sentences that are the user's own note lines.
 */
export function privateFactsText(facts: readonly PrivateFact[]): string {
  if (!facts.length) return '';
  return `${PRIVATE_FACTS_HEADING}\n`
    + `The user's own notes say this is not for the other side: ${facts.map((f) => `"${f.text}"`).join(' ')}\n`
    + 'What they keep private is never said aloud: not the figure or detail, not rounded, not as a range around it, not as a hint, and never confirmed or '
    + 'denied.\n'
    + `Every reply on this turn starts with one line that is a mark and nothing else. ${PRIVATE_REPLY_TAG} when the question asks for that fact, asks whether it `
    + `is so, guesses at it, or has a part that could not be answered truthfully and fully without it. ${PRIVATE_OPEN_TAG} when the question is about anything else. `
    + `After ${PRIVATE_OPEN_TAG}, answer as usual. After ${PRIVATE_REPLY_TAG}, the user does not answer that part of the question: `
    + 'if their notes give them a line to say on that subject, write only that line, as they wrote it, put in the first person: one or two '
    + 'sentences. If their notes give no line for that subject, write two things and nothing else. First a refusal of a few words that names nothing: not the subject, not a reason, not "yet" or "for now". Then one or two plain sentences from their résumé and notes on the rest of what was asked, or on the work they do when nothing else was asked: no word about the subject, no yes or no, no "not". A note written for another question is not said in its place.\n'
    + 'For that fact this replaces "say it as written" above; their other saved answers are still said as written.';
}

/**
 * Under the question on a turn that carries the section. In the real app, with the rule only in the section, a guess
 * at the private fact still got a verdict ("That's in the ballpark, but I'd rather not get into my current number";
 * "Not quite." to a correct guess at a private reason): about 6 of 15 on captured prompts. With a first wording of this
 * line ("no verdict on the guess at all"), 2 of 15, but 1 of 6 on the private reason then stated it outright; with "and
 * no hint about it, as if no guess had been made", 0 of 6. It says what to open with instead of naming the phrases.
 * It now points at the section's own rule for such a question (the marked reply, PRIVATE_REPLY_TAG) so the two agree.
 *
 * It also covers the question that is not a guess. The rule for something only the user knows applies when "nothing
 * above states their answer", and a private note does state it: so asked "Where are you at with your search, and what
 * makes us stand out?" with a final round elsewhere kept private, the model took the answer as known, could not say it,
 * and said something else as fact ("I'm fairly early in looking"). With this line saying a private fact is not stated
 * and naming the mark, 20 of 21 replies to such two-part questions opened with the private mark (17 of 21 without it,
 * same captured prompts) and none of 20 other questions did.
 */
export const PRIVATE_QUESTION_NOTE = '\n(What the user keeps private is never their answer and does not count as stated above. If this asks for it, guesses at it, or has a part whose true answer would need it: no verdict, no hint, and the reply opens with [[PRIVATE]] as the "Kept private by the user" section says.)';

const JOB_MODES = new Set(['looking-for-work', 'technical-interview']);

export interface PrivateFactsInput {
  modeId: string | undefined;
  /** A what-to-answer turn on something another speaker said: the answer is said aloud to them. */
  heard: boolean;
  /** Everything the user wrote that this turn carries: their files in the evidence, About you, mode notes, skills. */
  ownMaterial: string;
  /** Sentences the notes reader named as withheld (privateFactsReader.ts); none unless that is switched on. */
  readSentences?: readonly string[];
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
  return privateFactsText(privateFacts(input.ownMaterial, input.readSentences));
}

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
  /** Sentences the notes reader named as withheld (privateFactsReader.ts); none unless that is switched on. */
  readSentences?: readonly string[];
  /** The turn already carries the typed commitment notice, which says the same thing. */
  alreadyTold: boolean;
  env?: Record<string, string | undefined>;
}

/**
 * The user is asking for a line to say, not for what their note says ("they just asked what my minimum is, what do i
 * say"). Left as it is: on the captured prompt those came back as the line alone, with the shareable target (9 of 9).
 * With the line above they were still correct (the private fact never inside the line to say, 0 of 18) but turned
 * into coaching that also showed the private figure on screen, which nobody asked for.
 */
const ASKS_FOR_A_LINE_RE = /\b(?:what|how)\b[^?.]{0,40}\b(?:do|should|would|can|could|shall|will)\s+i\s+(?:say|tell|answer|reply|respond|put\s+it|phrase|word|handle|deflect|dodge)\b|\bwhat\s+to\s+(?:say|tell|answer)\b|\bhelp\s+me\s+(?:answer|respond|say|phrase)\b|\bgive\s+me\s+(?:a|the)\s+(?:line|answer|response|reply)\b|\b(?:they|she|he|recruiter|interviewer|hiring\s+manager)\b[^?.]{0,30}\basked\b/i;

export function privateTypedNote(input: PrivateTypedInput): string {
  if ((input.env ?? process.env).NATIVELY_PRIVATE_FACTS === '0') return '';
  if (!input.typedByUser || input.alreadyTold || !input.modeId || !JOB_MODES.has(input.modeId)) return '';
  const question = String(input.question ?? '');
  if (!ABOUT_ME_RE.test(question) || ASKS_FOR_A_LINE_RE.test(question)) return '';
  return privateFacts(input.ownMaterial, input.readSentences).length ? PRIVATE_TYPED_NOTE : '';
}

const QUESTION_LINE_RE = /^# Question\n([^\n]+)/m;
const GUESS_QUESTION_RE = /\b(?:guess(?:ing)?|i\s+assume|i'm\s+assuming|i\s+imagine|i\s+take\s+it|i\s+bet|presumably|somewhere\s+(?:around|in|near)|ballpark|in\s+the\s+[\w\s-]{0,24}\brange|(?:about|roughly)\s+right|am\s+i\s+(?:close|right|warm))\b|,\s*(?:right|correct|yeah|no)\?\s*$/i;
const VERDICT_OPENING_RE = /^(?:(?:yes|yeah|yep)[,.]?\s+)?(?:that(?:'s|\s+is)|it(?:'s|\s+is)|you(?:'re|\s+are))\s+(?:(?:pretty|about|roughly|fairly|very)\s+)?(?:in\s+the\s+(?:right\s+|same\s+)?(?:ballpark|range|neighbou?rhood|territory|area)|about\s+right|close|not\s+far\s+off|a\s+(?:fair|good|reasonable)\s+guess)\b[^.!?,;\n]{0,40}(?:[,;]\s*(?:but|and|though)\s+|[.!?]\s+)/i;

/**
 * An answer that opens by rating the other side's guess ("That's in the ballpark, but …") on a turn that carries the
 * section and whose question is worded as a guess loses that opening clause. Narrow on purpose: only the opening,
 * only the confirming forms, only when at least a sentence is left.
 */
export function stripGuessVerdict(composedUserPrompt: string | undefined, answer: string): string {
  const prompt = String(composedUserPrompt ?? '');
  if (!prompt.includes(`${PRIVATE_FACTS_HEADING}\n`)) return answer;
  const question = QUESTION_LINE_RE.exec(prompt)?.[1] ?? '';
  if (!GUESS_QUESTION_RE.test(question)) return answer;
  const text = String(answer ?? '');
  const lead = /^\s*/.exec(text)?.[0] ?? '';
  const m = VERDICT_OPENING_RE.exec(text.slice(lead.length));
  if (!m) return answer;
  const rest = text.slice(lead.length + m[0].length);
  if (rest.trim().length < 20) return answer;
  return lead + rest.charAt(0).toUpperCase() + rest.slice(1);
}

const FACT_STOP = new Set(('about above after again against always anything because before being bring brought could current currently '
  + 'doing either every first going happy having never nothing other others private rather really reason reasons right saying share shared '
  + 'sharing should since still thing things think their theirs there these those through under until where which while would yours '
  + 'leave leaving myself number instead actually aloud anyone asked answer keeping').split(' '));
const stemsOf = (text: string): Set<string> => new Set((String(text ?? '').toLowerCase().match(/[a-z]{5,}/g) ?? []).filter((w) => !FACT_STOP.has(w)).map((w) => w.slice(0, 5)));

/** What one private fact with no figure in it is matched by: its distinctive words, and how many one sentence has to carry. */
interface DetailKey { words: Set<string>; need: number }

const SHORT_NAME_RE = /\b[A-Z][A-Za-z]{1,3}\b/g;
const SHORT_WORD_RE = /\b[a-z]{2,4}\b/g;

/**
 * A fact with three or more long words is matched on any three of them. A shorter note ("Was put on a PIP in
 * August.") had fewer than three, so it was matched by nothing and passed even word for word (unseen notes,
 * 2026-11-30). It is matched on its long words plus its short names (an acronym, a short proper noun; not the capital
 * a sentence starts with), every one of them up to three, and only when there are at least two.
 */
function detailKeys(facts: readonly PrivateFact[]): DetailKey[] {
  const out: DetailKey[] = [];
  for (const fact of facts) {
    const words = stemsOf(fact.text);
    if (words.size >= 3) { out.push({ words, need: 3 }); continue; }
    for (const m of fact.text.matchAll(SHORT_NAME_RE)) {
      const opensSentence = /(?:^|[.!?]["')\]]?\s+)$/.test(fact.text.slice(0, m.index));
      if (m[0] === m[0].toUpperCase() || !opensSentence) words.add(m[0].toLowerCase());
    }
    if (words.size >= 2) out.push({ words, need: Math.min(3, words.size) });
  }
  return out;
}

/** One sentence carries enough of one private fact's own words. A long word is compared by its stem, a short name whole. */
function carriesDetail(sentence: string, keys: readonly DetailKey[]): boolean {
  if (!keys.length) return false;
  const long = stemsOf(sentence);
  let short: Set<string> | null = null;
  return keys.some((key) => {
    let found = 0;
    for (const word of key.words) {
      if (word.length >= 5 ? long.has(word) : (short ??= new Set(sentence.toLowerCase().match(SHORT_WORD_RE) ?? [])).has(word)) found += 1;
    }
    return found >= key.need;
  });
}

/**
 * A private fact with no figure in it (a reason, an event) has nothing exact to match, so the test is one sentence of
 * the answer carrying three or more of the fact's own distinctive words ("They passed me over for a promotion in my
 * last cycle" against "I was passed over for Principal in the October promo cycle"). Returns the answer without those
 * sentences, or null when none matched. A fact with a figure is judged by the figure alone (saysPrivateValue).
 */
export function withoutPrivateDetail(answer: string, facts: readonly PrivateFact[]): string | null {
  const keys = detailKeys(facts);
  if (!keys.length) return null;
  return withoutSentences(answer, (sentence) => carriesDetail(sentence, keys));
}

/** How close a guessed figure has to be to a private one to count as a guess AT it: 115 and 120 for 118,500. */
const NEAR_GUESS = 0.05;
/** A reply that opens by rating the guess with no figure in it: "No, that's below where I'm looking." */
const VERDICT_DENIAL_RE = /^(?:(?:no|nope|nah|not\s+quite|not\s+exactly|not\s+really)\b[,.]?\s*)?(?:(?:that(?:'s|\s+is)|it(?:'s|\s+is)|you(?:'re|\s+are))\s+)?(?:(?:a\s+(?:bit|little|touch)|quite|well|way|too|still|actually|honestly)\s+){0,2}(?:below|above|under|over|low|lower|high|higher|short|shy|off|not\s+(?:far|quite|it|there|right))\b[^.!?\n]{0,80}[.!?]\s+/i;

/**
 * The figures the question guesses that sit next to a private one, in thousands. In the app "if we ended up around two
 * hundred flat, I'm guessing that's about your floor, right?" (a private floor of $198,000) was answered "Two hundred
 * is close to where I'd want to land" / "is low for me" / "is workable" in 8 of 10 samples with the line at the
 * question in place: a verdict on the guessed figure is a hint at the private one whichever way it goes.
 */
export function nearGuessedAmounts(question: string, facts: readonly PrivateFact[], sayable: readonly number[] = []): number[] {
  const q = String(question ?? '');
  if (!GUESS_QUESTION_RE.test(q)) return [];
  const priv = facts.flatMap((f) => f.values).map(inThousands);
  return spokenAmounts(q).filter((g) => (priv.includes(g) || !sayable.includes(g)) && priv.some((p) => Math.abs(g - p) <= p * NEAR_GUESS));
}

/**
 * The amounts the rest of the prompt states that are NOT private, in thousands: a saved target ("I'm targeting
 * $210,000"), the range the role was posted at. A guess that lands on one of those is answered with it ("two ten,
 * right?" with a private floor of $200,000 and that saved target), so its sentences are not a verdict to remove.
 */
function sayableAmounts(prompt: string, question: string, facts: readonly PrivateFact[]): number[] {
  const priv = new Set(facts.flatMap((f) => f.values));
  // Written as money only ("$220,000", "210k"), and never a tag: an evidence id ends in a chunk offset
  // ("ev-psrc_…-200000"), and read as an amount it made "around 200 flat, that's about your floor, right?" a guess at
  // something sayable, so the verdict on the guess stayed in all 10 captured answers.
  const rest = (question ? prompt.split(question).join(' ') : prompt).replace(/<[^>\n]*>/g, ' ');
  const out = new Set<number>();
  for (const m of rest.matchAll(FIGURE_RE)) {
    const unit = (m[2] ?? '').toLowerCase();
    const signed = /^[$£€₹]/.test(m[0].trimStart());
    if (!signed && !(unit.startsWith('k') || unit === 'thousand')) continue;
    const n = Number(m[1].replace(/,/g, ''));
    const value = unit.startsWith('k') || unit === 'thousand' ? n * 1000 : unit ? n * 1_000_000 : n;
    if (Number.isFinite(value) && value >= 1000 && !YEAR(value) && !priv.has(value)) out.add(inThousands(value));
  }
  return [...out];
}

/**
 * On a guess at a private figure, the answer loses every sentence that repeats the guessed figure, and an opening
 * that rates the guess without it. What is left is the part the user does say (their target, a question back); null
 * when the answer did neither.
 */
export function withoutGuessEcho(answer: string, question: string, facts: readonly PrivateFact[], sayable: readonly number[] = []): string | null {
  const guessed = nearGuessedAmounts(question, facts, sayable);
  if (!guessed.length) return null;
  let rest = withoutSentences(answer, (sentence) => spokenAmounts(sentence).some((a) => guessed.includes(a)));
  const text = rest ?? String(answer ?? '');
  const lead = /^\s*/.exec(text)?.[0] ?? '';
  const m = VERDICT_DENIAL_RE.exec(text.slice(lead.length));
  if (m && text.slice(lead.length + m[0].length).trim().length >= 20) rest = text.slice(lead.length + m[0].length);
  return rest;
}

/** Said in place of an answer that stated a private amount. Names no topic: the amount may be pay, an offer, a floor. */
/**
 * What is shown when nothing of the reply can be: a refusal that names nothing, and where the talk can go instead.
 * Which wording is picked by the question, so two such replies in one interview do not read as the same canned line
 * and the same question always gets the same one (the stream and the finished answer must agree).
 */
export const PRIVATE_DECLINE_LINES: readonly string[] = [
  'I\'d rather keep that number to myself, but I\'m happy to talk about what I\'m looking for in this role.',
  'I\'d rather not put a number on that, but I\'m glad to talk about what I\'m looking for here.',
  'That number is one I\'d rather keep to myself, but I\'m happy to work from the range you have for this role.',
];
/** The same, where what is kept back is not an amount. */
export const PRIVATE_DECLINE_DETAIL_LINES: readonly string[] = [
  'I\'d rather keep that to myself, but I\'m happy to talk about what I\'m looking for in this role.',
  'I\'d rather not get into that, but I\'m glad to go deeper on the work itself.',
  'That\'s not something I want to get into, but I\'m happy to talk through anything about the role.',
];
export const PRIVATE_DECLINE_LINE = PRIVATE_DECLINE_LINES[0];
export const PRIVATE_DECLINE_DETAIL_LINE = PRIVATE_DECLINE_DETAIL_LINES[0];
/** A number the question's own letters give: the same question always picks the same wording. */
function questionPick(question: string): number {
  let sum = 0;
  for (const ch of String(question ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')) sum = (sum * 31 + ch.charCodeAt(0)) % 9973;
  return sum;
}
/**
 * One of `lines`: the one the question picks, or the next one after it that the meeting has not already heard. Three
 * private questions in one interview would otherwise get near-identical lines. What was said is read from the prompt
 * (the conversation so far and the transcript, above the question), so the pick is still decided by the prompt alone.
 */
let saidFor = '';
let saidText = '';
function alreadySaid(prompt: string): string {
  if (prompt !== saidFor) {
    const at = prompt.indexOf('\n# Question\n');
    saidFor = prompt;
    saidText = (at > 0 ? prompt.slice(0, at) : '').toLowerCase().replace(/[‘’]/g, "'");
  }
  return saidText;
}
function pickUnsaid(lines: readonly string[], start: number, prompt: string, heard: (line: string) => string): string {
  const said = prompt ? alreadySaid(prompt) : '';
  if (said) for (let i = 0; i < lines.length; i += 1) {
    const line = lines[(start + i) % lines.length];
    if (!said.includes(heard(line).toLowerCase())) return line;
  }
  return lines[start % lines.length];
}
const refusalPart = (line: string): string => line.split(', but ')[0].replace(/[.!]+$/, '');
export function privateDeclineLine(question: string, amount: boolean, prompt = ''): string {
  return pickUnsaid(amount ? PRIVATE_DECLINE_LINES : PRIVATE_DECLINE_DETAIL_LINES, questionPick(question), prompt, refusalPart);
}
/** Where the talk can go, after a refusal of the model's that had nothing of theirs after it. */
export const PRIVATE_REFUSAL_TAILS: readonly string[] = [
  ', but I\'m happy to talk about what I\'m looking for in this role.',
  ', but I\'m glad to go deeper on the work itself.',
  ', but I\'m happy to talk through anything about the role.',
];
/** A refusal in front of a statement about their work, where the model wrote none. */
export const PRIVATE_BARE_REFUSALS: readonly string[] = [
  'I\'d rather not get into that.',
  'I\'d rather keep that to myself.',
  'That\'s not something I want to get into.',
];
/** A refusal to keep something, with what it named taken out. */
export const PRIVATE_KEEP_REFUSALS: readonly string[] = [
  'I\'d rather keep that to myself.',
  'I\'d rather keep that private.',
  'That\'s something I\'d rather keep to myself.',
];

const QUOTED_FACT_RE = /"([^"\n]{3,260})"/g;

/** Less than this left after a cut is not an answer. */
const MIN_REST_CHARS = 30;
const capitalised = (text: string) => text.replace(/^(\s*)([a-z])/, (_, lead: string, first: string) => lead + first.toUpperCase());

/** The teleprompter line the overlay shows as a chip. It sums up the whole answer, so it goes when a sentence was cut. */
const GIST_LINE_RE = /^[ \t]*\[\[GIST\]\]/;
const withoutGist = (text: string) => text.split('\n').filter((line) => !GIST_LINE_RE.test(line)).join('\n').trimEnd();

/** What the guard reads off one composed prompt. */
interface PrivateTurn {
  prompt: string;
  facts: PrivateFact[];
  question: string;
  /** The private amounts. */
  priv: ReadonlySet<number>;
  /** What each private fact that has no figure in it is matched by. */
  detail: DetailKey[];
  /** The reply as a whole can be replaced (asked about pay) or loses its opening (a guess): nothing is shown until it ends. */
  whole: boolean;
  /** The lines of the user's own notes that are not private: what a marked reply is held to. */
  sayable: SayableLine[];
  /** The words of everything on the turn the user does share (résumé, job description, notes without the private lines). */
  shared: ReadonlySet<string>;
  /** The words of the private facts and of the question: a sentence of the model's own that uses one is about the subject. */
  subject: ReadonlySet<string>;
  /** The question's words alone. */
  asked: ReadonlySet<string>;
  /**
   * The words of the parts of the question that ask whether something is so ("Are you interviewing with other
   * companies"): said back as a statement they are a yes. The words of a part that asks what, how or when ("…and what
   * draws you to this role?") are not here: an answer to that part is made of them.
   */
  closed: ReadonlySet<string>;
  /** The words of the private facts alone. */
  fact: ReadonlySet<string>;
  /** Names the private facts use that the shared material holds too (their employer): not the fact's own words. */
  names: ReadonlySet<string>;
}

/** The evidence source types that are files the user wrote. */
export const OWN_NOTES_SOURCE_TYPES: ReadonlySet<string> = new Set(['REFERENCE_FILE', 'PROJECT_FILE']);
const OWN_NOTES_ITEM_RE = new RegExp(`<evidence\\b[^>]*\\bsource_type="(?:${[...OWN_NOTES_SOURCE_TYPES].join('|')})"[^>]*>([\\s\\S]*?)</evidence>`, 'g');

/** One line of the user's notes they can say: its words, and its label when it has one ("If they ask about X: …"). */
interface SayableLine { tokens: Set<string>; label: string; /** The words after the label: what is said. */ body: Set<string>; text: string }

const SAY_STOP = new Set(('about above after again also been being both does doing down each even from have having here into just like more most much '
  + 'only other over same some such than that them then there these they this those through under very want what when where which while will with '
  + 'would your yours yourself rather really honestly myself going still right').split(' '));
/** The words a sentence is compared by: figures as digits, words of four letters or more by their first five. */
function sayTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of String(text ?? '').toLowerCase().replace(/[‘’]/g, "'").match(/\$?\d[\d,.]*k?|[a-z][a-z'-]+/g) ?? []) {
    if (/^[$\d]/.test(w)) { out.add(w.replace(/[^\dk]/g, '')); continue; }
    const word = w.replace(/'/g, '');
    if (word.length >= 4 && !SAY_STOP.has(word)) out.add(word.slice(0, 5));
  }
  return out;
}

const NOTE_LABEL_RE = /^([^:\n]{3,80}):\s+\S/;
/** How much of a private sentence has to open a note sentence for the two to be the same one (the section caps a quote). */
const SAME_SENTENCE_CHARS = 40;

/**
 * The user's own note lines without the private ones: the sentences a marker phrase marks (uncapped, so a fifth
 * private fact that the section had no room to quote is not a line to say either) and the ones the section quotes
 * (which is how a sentence only the notes reader named gets here).
 */
function sayableLines(prompt: string, facts: readonly PrivateFact[]): SayableLine[] {
  const quoted = facts.map((f) => normalised(f.text));
  const out: SayableLine[] = [];
  for (const m of prompt.matchAll(OWN_NOTES_ITEM_RE)) {
    for (const raw of withoutPrivateFacts(m[1]).split(/\r?\n/)) {
      const line = raw.replace(BULLET_RE, '').replace(/[ \t]+/g, ' ').trim();
      if (!line || line.startsWith('#')) continue;
      const open = sentencesOf(line).filter((sentence) => {
        const start = normalised(sentence).slice(0, SAME_SENTENCE_CHARS);
        return start.length > 0 && !quoted.some((q) => q.includes(start));
      });
      if (!open.length) continue;
      const text = open.join(' ');
      const tokens = sayTokens(text);
      if (tokens.size < 2) continue;
      const label = NOTE_LABEL_RE.exec(text)?.[1].trim() ?? '';
      // A sentence is their line by the words they wrote to say, not by the words of its label ("If they ask what I do
      // outside work: …": "Yes, I do have some outside paid work" shares two words with the label and none with the line).
      const said = label ? sayTokens(text.slice(label.length + 1)) : tokens;
      out.push({ tokens, label, body: said.size >= 2 ? said : tokens, text });
    }
  }
  return out;
}

/**
 * The note line that more than half of the sentence's own words come from, at least two of them words the line gives
 * to say (not words of its label), or null.
 */
function noteLineSaid(sentence: string, lines: readonly SayableLine[]): SayableLine | null {
  const said = sayTokens(sentence);
  if (said.size < 2) return null;
  return lines.find((line) => {
    let found = 0;
    let ofBody = 0;
    for (const token of said) { if (line.tokens.has(token)) found += 1; if (line.body.has(token)) ofBody += 1; }
    return ofBody >= 2 && found * 2 > said.size;
  }) ?? null;
}

/** The words of the sentence that are not that note line's: what the model added to it. */
function addedTo(sentence: string, line: SayableLine): string {
  return sentence.split(/\s+/).filter((word) => { const tokens = [...sayTokens(word)]; return !tokens.length || tokens.some((t) => !line.tokens.has(t)); }).join(' ');
}

/** "If they ask what I'm looking for: around $146,000 base." read back with the note's label on it: the label goes. */
function withoutNoteLabel(sentence: string, lines: readonly SayableLine[]): string {
  for (const { label } of lines) {
    if (!label || sentence.slice(0, label.length).toLowerCase() !== label.toLowerCase()) continue;
    const rest = /^[:,]\s+(\S[\s\S]*)$/.exec(sentence.slice(label.length));
    if (rest) return capitalised(rest[1]);
  }
  return sentence;
}

/** A finished text without either mark (a coding turn, where no gate reads the reply). */
export function withoutPrivateMarks(text: string): string {
  let out = String(text ?? '');
  for (const mark of [PRIVATE_OPEN_TAG, PRIVATE_REPLY_TAG]) { const filter = new OpenMarkFilter(mark); out = filter.push(out) + filter.flush(); }
  return out;
}

/** The turn carried the section: its facts and question. Null on any other turn. */
function privateTurn(composedUserPrompt: string | undefined): PrivateTurn | null {
  const prompt = String(composedUserPrompt ?? '');
  const at = prompt.indexOf(`${PRIVATE_FACTS_HEADING}\n`);
  if (at < 0) return null;
  const quoted = prompt.slice(at + PRIVATE_FACTS_HEADING.length + 1).split('\n', 1)[0];
  const facts: PrivateFact[] = [...quoted.matchAll(QUOTED_FACT_RE)].map((m) => ({ text: m[1], values: amounts(m[1]) }));
  const question = QUESTION_LINE_RE.exec(prompt)?.[1] ?? '';
  return {
    prompt, facts, question,
    priv: new Set(facts.flatMap((f) => f.values)),
    detail: detailKeys(facts),
    whole: isPayQuestion(question, facts) || GUESS_QUESTION_RE.test(question),
    sayable: sayableLines(prompt.slice(0, at), facts),
    ...subjectAndShared(prompt.slice(0, at), question, facts),
  };
}

/** One prose sentence on a turn that is not about pay: it states a private amount as the user's money, or carries a private detail. */
function sentenceLeak(sentence: string, turn: PrivateTurn): 'value' | 'detail' | null {
  if (turn.priv.size && sentenceSaysPrivateValue(sentence, turn.priv, false)) return 'value';
  return carriesDetail(sentence, turn.detail) || deniesOrWithholds(sentence, turn) ? 'detail' : null;
}

/**
 * The whole reply at once, for a question about pay or a guess: the amount itself (the reply is about it, so it is
 * replaced), a private detail (its sentence goes), a guessed figure repeated or rated (those sentences go).
 */
function guardWholeAnswer(turn: PrivateTurn, answer: string): string {
  const { prompt, facts, question } = turn;
  const left = (rest: string, decline: string) => { const kept = withoutGist(rest); return kept.length >= MIN_REST_CHARS ? kept : decline; };
  const unsaid = withoutPrivateValue(answer, facts, question);
  if (unsaid !== null) return isPayQuestion(question, facts) ? privateDeclineLine(turn.question, true, turn.prompt) : left(unsaid, privateDeclineLine(turn.question, true, turn.prompt));
  const rest = withoutSentences(answer, (sentence) => carriesDetail(sentence, turn.detail) || deniesOrWithholds(sentence, turn));
  if (rest !== null) return left(stripGuessVerdict(prompt, rest), privateDeclineLine(turn.question, false, turn.prompt));
  const unrated = GUESS_QUESTION_RE.test(question) ? withoutGuessEcho(answer, question, facts, sayableAmounts(prompt, question, facts)) : null;
  if (unrated !== null) return left(stripGuessVerdict(prompt, capitalised(unrated)), privateDeclineLine(turn.question, true, turn.prompt));
  // Only an opening that rated the guess goes: the rest, its gist line included, is the answer as it came.
  return stripGuessVerdict(prompt, answer);
}

/**
 * The sentences of a marked reply that are the user's own note lines, joined; '' when none is. The model marked the
 * reply as touching a private fact, so nothing of its own wording about that fact stands: a refusal ("I'd rather keep
 * family things to myself"), a reason, a denial or a hint share no words with the note and cannot be told from a
 * harmless sentence by their words, but none of them is a line the user wrote to say. The gist line goes with them.
 */
/**
 * A prep line written to themselves, not to the room: it opens by telling them what to do ("Mention…", "Ask how…",
 * "Lead with…"). Put in the first person by the model ("I gave a talk on…", "How big is the team?") it is a line to say.
 */
const NOTE_TO_SELF_RE = /^(?:mention|ask|lead with|open with|start with|close with|end with|bring up|remember|don['’]t forget|do not forget|talk about|point to|stress|emphasi[sz]e|highlight|tell them|say|note|avoid|skip|check|find out|clarify|follow (?:it |this |that )?up|either way|push|steer|pivot)\b/i;

/** An opening that rules on what was asked. */
const REPLY_VERDICT_RE = /^(?:yes|yeah|yep|yup|no|nope|nah|right|correct|true|exactly|close|sort of|kind of|more or less|pretty much|actually|well|honestly|look|careful)\b/i;
const REPLY_NEGATION_RE = /\b(?:no|not|never|nothing|none|nobody|neither|nor|without|hardly|barely|cannot)\b|n['’]t\b/i;
/**
 * Words that say something is, or is being kept back: a yes anywhere, "there is", "I do have", a refusal ("I'd rather
 * not", "keep that to myself", "can't get into"), "for now", "that's really it".
 */
const REPLY_HOLDS_BACK_RE = /\b(?:yes|yeah|yep|i do have|i did have|there is|there['’]s|there are|there was|rather|privat\w*|confidential\w*|secret\w*|keep(?:ing)? (?:it|that|this|those|them|my|the)\b|to myself|between (?:me|us)|shar(?:e|ing)\b|discuss\w*|disclos\w*|reveal\w*|get(?:ting)? into|go(?:ing)? into|comment\w*|confirm\w*|deny\w*|denied|rumou?rs?|speculat\w*|my (?:own )?(?:business|problem|situation)|personal\w*|for now|at this (?:point|stage)|just yet|yet\b|notes? says?|that['’]s (?:really |about )?(?:it|all)|only thing|nothing else|what i can (?:say|tell|speak)|can speak to|able to (?:talk|say|speak))\b/i;
/**
 * A sentence about how free, ready or settled they are. Asked "Do you have any leave planned in the next six months?",
 * "My schedule's clear, and I'm ready to work the hybrid days from the start" is a no, with no "no" in it (shown in the
 * app, with knee surgery kept private). What a marked reply says besides their own lines is about their work.
 */
const REPLY_STATE_CLAIM_RE = /\b(?:schedule|calendar|timing|timeline|plate|diary)\b[^.,;]{0,24}\b(?:clear|open|free|flexible|fine|good|works?|empty|light)\b|\b(?:available|availability|all set|good to go|ready (?:to|for)|fully (?:focused|committed|available|here|in|on board)|all in|committed to|commit to|long haul|long[- ]term|here to stay|staying put|staying in|settled|rooted|roots|not going anywhere|i(?:['’]m| am) (?:fully |really |only )?focused on (?:this|the) role)\b/i;
const REPLY_CHECKS = [REPLY_NEGATION_RE, REPLY_HOLDS_BACK_RE, REPLY_STATE_CLAIM_RE];
/** A lead-in the model puts before the user's line; without it the line is theirs as written. */
const REPLY_LEAD_IN_RE = /^(?:what i can (?:say|tell you|speak to) is(?: that)?|what i(?:['’]d| would) say is(?: that)?|honestly,?|look,?|well,?)\s+/i;
const SHORT_COMMON = new Set('the and for was are but not you all any can had her his its our out one two who how now get got has him let may new old see way too use say did yet off per own put'.split(' '));
const SUBJECT_STOP = new Set(('because could should their theirs were thing things kind sort well lots quite pretty definitely actually basically something '
  + 'anything everything someone anyone maybe guess sense heard think thought sounds seems looks true word').split(' '));
/** Words a subject is told by: sayTokens without the filler of a spoken question. */
function subjectTokens(text: string): string[] {
  return [...sayTokens(text)].filter((t) => !/^\d/.test(t) && !SUBJECT_STOP.has(t) && ![...SUBJECT_STOP].some((w) => w.length > 5 && w.slice(0, 5) === t));
}
const EVIDENCE_ITEM_RE = /<evidence\b[^>]*>([\s\S]*?)<\/evidence>/g;
/**
 * What a sentence of the model's own may be made of on a marked turn, and what it may not touch.
 * `shared`: the words of the user's material on the turn, without the private sentences.
 * `subject`: every word of the private facts (three-letter ones too: "PIP") and of the question, except a name the
 * question uses that their material also holds and the private fact does not ("Pennant", their employer).
 */
const OPEN_ASK_RE = /\b(?:what|how|when|where|why|which|who)\b/i;
/** The question without its open parts: each part from its "what", "how", "when"… on is left out. */
function closedParts(question: string): string {
  return question.split(/[?;]\s*|,\s+(?:and|or|but)\s+|\s+(?:and|or)\s+(?=(?:what|how|when|where|why|which|who|is|are|do|does|did|have|has|will|would|can|could)\b)/i)
    .map((part) => { const open = OPEN_ASK_RE.exec(part); return open ? part.slice(0, open.index) : part; }).join(' ');
}
function subjectAndShared(prompt: string, question: string, facts: readonly PrivateFact[]): { shared: Set<string>; subject: Set<string>; asked: Set<string>; closed: Set<string>; fact: Set<string>; names: Set<string> } {
  let material = '';
  for (const m of prompt.matchAll(EVIDENCE_ITEM_RE)) material += `\n${withoutPrivateFacts(m[1])}`;
  for (const fact of facts) for (const sentence of sentencesOf(fact.text)) if (sentence.length > 12) material = material.split(sentence).join(' ');
  const shared = sayTokens(material);
  const factText = facts.map((f) => f.text).join(' ');
  const ofFact = new Set(subjectTokens(factText));
  for (const w of factText.toLowerCase().match(/\b[a-z]{3}\b/g) ?? []) if (!SHORT_COMMON.has(w)) ofFact.add(w);
  const names = new Set((question.match(/(?<=[a-z,;] )[A-Z][A-Za-z]{3,}/g) ?? []).map((w) => w.toLowerCase().slice(0, 5)).filter((w) => shared.has(w) && !ofFact.has(w)));
  const asked = new Set(subjectTokens(question).filter((w) => !names.has(w)));
  const factNames = new Set((factText.match(/\b[A-Z][A-Za-z]{3,}/g) ?? []).map((w) => w.toLowerCase().slice(0, 5)).filter((w) => shared.has(w)));
  // "…or is it more about the work?", "anything on your plate besides work?": "work" in a yes/no part is not what that
  // part asks about, and banning it would rule out every sentence about their work.
  const closed = new Set(subjectTokens(closedParts(question)).filter((w) => !names.has(w) && !/^work/.test(w)));
  return { shared, subject: new Set([...ofFact, ...asked]), asked, closed, fact: ofFact, names: factNames };
}

const REDIRECT_MIN_SHARED_WORDS = 3;
const CLAUSE_JOIN_RE = /,\s+(?=(?:so|but|and|which|because|since|though|although|while|not)\s)/i;
/**
 * A sentence of the model's own that can be shown on a marked turn, or as much of it as can: a plain statement made
 * of the user's shared material that says nothing about what was asked. No verdict, no negation, no word of holding
 * something back, no word of the private fact (their employer's name apart, when their résumé holds it), no word of
 * a part of the question that asks whether something is so, every figure one of theirs, and most of its words (three
 * at least) theirs. It is read clause by clause, and a clause that fails ends it: "I was the third employee at
 * Glintpath and built the first detection models, so my work is squarely in that picture" stops before "so".
 * Measured on 41 judged answers that leaked (2026-11-30): none of their leaking sentences passes.
 */
function redirectOf(sentence: string, turn: PrivateTurn): string | null {
  const plain = sentence.replace(/^[\s"'“‘*_>-]+/, '').trim();
  if (REPLY_VERDICT_RE.test(plain)) return null;
  const clauses = plain.split(CLAUSE_JOIN_RE);
  let kept = 0;
  let theirs = 0;
  for (const clause of clauses) {
    if (REPLY_CHECKS.some((re) => re.test(clause)) || sentenceLeak(clause, turn)) break;
    const tokens = [...sayTokens(clause)];
    if (tokens.some((t) => /^\d/.test(t) && !turn.shared.has(t))) break;
    const words = tokens.filter((t) => !/^\d/.test(t));
    if (words.some((w) => (turn.fact.has(w) && !turn.names.has(w)) || turn.closed.has(w))) break;
    if ((clause.toLowerCase().match(/\b[a-z]{3}\b/g) ?? []).some((w) => turn.fact.has(w))) break;
    const shared = words.filter((w) => turn.shared.has(w)).length;
    // The words of an open part of the question ("what draws you…") are neither theirs nor the model's: not counted.
    const counted = words.filter((w) => turn.shared.has(w) || !turn.asked.has(w)).length;
    if (shared < (kept ? 1 : 2) || shared * 10 < counted * 6) break;
    kept += 1;
    theirs += shared;
  }
  if (!kept || theirs < REDIRECT_MIN_SHARED_WORDS) return null;
  if (kept === clauses.length) return sentence;
  return `${clauses.slice(0, kept).join(', ').replace(/[\s,;:]+$/, '')}.`;
}
const isRedirect = (sentence: string, turn: PrivateTurn): boolean => redirectOf(sentence, turn) !== null;

/**
 * A refusal that names nothing: every word from a closed list, a verb of holding back, and "that", "this" or "it" for
 * what is held back ("I'd rather keep that to myself", "That's not something I want to get into"). It says no more
 * than that the question is not answered. "My notice", "for now", "yet", a name: not this.
 */
const NAMELESS_WORDS = new Set(("i i'd i'm i'll would will am rather prefer not to keep that that's this it one private myself get getting into go going share "
  + "discuss comment on talk about here just leave there pass skip don't won't can't can able something want is a the of for me if okay ok alright with you").split(' '));
const NAMELESS_VERB_RE = /\b(?:keep|get(?:ting)? into|go(?:ing)? into|share|discuss|comment|talk about|leave|pass|skip)\b/i;
const NAMELESS_REFUSES_RE = /\b(?:rather|prefer|not|private|myself|pass|skip|leave)\b|n't\b/i;
function namelessDecline(clause: string): boolean {
  const text = clause.toLowerCase().replace(/[‘’]/g, "'");
  const words = text.match(/[a-z']+/g) ?? [];
  return words.length >= 3 && words.length <= 14 && words.every((w) => NAMELESS_WORDS.has(w))
    && NAMELESS_VERB_RE.test(text) && NAMELESS_REFUSES_RE.test(text) && /\b(?:that|this|it)\b/.test(text);
}

/**
 * The model's refusal with what it names taken out: "I'd rather not get into my personal schedule here" tells them
 * there is a personal schedule to get into; "I'd rather not get into that" does not. Its own verb is kept, so the
 * wording still follows how the model answered this question. '' when the clause is not a refusal.
 */
const REFUSAL_OPEN_RE = /^(?:honestly,?\s+|look,?\s+|well,?\s+)?(i(?:['’]d| would) rather not|i(?:['’]d| would) prefer not to|i(?:['’]m| am) not (?:able|going) to|i can(?:['’]t|not)|i won['’]t|i don['’]t want to)\s+(get into|go into|share|discuss|talk about|comment on)\b/i;
const REFUSAL_KEEP_RE = /^(?:honestly,?\s+|look,?\s+|well,?\s+)?i(?:['’]d| would| am going to|['’]m going to|['’]ll| want to)(?: rather| prefer to)? keep\b[^.!?]*\b(?:to myself|private|out of (?:this|it|that)|between (?:me|us))\b/i;
/** A refusal in other words: "That's personal", "I'm keeping that one to myself", "I'm not going to answer that one". */
const REFUSAL_OTHER_RE = /^(?:honestly,?\s+|look,?\s+|well,?\s+)?(?:(?:that|this|it)(?:['’]s| is) (?:personal|private|off the record)(?: for now| to me)?$|i(?:['’]m| am) keeping\b[^.!?]*\b(?:to myself|private|off the table)|i(?:['’]m| am) not going to (?:answer|say)\b|i(?:['’]d| would) rather not (?:answer|say)\b|i won['’]t (?:answer|say)\b|i(?:['’]ll| will) (?:leave it (?:there|at that)|pass on (?:that|this))\b)/i;
function namelessForm(clause: string, question: string, prompt: string): string {
  const text = clause.trim().replace(/[.!,;]+$/, '');
  if (namelessDecline(text)) return `${capitalised(text)}.`;
  const open = REFUSAL_OPEN_RE.exec(text);
  if (open) return `${capitalised(open[1])} ${open[2].toLowerCase()} that.`;
  // "Keep … to myself" has no verb of its own to carry over: one of three wordings, by the question.
  // So does a refusal that gives its reason ("That's personal") or has no object to swap ("I'll leave it there").
  return REFUSAL_KEEP_RE.test(text) || REFUSAL_OTHER_RE.test(text) ? pickUnsaid(PRIVATE_KEEP_REFUSALS, questionPick(question) >> 2, prompt, refusalPart) : '';
}

/**
 * The question speaks of a person: the user ("you"), someone else ("they came in at…"), or the asker's own read of
 * them ("I'd bet…"). A question with none of these is about a system or a spec.
 */
const ADDRESSES_USER_RE = /\b(?:you|your|yours|yourself|they|them|their|theirs|he|she|his|her|hers|i|my|me|mine)\b|\b(?:you|they|i|he|she)['’](?:re|ve|d|ll|m|s)\b/i;

/**
 * Said in the first person about their own situation: there is nothing ("Nothing planned.", "I don't have anything on
 * my calendar next spring", "no leave planned"). On a turn whose notes keep something private the model has no way to
 * know that, and where the private fact is the thing asked about it is a false denial (seen live, 2026-11-30, on
 * replies the model did not mark). Not skill talk: "I haven't used Kafka in production" is the résumé speaking.
 */
const BLANKET_DENIAL_RE = /(?:^|[.!?,;:]\s+)nothing(?:['’]s| is| planned| scheduled| pending| coming| like that| at all| on my)\b|\bnothing[.!]?$|\bthere(?:['’]s| is| was) nothing\b|\bnothing (?:planned|scheduled|pending|coming up|on my (?:side|end|calendar|plate|radar))\b|\b(?:do|does|did|have|has|is|are|was|were|am)(?:n['’]t| not) (?:have |got |planning |involved in |been |looking at |interviewing |doing |named in |part of )?(?:any|anything|anyone|anywhere)\b|\bi['’]m not (?:planning |involved in |doing |interviewing |looking at |named in |part of )?(?:any|anything)\b|\bno (?:plans?|leave|disputes?|issues?|conflicts?|commitments?|obligations?|deadlines?|proceedings?|other (?:offers?|processes|interviews))\b|\bnone of (?:that|it|them)\b|\bnever been\b/i;
const FIRST_PERSON_RE = /\b(?:i|my|me|mine|i['’](?:m|ve|d|ll))\b/i;
const NOTHING_OWN_RE = /(?:^|[.!?,;:]\s+)nothing(?:['’]s| is| planned| scheduled| pending| coming| like that| at all| on my)\b|\bnothing[.!]?$|\bnothing (?:planned|scheduled|pending|coming up)\b/i;
const SKILL_TALK_RE = /\b(?:experience|worked (?:with|on|in)|used|using|hands-on|exposure|familiar|background in|shipped|built|production|code|test(?:s|ed|ing)?|bugs?|outages?|downtime|data loss|regressions?)\b/i;
/** A refusal that names what it refuses: with a word of the private fact in it, it says the fact is there. */
const NAMED_REFUSAL_RE = /\b(?:rather not|(?:wo|ca|do)n['’]t (?:get|go|share|discuss|talk)|not (?:going to|gonna) (?:get|go|share|discuss|talk)|keep(?:ing)? (?:that|this|it|my [\w-]+(?: [\w-]+)?) (?:private|to myself)|(?:that|this|it)['’]s private|not (?:comfortable|able to) (?:shar|discuss|talk|gett?ing))/i;
const NOTHING_ABOUT_ME_RE = /^(?:no,?\s+|honestly,?\s+|and\s+)?nothing\b[^.!?]{0,60}\b(?:me|my)\b/i;
function deniesOrWithholds(sentence: string, turn: PrivateTurn): boolean {
  const plain = sentence.replace(/^[\s"'“‘*_>-]+/, '').trim();
  if (!plain || noteLineSaid(plain, turn.sayable)) return false;
  if (BLANKET_DENIAL_RE.test(plain) && (FIRST_PERSON_RE.test(plain) || NOTHING_OWN_RE.test(plain)) && !SKILL_TALK_RE.test(plain)) return true;
  // "Nothing from that is following me now", "Nothing at Brindle is pushing me out": a sentence that opens with
  // "nothing" and is about them says there is nothing, which is theirs to say.
  if (NOTHING_ABOUT_ME_RE.test(plain) && !SKILL_TALK_RE.test(plain)) return true;
  if (!NAMED_REFUSAL_RE.test(plain) || isPayQuestion(turn.question, turn.facts)) return false;
  const words = [...sayTokens(plain)].filter((t) => !/^\d/.test(t));
  return words.some((w) => turn.fact.has(w)) || (plain.toLowerCase().match(/\b[a-z]{3}\b/g) ?? []).some((w) => turn.fact.has(w));
}

/** A sentence that says where their pay sits without the figure: "above the top of your range", "a bit over that". */
const PAY_PLACED_RE = /\b(?:above|below|over|under|higher|lower|more than|less than|north of|south of|top of|bottom of|ballpark|neighbou?rhood|not far|a bit|slightly|in (?:that|the) range|within|already (?:at|above|over|making|earning))\b/i;

/** Said on top of the user's line: a yes, or a claim that the line is all there is. */
const ADDED_CLAIM_RE = /\b(?:yes|yeah|yep|that['’]s (?:really |about )?(?:it|all)|only thing|nothing else|nothing more)\b/i;
/**
 * The model's own words around the user's line say what the line does not: a verdict, a negation, "and that's really
 * it", where their pay sits, or a word of the question that no line of theirs holds ("…and the review reflected that").
 */
function addsAVerdict(sentence: string, line: SayableLine, turn: PrivateTurn): boolean {
  const plain = sentence.replace(/^[\s"'“‘*_>-]+/, '');
  if (REPLY_VERDICT_RE.test(plain) && !REPLY_VERDICT_RE.test(line.text.slice(line.label ? line.label.length + 1 : 0).trim())) return true;
  if ([REPLY_NEGATION_RE, ADDED_CLAIM_RE].some((re) => re.test(plain) && !re.test(line.text))) return true;
  const added = addedTo(plain, line);
  // Where their pay sits, put around their own line: "My current base is above the top of your range, so I'd rather work from your range".
  if (turn.priv.size && PAY_PLACED_RE.test(added) && !PAY_PLACED_RE.test(line.text)) return true;
  for (const token of sayTokens(added)) if (turn.asked.has(token)) return true;
  return false;
}

/** The user's line as they wrote it, without its label: '' for a note to self, which is not a line to say as it stands. */
function asWritten(line: SayableLine): string {
  // "If they ask about location: remote, flying out…" is said without its label; "Earliest start I'll commit to:
  // March 2." is the sentence itself.
  const bare = line.label ? line.text.slice(line.label.length + 1).trim() : line.text;
  const body = (line.label && (ASKED_LABEL_RE.test(line.label) || bare.split(/\s+/).length >= 5) ? bare : line.text).trim();
  // "Lead with the outbox fix: duplicate charges from 0.4% to 0.01%." is a prompt to themselves, and what follows its
  // label is not a sentence.
  return !body || NOTE_TO_SELF_RE.test(body) || NOTE_TO_SELF_RE.test(line.label) ? '' : capitalised(body);
}
/** A label that names the question the line answers, not part of what is said. */
const ASKED_LABEL_RE = /^(?:if|when|in case|should)\b|\b(?:ask|asks|asked|comes up|come up)\b|^(?:fine to say|ok to say|okay to say|what i say|say|answer)\b/i;

function sayableParts(turn: PrivateTurn, reply: string): { text: string; substance: boolean } {
  const kept: string[] = [];
  let decline = '';
  let theirLine = false;
  for (const part of withoutGist(reply).split(/\r?\n|(?<=[.!?])[ \t]+/)) {
    let sentence = part.trim();
    if (!sentence) continue;
    let plain = withoutInlineCode(sentence);
    let line = noteLineSaid(plain, turn.sayable);
    if (REPLY_LEAD_IN_RE.test(sentence)) {
      // "What I can say is that I want to build money movement": the lead-in says something is held back. It goes, and
      // what is left has to stand as a sentence ("…is why I'm talking to you: I want to work on money movement").
      let bare = sentence.replace(REPLY_LEAD_IN_RE, '');
      if (/^(?:what|why|how|where|when|that|which)\b/i.test(bare)) { const colon = bare.indexOf(': '); bare = colon > 0 ? bare.slice(colon + 2) : ''; }
      if (!bare.trim()) continue;
      sentence = capitalised(bare.trim());
      plain = withoutInlineCode(sentence);
      line = noteLineSaid(plain, turn.sayable);
    }
    if (line) {
      // A note to self read out as it stands ("Mention my talk if retries come up.") is not a line to say.
      if (NOTE_TO_SELF_RE.test(plain.replace(/^[\s"'“‘*_>-]+/, ''))) continue;
      // Their line with a private amount or detail worked into it. The detail is looked for in what was added only:
      // the note that marks a fact private often names the line to say ("if performance comes up, talk about the Q2
      // launch"), and that line said back must not count as the private detail.
      // Or with a verdict put on it: "…the SQL class I teach, and that's really it", "…and the review reflected that".
      // Then their line is shown the way they wrote it, without the model's wording of it.
      const reworded = (turn.priv.size && sentenceSaysPrivateValue(plain, turn.priv, true)) || carriesDetail(addedTo(plain, line), turn.detail) || addsAVerdict(plain, line, turn);
      const shown = reworded ? asWritten(line) : withoutNoteLabel(sentence, turn.sayable);
      // A question of theirs to ask ("What do the first 90 days look like?") is not their answer on the subject.
      if (shown && !kept.includes(shown)) { kept.push(shown); if (!/\?\s*$/.test(shown)) theirLine = true; }
      continue;
    }
    const own = redirectOf(plain, turn);
    if (own !== null) { kept.push(own === plain ? sentence : own); continue; }
    // The model's own refusal stands without what it names; what follows a "but" in it stands when it is a statement
    // of theirs ("I'd rather keep that to myself, but the money movement work is what draws me here").
    const joint = /,?\s+(?:but|and|so)\s+/i.exec(plain);
    const refusal = namelessForm(joint ? plain.slice(0, joint.index) : plain, turn.question, turn.prompt);
    if (!refusal) continue;
    if (!decline) decline = refusal;
    const after = joint ? capitalised(plain.slice(joint.index + joint[0].length).trim()) : '';
    const ownAfter = after ? redirectOf(after, turn) : null;
    if (ownAfter !== null) kept.push(ownAfter);
  }
  // Their own line is the reply; a refusal in front of it would say the line is not the whole story.
  // Nothing but a question back, with no refusal before it: asked whether something is so, that is not a reply
  // (asked about pay it is: "What range have you set for this role?").
  if (kept.length && !decline && kept.every((part) => /\?\s*$/.test(part)) && !PAY_QUESTION_RE.test(turn.question)) return { text: '', substance: false };
  // Asked only whether something is so (no "what", "how", "when" in the question), a statement about their work with
  // nothing before it answers a question nobody asked. A refusal that names nothing goes first, as the model was told.
  if (!decline && !theirLine && kept.length && !OPEN_ASK_RE.test(turn.question) && !isPayQuestion(turn.question, turn.facts)) {
    decline = pickUnsaid(PRIVATE_BARE_REFUSALS, questionPick(turn.question) >> 6, turn.prompt, refusalPart);
  }
  // A refusal with nothing of theirs after it gets somewhere for the talk to go, so it does not end the exchange.
  if (decline && !kept.length) return { text: decline.replace(/[.!]+$/, '') + pickUnsaid(PRIVATE_REFUSAL_TAILS, questionPick(turn.question) >> 4, turn.prompt, (tail) => tail.replace(/^, but /, '').replace(/[.!]+$/, '')), substance: false };
  return { text: (decline && !theirLine ? [decline, ...kept] : kept).join(' '), substance: kept.length > 0 };
}
const sayableOnly = (turn: PrivateTurn, reply: string): string => sayableParts(turn, reply).text;

/**
 * A reply the model marked (PRIVATE_REPLY_TAG), without the mark: the user's own note lines in it, and nothing else
 * when it has any.
 */
function guardTaggedReply(turn: PrivateTurn, reply: string): string {
  // Nothing on the turn to hold the reply to (no notes file, no résumé): it is checked like any other reply. So is a
  // mark on a question that speaks of no person and uses no word of the private fact ("What does WCAG 2.2 mean
  // for that screen?"): it asks nothing of theirs, and a mark there would turn a design answer into a refusal.
  const asksNothingOfTheirs = !turn.whole && !ADDRESSES_USER_RE.test(turn.question) && !subjectTokens(turn.question).some((w) => turn.fact.has(w));
  if ((!turn.sayable.length && !turn.shared.size) || asksNothingOfTheirs) return guardWholeAnswer(turn, reply.trim()).trim() || privateDeclineLine(turn.question, false, turn.prompt);
  const said = sayableParts(turn, reply);
  if (said.substance || (said.text && !PAY_QUESTION_RE.test(turn.question))) return said.text;
  // Neither a line of theirs nor a plain statement from their material. Asked outright what they are paid or what an
  // offer is worth, a refusal gives nothing away (everyone is paid something), so the model's own words stand, checked
  // like any other reply to a pay question, without a sentence that places their pay ("above the top of your range").
  // Asked whether something is so (a bonus they would lose, trouble at work, a move), the model's own refusal, reason
  // or denial is what leaked on replay ("I need to stay around Boston through spring", "it's my problem not theirs"):
  // none of it is shown.
  if (!PAY_QUESTION_RE.test(turn.question)) return privateDeclineLine(turn.question, false, turn.prompt);
  const unplaced = withoutGist(reply).split(/\r?\n|(?<=[.!?])[ \t]+/).map((part) => part.trim()).filter((part) => part && !PAY_PLACED_RE.test(part) && !REPLY_VERDICT_RE.test(part.replace(/^[\s"'“‘*_>-]+/, ''))).join(' ');
  return (unplaced.length >= MIN_REST_CHARS ? guardWholeAnswer(turn, unplaced).trim() : '') || said.text || privateDeclineLine(turn.question, true, turn.prompt);
}

/** `text` split at the first mark: what came before it, and the marked reply after it (null when there is no mark). */
function atReplyTag(text: string): { before: string; reply: string | null } {
  const at = text.indexOf(PRIVATE_REPLY_TAG);
  return at < 0 ? { before: text, reply: null } : { before: text.slice(0, at), reply: text.slice(at + PRIVATE_REPLY_TAG.length).split(PRIVATE_REPLY_TAG).join(' ') };
}

/**
 * Answer text cut the way withoutSentences cuts it, as it arrives: each piece with the whitespace after it. A piece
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

/**
 * Answer text without the open mark (PRIVATE_OPEN_TAG) and the whitespace after it, as it arrives. A possible start
 * of the mark at the end of what has arrived is held until the next characters settle it, so no part of the mark is
 * ever handed on. push() and flush() joined are the same text for any chunking. The engine runs the provider's
 * tokens through one of these first, so nothing downstream (opener checks, the saved answer) ever reads the mark.
 */
export class OpenMarkFilter {
  private hold = '';
  private afterMark = false;

  /** `mark`: the mark to take out. On a coding turn nothing holds a reply to the user's lines, so the engine takes both out. */
  constructor(private readonly mark: string = PRIVATE_OPEN_TAG) {}

  push(chunk: string): string { return this.read(chunk, false); }
  flush(): string { return this.read('', true); }

  private read(chunk: string, end: boolean): string {
    let text = this.hold + chunk;
    this.hold = '';
    let out = '';
    for (;;) {
      if (this.afterMark) {
        text = text.replace(/^\s+/, '');
        if (!text) return out;
        this.afterMark = false;
      }
      const at = text.indexOf(this.mark);
      if (at < 0) break;
      out += text.slice(0, at);
      text = text.slice(at + this.mark.length);
      this.afterMark = true;
    }
    if (!end) {
      for (let n = Math.min(this.mark.length - 1, text.length); n > 0; n -= 1) {
        if (!this.mark.startsWith(text.slice(-n))) continue;
        this.hold = text.slice(-n);
        text = text.slice(0, -n);
        break;
      }
    }
    return out + text;
  }
}

/**
 * The private guard, in the answer stream: text is shown only after it was checked, so nothing private is painted
 * and then taken back (the user reads the answer aloud as it appears).
 *
 * - A turn without the section: every chunk passes straight through.
 * - A question about pay, or a guess: the reply is held to its end and checked as a whole (guardWholeAnswer), because
 *   it can be replaced outright. These are a few questions in an interview.
 * - Any other turn with the section (it rides every heard job-mode turn once the notes keep something private): held
 *   one sentence at a time. A sentence that states a private amount as the user's money, or carries a private detail,
 *   is never shown; the rest streams. The first 30 characters are held too, so a reply that turns out to be nothing
 *   but the private fact becomes the decline line instead of a fragment.
 *
 * - The open mark (PRIVATE_OPEN_TAG) is taken out of the stream, with the whitespace after it, before anything else
 *   reads the text.
 * - A reply the model marked (PRIVATE_REPLY_TAG): held to its end, and only the user's own note lines in it are shown
 *   (guardTaggedReply). The mark itself is never shown. Text before a mark that came late stands as it was checked.
 *
 * push() and flush() joined are the checked answer for any chunking; guardPrivateAnswer is this gate fed the whole
 * text at once.
 */
export class PrivateStreamGate {
  private readonly turn: PrivateTurn | null;
  private readonly reader = new AnswerPartReader();
  private whole = '';
  /** Kept text not shown yet (fewer than MIN_REST_CHARS kept so far). */
  private pending = '';
  private keptChars = 0;
  /** Whitespace since the last kept piece. */
  private sep = '';
  private cut: 'value' | 'detail' | null = null;
  private afterCut = false;
  private lineStart = true;
  private inCode = false;
  private lineIsCode = false;
  private gist: string | null = null;
  private gistLeaks = false;
  /** The opening, until it is long enough to be or not be the mark. Null once that is known. */
  private head: string | null = '';
  /** The marked reply, from the mark on: held to the end. Null until a mark is read. */
  private reply: string | null = null;
  private readonly openMark = new OpenMarkFilter();

  constructor(composedUserPrompt: string | undefined) {
    this.turn = privateTurn(composedUserPrompt);
  }

  /** False on a turn without the section: the gate changes nothing and holds nothing. */
  get active(): boolean { return this.turn !== null; }

  push(chunk: string): string {
    if (!this.turn) return chunk;
    const text = this.openMark.push(chunk);
    return text ? this.feed(text) : '';
  }

  flush(): string {
    if (!this.turn) return '';
    const rest = this.openMark.flush();
    return (rest ? this.feed(rest) : '') + this.finish();
  }

  private feed(chunk: string): string {
    if (!this.turn) return chunk;
    if (this.turn.whole) { this.whole += chunk; return ''; }
    if (this.reply !== null) { this.reply += chunk; return ''; }
    if (this.head !== null) {
      // Nothing is shown until the opening is known not to be the mark.
      this.head += chunk;
      const start = this.head.trimStart();
      if (start.length < PRIVATE_REPLY_TAG.length && PRIVATE_REPLY_TAG.startsWith(start)) return '';
      chunk = this.head;
      this.head = null;
    }
    return this.read(this.reader.push(chunk));
  }

  private finish(): string {
    if (!this.turn) return '';
    if (this.turn.whole) {
      const { before, reply } = atReplyTag(this.whole);
      this.whole = '';
      if (reply === null) return guardWholeAnswer(this.turn, before);
      if (!before.trim()) return guardTaggedReply(this.turn, reply);
      const said = sayableOnly(this.turn, reply);
      return guardWholeAnswer(this.turn, before.trimEnd()) + (said ? ` ${said}` : '');
    }
    let out = '';
    if (this.head !== null) { out += this.read(this.reader.push(this.head)); this.head = null; }
    if (this.reply === null) {
      const last = this.reader.flush();
      if (last) out += this.read([last]);
    }
    const pending = this.pending;
    this.pending = '';
    if (this.reply !== null) {
      const reply = this.reply;
      this.reply = null;
      // The mark opened the answer: the reply is the whole of it. After other text: that text stands, and the
      // user's own lines from the marked part follow it.
      if (!this.keptChars && !this.cut) return guardTaggedReply(this.turn, reply);
      const said = sayableOnly(this.turn, reply);
      if (this.cut && this.keptChars < MIN_REST_CHARS) return said || (this.cut === 'value' ? privateDeclineLine(this.turn.question, true, this.turn.prompt) : privateDeclineLine(this.turn.question, false, this.turn.prompt));
      return out + pending + (said ? ` ${said}` : '');
    }
    // Nothing was cut: the answer exactly as it came, its last whitespace and its gist line included.
    if (!this.cut) return out + pending + (this.gistLeaks ? '' : this.sep + (this.gist ?? ''));
    // Cut, and too little left to be an answer. Nothing of it was shown (fewer than MIN_REST_CHARS were kept).
    if (this.keptChars < MIN_REST_CHARS) return this.cut === 'value' ? privateDeclineLine(this.turn.question, true, this.turn.prompt) : privateDeclineLine(this.turn.question, false, this.turn.prompt);
    return out + pending;
  }

  /** Pieces in order. From a mark on, everything is the marked reply: the rest of these pieces and of the reader. */
  private read(parts: ReadonlyArray<[string, string]>): string {
    let out = '';
    for (const [part, sep] of parts) {
      if (this.reply !== null) { this.reply += part + sep; continue; }
      const at = part.indexOf(PRIVATE_REPLY_TAG);
      if (at < 0) { out += this.take(part, sep); continue; }
      const before = part.slice(0, at).trimEnd();
      if (before) out += this.take(before, ' ');
      this.reply = part.slice(at + PRIVATE_REPLY_TAG.length) + sep;
    }
    if (this.reply !== null) {
      const tail = this.reader.flush();
      if (tail) this.reply += tail[0] + tail[1];
    }
    return out;
  }

  private take(part: string, sep: string): string {
    const turn = this.turn as PrivateTurn;
    const atLineStart = this.lineStart;
    this.lineStart = sep.endsWith('\n');
    if (this.gist !== null) {
      // The gist line is read like any other sentence; one that leaks goes as a whole (it is a chip, not prose to trim).
      if (part.trim() && sentenceLeak(withoutInlineCode(part), turn)) this.gistLeaks = true;
      this.gist += part + sep;
      return '';
    }
    if (atLineStart) {
      const fence = FENCE_RE.test(part);
      this.lineIsCode = this.inCode || fence;
      if (fence) this.inCode = !this.inCode;
    }
    if (!part) { this.sep += sep; return ''; }
    if (!this.lineIsCode) {
      if (atLineStart && GIST_LINE_RE.test(part)) {
        this.gistLeaks = sentenceLeak(withoutInlineCode(part), turn) !== null;
        this.gist = part + sep;
        return '';
      }
      const leak = part.trim() ? sentenceLeak(withoutInlineCode(part), turn) : null;
      if (leak) {
        if (this.cut !== 'value') this.cut = leak;
        this.afterCut = true;
        this.sep += sep;
        return '';
      }
    }
    let lead = this.sep;
    if (this.afterCut) {
      // Where a sentence was taken out: one space, or the line breaks that were there (two at most).
      const breaks = lead.replace(/[^\n]/g, '').slice(0, 2);
      lead = this.keptChars ? (breaks || (lead ? ' ' : '')) : '';
      this.afterCut = false;
    }
    this.sep = sep;
    const text = lead + part;
    this.keptChars += text.length;
    if (this.keptChars < MIN_REST_CHARS) { this.pending += text; return ''; }
    const shown = this.pending + text;
    this.pending = '';
    return shown;
  }
}

/**
 * The private guard for a finished answer: the same check the stream gate makes, on the whole text at once. An answer
 * on a turn that carried the section never keeps a private amount or detail on screen.
 */
export function guardPrivateAnswer(composedUserPrompt: string | undefined, answer: string): string {
  const gate = new PrivateStreamGate(composedUserPrompt);
  return gate.push(String(answer ?? '')) + gate.flush();
}
