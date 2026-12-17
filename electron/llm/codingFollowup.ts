// electron/llm/codingFollowup.ts
//
// Coding answer FORMAT CONTRACTS + same-session coding FOLLOW-UPS.
//
// Two real bugs this fixes (observed in the manual test session 2026-06-15):
//   (#5/#7) "Write code only for Two Sum in Python" returned the full six-section
//           DSA template, because the coding prompt ALWAYS injected the six-section
//           contract and the post-stream repair ALWAYS forced every heading back in
//           — even when the user explicitly constrained the format.
//   (#6)    "Give time and space complexity" after a Two Sum answer lost the prior
//           problem: it was re-planned as a fresh coding question with no link to the
//           code it was supposed to analyse.
//
// THE RULE (task Phase 11): an EXPLICIT user format instruction beats the default DSA
// template, and a coding FOLLOW-UP inherits the previous coding problem unless it
// introduces a new one. This module is the deterministic (no-LLM) decision layer for
// both. Pure + dependency-light (only the shared CODING_CONTRACT text), so it is fully
// unit-testable and importable without cycle risk.

import { CODING_CONTRACT, CODING_SHAPE_CONTRACTS, type CodingShape } from './codingContract';

/**
 * An EXPLICIT coding format constraint the user stated. `null` = no explicit
 * constraint, so the default six-section DSA contract governs.
 *   - code_only       → only the code, no prose/sections.
 *   - complexity_only → only the time/space complexity analysis.
 *   - dry_run_only    → only a dry run / trace of the existing solution.
 *   - explain_only    → explanation only, NO code.
 */
export type ExplicitCodingContract =
  | 'code_only'
  | 'complexity_only'
  | 'dry_run_only'
  | 'explain_only'
  // The user's STANDING instructions (the mode "Real-time prompt") define or
  // reject an answer structure. Never produced by detectExplicitCodingContract
  // (which reads one question) — resolved from the mode's instructions by
  // userInstructionContract.resolveCodingFormatFromInstructions. Like every
  // other member it replaces the section shape in the prompt AND stands the
  // repair layer down, so an answer that obeyed the user's format is never
  // rewritten into the six DSA headings (reproduced 2026-09-20).
  | 'custom_format'
  | null;

const lc = (s?: string) => (s || '').toLowerCase().trim();

// "code only" / "just the code" / "only give code" / "no explanation, just code".
const CODE_ONLY_RE =
  /\b(?:just|only)\s+(?:the\s+|me\s+the\s+)?code\b|\bcode[- ]?only\b|\bonly\s+(?:give|write|show)\s+(?:me\s+)?(?:the\s+)?code\b|\bno\s+explanation,?\s+just\b|\bgive\s+me\s+(?:only\s+)?the\s+code\b|\bcode\s+(?:and\s+)?nothing\s+else\b/i;

// "dry run" / "trace through" / "walk through the execution".
// "Walk me through the solution / the code" is NOT a trace (2026-09-29): it asks
// for a spoken walkthrough of the idea, which codingShape.ts resolves to the
// `walkthrough` shape. Treating it as dry_run_only answered "walk me through
// your solution" with a variable-by-variable trace.
const DRY_RUN_RE =
  /\bdry[- ]?run\b|\btrace\s+(?:through|it|the\s+code|the\s+solution|this)\b|\bwalk\s+(?:me\s+)?through\s+(?:the|your)\s+execution\b|\bstep\s+through\s+(?:the|your|this)\b/i;

// "time and space complexity" / "what's the complexity" / "big-O".
const COMPLEXITY_RE =
  /\b(?:time\s*(?:and|&|\/|,)?\s*space|space\s*(?:and|&|\/|,)?\s*time)\s+complexit/i;
const COMPLEXITY_LOOSE_RE =
  /\b(?:give|state|tell\s+me|what(?:'s| is| are)?|analy[sz]e|provide)\b[^.?!]*\bcomplexit/i;
const COMPLEXITY_BARE_RE = /^\s*(?:the\s+)?(?:time\s+and\s+space\s+)?complexit(?:y|ies)\??\s*$/i;
const BIG_O_RE = /\bbig[- ]?o\b(?!ther)/i;

// "without code" / "without writing code" / "no code" / "explain only" /
// "don't write code" / "conceptually". The (?:writing|using|adding)? gerund covers
// "without writing code" / "no actual code" phrasings.
//
// 2026-09-12 (in-app review "keeps giving code answers even when you tell it not
// to"): the negation branch was a closed verb list, so the natural mid-session
// push-backs — "stop giving me code", "I don't want code", "no more code answers",
// "don't answer with code", "never output code" — fell through to the default
// six-section contract. A trailing qualifier ("code that uses recursion", "the
// code to crash") means the user is talking ABOUT code, not refusing it, so the
// negation branches are guarded by NO_CODE_TAIL.
const NO_CODE_TAIL = String.raw`(?:\s+(?:answers?|snippets?|blocks?))?\b(?!\s+(?:to|that|which|for|from|so|because|when|where|until|unless)\b)`;
const NO_CODE_FILLER = String.raw`(?:any\s+|actual\s+|more\s+|writing\s+|using\s+|adding\s+|giving\s+|me\s+|the\s+|us\s+)*`;
const EXPLAIN_ONLY_RE = new RegExp(
  [
    // "without code" / "no code" / "no more code answers"
    String.raw`\b(?:without|no(?:\s+more)?)\s+${NO_CODE_FILLER}code${NO_CODE_TAIL}`,
    // "don't write code" / "stop giving me code" / "never output code" /
    // "please don't answer with code" / "I don't want code"
    String.raw`\b(?:don'?t|do\s+not|never|stop|quit)\s+(?:want(?:\s+to\s+see)?|writ(?:e|ing)|us(?:e|ing)|includ(?:e|ing)|giv(?:e|ing)|show(?:ing)?|output(?:ting)?|return(?:ing)?|send(?:ing)?|answer(?:ing)?\s+with|respond(?:ing)?\s+with|reply(?:ing)?\s+with)\s+${NO_CODE_FILLER}code${NO_CODE_TAIL}`,
    // "why do you keep giving me code?"
    String.raw`\bwhy\s+(?:do\s+you\s+|are\s+you\s+)?(?:keep|still)\s+(?:giving|writing|showing|sending)\s+(?:me\s+)?code\b`,
    // "answer in words not code" / "prose, not code"
    String.raw`\b(?:words|prose|english|text|explanation)\s*,?\s+not\s+code\b`,
    String.raw`\bexplain\s+(?:it\s+|this\s+|the\s+\w+\s+)?(?:only|conceptually|in\s+words|in\s+plain\s+english)\b`,
    String.raw`\bonly\s+explain\b`,
    String.raw`\bconceptual(?:ly)?\s+(?:answer|explanation)\b`,
    String.raw`\bjust\s+explain\b`,
  ].join('|'),
  'i',
);

/**
 * Detect an explicit coding FORMAT constraint from the question. Deterministic,
 * order = most-specific-first. Returns `null` when there is no explicit constraint
 * (the default six-section DSA contract then governs).
 */
export function detectExplicitCodingContract(question: string): ExplicitCodingContract {
  const q = lc(question);
  if (!q) return null;
  if (CODE_ONLY_RE.test(q)) return 'code_only';
  if (DRY_RUN_RE.test(q)) return 'dry_run_only';
  if (EXPLAIN_ONLY_RE.test(q)) return 'explain_only';
  if (COMPLEXITY_RE.test(q) || COMPLEXITY_BARE_RE.test(q) || BIG_O_RE.test(q)) return 'complexity_only';
  // Loose complexity ("give the complexity", "what is the complexity") only when the
  // message is short — a long question that merely mentions complexity is a full ask.
  if (COMPLEXITY_LOOSE_RE.test(q) && q.split(/\s+/).length <= 12) return 'complexity_only';
  return null;
}

// Back-references that prove the message is ABOUT a prior solution, not a new problem.
const BACKREF_RE =
  /\b(it|this|that|the\s+(?:above|previous|prior|last|same|code|solution|function|algorithm|approach|problem))\b/i;

// STRONG coding-domain continuation signals — these are coding-specific enough that a
// SHORT message containing them is a coding follow-up on their own ("make it iterative",
// "what's the complexity", "handle duplicates", "without extra space").
const CONTINUATION_STRONG_RE =
  /\b(in[- ]?place|iterativ|recursiv|brute[- ]?force|memoi[sz]\w*|tabulat\w*|complexit|big[- ]?o|dry[- ]?run|trace|step\s+through|edge\s+cases?|handle\s+(?:duplicates?|negatives?|empty|nulls?)|space[- ]?optimi|without\s+(?:extra\s+)?space|one[- ]?pass|two[- ]?pointers?|time\s+and\s+space)\b/i;
// LOOSE generic verbs ("optimize", "improve", "rewrite", "convert", "faster") that ALSO
// appear in non-coding asks ("improve our onboarding", "rewrite the landing page copy").
// These only count as a coding continuation when paired with an explicit back-reference
// to the prior solution — never on word-count alone (code-review MEDIUM 2026-06-15).
const CONTINUATION_LOOSE_RE =
  /\b(optimi[sz]e|optimal|improve|make\s+it|refactor|rewrite|convert|faster|more\s+efficient|walk\s+through)\b/i;

// "Walk me through the solution / your code" (2026-09-29). This reached
// isCodingContinuation only through DRY_RUN_RE, which no longer treats a
// walkthrough as a trace. Kept to EXACTLY the old coverage: a bare "walk me
// through it / that" is as likely to follow a behavioural answer ("walk me
// through that decision") as a coding one.
const WALKTHROUGH_CONTINUATION_RE = /\bwalk\s+(?:me\s+|us\s+)?through\s+(?:the|your)\s+(?:code|solution)\b/i;

/**
 * Is `question` a coding CONTINUATION — a short follow-up that only makes sense
 * relative to a prior coding solution ("give time and space complexity", "dry run
 * this with …", "now optimize it", "make it iterative")? This is the SHAPE test; the
 * caller confirms a prior coding turn actually exists before acting on it.
 *
 * Guarded so a long, self-contained coding question is NOT treated as a follow-up:
 * a continuation must be short OR carry an explicit back-reference.
 */
// A BARE request for the code — "code?", "the code", "show the code", "can I
// see the code". These carry no problem of their own: they only mean anything
// relative to what was just answered.
//
// Live repro 2026-08-18: after a What-to-Answer turn solved Trapping Rain Water
// from a screenshot, typing "code?" in chat produced a confident, complete
// BINARY SEARCH answer. The word "code" matches CODING_PATTERNS, so the turn was
// routed coding and given the full contract — with no prior problem attached, so
// the model picked one. Answering the wrong question with total confidence is
// worse than answering nothing.
// Matched as a TOKEN SET rather than a phrase list. Reported 2026-08-18: the
// user typed "code answe" — a truncated "code answer" — and the phrase regex
// missed it, so the turn again arrived with no problem attached and the model
// invented one (a full Missing Number solution for a Trapping Rain Water
// screen). Real users type fragments, and enumerating phrasings loses to them.
//
// The rule instead: a SHORT message built only from filler plus a
// code/answer/solution token carries no subject of its own. Anything with a real
// content word ("write code for two sum", "the code review went well") has one,
// and falls through.
const BARE_CODE_TOKENS = new Set([
  'code', 'codes', 'coding',
  'answer', 'answers', 'answe', 'ans',
  'solution', 'soln', 'sol',
  'the', 'a', 'me', 'my', 'your', 'that', 'this', 'it', 'its',
  'show', 'give', 'send', 'see', 'can', 'i', 'you', 'please', 'pls', 'plz',
  'and', 'now', 'with', 'also', 'just', 'only', 'full', 'complete', 'whole',
  'for', 'of', 'in',
]);
const CODE_NOUNS = new Set(['code', 'codes', 'coding', 'answer', 'answers', 'answe', 'ans', 'solution', 'soln', 'sol']);

/**
 * Is this a bare "give me the code" with no problem of its own?
 *
 * True when the message is short, every token is filler or a code/answer noun,
 * and at least one token IS a code/answer noun. "code?", "code answe",
 * "show me the code", "and the code?", "full solution please" → true.
 * "write code for two sum", "what does this code do" → false.
 */
export function isBareCodeRequest(question: string): boolean {
  const tokens = (question || '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0 || tokens.length > 5) return false;
  if (!tokens.some((t) => CODE_NOUNS.has(t))) return false;
  return tokens.every((t) => BARE_CODE_TOKENS.has(t));
}

// Issue #539: "show in python", "show the solution in python", "show me how you
// would implement in python" — a request to present the CURRENT solution in a
// named language. Live (Windows 2.8.8) all three routed general_meeting_answer
// and the model invented an unrelated count_ways(n) problem.
//
// Token-set, like isBareCodeRequest: an imperative verb, a trailing language,
// and nothing between them but filler. A content word ("write a web server in
// go") gives the message its own subject, and an experience question ("tell me
// about your experience with python", "have you worked in go?") never opens
// with one of these verbs — both fall through.
const LANGUAGE_TOKENS = new Set([
  'python', 'py', 'java', 'javascript', 'js', 'typescript', 'ts', 'cpp', 'csharp',
  'c', 'go', 'golang', 'rust', 'kotlin', 'swift', 'ruby', 'scala', 'php', 'sql',
]);
const LANGUAGE_REQUEST_VERBS = new Set([
  'show', 'write', 'give', 'do', 'implement', 'code', 'convert', 'rewrite', 'redo', 'translate', 'port', 'solve',
]);
const LANGUAGE_REQUEST_LEAD = new Set(['ok', 'okay', 'so', 'now', 'and', 'then', 'please', 'can', 'could', 'would', 'will', 'you']);
const LANGUAGE_REQUEST_FILLER = new Set([
  ...BARE_CODE_TOKENS, ...LANGUAGE_REQUEST_VERBS,
  'how', 'would', 'will', 'could', 'same', 'again', 'instead', 'one', 'version', 'using', 'into', 'to',
]);

function isLanguageRequest(question: string): boolean {
  const tokens = (question || '')
    .toLowerCase()
    .replace(/c\+\+/g, 'cpp')
    .replace(/c#/g, 'csharp')
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length < 2 || tokens.length > 10) return false;
  if (!LANGUAGE_TOKENS.has(tokens[tokens.length - 1])) return false;
  if (!['in', 'using', 'into', 'to'].includes(tokens[tokens.length - 2])) return false;
  let i = 0;
  while (i < tokens.length && LANGUAGE_REQUEST_LEAD.has(tokens[i])) i++;
  if (!LANGUAGE_REQUEST_VERBS.has(tokens[i])) return false;
  return tokens.slice(i, -1).every((t) => LANGUAGE_REQUEST_FILLER.has(t));
}

// "implement this", "write it", "solve that" — an action on the current problem
// with nothing else in the message (issue #539).
const DIRECT_ACTION_RE =
  /^(?:(?:ok(?:ay)?|so|now|and|please)[,.!]?\s+)*(?:(?:can|could)\s+you\s+)?(?:implement|write|code|solve)\s+(?:this|it|that|the\s+(?:solution|same|above))(?:\s+(?:now|please|again))?\s*[?.!]*$/i;

// The note What to Answer appends when a coding continuation is resolved
// against the session's active coding problem (issue #539). The planner reads
// the note as the routing decision it is (issues #737, #739): the problem text
// is the subject, not the question, so its words ("Have you used …", a spec with
// no coding verbs) must not pick the answer type.
// `saidAfter` is what the interviewer said after the problem was stated. It is
// quoted, not judged, and it comes FIRST: live, gemini-3.1-flash-lite given the
// older problem as "the coding problem" with the later lines after it answered
// the older one (the count_ways(n) of #539 and #738). The latest statement leads, and
// the older problem is offered only for when the latest is talk about it.
const ACTIVE_CODING_PROBLEM_NOTE_RE = / \(follow-up to the coding problem[\s\S]*\)$/;
export function withActiveCodingProblem(ask: string, problem: string, saidAfter: readonly string[] = []): string {
  if (saidAfter.length === 0) return `${ask} (follow-up to the coding problem: "${problem}")`;
  return `${ask} (follow-up to the coding problem the interviewer is on now. Their latest statement before this ask: "${saidAfter.join(' ')}". Earlier problem: "${problem}". If the latest statement describes a task or problem, solve that task instead of the earlier problem. Only if it just talks about the earlier problem, solve the earlier problem.)`;
}
export function isActiveCodingProblemFollowUp(question: string | null | undefined): boolean {
  return ACTIVE_CODING_PROBLEM_NOTE_RE.test(question || '');
}

// TECHNICAL INTERVIEW, AFTER THE CLARIFYING QUESTIONS (owner decision 2026-12-16).
// For a materially incomplete problem Natively shows one or two questions for the user to read aloud. The interviewer's
// reply ("yes, it's sorted, up to a million items") has no coding words and no subject of its own: on its own the
// planner labels it general talk, so the next answer would be a line of small talk instead of the solution. The engine
// remembers that it asked, and for the next heard turn this decides whether that turn is the reply.
//
// Narrow on purpose, because a wrong yes sends a different question down the coding route:
//   - Technical Interview only, and only within CLARIFICATION_REPLY_WINDOW_MS of the questions;
//   - the session is still on the same problem. The session stores a whole interviewer statement, so a reply that
//     follows the problem with no pause is appended to the stored text: "same" is equal, or the asked problem with
//     more after it;
//   - the turn has no subject of its own (the planner, given the turn alone, finds nothing specific in it), or the
//     extractor still returns the problem itself. A new question ("tell me about a time…", "how would you design…")
//     plans as its own type and is left alone;
//   - the interviewer said something AFTER the questions were shown (code review 2026-12-17). Without it a second
//     press with no reply was sent as "the interviewer replied, solve it in full", quoting older lines as the reply;
//   - what they said is not small talk: a question of their own that shares no word with the problem or with the
//     clarifying questions ("how's your week going?") is not a reply to them.
export const CLARIFICATION_REPLY_WINDOW_MS = 3 * 60 * 1000;
const REPLY_STOPWORDS: ReadonlySet<string> = new Set(['about', 'after', 'again', 'also', 'any', 'are', 'can', 'could', 'does', 'doing', 'for',
  'from', 'going', 'good', 'have', 'here', 'how', 'into', 'just', 'like', 'more', 'okay', 'one', 'our', 'out', 'really', 'should', 'some',
  'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'what', 'when', 'where', 'which', 'will', 'with', 'would',
  'yeah', 'yes', 'you', 'your', 'write', 'function', 'given', 'return', 'returns']);
const QUESTION_SHAPE_RE = /\?\s*["'”’)]*\s*$|^(?:so\s+|and\s+|okay\s+|ok\s+|alright\s+)?(?:how|what|why|where|when|who|which|do|does|did|are|is|was|were|have|has|can|could|would|will|should)\b/i;
function contentWords(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length >= 3 && !REPLY_STOPWORDS.has(w)));
}
/** What the interviewer said after the questions reads as a reply to them, not as small talk or a question of their own. */
export function readsAsClarificationReply(heard: string, problem: string, questions = ''): boolean {
  const said = (heard || '').replace(/\s+/g, ' ').trim();
  if (!said) return false;
  if (!QUESTION_SHAPE_RE.test(said)) return true;
  const topic = contentWords(`${problem} ${questions}`);
  for (const w of contentWords(said)) if (topic.has(w)) return true;
  return false;
}
const NO_OWN_SUBJECT_ANSWER_TYPES: ReadonlySet<string> = new Set(['general_meeting_answer', 'unknown_answer']);
export function isClarificationReply(input: {
  /** Set by the engine when its answer to the problem was the clarifying questions; null otherwise. */
  asked: { problem: string; at: number; questions?: string } | null;
  /** The interviewer's speech heard after `asked.at`, joined; '' when they said nothing since the questions. */
  heardSinceAsked: string;
  /** The coding problem the session is on now. */
  activeProblem: string;
  latestAsk: string;
  /** How the planner labels the latest turn ON ITS OWN, without the problem. */
  bareAnswerType: string;
  /** The active mode's TYPE ('technical-interview', …). */
  modeTemplateType: string | null | undefined;
  now: number;
}): boolean {
  const { asked } = input;
  if (!asked || input.modeTemplateType !== 'technical-interview') return false;
  if (input.now < asked.at || input.now - asked.at > CLARIFICATION_REPLY_WINDOW_MS) return false;
  const problem = (input.activeProblem || '').trim().toLowerCase();
  const askedProblem = asked.problem.trim().toLowerCase();
  if (!problem || !askedProblem || !(problem === askedProblem || problem.startsWith(`${askedProblem} `))) return false;
  const ask = (input.latestAsk || '').trim().toLowerCase();
  if (!ask) return false;
  if (!readsAsClarificationReply(input.heardSinceAsked, asked.problem, asked.questions ?? '')) return false;
  return ask === problem || ask === askedProblem || NO_OWN_SUBJECT_ANSWER_TYPES.has(input.bareAnswerType);
}

// The note for that turn. It carries the same "(follow-up to the coding problem" marker as withActiveCodingProblem, so
// the planner routes it as a coding turn, and it settles the one thing the mode's own rule would leave open: the
// questions were asked already, so this answer is the solution.
// `heardSinceAsked` is only what the interviewer said after the questions were shown: earlier lines are not the reply.
export function withAnsweredClarification(reply: string, problem: string, heardSinceAsked = ''): string {
  const sameAsProblem = reply.trim().toLowerCase() === problem.trim().toLowerCase();
  const heard = heardSinceAsked.replace(/\s+/g, ' ').trim();
  const said = heard || (sameAsProblem ? '' : reply);
  const lead = sameAsProblem ? 'The interviewer replied to the clarifying questions.' : reply;
  const quoted = said ? `: "${said}"` : '';
  return `${lead} (follow-up to the coding problem: "${problem}". The interviewer has now replied to the clarifying questions${quoted}. Solve the problem in full with what they said. Do not ask again: state any detail still missing as an assumption.)`;
}

export function isCodingContinuation(question: string): boolean {
  const q = lc(question);
  if (!q) return false;
  // A bare code request is ALWAYS a continuation — it has no subject of its own.
  if (isBareCodeRequest(q)) return true;
  if (isLanguageRequest(q) || DIRECT_ACTION_RE.test(q)) return true;
  if (detectExplicitCodingContract(q)) return true; // code_only/complexity/dry-run/explain are all continuations-or-constraints
  if (WALKTHROUGH_CONTINUATION_RE.test(q)) return true;
  const words = q.split(/\s+/).filter(Boolean).length;
  // STRONG coding signal: a SHORT message is a follow-up on its own; a LONG one needs a
  // back-reference ("Optimize the merge step of a 200-line service…" is NOT a follow-up).
  if (CONTINUATION_STRONG_RE.test(q)) return words <= 9 || BACKREF_RE.test(q);
  // LOOSE generic verb ("optimize it", "improve it", "rewrite that"): ONLY when it
  // back-references the prior solution — never on word-count alone, so "improve our
  // onboarding email" / "rewrite the landing page copy" are NOT coding follow-ups.
  if (CONTINUATION_LOOSE_RE.test(q)) return BACKREF_RE.test(q);
  return false;
}

/**
 * Does this assistant answer LOOK like a coding/algorithm answer — something a
 * coding follow-up ("complexity?", "make it iterative", "dry run it") can
 * meaningfully anchor to?
 *
 * Gate for the cross-surface prior-answer fallback: a coding continuation after
 * a SALES answer must not drag that answer in as a "prior coding problem". The
 * check is broad on purpose — the overlay's spoken answers often carry no code
 * fence (the live Trapping Rain Water answer was pure prose) but always name
 * the technique, the complexity, or the algorithm.
 */
export function looksLikeCodingAnswer(text: string | undefined | null): boolean {
  const t = (text || '');
  if (!t.trim()) return false;
  return /```|##\s*(?:Approach|Code|Complexity|Dry Run)|\bO\([a-z0-9 ]*\)|\b(?:time|space)\s+complexit|\balgorithm\b|\btwo[- ]pointer|\bhash\s*(?:map|set)\b|\bbinary\s+search\b|\bsliding\s+window\b|\brecursion\b|\bdynamic\s+programming\b|\blinear\s+time\b|\bconstant\s+space\b/i.test(t);
}

/** A stored coding turn (what we recall to give a follow-up its prior problem). */
export interface PriorCodingTurn {
  userMessage: string;
  assistantAnswer: string;
}

const fence = (s: string) => s.replace(/```/g, '``​`');

/**
 * Build the PRIOR-PROBLEM context block prepended to a coding follow-up's prompt so
 * the model resolves "give complexity" / "dry run this" / "optimize it" against the
 * SAME problem and code, instead of asking what problem it is. The prior code block
 * is preserved verbatim (the model needs it to analyse). Bounded so a huge prior
 * answer can't blow the prompt.
 */
export function buildPriorCodingContextBlock(turn: PriorCodingTurn): string {
  const q = (turn.userMessage || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  const a = (turn.assistantAnswer || '').trim().slice(0, 2400);
  return `PRIOR CODING PROBLEM IN THIS CONVERSATION (the user's new message is a follow-up to it — resolve it against THIS problem and code; do not ask which problem):
Previous question: ${fence(q)}

Previous answer/solution:
${fence(a)}`;
}

const NO_LEAK_RULES = `Additional rules:
- Do not include resume, JD, salary, negotiation, or unrelated profile context.
- NEVER mention "Natively", the assistant, the product, or the candidate's profile/projects. This is a pure technical answer about the algorithm only.`;

/**
 * Build the prompt-ready coding answer contract for a manual coding answer, honoring
 * an explicit format constraint. With `null` this is the standard six-section DSA
 * contract (current behavior). With an explicit constraint it is a MINIMAL contract
 * that produces ONLY what the user asked for — no six-section template, so the
 * post-stream repair has nothing to "fix" back into a full template.
 */
export function buildCodingContractPrompt(
  explicitContract: ExplicitCodingContract,
  opts?: { includeVerification?: boolean; verificationInstruction?: string; codingShape?: CodingShape },
): string {
  // No explicit format, but the question asked for one specific thing
  // (codingShape.ts): that shape's contract, not the six sections.
  const shape = opts?.codingShape;
  if (!explicitContract && shape && shape !== 'full') {
    const writesCode = shape === 'code' || shape === 'solve' || shape === 'optimize' || shape === 'debug';
    const verification = writesCode && opts?.includeVerification && opts.verificationInstruction
      ? `\n\n${opts.verificationInstruction}`
      : '';
    return `<answer_contract>
answerType: coding (shape: ${shape})
${CODING_SHAPE_CONTRACTS[shape]}

${NO_LEAK_RULES}${verification}
</answer_contract>`;
  }
  if (!explicitContract) {
    const verification = opts?.includeVerification && opts.verificationInstruction
      ? `\n\n${opts.verificationInstruction}`
      : '';
    return `<answer_contract>
answerType: coding
${CODING_CONTRACT}

${NO_LEAK_RULES}${verification}
</answer_contract>`;
  }

  const body = codingFormatDirective(explicitContract);

  return `<answer_contract>
answerType: coding (explicit format: ${explicitContract})
${body}

${NO_LEAK_RULES}
</answer_contract>`;
}

/**
 * The imperative body for ONE explicit format constraint, without any wrapper.
 *
 * Exported so the live/WTA surfaces (promptSystemV2's coding contract block)
 * state the SAME constraint as the manual-chat `<answer_contract>` instead of
 * writing a second copy that can drift. Before this, "just give me the code"
 * was honoured in chat and ignored on every live surface — the six-section
 * template was attached regardless (see .audit/coding-template-audit-2026-08-18.md).
 */
export function codingFormatDirective(explicitContract: Exclude<ExplicitCodingContract, null>): string {
  const body = (() => {
    switch (explicitContract) {
      case 'code_only':
        return `The user asked for CODE ONLY. Output ONLY the solution as a single fenced code block with a language tag (e.g. \`\`\`python). NO prose before or after, NO "## Approach"/"## Complexity"/any heading, NO explanation, NO dry run. Just the code.`;
      case 'complexity_only':
        return `The user asked ONLY for the COMPLEXITY of the solution already in the conversation. Output ONLY:
- Time Complexity: O(...), because ...
- Space Complexity: O(...), because ...
Reference the SAME problem/solution from the prior turn. Do NOT restate the problem, re-output the code, or add other sections.`;
      case 'dry_run_only':
        return `The user asked ONLY for a DRY RUN / trace of the solution already in the conversation, on the input they gave. Output ONLY the step-by-step trace (state at each step → final output). Do NOT re-output the code, the approach, or the complexity unless it falls out of the trace.`;
      case 'custom_format':
        return `The user's standing instructions for this mode define the answer FORMAT for coding turns. Follow THEIR structure exactly — their sections, their order, their headings, their language. Do NOT add the default sections ("## Approach", "## Technique", "## Dry Run", "## Complexity", "## Interviewer Follow-up Points") unless their format asks for them. Still put every piece of code in a fenced block tagged with the language you actually wrote.`;
      case 'explain_only':
        return `The user asked for an EXPLANATION with NO CODE. Output a clear, speakable explanation in prose (and short bullets if helpful). Do NOT output any code block. No "## Code" section.`;
    }
  })();
  return body;
}

/** Verification (the hidden test block) only makes sense when NEW code is produced. */
export function explicitContractProducesCode(explicitContract: ExplicitCodingContract): boolean {
  return explicitContract === null || explicitContract === 'code_only' || explicitContract === 'custom_format';
}
