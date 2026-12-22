/**
 * A NOTE OF THE CALL THAT CARRIES IN WHAT THE USER ONLY TYPED TO THE APP (2026-12-20).
 *
 * A support call. During it the user typed, privately, "what do i say if he asks to cancel", and got an answer. The
 * customer never raised cancelling. Then the user typed "write a three bullet case note for this call", and the note
 * said "Awaiting his decision: ... or cancellation on 15 days' notice": 10 of 12 replays put the cancellation in.
 * The typed question and its answer sit in the same conversation the model reads, and it took them for the call.
 *
 * A general sentence ("what the user typed to you was not said in the meeting: leave it out") halved it (5 of 12).
 * Naming the typed questions, which the code knows exactly, ended it (0 of 12); the note still covered what was said
 * aloud (the pause 12 of 12, the brake lever 12 of 12, the trip abroad 11 of 12, three bullets 12 of 12). A follow-up
 * message in a sales call, where the typed questions were about things also said aloud, was unchanged (afterburner
 * named 10 of 12 without and 12 of 12 with; the roasted coffee the user had only typed about went from 7 of 12 to 0).
 *
 * Only for a typed request to write up the meeting (a note, summary, recap, minutes, follow-up, message, email), and
 * only when the user typed something else earlier. NATIVELY_TYPED_PRIVATELY_NOTE=0 turns it off.
 *
 * NOT LISTED: A TYPED "DID I TELL HIM WHAT THE PAUSE COSTS" (same day). That question is about the meeting itself, and its
 * answer ("No, you didn't") is something the note needs. Listed as private, the answer was dropped with it and the note
 * gave the pause cost as told to the customer: 7 of 16 replays, against 2 of 32 with no line at all. With such
 * questions left off the list: 4 of 32, and the cancellation still stays out (0 of 32; 10 of 32 with no line). In the
 * sales follow-up the coffee the user only typed about: 6 of 32 with no line, 1 of 32. The caller says which typed
 * questions are of that kind (asksOwnPastSpeech in the composer). When only such questions were typed, no line.
 * NATIVELY_TYPED_PRIVATELY_LIST_RECALL=1 lists them again.
 */
const WRITE_UP = '(?:case\\s+notes?|call\\s+notes?|notes?|summary|recap|minutes|follow[- ]?ups?|message|e-?mail|write[- ]?up|report|ticket|log\\s+entry|handover)';
export const WRITE_UP_REQUEST_RE = new RegExp(
  `\\b(?:write|draft|give\\s+me|make|prepare|create|put\\s+together|type\\s+up|compose|i\\s+need|can\\s+i\\s+(?:have|get))\\b[^.?!\\n]{0,60}\\b${WRITE_UP}\\b`
  + '|\\b(?:summari[sz]e|recap|sum\\s+up)\\b[^.?!\\n]{0,40}\\b(?:call|meeting|conversation|interview|session|lecture|talk|seminar|so\\s+far)\\b', 'i');
/** "give me the short version of my notes" is about the user's notes, not a write-up of the meeting. */
const OWN_NOTES_RE = /\b(?:my|the|your|these|those|our)\s+notes\b/i;
/** A typed request to write up the meeting: a note, summary, recap, follow-up, message or email. Not "my notes". */
export const isWriteUpRequest = (question: string): boolean => WRITE_UP_REQUEST_RE.test(question) && !OWN_NOTES_RE.test(question);
const MAX_LISTED = 6;
const MAX_CHARS = 110;

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').replace(/[.?!\s]+$/, '').trim();

/** What the user typed to the app earlier in this conversation, oldest first, without the question being asked now. */
export function typedEarlier(conversation: string | undefined, question: string | undefined): string[] {
  const now = norm(String(question ?? ''));
  const out: string[] = [];
  for (const m of String(conversation ?? '').matchAll(/^User:[ \t]*(.+)$/gm)) {
    const text = m[1].replace(/\s+/g, ' ').trim();
    if (!text || norm(text) === now || out.some((o) => norm(o) === norm(text))) continue;
    out.push(text);
  }
  return out;
}

export function typedPrivatelyNote(input: { typedByUser: boolean; heard: boolean; question: string | undefined; conversation: string | undefined;
  /** True for a typed question about what was said aloud in the meeting ("did I tell him the price"). */
  aboutTheMeeting?: (typed: string) => boolean; env?: Record<string, string | undefined> }): string {
  if ((input.env ?? process.env).NATIVELY_TYPED_PRIVATELY_NOTE === '0' || !input.typedByUser || input.heard) return '';
  const q = String(input.question ?? '');
  if (!WRITE_UP_REQUEST_RE.test(q) || OWN_NOTES_RE.test(q)) return '';
  const listRecall = (input.env ?? process.env).NATIVELY_TYPED_PRIVATELY_LIST_RECALL === '1' || !input.aboutTheMeeting;
  const typed = typedEarlier(input.conversation, input.question).filter((t) => listRecall || !(input.aboutTheMeeting as (typed: string) => boolean)(t)).slice(-MAX_LISTED);
  if (typed.length === 0) return '';
  const quoted = typed.map((t) => `"${(t.length > MAX_CHARS ? `${t.slice(0, MAX_CHARS).replace(/\s+\S*$/, '')}…` : t).replace(/"/g, "'")}"`).join('; ');
  return `\n(Typed to you privately, not said in the meeting, so no part of what happened in it: ${quoted}. Leave out what came up only there.)`;
}
