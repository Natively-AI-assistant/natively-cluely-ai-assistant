/**
 * A WRITE-UP THAT REPORTS A STEP NOBODY TOOK (2026-12-20).
 *
 * Asked to write a note, summary or follow-up of the meeting, the answer reported steps as done or promised that
 * nobody had said: "loss claim opened" in a case note (the agent had said "I will check how long a claim takes"),
 * "Rafael is checking the pavement tables" in a summary (the user had said "let us check it with the landlord and
 * the city"), "As promised, ..." in a follow-up for something never promised. 7 of the 10 write-ups in a fresh set of
 * five meetings were marked for it. The request holds two records side by side, the meeting's speech and the lines
 * the app suggested, and a suggestion such as "I'll log the claim now" reads like something that happened.
 *
 * The code lists what it can know exactly: the user's own spoken sentences about what happens next ("I will ...",
 * "I'll ...", "let me ...", "we are going to ...", "I need to check ..."), and a short yes to a request ("Of course."
 * after "Could you send me the quote today?"), each word for word, under a write-up request.
 *
 * The lines come from the caller, which holds the speech of the whole meeting (ComposeInput.ownSpeech); the
 * conversation block is only the last ten minutes. No speech of the user's, no line.
 * NATIVELY_WRITE_UP_NEXT_STEPS=0 turns it off. Text only: the same on macOS and Windows.
 */
import { isWriteUpRequest } from './typedPrivately';

const NEXT_STEP_RE = new RegExp([
  String.raw`\b(?:i|we)\s+(?:will|shall|won['’]?t)\b`,
  String.raw`\b(?:i|we)['’]ll\b`,
  String.raw`\b(?:i\s+am|i['’]m|we\s+are|we['’]re)\s+(?:going|about)\s+to\b`,
  String.raw`\blet\s+(?:me|us)\b|\blet['’]s\b`,
  String.raw`\b(?:i|we)(?:\s+(?:would|will|still|just|first|also))?(?:['’]d|['’]ll)?\s+(?:need|have)\s+to\s+(?:check|ask|confirm|find|look|verify|speak|talk|get\s+back|come\s+back|see)\b`,
  String.raw`\b(?:i|we)\s+can\s+(?:send|check|confirm|call|email|e-mail|book|arrange|look\s+into|find\s+out|get\s+back|come\s+back|follow\s+up|set\s+(?:that|it|this)\s+up)\b`,
].join('|'), 'i');
const SHORT_YES_RE = /^(?:yes|yeah|yep|sure|of course|certainly|absolutely|no problem|will do|okay|ok|all right|alright|gladly|happy to|consider it done)\b/i;
// "Can you see and hear me?" and "Could you tell me the price?" ask for nothing to be done later.
const REQUEST_RE = /\b(?:can|could|will|would)\s+you\s+(?:please\s+|also\s+|just\s+)?(?!(?:see|hear|tell|say|explain|describe|walk|talk|speak|remember|imagine|believe|repeat|spell|give\s+me\s+an?\s+(?:idea|example|sense))\b)\p{L}/iu;
// "Let us go through the list", "let's start": the meeting moving on, not a step after it.
const AGENDA_RE = /\blet(?:['’]s|\s+us|\s+me)\s+(?:go\s+through|start|begin|move\s+on|look\s+at|have\s+a\s+look|see|continue|talk\s+about|get\s+started|turn\s+to|take\s+(?:that|this|it)\s+(?:first|next)|think|explain|put\s+it)\b/i;
const MAX_ASKED = 110;
const MAX_LINES = 10;
const MAX_CHARS = 170;

const clip = (s: string): string => (s.length > MAX_CHARS ? `${s.slice(0, MAX_CHARS).replace(/\s+\S*$/, '')}…` : s);
const sentences = (s: string): string[] => s.split(/(?<=[.?!])\s+/).map((x) => x.trim()).filter(Boolean);

/** The user's own spoken sentences about what happens next, oldest first, word for word. */
export function ownNextSteps(ownSpeech: string | undefined): string[] {
  const out: string[] = [];
  let other = '';
  for (const raw of String(ownSpeech ?? '').split('\n')) {
    if (/^\[INTERVIEWER\]: /.test(raw)) { other = raw.slice(15).trim(); continue; }
    if (!/^\[ME\]: /.test(raw)) continue;
    const text = raw.slice(6).replace(/\s+/g, ' ').trim();
    const questions = sentences(other).filter((s) => s.endsWith('?'));
    const asked = questions[questions.length - 1];
    const request = questions.filter((s) => REQUEST_RE.test(s)).pop();
    other = '';
    if (!text) continue;
    const about = (q: string | undefined): string => (q ? ` [answering: "${(q.length > MAX_ASKED ? `${q.slice(0, MAX_ASKED).replace(/\s+\S*$/, '')}…` : q).replace(/"/g, "'")}"]` : '');
    // The whole line, so "that" in "I will check that for you" keeps what it points to.
    if (sentences(text).some((s) => NEXT_STEP_RE.test(s) && !AGENDA_RE.test(s))) out.push(clip(text) + about(asked));
    else if (request && SHORT_YES_RE.test(text) && text.split(' ').length <= 8) out.push(clip(text) + about(request));
  }
  return out.filter((line, i) => out.indexOf(line) === i).slice(-MAX_LINES);
}

/** True when the caller should send the speech of the whole meeting for this typed request. */
export function writeUpNeedsOwnSpeech(question: string | undefined, env: Record<string, string | undefined> = process.env): boolean {
  return env.NATIVELY_WRITE_UP_NEXT_STEPS !== '0' && isWriteUpRequest(String(question ?? ''));
}

export function writeUpNextStepsNote(input: { typedByUser: boolean; heard: boolean; question: string | undefined; ownSpeech: string | undefined;
  env?: Record<string, string | undefined> }): string {
  if (!input.typedByUser || input.heard || !writeUpNeedsOwnSpeech(input.question, input.env ?? process.env)) return '';
  if (!/^\[ME\]: \S/m.test(String(input.ownSpeech ?? ''))) return '';
  const steps = ownNextSteps(input.ownSpeech);
  const tail = 'A line the app suggested is not something that happened: for the user, the write-up reports as done, started or promised only what the meeting\'s own speech shows.';
  if (steps.length === 0) return `\n(The user said nothing aloud about a next step of their own. ${tail})`;
  return `\n(What the user said aloud about what happens next, word for word:\n${steps.map((s) => `- ${s}`).join('\n')}\n${tail})`;
}
