// electron/llm/FollowUpResolver.ts
//
// Resolves a SHORT BARE follow-up in the live transcript ("And SQL?", "What
// about complexity?", "Why?", "How so?", "And that project?") into a full,
// answerable question + the answer type it should inherit from the prior turn.
//
// The transcript extractor already resolves demonstrative follow-ups that name a
// topic ("how is IT developed?" → project "Natively"). This resolver covers the
// HARDER bare fragments that carry almost no signal on their own and MUST inherit
// the prior question's subject/answer-type to route correctly — otherwise they
// fall through to general_meeting/unknown and (worse) can pull the wrong context.
//
// It is deterministic and fast (regex + light token reuse) — no LLM. It returns
// `resolved.confidence === 0` when the fragment is not a recognisable follow-up,
// so the caller keeps the extractor's original routing.

import { QUESTION_MARK, INTERROGATIVE_LEAD, IMPERATIVE_ASK, TASK_DIRECTIVE } from './questionShapes';
import type { AnswerType } from './AnswerPlanner';

export interface FollowUpContext {
  /** The latest (possibly bare) interviewer fragment, lowercased is fine. */
  latestQuestion: string;
  /** The previous INTERVIEWER question (the one this fragment riffs on). */
  previousQuestion?: string;
  /** The answer type the previous turn was planned as, if known. */
  previousAnswerType?: AnswerType;
  /** A project/entity already on the table (from the extractor's followUpTarget). */
  lastEntity?: string;
  /** A skill already on the table (e.g. "Python" from "rate your Python"). */
  lastSkill?: string;
}

export interface ResolvedFollowUp {
  resolvedQuestion: string;
  resolvedAnswerType?: AnswerType;
  resolvedEntity?: string;
  resolvedSkill?: string;
  confidence: number; // 0 = not a follow-up we can resolve
  reason: string;
}

const NONE: ResolvedFollowUp = { resolvedQuestion: '', confidence: 0, reason: 'not_a_followup' };

// ── Context-free bare follow-up handling (release 2026-06-07c) ──────────────
// A bare follow-up ("why?", "and?", "continue", "what about it?") that has NO
// resolvable prior context must NOT fall through to unknown/general (where the LLM
// can self-identify as "an AI assistant" or randomly dump the profile). Detect the
// bare-fragment shape deterministically; when the caller confirms there's no prior
// context, emit a safe, mode-appropriate CLARIFICATION request instead.

/** Pure bare-follow-up fragments that carry no standalone meaning. */
const BARE_FOLLOWUP_RE = /^(?:ok(?:ay)?,?\s*|so,?\s*|hmm,?\s*|right,?\s*|well,?\s*|and,?\s*|but,?\s*)*(?:why|why not|how so|how come|how|and|and\?|so|that|this|it|what about (?:it|that|this)|what about|continue|go on|carry on|keep going|tell me more|more|explain|expand|elaborate|can you (?:expand|elaborate|explain|go on)|go deeper|in more detail|then\??)[\s?.!]*$/i;

/**
 * Short "addend" phrases that request an enhancement to the prior answer — a code
 * example, a diagram, an analogy — rather than asking a new standalone question.
 * E.g. "with code?", "with a code example?", "with an example?", "show code?",
 * "include code?", "can you add code?", "with code please". These carry zero
 * standalone meaning and MUST be resolved against the prior answer in context.
 *
 * Guard: no stronger standalone cue ("write", "implement", "solve", etc.) so a
 * genuine "write code for X" does not accidentally match.
 */
const ADDEND_RE = /^(?:with|show|include|add|using|also\s+(?:show|add|include))\b[^.?!]{0,40}?\b(?:code(?:\s+(?:example|snippet|sample|for\s+that|for\s+it|please|too))?|example|snippet|an?\s+example|a\s+(?:code\s+)?(?:example|snippet))\s*[?.!]?\s*$/i;

export type FollowUpSurface = 'manual' | 'what_to_answer' | 'meeting' | 'lecture' | 'interview' | 'sales' | 'coding';

/**
 * Is `question` a bare follow-up fragment that cannot stand on its own? This is the
 * SHAPE test only — it does NOT decide whether prior context exists (the caller
 * knows that). Used to gate the context-free clarification fallback.
 */
export function isBareFollowUp(question: string): boolean {
  const q = lc(question);
  if (!q) return false;
  const words = q.replace(/[?.!,]/g, '').split(/\s+/).filter(Boolean);
  if (words.length > 6) return false; // a real, self-contained question
  return BARE_FOLLOWUP_RE.test(q) || ADDEND_RE.test(q);
}

// ── Refinement / editing follow-ups (task Phase 8, bug #3) ──────────────────────
// "make that shorter", "make it more confident", "remove the exaggeration", "give me
// the final spoken version", "shorten it", "rewrite that", "say it differently". These
// carry CONTENT WORDS (so they are NOT bare) but they OPERATE ON the prior answer — they
// make no sense without it. The manual path previously only injected conversation memory
// for BARE follow-ups, so these refinements dumped a fresh full answer (the real bug:
// "make that shorter" re-listed the whole profile). This detector lets the caller pull
// the prior turn for them too.
//
// Two shapes:
//  (a) "<edit verb> it/that/this …"  — operate on the referenced prior answer.
//  (b) a known standalone refinement ("shorten it", "the final version", "more confident").
const EDIT_VERB = '(?:make|keep|shorten|lengthen|expand|trim|cut|condense|tighten|rewrite|reword|rephrase|redo|simplify|soften|punch up|polish|clean up|fix|improve|remove|drop|delete|add|emphasi[sz]e|change|adjust|tweak|reduce|summari[sz]e|say|phrase|give me|turn (?:it|that|this) into)';
const REFINEMENT_RE = new RegExp(
  // (a) edit verb anywhere, with an "it/that/this/the <noun>" object or a comparative.
  `^(?:ok(?:ay)?,?\\s*|so,?\\s*|and,?\\s*|now,?\\s*|also,?\\s*)*${EDIT_VERB}\\b`,
  'i',
);
// Comparative/qualitative refinements that imply "than the prior answer".
// "in simple words" / "plain english" / "dumb it down" / "eli5" (2026-09-11, measured
// in a manual chain): after a correct "net 45 days" answer, "in simple words" was not a
// refinement, re-retrieved on its own three words, and the composer's absence framing
// announced that no payment-terms line was retrieved — one turn after quoting it.
const REFINEMENT_COMPARATIVE_RE = /\b(shorter|longer|briefer|tighter|punchier|simpler|clearer|more\s+\w+|less\s+\w+|the\s+(?:final|spoken|short|long|concise|polished|natural)\s+version|in\s+(?:one|two|three)\s+(?:line|lines|sentence|sentences)|as\s+bullets?|spoken version|final version|in\s+(?:simple|simpler|plain|easy|easier|layman'?s|everyday|normal)\s+(?:words|terms|english|language)|dumb(?:ed)?\s+(?:it|that|this)?\s*down|eli5|like\s+i'?m\s+(?:five|5)|simply\s+put|in\s+a\s+nutshell|tl;?dr|one[- ]liner|as\s+a\s+(?:one[- ]liner|headline|tweet))\b/i;
// Must reference the PRIOR ANSWER — a demonstrative pronoun, OR "the <answer-noun>" from a
// small allowlist of things an answer IS (NOT a generic "the <any noun>", which would treat
// a brand-new imperative like "add caching to the payment service" or "fix the bug in the
// auth handler" as a refinement — code-review HIGH 2026-06-15). A comparative edit also
// qualifies (it inherently means "vs the previous answer").
const PRIOR_PRONOUN_RE = /\b(it|that|this|those|them)\b/i;
const PRIOR_NOUN_RE = /\bthe\s+(answer|response|reply|intro|introduction|version|wording|phrasing|tone|exaggeration|claim|sentence|paragraph|opening|closing|ending|last\s+(?:line|part|bit|sentence)|first\s+(?:line|part|bit|sentence)|part|bit|pitch|summary|bullet|bullets|list|story|hook|point|points|wording)\b/i;
// A demonstrative that is the DETERMINER of the meeting or its material ("this
// meeting", "that call", "this slide") names a new subject, not the prior
// answer (2026-10-15): typed "Summarize the key decisions from this meeting so
// far" counted "this" as the prior answer, was anchored as a rephrasing of the
// last question heard ("did the SRE reqs get approved?"), and the user got that
// answer again instead of a summary.
const NEW_SUBJECT_DEMONSTRATIVE_RE = /\b(?:this|that|these|those)\s+(?:meeting|call|conversation|discussion|session|transcript|interview|lecture|class|chat|thread|document|doc|file|deck|slide|page|screen|email|agenda|week|month|quarter|year|morning|afternoon)s?\b/gi;
const refersPrior = (q: string): boolean => PRIOR_PRONOUN_RE.test(q.replace(NEW_SUBJECT_DEMONSTRATIVE_RE, ' ')) || PRIOR_NOUN_RE.test(q);

/**
 * A request that names WHAT to work on is a new request, not an edit of the previous answer (2026-12-18).
 * "Give me the short version of the Bradford plan", typed after an answer about the study's limits, was read as a
 * refinement ("give me" + "short version"): it went out as a request to rephrase the previous answer, with a notice
 * to give that reply again in half the words, and the user got the limits again, shorter, and nothing about
 * Bradford (2 of 2 recordings; the same for "give me the short version of my notes"). "List the limits as bullets"
 * and "more on the funding please" came back with the previous question answered alongside (4 of 4).
 * Read as naming its own object, when nothing in it points back ("it", "that", "the answer", "the last sentence"):
 *   - "more on / about <something>";
 *   - summarise / list / explain / describe / give me / write / draft / tell me / show me / name / outline, and then
 *     "... of <something>" ("the short version of my notes", "more examples of Python projects"), or an object that
 *     is not a word for the answer itself ("the study", "my projects", "three questions", "a shorter name").
 * "Give me a shorter version", "give me more examples", "summarise in two sentences", "list them as bullets", "make
 * the intro punchier" stay edits of the previous answer. NATIVELY_REFINEMENT_OWN_OBJECT=0 turns this off.
 * This is the wide reading, used by the live resolver. isRefinementFollowUp uses refinementNamesItsObject below.
 */
const ANSWER_WORD_RE = /^(?:answer|response|reply|intro|introduction|version|wording|phrasing|tone|claim|sentences?|paragraphs?|opening|closing|ending|lines?|part|bit|pitch|summary|bullets?|list|story|hook|points?|ones?|take|variant|option|draft|examples?|details?|one-liner|above|rest|same|more|less|shorter|longer|simpler|clearer|briefer|better|another|again|differently|please)$/i;
const OBJECT_VERB_RE = /^(?:(?:ok(?:ay)?|so|and|now|also|please)\s+)*(?:summari[sz]e|list|explain|describe|give me|write|draft|tell me|show me|name|outline)\s+(.*)$/i;
const SHAPE_PHRASE_RE = /\b(?:in\s+(?:one|two|three|four|five|\d+|a few|a couple of)\s+(?:lines?|sentences?|words?|bullets?|points?|paragraphs?)|as\s+(?:a\s+)?(?:bullets?|bullet points?|list|table|one[- ]liner)|more\s+(?:simply|briefly|clearly|formally|casually|politely|concisely)|in\s+(?:simple|plain|simpler|plainer)\s+(?:words|terms|english|language)|briefly|quickly|simply|please)\b/gi;
const PEOPLE_THEM_RE = /\b(?:ask|tell|to|for|with|send|email|give|show)\s+them\b/gi;
/**
 * "The claim rules" is not "the claim" (2026-12-18). PRIOR_NOUN_RE reads "the <answer word>" as a pointer at the
 * previous answer ("soften the claim", "make the intro punchier"). When that word is the first half of a compound
 * ("the claim rules", "the list price", "the response time", "the opening hours", "the pitch deck") the request names
 * a thing of its own. On a support call the agent typed "give me the claim rules in two sentences" after a question
 * about the payout: it went out as a request to rephrase the payout answer, and both recorded answers gave the payout
 * again instead of the rules.
 * The pointer stands when the answer word ends the request or is followed by an edit word: a preposition, a pronoun,
 * a comparative ("punchier"), an adverb ("again", "simply"). Only a plain following word makes a compound.
 * NATIVELY_PRIOR_NOUN_COMPOUND=0 turns this off.
 */
const PRIOR_NOUN_G_RE = new RegExp(PRIOR_NOUN_RE.source, 'gi');
const AFTER_ANSWER_WORD_KEEPS_POINTER_RE = /^(?:a|an|the|bit|little|lot|more|less|much|too|so|as|in|into|to|with|for|about|on|of|from|at|by|like|than|over|under|after|before|without|and|but|or|if|when|please|pls|again|now|out|up|down|is|was|are|be|sound|sounds|feel|feels|read|reads|first|last|instead|here|there|though|thanks|i|you|he|she|we|they|it|that|this|those|them|which|who|one|two|three|four|five|\d+)$/;
const ER_NOUN_RE = /^(?:number|order|offer|owner|paper|letter|header|footer|counter|user|server|customer|manager|folder|filter|tracker|timer|partner|buyer|driver|cover|provider|supplier|carrier|member)s?$/;
export function pointsAtAnswerNoun(q: string): boolean {
  if (process.env.NATIVELY_PRIOR_NOUN_COMPOUND === '0') return PRIOR_NOUN_RE.test(q);
  for (const m of q.matchAll(PRIOR_NOUN_G_RE)) {
    const next = q.slice((m.index ?? 0) + m[0].length).trim().split(/\s+/)[0] ?? '';
    if (!next || AFTER_ANSWER_WORD_KEEPS_POINTER_RE.test(next)) return true;
    if (ER_NOUN_RE.test(next)) continue;
    if (/(?:er|ly)$/.test(next)) return true;
  }
  return false;
}
export function requestNamesItsObject(question: string): boolean {
  if (process.env.NATIVELY_REFINEMENT_OWN_OBJECT === '0') return false;
  const q = lc(question).replace(/[?.!,]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!q) return false;
  // A pointer back wins: the request is about the previous answer whatever else it names.
  if (PRIOR_PRONOUN_RE.test(q.replace(NEW_SUBJECT_DEMONSTRATIVE_RE, ' ').replace(PEOPLE_THEM_RE, ' ')) || pointsAtAnswerNoun(q)) return false;
  if (/^(?:(?:ok(?:ay)?|so|and|now|also|please)\s+)*(?:a bit |some |any )?more\s+(?:(?:detail|details|info|information|context|background)\s+)?(?:on|about)\s+\S/.test(q)) return true;
  const m = q.match(OBJECT_VERB_RE);
  if (!m) return false;
  if (/\bof\s+(?:(?:my|our|their|his|her|the|an?|your|all)\s+)?[a-z0-9]/.test(m[1])) return true;
  const object = m[1].replace(SHAPE_PHRASE_RE, ' ').replace(/\s+/g, ' ').trim().split(/\s+(?:for|to|about|on|in|with|from|as|so)\s+/)[0].trim();
  if (!object) return false;
  const words = object.split(' ');
  if (ANSWER_WORD_RE.test(words[words.length - 1])) return false;
  return words.length >= 2 && /^(?:my|our|their|his|her|the|an?|your|all|what|how|why|who|\d+|one|two|three|four|five|six|some|every|each)$/.test(words[0]);
}

/**
 * The part of requestNamesItsObject that takes a request OUT of the refinement class. Narrower on purpose: a request
 * with "more", "another" or the like ("more on the funding", "give me more examples of Python projects") is relative
 * to what was already said, and the manual chat window sends the previous answer to the model only for a message
 * read as a follow-up or a refinement. Those stay refinements here; the live resolver, whose request always carries
 * the conversation, still sends them as typed (conversation-state.ts, namesItsOwnSubject).
 */
const RELATIVE_QUANTITY_RE = /\b(?:more|less|fewer|another|other|else|additional|further|extra)\b/i;
export function refinementNamesItsObject(question: string): boolean {
  return requestNamesItsObject(question) && !RELATIVE_QUANTITY_RE.test(lc(question));
}

/**
 * A short QUESTION whose comparative belongs to a thing (2026-12-18): "What about more users?", "Are there more
 * fees?", "Is a longer contract possible?", "Do you support more locations?". Any message of five words or fewer
 * with "more / less / shorter / longer / simpler / clearer" counts as a refinement ("shorter please", "more
 * confident"), so on a sales call "What about more users?", heard after a question about integrations, went out as a
 * request to rephrase the integrations answer, and the reply led with the integrations again in 7 of 12 replays (0 of
 * 12 sent as heard). Harm was measured on that one question; three others with the same mark were answered on their
 * own subject 36 of 36 times, so the mark does not always mislead.
 * Read only inside a question frame (is there, do you, any, can we, what about, a wh-word ...), with nothing that
 * points back, and only when the word after the comparative is a thing: not a manner ("more concise", "more
 * simply") and not a word for the answer itself ("more detail", "a shorter version", "a simpler way").
 * "Can you be more specific?", "Could you be more concise?", "Shorter please", "More examples please" and "Can you
 * say that more simply?" are not matched. NATIVELY_COMPARATIVE_THING=0 turns this off.
 *
 * Used ONLY by the live resolver, and there only for a question HEARD from the other side (resolveReference,
 * opts.heard). isRefinementFollowUp does not read it: the manual chat window sends the previous answer only for a
 * message read as a refinement, and a typed "any more ideas?" or "how about less jargon?" is one.
 */
const QUESTION_FRAME_RE = /^(?:(?:ok(?:ay)?|so|and|but|now|also|sorry)\s+)*(?:(?:is|are|was|were) there|is (?:a|an|the|more|less|fewer)|(?:do|does|did) (?:you|we|they|it|i)|(?:have|has) (?:you|we|they|it)|any|got|need|(?:can|could|may|should|shall|will|would) (?:we|i|they)|(?:how|what) about|what|which|who|when|where|why|how)\b/;
const MANNER_OR_ANSWER_WORD = '(?:confident|concise|formal|casual|detailed|specific|concrete|natural|polished|direct|positive|professional|technical|friendly|assertive|humble|energetic|enthusiastic|polite|simple|clear|brief|precise|punchy|human|conversational|structured|persuasive|neutral|serious|relaxed|warm|firm|diplomatic|general|generic|specifically|simply|briefly|clearly|formally|casually|politely|concisely|slowly|detail|details|examples?|context|info|information|background|depth|like|of|or|and|than|but|please|then|now|version|answer|response|reply|one|ones|summary|wording|phrasing|tone|words|terms|language|english|sentences?|way|ways|explanation|take|option|options)';
const COMPARATIVE_THING_RE = new RegExp(`\\b(?:more|less|fewer|shorter|longer|briefer|tighter|punchier|simpler|clearer)\\s+(?!${MANNER_OR_ANSWER_WORD}\\b)[a-z][a-z'’-]*`);
export function comparativeNamesAThing(question: string): boolean {
  if (process.env.NATIVELY_COMPARATIVE_THING === '0') return false;
  const q = lc(question).replace(/[?.!,]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!q || !QUESTION_FRAME_RE.test(q)) return false;
  if (PRIOR_PRONOUN_RE.test(q.replace(NEW_SUBJECT_DEMONSTRATIVE_RE, ' ')) || PRIOR_NOUN_RE.test(q)) return false;
  // 'longer terms', 'shorter terms' are contract terms; 'in simpler terms' is a way of speaking.
  return COMPARATIVE_THING_RE.test(q) || /\b(?:longer|shorter)\s+terms?\b/.test(q);
}

/**
 * Is `question` a REFINEMENT/editing follow-up that operates on the prior answer
 * ("make that shorter", "remove the exaggeration", "give me the final spoken version")?
 * SHAPE test only (the caller confirms a prior turn exists). Bounded to short messages
 * so a long, self-contained instruction is never mistaken for a refinement.
 */
export function isRefinementFollowUp(question: string): boolean {
  const q = lc(question);
  if (!q) return false;
  const words = q.replace(/[?.!,]/g, '').split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > 9) return false;
  if (refinementNamesItsObject(q)) return false;
  const hasEditVerb = REFINEMENT_RE.test(q);
  const hasComparative = REFINEMENT_COMPARATIVE_RE.test(q);
  // A refinement is: an edit verb that refers to the prior answer, OR a comparative/
  // version request (which inherently means "vs the previous answer").
  if (hasEditVerb && (refersPrior(q) || hasComparative)) return true;
  if (hasComparative && refersPrior(q)) return true;
  // Standalone comparative with no object but clearly relative ("shorter please",
  // "more confident", "the final version").
  if (hasComparative && words.length <= 5) return true;
  return false;
}

/**
 * A follow-up that should resolve against this session's prior turn — either a bare
 * fragment ("why?", "continue") OR a refinement/edit ("make that shorter"). Convenience
 * union for the manual conversation-memory gate.
 */
export function isSameSessionFollowUp(question: string): boolean {
  return isBareFollowUp(question) || isRefinementFollowUp(question);
}

/**
 * A safe, mode-appropriate clarification for a bare follow-up with NO resolvable
 * prior context. NEVER says "I'm Natively / an AI assistant", never dumps profile,
 * never refuses — it asks for the missing topic. Deterministic; no LLM.
 */
export function buildContextFreeClarification(surface?: FollowUpSurface): string {
  switch (surface) {
    case 'what_to_answer':
      return 'I need the previous question or topic to answer that — what was just asked?';
    case 'meeting':
      return "I don't have enough prior meeting context to resolve that follow-up — which point do you mean?";
    case 'lecture':
      return 'Which part of the lecture should I expand on?';
    case 'sales':
      return 'Which point should I expand on — the objection, the pricing, or something else?';
    case 'interview':
      return 'Could you clarify which question you want me to answer?';
    case 'coding':
      return 'Which part of the problem or solution should I expand on?';
    case 'manual':
    default:
      return 'Can you clarify what you want me to explain?';
  }
}

/**
 * Resolve a follow-up, returning a CLARIFICATION when it's a bare fragment with no
 * usable prior context. This is the caller-facing wrapper around `resolveFollowUp`:
 *   1. Try the normal single-prior-turn resolution.
 *   2. If that fails AND the fragment is bare AND there's no prior context, return a
 *      `context_free_clarification` result (confidence 1, a safe clarification text).
 *   3. Otherwise return NONE (caller keeps the extractor's routing).
 *
 * `hasPriorContext` is whatever the caller can establish: a previous interviewer
 * question, a last entity/skill, or a session-memory hit. When true we never emit a
 * clarification (the normal resolver already had its chance).
 */
export function resolveFollowUpOrClarify(
  ctx: FollowUpContext & { surface?: FollowUpSurface; hasPriorContext?: boolean },
): ResolvedFollowUp & { isClarification?: boolean; clarificationText?: string } {
  const normal = resolveFollowUp(ctx);
  const hasPrior = ctx.hasPriorContext
    || !!lc(ctx.previousQuestion)
    || !!ctx.lastEntity
    || !!ctx.lastSkill;
  // A HIGH-confidence resolution (>=0.7) always wins — it found a concrete answer.
  if (normal.confidence >= 0.7) return normal;
  // No prior context + a bare fragment → clarify, even if the resolver produced a
  // LOW-confidence guess (e.g. "what about data?" → a weak skill topic-shift). With
  // nothing to anchor to, a clarification is safer than a guessed topic.
  if (isBareFollowUp(ctx.latestQuestion) && !hasPrior) {
    const clarificationText = buildContextFreeClarification(ctx.surface);
    return {
      resolvedQuestion: clarificationText,
      resolvedAnswerType: 'unknown_answer',
      confidence: 1,
      reason: 'context_free_clarification',
      isClarification: true,
      clarificationText,
    };
  }
  // Otherwise keep whatever the normal resolver produced (a low-confidence guess WITH
  // prior context, or NONE).
  return normal;
}

const EXPAND_RE = /^(?:ok(?:ay)?,?\s*|so,?\s*|hmm,?\s*|right,?\s*)*(?:why|how so|how come|can you (?:expand|elaborate|go deeper)|expand|elaborate|tell me more|go on|continue|in more detail)\b[\s?.!]*$/i;
// "and <skill>?" / "what about <skill>?" — a topic shift to a new skill/tech.
// "And what about the rest?" is one lead: read as "and" + "what about the rest", the question sent was
// "What is your experience with what about the rest?" (2026-12-25).
const TOPIC_SHIFT_RE = /\b(?:(?:and\s+)?(?:what about|how about|what's your)|and your|and)\s+([a-z0-9+#.\- ]{2,30}?)\s*\??$/i;

// Skill/tech tokens we recognise inside a topic-shift fragment.
const SKILL_TOKEN_RE = /\b(python|sql|java(?:script)?|typescript|react|node(?:\.?js)?|c\+\+|go(?:lang)?|rust|aws|gcp|azure|docker|kubernetes|graphql|rest|fastapi|django|flask|spring|pandas|numpy|spark|hadoop|tableau|power\s?bi|excel|tensorflow|pytorch|coding|backend|frontend|full[\s-]?stack|data|analytics|databases?|dashboards?|machine learning|ml|statistics?)\b/i;

const lc = (s?: string) => (s || '').trim().toLowerCase();

/** Did the previous turn establish a skill rating / skill experience subject? */
function prevWasSkill(ctx: FollowUpContext): boolean {
  const t = lc(ctx.previousQuestion);
  return ctx.previousAnswerType === 'skill_experience_answer'
    || ctx.previousAnswerType === 'skills_answer'
    || /\b(rate|out of (?:10|ten)|how (?:good|comfortable|proficient)|have you used|experience with|how have you used)\b/.test(t);
}
function prevWasCoding(ctx: FollowUpContext): boolean {
  // "When do we implement the new CRM?" asks for a date; no code was written that "Why?" could be about.
  if (/^(?:(?:and|so|ok(?:ay)?),?\s+)?(?:when|who|how soon)\b/.test(lc(ctx.previousQuestion))) return false;
  return ctx.previousAnswerType === 'coding_question_answer' || ctx.previousAnswerType === 'dsa_question_answer'
    || /\b(?:write (?:code|a|the)|two sum|binary search|palindrome|leetcode)\b|(?:^|[,.:;!]\s*|\b(?:please|you|to|now|let's|just|and|then)\s+)(?:solve|implement|reverse)\b/.test(lc(ctx.previousQuestion));
}
function prevWasProject(ctx: FollowUpContext): boolean {
  return ctx.previousAnswerType === 'project_answer' || ctx.previousAnswerType === 'project_followup_answer'
    || !!ctx.lastEntity || /\bproject|built|developed|natively\b/.test(lc(ctx.previousQuestion));
}
function prevWasJdFit(ctx: FollowUpContext): boolean {
  return ctx.previousAnswerType === 'jd_fit_answer' || /\bfit|hire|role|why (?:this|you)|data analyst\b/.test(lc(ctx.previousQuestion));
}
function prevWasTechnicalConcept(ctx: FollowUpContext): boolean {
  return ctx.previousAnswerType === 'technical_concept_answer'
    || ctx.previousAnswerType === 'system_design_answer'
    || ctx.previousAnswerType === 'debugging_question_answer'
    || /\b(explain|what is|how does|difference between|bfs|dfs|deadlock|complexity|rest|graphql|index)\b/.test(lc(ctx.previousQuestion));
}

// A project DRILL-IN: a short fragment that asks HOW/WHY/WHAT about a project
// already on the table ("how is it developed?", "how was it built?", "that
// project?", "what stack?", "your role?"). Resolves to project_followup on the
// resolved entity (the prior turn's project).
const PROJECT_DRILLIN_RE = /^(?:ok(?:ay)?,?\s*|so,?\s*|and,?\s*)*(?:how (?:is|was|are|were) (?:it|that|this)|how (?:is|was) (?:it|that) (?:developed|built|made|designed|implemented)|that project|the project|what (?:stack|backend|database|tech)|your role|why did you build|how did you (?:build|make|optimi[sz]e))\b/i;

export function resolveFollowUp(ctx: FollowUpContext): ResolvedFollowUp {
  const q = lc(ctx.latestQuestion);
  if (!q) return NONE;

  // ── NARROWING REFINEMENTS & CORRECTIONS (WTA audit F2, 2026-08-18) ────────
  // "I mean specifically consumer groups." / "And specifically the rebalancing
  // problem?" narrow the PREVIOUS question to a sub-topic; "Sorry, I mean
  // Kafka." corrects an entity in it. Neither shape matched any rule below, so
  // the resolver returned NONE and IntelligenceEngine's 0.7 apply gate dropped
  // the turn (and any SessionMemory-recalled entity) on the floor. These run
  // BEFORE the 8-word cap because the anchoring markers ("specifically",
  // "sorry, I mean") are explicit enough to stay precise on longer turns; they
  // carry their own 14-word cap. Synthesis is deliberately mechanical — the
  // previous question is restated with the focus attached — so the rewrite
  // never fabricates content.
  {
    const raw = (ctx.latestQuestion || '').trim();
    const refWords = raw.split(/\s+/).filter(Boolean).length;
    const prevRaw = (ctx.previousQuestion || '').trim();
    const NARROW_RE = /^(?:(?:and|but|so|okay|ok|sorry|yes|no)[,.!]?\s+)*(?:i\s+meant?\s+)?(?:(?:more\s+)?specifically|in\s+particular|particularly)[,]?\s+(?:about\s+)?(.+?)[?.!\s]*$/i;
    const CORRECTION_RE = /^(?:(?:sorry|no|actually|wait)[,.!]?\s+)+i\s+meant?\s+(.+?)[?.!\s]*$/i;
    if (refWords <= 14) {
      const narrow = raw.match(NARROW_RE);
      if (narrow && narrow[1]) {
        const focus = narrow[1].trim();
        if (prevRaw) {
          return {
            resolvedQuestion: `${prevRaw.replace(/[?.!\s]+$/, '')} — specifically, ${focus}?`,
            resolvedAnswerType: ctx.previousAnswerType,
            resolvedEntity: ctx.lastEntity,
            confidence: 0.75,
            reason: 'narrowing_refinement',
          };
        }
        if (ctx.lastEntity) {
          return {
            resolvedQuestion: `Tell me more about ${ctx.lastEntity} — specifically, ${focus}.`,
            resolvedAnswerType: ctx.previousAnswerType,
            resolvedEntity: ctx.lastEntity,
            confidence: 0.7,
            reason: 'narrowing_refinement_entity',
          };
        }
      }
      const corr = raw.match(CORRECTION_RE);
      if (corr && corr[1] && prevRaw) {
        const focus = corr[1].trim();
        // One name for another: "Sorry, I meant the invoice" after "Did Anna send the contract to Peter?" made
        // "...the contract to the invoice?" (2026-12-25).
        const isDate = (word: string): boolean => /^(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|january|february|march|april|may|june|july|august|september|october|november|december)$/i.test(word);
        if (/^[A-Z][\w+#.]*(?:\s+[A-Z][\w+#.]*)?$/.test(focus) || focus.replace(SKILL_TOKEN_RE, '') === '') {
          // Swap the LAST non-sentence-initial proper-noun-ish token of the
          // previous question for the corrected one ("Why did you choose
          // Redis?" + "Kafka" → "Why did you choose Kafka?").
          let swapTarget: string | null = null;
          const properRe = /\b[A-Z][A-Za-z0-9+#.]*\b/g;
          let m: RegExpExecArray | null;
          while ((m = properRe.exec(prevRaw)) !== null) {
            if (m.index > 0 && isDate(m[0]) === isDate(focus)) swapTarget = m[0];
          }
          if (swapTarget) {
            const lastIdx = prevRaw.lastIndexOf(swapTarget);
            const swapped = prevRaw.slice(0, lastIdx) + focus + prevRaw.slice(lastIdx + swapTarget.length);
            return {
              resolvedQuestion: swapped,
              resolvedAnswerType: ctx.previousAnswerType,
              resolvedEntity: focus,
              confidence: 0.75,
              reason: 'correction_entity_swap',
            };
          }
        }
        return {
          resolvedQuestion: `${prevRaw.replace(/[?.!\s]+$/, '')} — I mean ${focus}?`,
          resolvedAnswerType: ctx.previousAnswerType,
          resolvedEntity: ctx.lastEntity,
          confidence: 0.7,
          reason: 'correction_no_swap',
        };
      }
    }
  }

  // Long, self-contained questions are not bare follow-ups.
  const wordCount = q.split(/\s+/).filter(Boolean).length;
  if (wordCount > 8) return NONE;

  // 1. TOPIC SHIFT to a new skill/tech: "And SQL?", "what about Python?".
  const shift = q.match(TOPIC_SHIFT_RE);
  if (shift) {
    const skillRaw = shift[1].trim();
    // "And what about the backend?" is about theirs, not about a skill of the user's.
    const isTheirs = /^(?:the|our|your|that|this|these|those|his|her|their|its)\b/.test(skillRaw);
    const skillMatch = isTheirs ? null : skillRaw.match(SKILL_TOKEN_RE);
    if (skillMatch && prevWasSkill(ctx)) {
      const skill = skillMatch[0];
      // WTA audit fix (wta_skill_054, 2026-08-18): keep the FULL shifted
      // phrase — "and Python frameworks?" must resolve to "…Python
      // frameworks", not collapse to the bare recognised token "python"
      // (which silently broadens the question and answers the wrong thing).
      // Re-match on the RAW question so entity casing survives into the
      // rewrite; the cascade otherwise operates on the lowercased copy.
      const rawShift = (ctx.latestQuestion || '').trim().match(TOPIC_SHIFT_RE);
      // "What's your experience with AWS Lambda?" matches the shift too ("what's your" + "experience with AWS
      // Lambda"): the phrase is the thing, not "experience with" it, or the rewrite says "What is your experience
      // with experience with AWS Lambda?" (live 2026-11-27).
      const phrase = (rawShift ? rawShift[1] : skillRaw).trim().replace(/[?.!,\s]+$/, '')
        .replace(/^(?:(?:hands-on |real |any |much )?(?:experience|background|exposure)\s+(?:with|in|using|on)\s+)/i, '');
      // Inherit the EXACT prior framing (rating vs experience) with the new skill.
      const wasRating = /\brate|out of (?:10|ten)|scale\b/.test(lc(ctx.previousQuestion));
      return {
        resolvedQuestion: wasRating ? `Rate your ${phrase} skills out of 10.` : `What is your experience with ${phrase}?`,
        resolvedAnswerType: 'skill_experience_answer',
        resolvedSkill: skill,
        confidence: 0.9,
        reason: 'topic_shift_skill',
      };
    }
    // "what about data?" after a JD-fit/role discussion → still a fit question.
    if (!isTheirs && /\b(data|analytics|stakeholders?|metrics?)\b/.test(skillRaw) && prevWasJdFit(ctx)) {
      return {
        resolvedQuestion: `How does my ${skillRaw} experience fit this role?`,
        resolvedAnswerType: 'jd_fit_answer',
        confidence: 0.7,
        reason: 'topic_shift_jdfit',
      };
    }
    // "what about <skill>?" with a recognised skill but unclear prior → skill experience.
    if (skillMatch) {
      return {
        resolvedQuestion: `What is your experience with ${skillMatch[0]}?`,
        resolvedAnswerType: 'skill_experience_answer',
        resolvedSkill: skillMatch[0],
        confidence: 0.6,
        reason: 'topic_shift_skill_weak',
      };
    }
  }

  // 1b. PROJECT DRILL-IN: "how is it developed?", "that project?", "what stack?",
  //     "your role?" — about the project already on the table.
  if (PROJECT_DRILLIN_RE.test(q) && (ctx.lastEntity || prevWasProject(ctx))) {
    // WTA audit fix (wta_project_041, 2026-08-18): when no entity resolved,
    // a SPECIFIC drill-in ("What tech stack did you use there?") must keep
    // its own words — the value of this rule is the project_followup type
    // inheritance, and the old canned replacement ("Can you go deeper on
    // that project?") threw away the actual ask. Only a truly bare fragment
    // (≤3 words, e.g. "That project?") still expands to the generic rewrite.
    const rawDrillin = (ctx.latestQuestion || '').trim();
    const drillinWords = rawDrillin.split(/\s+/).filter(Boolean).length;
    return {
      resolvedQuestion: ctx.lastEntity
        ? `${rawDrillin.replace(/\b(it|that|this)\b/i, ctx.lastEntity).trim()}`.replace(/\?*$/, '?')
        : drillinWords >= 4
          ? rawDrillin.replace(/\?*$/, '?')
          : 'Can you go deeper on that project?',
      resolvedAnswerType: 'project_followup_answer',
      resolvedEntity: ctx.lastEntity,
      confidence: 0.85,
      reason: 'project_drillin',
    };
  }

  // 2. EXPAND on the prior answer: "Why?", "How so?", "Can you expand?".
  if (EXPAND_RE.test(q)) {
    // "Why?" after "We are going to hire two people in March." asks about that, not why the user fits the role.
    const before = (ctx.previousQuestion || '').trim();
    if (before && !(QUESTION_MARK.test(before) || INTERROGATIVE_LEAD.test(before) || IMPERATIVE_ASK.test(before) || TASK_DIRECTIVE.test(before))) return NONE;
    if (prevWasCoding(ctx)) {
      // "what about complexity?" / "why?" after a coding answer → coding/technical
      // follow-up, profile STILL forbidden.
      const aboutComplexity = /\bcomplexity\b/.test(q);
      return {
        resolvedQuestion: aboutComplexity
          ? `What is the time and space complexity of the previous solution?`
          : `Can you explain the previous solution in more detail?`,
        resolvedAnswerType: 'technical_concept_answer',
        confidence: 0.8,
        reason: 'expand_coding',
      };
    }
    if (prevWasProject(ctx)) {
      return {
        resolvedQuestion: ctx.lastEntity
          ? `Can you expand on ${ctx.lastEntity}?`
          : `Can you expand on that project?`,
        resolvedAnswerType: 'project_followup_answer',
        resolvedEntity: ctx.lastEntity,
        confidence: 0.75,
        reason: 'expand_project',
      };
    }
    if (prevWasJdFit(ctx)) {
      return { resolvedQuestion: `Can you expand on why you fit this role?`, resolvedAnswerType: 'jd_fit_answer', confidence: 0.7, reason: 'expand_jdfit' };
    }
    if (prevWasTechnicalConcept(ctx)) {
      // "Explain BFS." → "How so?" / "Why?" — expand the CONCEPT, profile still
      // forbidden. Use the prior question as the topic.
      return {
        resolvedQuestion: ctx.previousQuestion ? `Can you explain that in more detail: ${ctx.previousQuestion}` : 'Can you explain that in more detail?',
        resolvedAnswerType: 'technical_concept_answer',
        confidence: 0.7,
        reason: 'expand_technical',
      };
    }
    if (ctx.previousAnswerType) {
      return { resolvedQuestion: ctx.previousQuestion ? `Can you expand on: ${ctx.previousQuestion}` : `Can you expand on that?`, resolvedAnswerType: ctx.previousAnswerType, confidence: 0.6, reason: 'expand_inherit' };
    }
  }

  // 3. "what about complexity?" without an EXPAND lead but after coding.
  if (/\bcomplexity\b(?!\s+of\s+(?:your|our|their|the\s+(?:team|project|role|company|system))\b)/.test(q) && prevWasCoding(ctx)) {
    return { resolvedQuestion: `What is the time and space complexity of the previous solution?`, resolvedAnswerType: 'technical_concept_answer', confidence: 0.8, reason: 'complexity_followup' };
  }

  // 4. "where?" / "where have you used it?" after a SKILL/experience probe — asks for
  //    concrete experience evidence for the skill on the table.
  if (/^(?:and\s+)?where\b[\s?.!]*$|^where have (?:you|i) used (?:it|that|this)\b/.test(q) && (prevWasSkill(ctx) || ctx.lastSkill || prevWasProject(ctx))) {
    const skill = ctx.lastSkill;
    return {
      resolvedQuestion: skill ? `Where have you used ${skill}?` : `Where have you applied that?`,
      resolvedAnswerType: 'skill_experience_answer',
      resolvedSkill: skill,
      confidence: 0.8,
      reason: 'where_skill_evidence',
    };
  }

  // 5. "how are you improving it?" / "how do you improve that?" after a weakness /
  //    behavioral turn — continues the behavioral story (self-improvement).
  //    Only when it is about "it": "How do you work under pressure?" is a question of its own (2026-12-25).
  if (/^how (?:are|do) (?:you|i) (?:improv|work|address|fix|develop|get(?:ting)? better)\w*(?:\s+(?:on|at|with|to improve))?(?:\s+(?:it|that|this|them|those))?(?:\s+(?:now|today|currently|these days|at the moment|then))?[\s?.!]*$/.test(q)
    && (ctx.previousAnswerType === 'behavioral_interview_answer'
        || /\b(weakness|struggle|challenge|difficult|conflict|fail)\b/.test(lc(ctx.previousQuestion)))) {
    return {
      resolvedQuestion: `How are you improving on that?`,
      resolvedAnswerType: 'behavioral_interview_answer',
      confidence: 0.75,
      reason: 'behavioral_improvement_followup',
    };
  }

  return NONE;
}
