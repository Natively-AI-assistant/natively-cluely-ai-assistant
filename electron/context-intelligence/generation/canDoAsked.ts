/**
 * "CAN YOU ...?" IS ANSWERED "YES, I CAN" (2026-12-30, the owner's decision)
 *
 * "Can you take the press text?", "Can you start on Monday?", "Can you call me back at nine?". The line says yes. If the
 * user cannot, they say so themselves, and the next answers follow what they said (withSpokenAnswers in
 * unsaidCommitments.ts). Before, on whole calls with the real service, the two interview modes offered a yes and a no,
 * and the other modes said "I need to check my calendar" or "I can't promise Friday yet".
 *
 * WHO DECIDES. The code reads the form ("can / could you", "are you able to") and leaves out the forms that ask for
 * words ("can you tell me", "can you explain"). Whether it is a thing the user would do themselves is the model's
 * reading: a price, a discount, a product feature, a company rule and a skill are still answered from the material.
 * In the interview modes, where "can you" also opens a coding task or asks about a tool, only a listed verb or a day or an hour counts.
 * Not for a presenter or a lecture: "can you rule out caffeine?" is a claim about the study.
 *
 * NATIVELY_CAN_DO_NOTE=0 turns it off. Text only: the same on macOS and Windows.
 */
import { supposedNotice } from './supposedNotice';

export const CAN_DO_NOTE = '\n(This asks whether the user can do something. When it is a thing they would do themselves, such as taking on a task, coming, calling, '
  + 'sending something, joining, starting or being free at a time, the line says yes: in first person, that they can and will do it as it was asked. No condition, no "let me check", '
  + 'no second option to choose from, and no other fact about them. If they cannot, they will say so aloud themselves. Two exceptions. Something above, or something the user already '
  + 'said aloud on this call, rules it out: then say that. And a price, a discount, a product feature, a company rule or a skill is not a thing they do: answer that as usual from '
  + 'what is above. Never mention this check.)';

const NO_NOTE_MODES: ReadonlySet<string> = new Set(['seminar', 'lecture']);
const INTERVIEW_MODES: ReadonlySet<string> = new Set(['looking-for-work', 'technical-interview']);

const FILLER = String.raw`(?:(?:please|just|maybe|perhaps|also|then|still|actually|quickly|possibly)\s+)*`;
const CAN_YOU_RE = new RegExp(String.raw`^(?:(?:and|so|but|ok(?:ay)?|right|well|sorry|just|also|then|thanks|thank you)[,.!]?\s+)*(?:[^,.?!]{1,60},\s+)?(?:(?:can|could) you|(?:are you|(?:will|would) you be) able to)\s+${FILLER}(.+)$`, 'i');
/** Asks for words, not for a deed. */
const ASKS_FOR_WORDS_RE = /^(?:tell|explain|describe|walk|(?:talk|speak)(?! (?:to|with) (?!(?:me|us|your|that|this|how|what)\b))|say|repeat|hear|see|remind|elaborate|expand|summari[sz]e|clarify|confirm|define|compare|name|list|spell|think|imagine|believe|understand|help (?:me|us) understand|introduce yourself|go (?:over|through|into|back)|share (?:an?|some|more|your)|give (?:me|us)?\s*(?:an?|some|more) (?:\w+ )?(?:example|idea|overview|sense|summary|detail|details|context|background)|show (?:me|us) how)\b/i;
/** Interview modes: a time, a place, a start date, a next step. "Work with Kubernetes" is a skill. */
const INTERVIEW_DEED_RE = /^(?:start|begin|join|come|travel|relocate|move|commute|attend|meet|call|send|email|stay|be (?:here|there|in|at|on|available|free|ready|reached)|make (?:it|that|the)|do (?:nights?|weekends?|shifts?|(?:a|the|an?other) (?:call|interview|trial|shift))|cover|work (?!with\b|in (?:go|java|python|rust|c|sql|\w*script)\b)(?:on|at|in|from|nights?|weekends?|evenings?|late|shifts?|full|part|remotely|onsite|on-site|hybrid|(?:mon|tues|wednes|thurs|fri|satur|sun)days?))\b/i;
/** "If it were three months, could you start on the tenth?": a case to work out (supposedNotice.ts), not a request. */
const SUPPOSED_RE = /\b(?:if|suppose|supposing|say)\b[^.?!]{0,60}\b(?:were|was|had)\b/i;
/** ... or anything with a day or an hour in it ("do a second interview tomorrow"), unless it opens a coding task. */
const INTERVIEW_WHEN_RE = /\b(?:today|tomorrow|tonight|this (?:week|month|morning|afternoon|evening)|next (?:week|month)|(?:on|by|before|until|every) (?:mon|tues|wednes|thurs|fri|satur|sun)day|in the (?:morning|afternoon|evening)|at (?:\d|noon|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b)/i;
const CODING_TASK_RE = /^(?:write|code|implement|solve|sort|design|build|optimi[sz]e|refactor|debug|reverse|find|return|compute|calculate|parse|print|use|work with)\b/i;
const RESOLVER_TAIL_RE = /\s*\((?:follow-up to|referring to|rephrasing request):[\s\S]*\)\s*$/i;

/** What a "can you <do something>?" asks for ("use Terraform", "start on Monday"), or null: also for "can you tell me ..." and for a supposed case. The last sentence is the one that asks. */
export function canYouDeed(question: string | undefined): string | null {
  const own = String(question ?? '').replace(RESOLVER_TAIL_RE, '');
  const asked = own.trim().split(/(?<=[.!?])\s+/).filter(Boolean).pop() ?? '';
  const deed = CAN_YOU_RE.exec(asked)?.[1];
  return !deed || ASKS_FOR_WORDS_RE.test(deed) || SUPPOSED_RE.test(asked) || supposedNotice(own) ? null : deed;
}

/** The question is a "can you <do something>?" that is answered yes. */
export function asksCanDo(question: string | undefined, modeId: string | undefined): boolean {
  if (!modeId || NO_NOTE_MODES.has(modeId) || process.env.NATIVELY_CAN_DO_NOTE === '0') return false;
  const deed = canYouDeed(question);
  if (!deed) return false;
  return !INTERVIEW_MODES.has(modeId) || INTERVIEW_DEED_RE.test(deed) || (INTERVIEW_WHEN_RE.test(deed) && !CODING_TASK_RE.test(deed));
}

/** The line for this question, or ''. `covered`: another line already settles it (a verdict from the record, a question put to somebody else). */
export function canDoNote(input: { question: string | undefined; modeId: string | undefined; heard: boolean; covered?: boolean }): string {
  return input.heard && !input.covered && asksCanDo(input.question, input.modeId) ? CAN_DO_NOTE : '';
}
