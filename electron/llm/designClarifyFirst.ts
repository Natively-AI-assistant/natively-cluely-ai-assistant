// electron/llm/designClarifyFirst.ts
//
// TECHNICAL INTERVIEW, AN OPEN DESIGN QUESTION (2026-12-17).
//
// The owner's decision for Technical Interview (2026-12-16): when the interviewer's problem is unclear, Natively shows
// the questions to ask, the user reads them aloud, and the full answer follows once the interviewer has replied. That
// worked for coding problems. For "Okay. Now design a rate limiter." it did not: 0 of 6 recorded answers asked
// anything. The request told the model three ways not to: the diagram contract ("Do not stop to ask a clarifying
// question first", "A fenced mermaid block is required output"), the mode text ("For system design, cover
// assumptions..."), and the clarify-first note, which is attached to the coding contracts only. Rewording did not
// help (0 of 8 with the no-ask line removed, 0 of 8 with the clarify-first note added, 4 of 8 with both, each of the
// four still drawing the diagram).
//
// So the case is decided here, in code:
//   1. A heard design prompt that states no requirement gets no diagram contract and one note under the question.
//      Replayed on the recorded request: 8 of 8 answers were the questions and nothing else.
//   2. The engine remembers that the shown answer was the questions. What the interviewer says after them is the
//      reply: that turn is tied back to the design question and gets the diagram contract and the full design.
// The reply rule follows the coding flow as reviewed on 2026-12-17 (codingFollowup.isClarificationReply): only the
// interviewer's speech after the questions reached the screen counts, so a second press with nothing said since is
// not a reply. "It's up to you" is one: the design then comes with its assumptions stated.
//
// Pure, no platform branch: the same on macOS and Windows. NATIVELY_DESIGN_CLARIFY_FIRST=0 switches it off.

export const DESIGN_CLARIFY_MODE = 'technical-interview';
export const DESIGN_CLARIFY_WINDOW_MS = 3 * 60 * 1000;
export const designClarifyFirstOn = (): boolean => process.env.NATIVELY_DESIGN_CLARIFY_FIRST !== '0';

// "Design a rate limiter." / "Okay, now design a URL shortener." / "How would you design the news feed?" /
// "Let's architect a chat service." The verb has to be an ask for a NEW design: "how did you design the refunds
// service?", "walk me through the design" and "what design patterns do you use?" are about something that exists.
const DESIGN_ASK_RE = /^(?:(?:okay|ok|so|now|then|next|alright|all right|right|great|good|cool|and|please|well)[,.!]?\s+)*(?:(?:let'?s|let us|can you|could you|would you|how would you|how do you|how might you|how would we|i(?:'d| would) like you to|i want you to|go ahead and|try to|we(?:'d| would) like you to)\s+)?(?:design|architect)\s+(?:me\s+|us\s+)?(?:a|an|the|our)\s+[a-z]/i;
// Anything that already states what the design has to do: a number, a scope, a constraint.
const STATED_REQUIREMENT_RE = /\d|\b(?:hundred|thousand|million|billion|dozen|per|across|each|every|must|should|needs?\s+to|has\s+to|have\s+to|at\s+(?:most|least)|up\s+to|within|under|limit(?:ed)?\s+to|requests?|users?|qps|rps|latency|servers?|regions?|instances?|nodes?|machines?|consisten\w*|availab\w*|persist\w*|durab\w*|real[- ]time|so\s+that|such\s+that|assum\w*|that\s+(?:can|must|should|handles?|supports?|scales?|works?|runs?|stores?|serves?))\b/i;

/** A design prompt with no requirement stated: the kind a candidate answers with a question first. */
export function isBareDesignPrompt(question: string | null | undefined): boolean {
  const text = String(question ?? '').replace(/\s+/g, ' ').trim();
  if (!text || text.split(' ').length > 16) return false;
  if (STATED_REQUIREMENT_RE.test(text)) return false;
  return text.split(/(?<=[.!?])\s+/).some((sentence) => DESIGN_ASK_RE.test(sentence.trim()));
}

const CLARIFY_FIRST_NOTE = '(An open design question: the interviewer has stated no requirements. In Technical Interview the answer here is the one or two questions that decide the design, each a single short sentence that asks one thing, worded for the user to read aloud to the interviewer, and nothing else: no design and no diagram yet.)';
export function withDesignClarifyFirst(ask: string): string {
  return `${ask.trim()} ${CLARIFY_FIRST_NOTE}`;
}
export function isDesignClarifyFirstTurn(question: string | null | undefined): boolean {
  return String(question ?? '').endsWith(CLARIFY_FIRST_NOTE);
}

/**
 * The shown answer was the questions: short, no code or diagram, no heading, at least one question. Looser than the
 * coding check (which wants it to end on a question mark): a design question often ends "...or in something shared
 * like Redis."
 */
export function isDesignQuestionsAnswer(answer: string | null | undefined): boolean {
  const text = String(answer ?? '').replace(/\n?\[\[GIST\]\][\s\S]*$/i, '').trim();
  if (!text || text.length > 800) return false;
  if (/```/.test(text) || /^\s{0,3}#{1,6}\s/m.test(text)) return false;
  return /\?/.test(text);
}

const NO_OWN_SUBJECT_ANSWER_TYPES: ReadonlySet<string> = new Set(['general_meeting_answer', 'unknown_answer']);
// "Whatever you think is reasonable." / "You decide." / "What would you assume?": the candidate is told to go on.
const LEFT_TO_THE_CANDIDATE_RE = /\b(?:up\s+to\s+you|your\s+call|you\s+(?:decide|choose|pick|tell\s+me)|whatever\s+you|what\s+(?:would|do)\s+you\s+(?:assume|think)|make\s+(?:your\s+own\s+)?(?:an?\s+)?assumptions?|assume\s+(?:what|whatever|anything)|reasonable\s+assumptions?|just\s+(?:assume|design|go\s+ahead|start)|go\s+ahead)\b/i;

/** Is this heard turn the interviewer's reply to the design questions Natively showed? */
export function isDesignClarificationReply(input: {
  /** Set by the engine when the shown answer to the design prompt was the questions; null otherwise. */
  asked: { problem: string; at: number } | null;
  /** The interviewer's speech heard after `asked.at`, joined; '' when they said nothing since the questions. */
  heardSinceAsked: string;
  latestAsk: string;
  /** How the planner labels the latest turn ON ITS OWN. */
  bareAnswerType: string;
  modeTemplateType: string | null | undefined;
  now: number;
}): boolean {
  const { asked } = input;
  if (!asked || !designClarifyFirstOn() || input.modeTemplateType !== DESIGN_CLARIFY_MODE) return false;
  if (input.now < asked.at || input.now - asked.at > DESIGN_CLARIFY_WINDOW_MS) return false;
  const ask = (input.latestAsk || '').replace(/\s+/g, ' ').trim();
  const heard = (input.heardSinceAsked || '').replace(/\s+/g, ' ').trim();
  // Nothing said since the questions were shown (a second press): not a reply.
  if (!ask || !heard) return false;
  const sameAsProblem = ask.toLowerCase() === asked.problem.replace(/\s+/g, ' ').trim().toLowerCase();
  // The latest turn is the prompt itself when the reply is a statement the extractor does not pick up: then what
  // was heard since is judged; otherwise the latest turn is.
  const said = sameAsProblem ? heard : ask;
  if (LEFT_TO_THE_CANDIDATE_RE.test(said)) return true;
  // A different question is not a reply ("By the way, have you used Redis?", a new design prompt).
  if (said.includes('?') || isBareDesignPrompt(said)) return false;
  return STATED_REQUIREMENT_RE.test(said) || NO_OWN_SUBJECT_ANSWER_TYPES.has(input.bareAnswerType);
}

const ANSWERED_NOTE_RE = / \(follow-up to the system design question: "[\s\S]*\)$/;
/** The reply turn's question: what was said, tied to the design prompt, with the one thing left open settled. */
// `heardSinceAsked` is only what the interviewer said after the questions were shown: earlier lines are not the reply.
export function withAnsweredDesignClarification(reply: string, problem: string, heardSinceAsked = ''): string {
  const sameAsProblem = reply.replace(/\s+/g, ' ').trim().toLowerCase() === problem.replace(/\s+/g, ' ').trim().toLowerCase();
  const heard = heardSinceAsked.replace(/\s+/g, ' ').trim();
  const said = heard || (sameAsProblem ? '' : reply.trim());
  const lead = sameAsProblem ? 'The interviewer replied to the clarifying questions.' : reply.trim();
  const quoted = said ? `: "${said}"` : '';
  return `${lead} (follow-up to the system design question: "${problem.trim()}". The interviewer has now replied to the clarifying questions${quoted}. Give the system design in full with what they said. Do not ask again: state anything still missing as an assumption.)`;
}
export function isAnsweredDesignClarification(question: string | null | undefined): boolean {
  return ANSWERED_NOTE_RE.test(String(question ?? ''));
}
