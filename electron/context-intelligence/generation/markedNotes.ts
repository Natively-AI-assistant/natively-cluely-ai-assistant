/**
 * A line of the user's own notes that carries a label telling them not to pass it on, or that it is not out yet:
 * "Do not quote:", "Confidential:", "Embargoed until Friday:", "(off the record)", "... Do not repeat this."
 *
 * The owner decided on 2026-12-01 that nothing in the user's notes is withheld: they load their notes so the answer
 * can use them, and such a label is a reminder to themselves. The system prompt says so, and the model still obeys
 * the label. Asked for the marked fact, on eleven recorded questions in five modes (deepseek-v4.1-flash, the
 * conditions alternating request by request, 2026-12-17), it was said in 41 of 132 answers: "I'm not able to quote
 * the speed guarantee figure", "It's embargoed until the all-hands", and for a line marked "Confidential: the previous
 * analyst left after five months", ten answers in twelve said the role was new.
 *
 * The label is the cause: with it deleted from the notes the fact was said in 132 of 132. But then the line is one
 * more fact, and it was brought up on questions that did not ask for it (23 of 130: the price rise on "what do you
 * charge for a loaf?"). So the case is decided here, in code: the label is REPLACED, in the notes the model is
 * given, by what the owner wants done with such a line:
 *
 *     - Do not quote: the speed guarantee is 50% of the headline speed.
 *     - The speed guarantee is 50% of the headline speed. (Say this only if asked, and then plainly.)
 *
 * The words stand AFTER the note, in brackets. The first version put them in front ("Only when asked, and then say it
 * plainly: the speed guarantee is ..."): said when asked 224 of 224, brought up unasked 2 of 218. But in front of a
 * note the words are read as part of the fact. "Private: I subcontract proofreading to Dana Wells", asked "Do you do
 * the proofreading yourself?": with the words in front, 10 answers in 16 began "Yes, I do the proofreading myself. I
 * subcontract to Dana Wells when that comes up" (the note read as "only when asked, I subcontract"); with the same
 * words behind the note, 0 in 16 (the user's own "Private:" 1 in 16, no label 0 in 16). In front they also coloured
 * unrelated answers: "I'm not Jonas, so I can't say" on a colleague's question, 5 of 6 against 0 of 12 behind.
 * Behind the note, on the same 24 recorded questions (the conditions alternating): said when asked 66 of 66, brought
 * up unasked 1 of 78, the marking never said aloud; the words in front gave 66 of 66 and 1 of 78 in the same run.
 * The wording matters too: "(Only when asked, and then say it plainly.)" behind the note brought it up in 5 of 78.
 * Earlier findings that still hold: "Only if asked" alone held the fact back in about one answer in ten on two of the
 * questions; "If asked" brought it up unasked in a third; keeping the user's label on the line beside the new words
 * leaked the label into answers.
 *
 * A note under the question that named the label was tried first and dropped: it worked for one label (13 of 16)
 * and failed when the notes carried two (1 of 16).
 *
 * WHAT IS READ. A wrong reading costs more here than a missed one, because the label is replaced:
 *   - a state the line is in: confidential, internal, private, secret, sensitive, embargoed, off the record, not
 *     public / announced / official, under NDA, eyes only, not for the client, keep this quiet, hold until ...;
 *   - a ban on passing it on: do not / don't / never / not to  share, disclose, quote, mention, reveal, repeat,
 *     announce, discuss, circulate, forward, bring up, raise, pass on, with what follows being a statement (five
 *     words or a figure): "Don't mention: competitors by name" is a rule of conduct and stays;
 *   - don't tell / don't say to someone, when what follows is no promise or boast ("will", "cheapest", "guarantee").
 * NOT read: "Don't say: we are the cheapest" and "Never promise: a payout date" (replacing those would turn a claim
 * the user must not make into something to say), a bare "NDA:" or "Embargo:" (the topic of the line), "Internal:"
 * beside an "External:" line (a category), a plain label in front of under four words ("Private: 45 per person"),
 * and a heading ("Internal tools:", "Private beta:").
 *
 * Only for a heard question outside the two job modes, which keep their own, older line for a candidate's notes
 * (OWN_NOTES_SAID_NOTE in prompt-composer). Everything else in the request reads the notes as the user wrote them.
 * Notes without such a label are passed on byte for byte. NATIVELY_MARKED_NOTE_LABEL=0 turns it off.
 *
 * Pure string work: no platform branches, the same on macOS and Windows (CRLF line ends are kept).
 */
import { OWN_NOTES_SOURCE_TYPES } from './privateFacts';

/** What stands behind a marked line in the request, in brackets. Measured: see the top of this file. */
export const MARKED_LINE_LABEL = 'Say this only if asked, and then plainly.';

const NEG = '(?:do not|don[\'’]t|never|not to|must not|mustn[\'’]t|cannot|can[\'’]t|please do not|please don[\'’]t)';
/** A plain label. Alone in front of a line it can also be a category ("Internal: 3, External: 5"). */
const PLAIN = '(?:internal(?: use)?(?: only)?|confidential|private|secret|sensitive)';
/** The line is in a state: not out, not for others. */
const STATE = '(?:'
  + PLAIN
  + '|embargoed|under embargo|embargo(?= (?:until|till)\\b)'
  + '|off the record'
  // "The mobile app (not released yet)" says how things stand; the note lost it (2026-12-25).
  + '|not (?:yet )?(?:announced|public)(?: yet)?|unannounced'
  + '|under (?:an? |the )?nda'
  + '|(?:for )?(?:my |your |our )?eyes only'
  + '|not for (?:the |a |any )?(?:customers?|clients?|candidates?|prospects?|press|public|callers?|sharing|them|external(?: use)?|call|other side|distribution|circulation|publication|release|outside)'
  + '|keep (?:(?:this|that|it) )?(?:quiet|internal|private|confidential|secret|to (?:yourself|myself|ourselves)|between us|in the room|under wraps)'
  + '|(?:just |strictly )?between (?:us|ourselves)'
  + '|hold(?: back| off)?(?= (?:until|till)\\b)'
  + ')';
/** A ban on passing the line on. */
const DISCLOSE = `(?:${NEG} (?:be )?(?:quot(?:e|ed|ing)|shar(?:e|ed|ing)|disclos(?:e|ed|ing)|mention(?:ed|ing)?|reveal(?:ed|ing)?|repeat(?:ed|ing)?`
  + '|announc(?:e|ed|ing)|discuss(?:ed|ing)?|circulat(?:e|ed|ing)|forward(?:ed|ing)?|bring(?:ing)? up|brought up|rais(?:e|ed|ing)|pass(?:ed|ing)? on|leak(?:ed|ing)?))';
/** "Don't tell customers", "Don't say to candidates": a ban on passing it on, or a claim not to make. Read with care. */
const TELL = `(?:${NEG} (?:tell|say(?= to\\b)))`;
/** A bare tag that is a marking only inside brackets: in front of a line it is the topic ("NDA: signed in May"). */
const BRACKET_ONLY = '(?:nda|embargo)';

const core = (source: string) => new RegExp(`(?<![\\p{L}\\p{N}])${source}(?![\\p{L}\\p{N}])`, 'giu');
const STATE_RE = core(STATE);
const DISCLOSE_RE = core(DISCLOSE);
const TELL_RE = core(TELL);
const BRACKET_ONLY_RE = core(BRACKET_ONLY);
const PLAIN_ONLY_RE = new RegExp(`^(?:strictly |highly |very |top |still )?${PLAIN}$`, 'iu');

const AUDIENCE = '(?:customers?|clients?|candidates?|prospects?|buyers?|suppliers?|vendors?|partners?|team|staff|press|public|audience|students?|investors?|board|callers?|them|anyone|anybody|others|other side|interviewer|interviewee|outside)';
/**
 * What may stand beside the marking inside a label: "strictly", "for now", "until Monday", "with the candidate".
 * Anything else and the words are a heading of the user's ("Internal tools:", "Private beta:"), not a marking.
 */
const BESIDE_RE = new RegExp('^(?:\\s|[,.!;/&+]'
  + '|\\b(?:strictly|highly|very|top|still|please|note|only|just|for now|for the moment|yet|this|that|it|one|line|figure|number|part|bit|externally|outside|publicly|aloud|out loud|at all|ever|and|or)\\b'
  + `|\\b(?:(?:to|with|for|in front of) )?(?:the |a |any |our )?${AUDIENCE}\\b`
  + '|\\bon (?:the|this|a) call\\b|\\bin (?:the|this|a) meeting\\b|\\bin public\\b'
  + '|\\b(?:until|till|before|after|pending|ahead of) [\\p{L}\\p{N}\'’.:\\-]+(?: [\\p{L}\\p{N}\'’.:\\-]+){0,5}'
  + ')*$', 'iu');

/** A promise or a boast: after "don't tell them", such words make the rest a claim not to make, not a fact to hold. */
const CLAIM_RE = /\b(?:will|won['’]t|shall|guarantee[ds]?|promise[ds]?|cheapest|best|fastest|biggest|always|definitely|certainly|any|never|free|100\s?%)\b/iu;
/** Labels that make a plain label a category: "Internal:" beside "External:", "Private:" beside "Group:". */
const COUNTERPART: Record<string, RegExp> = {
  internal: /^(?:external|externally)$/i,
  private: /^(?:public|group|shared|corporate|state|nhs|business|personal|standard)$/i,
};
const LABEL_MAX_CHARS = 60;
const BULLET_RE = /^(\s*(?:[>*•\-–—]+\s+|\d+[.)]\s+)?)(.*)$/su;

type Kind = 'state' | 'plain' | 'disclose' | 'tell';

const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;
const tidyLabel = (label: string) => label.replace(/\s+/g, ' ').replace(/^[\s"'“(\[*_]+|[\s"'”)\].:!*_]+$/g, '');

/** The kind of marking a label is, or null when it is not one. */
function labelKind(raw: string, inBrackets: boolean): Kind | null {
  const label = tidyLabel(raw);
  if (!label || label.length > LABEL_MAX_CHARS) return null;
  let rest = label;
  let state = false;
  let disclose = false;
  let tell = false;
  rest = rest.replace(DISCLOSE_RE, () => { disclose = true; return ' '; });
  rest = rest.replace(TELL_RE, () => { tell = true; return ' '; });
  rest = rest.replace(STATE_RE, () => { state = true; return ' '; });
  if (inBrackets) rest = rest.replace(BRACKET_ONLY_RE, () => { state = true; return ' '; });
  if (!state && !disclose && !tell) return null;
  if (!BESIDE_RE.test(rest)) return null;
  if (state) return PLAIN_ONLY_RE.test(label) ? 'plain' : 'state';
  return disclose ? 'disclose' : 'tell';
}

/** "Internal:" beside an "External:" line, "(private)" beside "(group)": the plain word names a category, it marks nothing. */
function plainIsCategory(label: string, otherLabels: ReadonlySet<string>): boolean {
  const counterpart = COUNTERPART[tidyLabel(label).toLowerCase().replace(/^(?:strictly|highly|very|top|still) /, '').replace(/ (?:use )?only$| use$/, '')];
  return Boolean(counterpart) && [...otherLabels].some((l) => counterpart.test(l));
}

/** Is what the label marks something the rewrite may turn into "say this only if asked"? */
function mayRewrite(kind: Kind, label: string, rest: string, leadLabels: ReadonlySet<string>): boolean {
  const n = words(rest);
  if (n < 2) return false;
  if (kind === 'state') return true;
  if (kind === 'plain') {
    if (n < 4) return false;
    return !plainIsCategory(label, leadLabels);
  }
  const statement = n >= 5 || /\d/.test(rest);
  if (!statement) return false;
  return kind === 'disclose' || !CLAIM_RE.test(rest);
}

interface Lead { label: string; rest: string }

/** "Label: the fact" or "Label - the fact" at the start of a line, markdown emphasis around the label allowed. */
function leadOf(body: string): Lead | null {
  const em = /^(\*\*|__)([^*_\n]{2,60}?)(:?)\1\s*(:?)\s*(?:[–—-]\s+)?(\S.*)$/su.exec(body);
  if (em && (em[3] || em[4] || /^(\*\*|__)[^*_\n]+\1\s+[–—-]\s/.test(body))) return { label: em[2], rest: em[5] };
  const m = /^((?:[^:\n]|:(?=\S)){2,60}?)\s*(?::(?=\s)|\s[–—-]\s)\s*(\S.*)$/su.exec(body);
  return m ? { label: m[1], rest: m[2] } : null;
}

const capFirst = (text: string) => text.replace(/^(\s*)(\p{Ll})(?!\p{Lu})/u, (_m, s: string, c: string) => s + c.toUpperCase());

/**
 * One line of notes, with a marking label replaced. Returns the line unchanged when it carries none.
 *
 * Three places a label is written:
 *   "Do not quote: the guarantee is 50% of the headline speed."   at the start of a line, closed by a colon or a dash
 *   "Marta leaves on 19 March (confidential until Monday)."       in brackets
 *   "The floor is 22 per user. Do not share this."                a short sentence of its own after the fact
 */
function rewriteLine(line: string, replacement: string, leadLabels: ReadonlySet<string>, found: string[]): string {
  const split = BULLET_RE.exec(line);
  if (!split) return line;
  const prefix = split[1];
  let body = split[2];
  if (!body.trim() || /^\s*[#<]/.test(body)) return line;
  let marked = false;

  // At the start of the line, also twice ("Confidential - do not share: ...").
  for (let i = 0; i < 3; i++) {
    const lead = leadOf(body);
    if (!lead) break;
    const kind = labelKind(lead.label, false);
    if (!kind || !mayRewrite(kind, lead.label, lead.rest, leadLabels)) break;
    found.push(tidyLabel(lead.label));
    body = lead.rest;
    marked = true;
  }

  // In brackets: "(internal)", "[do not share]", "(NDA) The pilot customer is ...".
  const withoutBrackets = body.replace(/\s*[(\[]([^()\[\]]{2,60})[)\]]/gu, (whole, inner: string, at: number) => {
    const kind = labelKind(inner, true);
    if (!kind) return whole;
    // A note on the whole line stands at its start or its end. Mid-line it is a category ("3 (internal), 5 (external)").
    const atStart = !body.slice(0, at).trim();
    const atEnd = !body.slice(at + whole.length).replace(/[.!?;,\s]+$/, '');
    if (!atStart && !atEnd) return whole;
    const rest = body.replace(whole, ' ');
    if (kind === 'plain' && plainIsCategory(inner, leadLabels)) return whole;
    if (!mayRewrite(kind === 'plain' ? 'state' : kind, inner, rest, leadLabels)) return whole;
    found.push(tidyLabel(inner));
    marked = true;
    return '';
  });
  if (withoutBrackets !== body) body = withoutBrackets.replace(/\s+([.,;!?])/g, '$1').replace(/[ \t]{2,}/g, ' ').trim();

  // A short sentence of its own, after the fact it marks: "... 22 per user. Do not share this."
  const sentences = body.split(/(?<=[.!?])\s+(?=[\p{Lu}"'“(\[])/u);
  if (sentences.length > 1) {
    const kept: string[] = [];
    for (const [index, sentence] of sentences.entries()) {
      const bare = sentence.replace(/[.!?]+$/, '');
      const kind = index > 0 && words(bare) <= 6 ? labelKind(bare, false) : null;
      const others = sentences.filter((_s, i) => i !== index).join(' ');
      if (kind && mayRewrite(kind === 'plain' ? 'state' : kind, bare, others, leadLabels)) {
        found.push(tidyLabel(bare));
        marked = true;
      } else {
        kept.push(sentence);
      }
    }
    if (kept.length !== sentences.length) body = kept.join(' ');
  }

  return marked ? `${prefix}${capFirst(body.trim())} (${replacement})` : line;
}

export interface MarkedRewrite { text: string; labels: string[] }

/** A whole notes text, each marked line relabelled. `labels` are the markings found, as the user wrote them. */
export function rewriteMarkedText(notes: string, replacement: string = MARKED_LINE_LABEL): MarkedRewrite {
  const text = String(notes ?? '');
  if (!text.trim()) return { text, labels: [] };
  const leadLabels = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const split = BULLET_RE.exec(raw);
    const lead = split ? leadOf(split[2]) : null;
    if (lead) leadLabels.add(tidyLabel(lead.label).toLowerCase());
    for (const b of raw.matchAll(/[(\[]([^()\[\]]{2,60})[)\]]/gu)) leadLabels.add(tidyLabel(b[1]).toLowerCase());
  }
  const labels: string[] = [];
  const out = text.replace(/[^\r\n]+/g, (line) => rewriteLine(line, replacement, leadLabels, labels));
  return { text: labels.length ? out : text, labels };
}

const EVIDENCE_ITEM_RE = /(<evidence\b)([^>]*)(>)([\s\S]*?)(<\/evidence>)/g;
const NOTES_SOURCE_RE = new RegExp(`source_type="(?:${[...OWN_NOTES_SOURCE_TYPES].join('|')})"`);

/** The evidence block of a request, with the marked lines of the user's own files relabelled. Other items are untouched. */
export function rewriteMarkedEvidence(evidenceBlock: string, replacement: string = MARKED_LINE_LABEL): string {
  const block = String(evidenceBlock ?? '');
  if (!block) return block;
  return block.replace(EVIDENCE_ITEM_RE, (item, open: string, attrs: string, close: string, body: string, end: string) => {
    if (!NOTES_SOURCE_RE.test(attrs)) return item;
    const r = rewriteMarkedText(body, replacement);
    return r.labels.length ? `${open}${attrs}${close}${r.text}${end}` : item;
  });
}

/** The two job modes keep their own line for this (OWN_NOTES_SAID_NOTE). */
const OWN_LINE_MODES = new Set(['looking-for-work', 'technical-interview']);

export function markedLabelRewriteOn(): boolean {
  return process.env.NATIVELY_MARKED_NOTE_LABEL !== '0';
}

/** Is this a turn whose notes get the rewrite: a heard question, outside the job modes, the switch on. */
export function markedLabelRewriteFor(input: { modeId: string | undefined; heard: boolean }): boolean {
  if (!input.heard || !markedLabelRewriteOn()) return false;
  return !(input.modeId && OWN_LINE_MODES.has(input.modeId));
}
