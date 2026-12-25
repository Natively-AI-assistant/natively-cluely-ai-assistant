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
import { maxMinShares } from './fairShares';

/** With less room than this for all three there is nothing useful to share out. */
const MIN_SHARED_CHARS = 1600;
const MIN_PART_CHARS = 200;
/** What the best item of every source keeps before the rest goes by rank. */
const SOURCE_TOP_CHARS = 1200;
/** What a question that is too long by itself keeps of its beginning; the rest is its end. */
const QUESTION_TOP_CHARS = 1500;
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

/** `item` cut from its end; empty when too little of it would be left. */
function cutItem({ open, body }: EvidenceItem, maxChars: number): string {
  // A part of a record is not the complete one the absence rules may rely on.
  const tag = open.replace(' complete_inventory="true"', '');
  const room = maxChars - `${tag}\n\n${TRIMMED_EVIDENCE_MARKER}\n</evidence>`.length;
  if (room < MIN_PART_CHARS) return '';
  const cut = body.slice(0, room);
  const space = cut.search(/\s\S*$/);
  // Without a space to cut at, not inside an escaped sign ("&am").
  const kept = space > room * 0.8 ? cut.slice(0, space) : cut.replace(/&[a-z]*$/, '');
  return `${tag}\n${kept.trimEnd()}\n${TRIMMED_EVIDENCE_MARKER}\n</evidence>`;
}

/** The items, best first, in at most `maxChars`: the top of every source's best one as far as that fits, then by rank. */
function fitEvidence(items: readonly EvidenceItem[], maxChars: number): string {
  const sizes = items.map(() => 0);
  let room = maxChars;
  const give = (i: number, upTo: number) => {
    const more = Math.min(upTo - sizes[i], room);
    sizes[i] += more;
    room -= more;
  };
  const sources = new Set<string>();
  items.forEach(({ open, text }, i) => {
    const source = (open.match(/\bsource_(?:type|name)="[^"]*"/g) ?? []).join();
    if (!sources.has(source)) give(i, Math.min(text.length + 2, SOURCE_TOP_CHARS));
    sources.add(source);
  });
  items.forEach(({ text }, i) => give(i, text.length + 2));
  return items
    .map((item, i) => (sizes[i] >= item.text.length + 2 ? item.text : cutItem(item, sizes[i] - 2)))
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

/**
 * A question longer than `maxChars` by itself (a long text pasted into it): its beginning and
 * its end, where the user says what to do with the text, without its middle. Cut from the top a
 * paste in one paragraph went whole, and the model was asked nothing (2026-12-25). Null when the
 * question fits, or `text` is no composed prompt.
 */
export function fitLongQuestion(text: string, maxChars: number): string | null {
  const talk = COMPOSED_CONVERSATION.exec(text);
  // Behind the evidence and the mode's notes: a document can have a heading "Question" of its own.
  const past = talk ? talk.index + talk[0].length : Math.max(evidenceIn(text).to, text.search(OWN_WORDS_NOTICE));
  const heading = /^# Question\n/m.exec(text.slice(past));
  if (!heading) return null;
  const question = text.slice(past + heading.index);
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
  const evidence = fitEvidence(items, room - said.length + 2); // no empty line after the last item
  if (evidenceLength && !evidence) return text;

  // The evidence stands before the conversation, so the later one is replaced first.
  let out = text;
  if (found) {
    const end = found.index + found[0].length;
    out = out.slice(0, end - conversation.length) + said + out.slice(end);
  }
  return evidenceLength ? out.slice(0, from) + evidence + out.slice(to) : out;
}
