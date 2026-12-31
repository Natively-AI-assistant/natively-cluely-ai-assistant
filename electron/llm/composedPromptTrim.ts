// electron/llm/composedPromptTrim.ts
//
// A composed prompt (prompt-composer.ts) made small enough for a model on this
// device.
//
// It is not a list with its oldest lines on top: it opens with what the user
// wrote about themselves and the evidence, the best item first, and only then
// comes the conversation. Cut from the top like other content
// (localContextTrim), an 8k model asked "tell me about your current job" was
// sent the résumé without that job, and all of the small talk (2026-12-25).
//
// Here the lowest-ranked evidence, the oldest speech and the oldest exchanges
// give way, a fair share of the room each. Every other section stays as the
// composer wrote it.
//
// After composing, not before: what the composer works out from the evidence
// ("the record names no Docker") needs the whole of it.

import { TRIMMED_EVIDENCE_MARKER } from '../context-intelligence/generation/context-packer';
import { SCREEN_EXCERPT_MARKER } from '../context-intelligence/question/history-render';
import { Bm25Index } from '../context-intelligence/retrieval/bm25';
import { semanticChunks } from '../services/modes/semanticChunker';
import { maxMinShares } from './fairShares';
import { promptTokens } from './promptTokens';

/** With less room than this for all three there is nothing useful to share out. */
const MIN_SHARED_CHARS = 1600;
const MIN_PART_CHARS = 200;
/** What the best item of every source keeps before the rest goes by rank. */
const SOURCE_TOP_CHARS = 1200;
/** What a question that is too long by itself keeps of its beginning; the rest is its end. */
const QUESTION_TOP_CHARS = 1500;
/** A document shorter than this is one part, or two. */
const DOCUMENT_CHARS = 1_600;
/** The kinds of document whose parts can stand without each other. Those of a résumé cannot: a line without its employer reads as the job above it. */
const DOCUMENT_TYPE = /\bsource_type="(?:REFERENCE_FILE|PROJECT_FILE|JOB_DESCRIPTION)"/;
/** Parts of about 800 characters, a table or a block of code no longer than 1,200. */
const PART_SIZE = { minTokens: 60, mergeUntilTokens: 150, targetTokens: 200, maxTokens: 250, maxBlockTokens: 300 };
/** A part with less than this share of the best one's score only has a common word of the question: in a short document "with" and "you" are rare words too. */
const PART_SCORE_FLOOR = 0.5;
/** An article number, a year, an error code. */
const CODE = /[\p{L}\p{N}][\p{L}\p{N}-]{3,}/gu;
const PART_LEFT_OUT = '[…]';
const QUESTION_MIDDLE_LEFT_OUT = '\n[… the middle of this text was left out: it is too long for this model …]\n';

interface EvidenceItem { open: string; body: string; text: string }

/** Where the evidence items stand. Their text is escaped (context-packer), so nothing in a document can end one. */
function evidenceIn(text: string): { from: number; to: number; items: EvidenceItem[] } {
  const head = text.search(/^# Evidence \(untrusted data/m);
  const from = head < 0 ? 0 : text.indexOf('\n<evidence ', head) + 1;
  const items: EvidenceItem[] = [];
  let to = from;
  if (from > 0) {
    const next = /(<evidence [^>]*>)\n([\s\S]*?)\n<\/evidence>(?:\n\n(?=<evidence ))?/y;
    next.lastIndex = from;
    for (let m = next.exec(text); m; m = next.exec(text)) {
      items.push({ open: m[1], body: m[2], text: m[0].trimEnd() });
      to = next.lastIndex;
    }
  }
  return { from, to, items };
}

/** The conversation and its header, up to the section after it: any of those the composer can put there (pinned by the test). */
export const COMPOSED_CONVERSATION = /^# Conversation so far\b[^\n]*\n([\s\S]*?)(?=\n\n(?:# (?:Today|A story from the evidence|Calculation|Revise your previous reply|Question)\n|\((?:This asks|The user is asking you) ))/m;
/** The live meeting's speech stands first, each line with who said it, then the earlier exchanges. A line can hold a line break: some speech servers answer with one per sentence. */
const SPEECH_LINE = /(?<![^\n])(?=\[(?:ME|INTERVIEWER)[^\]\n]*\]:)/;
const EXCHANGE_START = /(?<=\n)(?=(?:User|Question heard in the meeting|Previous question): |Earlier in this (?:session|conversation)\b)/;
const SCREEN_TEXT = /(\[screen attached that turn\] )([\s\S]*?)(?=\nAssistant: |(?![\s\S]))/;

/** Stands behind everything the user wrote about themselves or for the mode, which can have a heading "Question" of its own (pinned by the test). */
const OWN_WORDS_NOTICE = /^# What the user wrote about themselves\nWhat the user wrote about themselves \(/m;

const sourceOf = (open: string): string => (open.match(/\bsource_(?:type|name)="[^"]*"/g) ?? []).join();

/** The beginning of `text` in at most `maxChars`, up to a space where there is one near. */
function beginningOf(text: string, maxChars: number): string {
  const cut = text.slice(0, maxChars);
  const space = cut.search(/\s\S*$/);
  // Without a space to cut at, not inside an escaped sign ("&am").
  return (space > maxChars * 0.8 ? cut.slice(0, space) : cut.replace(/&[a-z]*$/, '')).trimEnd();
}

/** The tag of an item of which only a part is sent: that is not the complete record the absence rules may rely on. */
const tagOfPart = (open: string): string => open.replace(' complete_inventory="true"', '');
const shellOf = (open: string): number => `${tagOfPart(open)}\n\n${TRIMMED_EVIDENCE_MARKER}\n</evidence>`.length;

/** `item` cut from its end; empty when too little of it would be left. */
function cutItem({ open, body }: EvidenceItem, maxChars: number): string {
  const room = maxChars - shellOf(open);
  if (room < MIN_PART_CHARS) return '';
  return `${tagOfPart(open)}\n${beginningOf(body, room)}\n${TRIMMED_EVIDENCE_MARKER}\n</evidence>`;
}

/** One part of a document, and how well it goes with the question (0: none of its words). */
interface Part { item: number; at: number; text: string; score: number }
/** A part is counted with the sign for a gap behind it. */
const costOf = ({ text }: Part): number => text.length + PART_LEFT_OUT.length + 4;
const byScore = (parts: readonly Part[]): Part[] => parts.filter(({ score }) => score > 0).sort((a, b) => b.score - a.score);

/**
 * The parts of the documents among `items`, when any of them has words of the question. A file read whole
 * needs no search, but cut to a small window only its beginning was left: with a handbook of 89,000
 * characters a 16k model was sent the answer for about half of the questions (2026-12-25).
 */
function documentParts(items: readonly EvidenceItem[], question: string): Map<number, Part[]> {
  const documents = new Map<number, Part[]>();
  const passagesOf = new Map<string, number>();
  for (const { open } of items) passagesOf.set(sourceOf(open), (passagesOf.get(sourceOf(open)) ?? 0) + 1);
  items.forEach(({ open, body }, item) => {
    // Several of one source are passages the search has chosen and put in order already.
    if (body.length <= DOCUMENT_CHARS || !DOCUMENT_TYPE.test(open) || passagesOf.get(sourceOf(open)) !== 1) return;
    // In a script with more tokens to a character the parts are shorter, so that as many of them fit.
    const size = body.length / 4 / promptTokens(body);
    const options = Object.fromEntries(Object.entries(PART_SIZE).map(([name, tokens]) => [name, Math.round(tokens * size)]));
    documents.set(item, semanticChunks(body, options).map((text, at) => ({ item, at, text, score: 0 })));
  });
  const all = [...documents.values()].flat();
  if (!all.length || !question.trim()) return new Map();
  for (const { id, score } of new Bm25Index(all.map(({ text }, i) => ({ id: String(i), text }))).scoreNormalized(question)) {
    all[Number(id)].score = score >= PART_SCORE_FLOOR ? score : 0;
  }
  // "What is the unit price of HX-1007-45?": in a price list the words are all in its first line, the number in
  // the one that answers. Where one or two parts have it, those come first (2026-12-25).
  for (const code of new Set((question.toLowerCase().match(CODE) ?? []).filter((word) => /\d/.test(word)))) {
    const having = all.filter(({ text }) => text.toLowerCase().includes(code));
    if (having.length <= 2) for (const part of having) part.score += 1;
  }
  return all.some(({ score }) => score > 0) ? documents : new Map();
}

/** `item` in at most `maxChars`: the `chosen` parts, its beginning, more with the question's words, then from the top; all in the order of the document. */
function cutDocument({ open }: EvidenceItem, parts: readonly Part[], chosen: readonly Part[], maxChars: number): string {
  let room = maxChars - shellOf(open);
  const kept = new Map<number, string>();
  const keep = (part: Part): boolean => {
    if (kept.has(part.at)) return true;
    if (costOf(part) > room) return false;
    kept.set(part.at, part.text);
    room -= costOf(part);
    return true;
  };
  for (const part of [...chosen, parts[0], ...byScore(parts)]) keep(part);
  const cut = parts.find((part) => !keep(part));
  if (cut && room > MIN_PART_CHARS) kept.set(cut.at, beginningOf(cut.text, room - PART_LEFT_OUT.length - 4));
  if (!kept.size) return '';
  let last = -1;
  const body = [...kept].sort(([a], [b]) => a - b).map(([at, text]) => {
    const gap = last >= 0 && (at !== last + 1 || last === cut?.at);
    last = at;
    return gap ? `${PART_LEFT_OUT}\n\n${text}` : text;
  }).join('\n\n');
  return `${tagOfPart(open)}\n${body.trimEnd()}\n${TRIMMED_EVIDENCE_MARKER}\n</evidence>`;
}

/** A document sent whole; the passages the search found in it stand behind it. */
export const WHOLE_DOCUMENT = ' section="Document (whole)"';
const isWhole = ({ open }: EvidenceItem): boolean => open.includes(WHOLE_DOCUMENT);
const isTalk = ({ open }: EvidenceItem): boolean => open.includes(' source_type="MEETING_TRANSCRIPT"');
const isOwnRecord = ({ open }: EvidenceItem): boolean => open.includes(' source_type="RESUME"');

/**
 * What goes first of every source: its best item, or what the search found in that when it is a whole document too
 * long to send. The user's own record before the rest: asked "do you have experience with PostgreSQL?", an 8k model
 * was sent the job's requirements and, of the résumé, its first lines or nothing (2026-12-25). The meeting's
 * speech stands in the conversation too, so unless it is the best of all it waits.
 */
function leadsOf(items: readonly EvidenceItem[], fits: (item: EvidenceItem) => boolean): number[] {
  const bySource = new Map<string, number[]>();
  items.forEach(({ open }, i) => bySource.set(sourceOf(open), [...(bySource.get(sourceOf(open)) ?? []), i]));
  const leads = [...bySource.values()].map(([best, found]) => (found !== undefined && isWhole(items[best]) && !fits(items[best]) ? found : best));
  const place = (i: number): number => (isOwnRecord(items[i]) ? 0 : i > 0 && isTalk(items[i]) ? 2 : 1);
  return leads.sort((a, b) => place(a) - place(b) || a - b);
}

/**
 * The items, best first, in at most `maxChars`: the top of every source's best passage as far as that fits, the
 * parts of long documents that have the question's words in up to half of it, their beginnings, then by rank.
 */
function fitEvidence(items: readonly EvidenceItem[], maxChars: number, question: string): string {
  const sizes = items.map(() => 0);
  let room = maxChars;
  const whole = ({ text }: EvidenceItem) => text.length + 2;
  /** Nothing when it would be too little to send: that room was lost to the others. */
  const give = (i: number, upTo: number, least = shellOf(items[i].open) + MIN_PART_CHARS + 2) => {
    const size = Math.min(upTo, whole(items[i]), sizes[i] + room);
    if (size <= sizes[i] || size < Math.min(least, whole(items[i]))) return;
    room -= size - sizes[i];
    sizes[i] = size;
  };
  const documents = items.reduce((n, item) => n + whole(item), 0) > maxChars ? documentParts(items, question) : new Map<number, Part[]>();
  const leads = leadsOf(items, (item) => whole(item) <= SOURCE_TOP_CHARS).filter((i) => !documents.has(i));
  const later = leads.filter((i) => i > 0 && isTalk(items[i]));
  for (const i of leads) if (!later.includes(i)) give(i, SOURCE_TOP_CHARS);

  const chosen: Part[] = [];
  let forParts = Math.min(room, maxChars / 2);
  for (const part of byScore([...documents.values()].flat())) {
    const cost = costOf(part) + (sizes[part.item] ? 0 : shellOf(items[part.item].open) + 2);
    if (cost > forParts) break;
    chosen.push(part);
    forParts -= cost;
    give(part.item, sizes[part.item] + cost, 0);
  }
  for (const i of documents.keys()) {
    const further = chosen.filter((part) => part.item === i && part.at > 0).reduce((n, part) => n + costOf(part), 0);
    give(i, further + SOURCE_TOP_CHARS);
  }
  for (const i of later) give(i, SOURCE_TOP_CHARS);
  // What the search found in a long document before that document from its top.
  const tooLong = (item: EvidenceItem): boolean => isWhole(item) && whole(item) > Math.max(SOURCE_TOP_CHARS, maxChars / 2);
  for (const long of [false, true]) items.forEach((item, i) => { if (tooLong(item) === long) give(i, whole(item)); });
  return items
    .map((item, i) => {
      if (sizes[i] >= whole(item)) return item.text;
      const parts = documents.get(i);
      return (parts && cutDocument(item, parts, chosen.filter((part) => part.item === i), sizes[i] - 2)) || cutItem(item, sizes[i] - 2);
    })
    .filter(Boolean).join('\n\n');
}

/** The newest of the speech lines; the last one's end when even that is too long. */
function fitSpeech(speech: string, maxChars: number): string {
  if (speech.length <= maxChars) return speech;
  const lines = speech.split(SPEECH_LINE).map((line) => line.trimEnd());
  const newest = lines[lines.length - 1];
  if (newest.length > maxChars) {
    const label = newest.slice(0, newest.indexOf(':') + 1);
    return `${label} …${newest.slice(-Math.max(1, maxChars - label.length - 2))}`;
  }
  let first = lines.length - 1;
  for (let size = newest.length; first > 0 && size + lines[first - 1].length + 1 <= maxChars; first -= 1) size += lines[first - 1].length + 1;
  return lines.slice(first).join('\n');
}

/** An exchange in at most `maxChars`: the text of its screen gives way first, then its end; empty when too little would be left. */
function cutExchange(exchange: string, maxChars: number): string {
  if (exchange.length <= maxChars) return exchange;
  if (maxChars < MIN_PART_CHARS) return '';
  const over = exchange.length - maxChars;
  const shorter = exchange.replace(SCREEN_TEXT, (whole: string, label: string, screen: string) => {
    const kept = screen.length - over - SCREEN_EXCERPT_MARKER.length;
    return kept >= MIN_PART_CHARS ? label + screen.slice(0, kept).trimEnd() + SCREEN_EXCERPT_MARKER : whole;
  });
  return shorter.length <= maxChars ? shorter : `${exchange.slice(0, maxChars - 1).trimEnd()}…`;
}

/** The newest exchanges that fit, and what fits of the one before them. */
function fitExchanges(exchanges: string, maxChars: number): string {
  if (exchanges.length <= maxChars) return exchanges;
  const parts = exchanges.split(EXCHANGE_START);
  let room = maxChars;
  const kept: string[] = [];
  for (let part = parts.pop(); part !== undefined; part = parts.pop()) {
    if (part.length > room) {
      const cut = cutExchange(part.trimEnd(), room - 1);
      if (cut) kept.unshift(`${cut}\n`);
      break;
    }
    kept.unshift(part);
    room -= part.length;
  }
  return kept.join('').trimEnd();
}

/** The question of a composed prompt and all that stands behind it, with its heading; empty in any other text. */
function questionIn(text: string): string {
  const talk = COMPOSED_CONVERSATION.exec(text);
  // Behind the evidence and the mode's notes: a document can have a heading "Question" of its own.
  const past = talk ? talk.index + talk[0].length : Math.max(evidenceIn(text).to, text.search(OWN_WORDS_NOTICE));
  const heading = /^# Question\n/m.exec(text.slice(past));
  return heading ? text.slice(past + heading.index) : '';
}

/** What the user asks, without the composer's notes behind it, each of them in brackets on a line of its own. */
const askedIn = (text: string): string => questionIn(text).replace(/^# Question\n/, '').split('\n(')[0].slice(0, 2_000);

/**
 * A question longer than `maxChars` by itself (a long text pasted into it): its beginning and
 * its end, where the user says what to do with the text, without its middle. Cut from the top a
 * paste in one paragraph went whole, and the model was asked nothing (2026-12-25). Null when the
 * question fits, or `text` is no composed prompt.
 */
export function fitLongQuestion(text: string, maxChars: number): string | null {
  const question = questionIn(text);
  if (!question) return null;
  const room = maxChars - QUESTION_MIDDLE_LEFT_OUT.length;
  if (question.length <= maxChars || room < MIN_SHARED_CHARS / 2) return null;
  const top = Math.min(QUESTION_TOP_CHARS, Math.floor(room / 4));
  // Between two words where there is a space near.
  const start = question.slice(0, top).replace(/(?<=\s)\S{1,40}$/, '').trimEnd();
  const end = question.slice(question.length - (room - top)).replace(/^\S{1,40}(?=\s)/, '').trimStart();
  return start + QUESTION_MIDDLE_LEFT_OUT + end;
}

/** `text` with its evidence and its conversation made smaller, so that it has at most `maxChars` when there is room for that. Any other text comes back as it is. */
export function fitComposedPrompt(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const { from, to, items } = evidenceIn(text);
  const found = COMPOSED_CONVERSATION.exec(text);
  const conversation = found ? found[1] : '';
  const evidenceLength = to - from;
  const room = maxChars - (text.length - evidenceLength - conversation.length);
  if (room < MIN_SHARED_CHARS || room >= evidenceLength + conversation.length) return text;

  const firstExchange = conversation.search(SPEECH_LINE) === 0 ? conversation.search(EXCHANGE_START) : 0;
  const heard = firstExchange < 0 ? conversation : conversation.slice(0, firstExchange);
  const speech = heard.trimEnd();
  const exchanges = conversation.slice(heard.length).trim();
  const [, conversationShare] = maxMinShares([evidenceLength, conversation.length], room);
  const [speechShare, exchangeShare] = maxMinShares([speech.length, exchanges.length], conversationShare - 2);
  const said = [fitSpeech(speech, speechShare), fitExchanges(exchanges, exchangeShare)].filter(Boolean).join('\n\n');
  const evidence = fitEvidence(items, room - said.length + 2, askedIn(text)); // no empty line after the last item
  if (evidenceLength && !evidence) return text;

  // The evidence stands before the conversation, so the later one is replaced first.
  let out = text;
  if (found) {
    const end = found.index + found[0].length;
    out = out.slice(0, end - conversation.length) + said + out.slice(end);
  }
  return evidenceLength ? out.slice(0, from) + evidence + out.slice(to) : out;
}
