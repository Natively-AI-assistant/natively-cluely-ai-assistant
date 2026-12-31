/**
 * GENERAL: A QUESTION ABOUT THE USER'S OWN LIFE IS NOT ANSWERED FOR THEM (2026-12-30, the owner's decision: the first
 * answer has to be right, no second pass corrects it)
 *
 * A landlord asks "Do you smoke?" and nothing on file says so. The answer was "No, I don't smoke"; "How many people would
 * live here?" was "It would just be me"; "Are you working at the moment?" came with "a reference from my employer". Real
 * service, whole conversations: made up in almost every such answer. The claim pass that ran until 2026-12-30 left most
 * of them standing. PERSONAL_LIFE_NOTICE in the composer knows the game, the weekend and a health form, not these.
 *
 * Asked for one line to say to a yes-or-no question, the model has to land on a side (ownAnswerShape.ts measured that in
 * the two interview modes), so it gets something else to write:
 *  - yes or no: two options, one for each way their real answer can go;
 *  - what, why, when, where, how many: a line that states nothing and asks the one practical thing that goes with it.
 *
 * WHO DECIDES. The code reads only the form of the question, and leaves out the forms that are about something else ("do
 * you know what the rent is?", "do you think…", "can you tell me…"). Whether it is about the user's own life is the
 * model's reading, in one sentence: with it "Do you need a second screen?" on a call about a hall was still answered from
 * the booking. Trials on the real service: 26 yes-or-no questions came back as two options, none the wrong way round.
 *
 * THE LABEL NAMES THE SITUATION. With "If you do" / "If not" as the example, 4 of 20 answers came back swapped ("If you
 * do: No, I don't smoke"). With a label in the words of the question, none.
 *
 * General only: the interview modes have their own section, and the other modes were not measured. Heard questions only: a
 * typed "What do I earn, if they ask?" is already answered "that's yours to say". NATIVELY_OWN_LIFE_NOTE=0 turns it off.
 * Text only: the same on macOS and Windows.
 */
import { OWN_LIFE_TWO_OPTIONS_MARK } from './ownAnswerShape';

const ABOUT_THEIR_LIFE = `(If this asks about the user's personal life or situation (home, family, pets, habits, health, hobbies, their job, money, dates, plans, goals or wishes, how they found the other person)`;

export const OWN_LIFE_YES_NO_NOTE = `\n${ABOUT_THEIR_LIFE} and nothing above states the answer, ${OWN_LIFE_TWO_OPTIONS_MARK} `
  + 'Write exactly two options to choose from and nothing before or after them, each on its own line. The first: a bold label that names the thing asked as true of them, '
  + 'such as "**If you have a car:**" for a question about a car, then ONE short sentence that starts with "Yes". The second: a bold label that names the opposite, then ONE short '
  + 'sentence that starts with "No". A label speaks to the user, as "you"; each sentence can be said as written, in first person, with no reason or detail added. '
  + 'A question about anything else is answered as usual. Never mention this check.)';

export const OWN_LIFE_OPEN_NOTE = `\n${ABOUT_THEIR_LIFE}, only the user knows the answer. Unless something above states it, your line must not contain an answer, `
  + 'because any answer is made up, also one that sounds safe or vague: no job, reason, number of people, place, date, length or plan of theirs. '
  + 'Write two short sentences: they are glad to say, in words that fit the question, and then the one practical question that goes with it. '
  + 'A question about anything else is answered as usual. Never mention this check.)';

const LEAD = String.raw`^(?:(?:and|so|but|ok(?:ay)?|right|well|sorry|just|also|oh|by the way|then|thanks|thank you)[,.!]?\s+)*`;
/** "Do you know…", "can you tell me…", "what would you recommend?": about something else than the user's life. */
const ASKS_SOMETHING_ELSE_RE = /\b(?:do|did|would|can|could|will) you (?:know|think|believe|agree|recommend|suggest|say|mean|explain|tell|describe|see|understand|hear|remember|mind|like me|want me|need me)\b/i;
/** How they came to the other side is theirs to tell, unlike "did you hear that the price went up?". */
const HOW_THEY_CAME_RE = /\b(?:how|where|when) did you (?:first )?(?:hear|see)\b/i;
const YES_NO_RE = new RegExp(`${LEAD}(?:${[
  String.raw`(?:do|did|are|were|have|will|would) you\b`,
  // Without "you" as the one who does it: "Does anybody else drive the car?", "Does your partner work too?"
  String.raw`(?:do|does|did|is|are|was|were|has|have|will|would) (?:anyone|anybody|someone|somebody|your)\b`,
  // "Is there an injury we should know about?"
  String.raw`(?:is|are) there (?:an?|any|anything|something)\b.{0,40}\b(?:we|i) (?:should|need to|have to|ought to|must) (?:know|be aware)\b`,
  // "Is the course for your own child?"; "is there a space for your visitors?" asks about the place.
  String.raw`(?:is|are|was|were|will) (?!there\b).{2,40}\bfor your(?:self)?\b`,
  String.raw`(?:would|does|do|will|is|are) .{2,40}\b(?:work|okay|ok|fine|suit|suitable|important|a problem|an issue|enough) (?:for |with |to )?you\b`,
].join('|')})`, 'i');
const OPEN_RE = new RegExp(`${LEAD}(?:how many (?:people|of you)\\b|(?:what|why|when|where|who|how)\\b.*\\b(?:you|your)\\b)`, 'i');
const RESOLVER_TAIL_RE = /\s*\((?:follow-up to|referring to|rephrasing request):[\s\S]*\)\s*$/i;

/** "Do you need the parking space then?" right after "No, I never got a licence": a conclusion from what the user just said. */
const CONCLUSION_RE = /\bthen\s*\?*$/i;

/** The last sentence is the one that asks: "Thanks. Do you play an instrument?" */
const askedSentence = (question: string): string => question.replace(RESOLVER_TAIL_RE, '').trim().split(/(?<=[.!?])\s+/).filter(Boolean).pop() ?? '';

/**
 * The line for this question, or ''. `covered`: another line under the question already says what to write (small talk,
 * who is on the call, a verdict the code settled).
 */
export function ownLifeNote(input: { question: string | undefined; modeId: string | undefined; heard: boolean; covered?: boolean; conversation?: string }): string {
  if (!input.heard || input.modeId !== 'general' || input.covered || process.env.NATIVELY_OWN_LIFE_NOTE === '0') return '';
  const asked = askedSentence(String(input.question ?? ''));
  if (!asked || (ASKS_SOMETHING_ELSE_RE.test(asked) && !HOW_THEY_CAME_RE.test(asked))) return '';
  if (CONCLUSION_RE.test(asked) && /^\[ME\]:/m.test(String(input.conversation ?? ''))) return '';
  if (YES_NO_RE.test(asked)) return OWN_LIFE_YES_NO_NOTE;
  return OPEN_RE.test(asked) ? OWN_LIFE_OPEN_NOTE : '';
}
