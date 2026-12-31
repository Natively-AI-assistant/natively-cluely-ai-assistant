// electron/context-intelligence/question/conversation-state.ts
//
// Compact, SCOPED follow-up continuity.
//
// WHAT THIS REPLACES
// Today five of nine surfaces pass `session.getFormattedContext(N)` — an
// unbounded transcript blob that also contains the assistant's own prior output
// labelled only as "ASSISTANT (PREVIOUS SUGGESTION)". A guard for that exists
// (context-os/assistantClaims) but is wired to ONE surface and disabled in
// production, so on the rest a single fabrication becomes self-reinforcing.
//
// Two rules follow, and both are enforced here rather than in a prompt:
//   1. State is SIZE-BOUNDED and reset on meeting change (§12.3) — a change of
//      CONVERSATION, not of one turn's evidence filter (see conversationKey).
//   2. Prior assistant output is a REFERENT, never evidence. It can tell you what
//      "it" refers to; it can never support a factual claim.

import { createHash } from 'node:crypto';
import type { EvidenceScope, PriorTurnDecision, SourceType } from '../contracts/types';
import { scopeKey } from '../contracts/types';
import { isRetrievalFixEnabled } from '../contracts/retrieval-flags';
import { isBareFollowUp, isResponseRequest, isContinuationFragment, responseRequestNamesItsSubject } from './turn-classifier';
import { isRefinementFollowUp, requestNamesItsObject, comparativeNamesAThing } from '../../llm/FollowUpResolver';
import { mentionsToolWord } from '../../llm/experienceQuestion';
import { answeredAloud } from '../generation/unsaidCommitments';
import { capScreenText, SCREEN_TRUNCATION_MARKER } from '../../services/screen/screenDescription';

export interface ConversationTurn {
  role: 'user' | 'interviewer' | 'assistant';
  text: string;
  timestamp: number;
}

/** One completed exchange. A turn enters history only once it HAS an answer —
 *  a question whose stream was abandoned is not history. */
export interface HistoryTurn {
  q: string;
  a: string;
  /**
   * What was ON SCREEN for this turn, as text.
   *
   * The image itself reaches the provider only on the turn it is attached to,
   * and is never re-sent (that would reopen the per-turn private_vision /
   * screenshots gate for a screenshot the user has already cleared from the
   * composer). Carrying the DESCRIPTION is what lets turn N still answer
   * "what was in that screenshot?".
   */
  screen?: string;
  /**
   * Who asked. 'meeting' = a question HEARD in the meeting (what-to-answer and
   * Auto Answer resolve it from the transcript, so it is usually the other
   * party's line); absent = the user's own typed words. Rendering a heard
   * question as "User:" would put the interviewer's words in the user's mouth.
   */
  from?: 'meeting';
  /**
   * What `screen` was read from: the screenshots and browser page the turn
   * attached (see screenSourceKey). Code hint, Brainstorm and What to answer
   * pressed on one queued screenshot or one captured page each record it, so
   * the history carries its text once and points the other turns at it.
   */
  screenSource?: string;
}

/**
 * Optimized copies of screenshots: copy path → the screenshot it was made from.
 * On globalThis, like the conversation store: esbuild inlines this module per
 * entry bundle, and the copy is noted in one and read in another.
 */
const SCREENSHOT_COPIES_KEY = '__nativelyScreenshotCopiesV1__';
const MAX_SCREENSHOT_COPIES = 256;
function screenshotCopies(): Map<string, string> {
  const g = globalThis as unknown as Record<string, unknown>;
  let m = g[SCREENSHOT_COPIES_KEY] as Map<string, string> | undefined;
  if (!m) { m = new Map(); g[SCREENSHOT_COPIES_KEY] = m; }
  return m;
}

/**
 * Notes that `copy` is a re-encoded copy of the screenshot at `source`. Code
 * hint and Brainstorm are handed copies, written outside the user-data folder
 * (which screen understanding refuses to read), while What to answer and typed
 * chat get the queued file itself.
 */
export function noteScreenshotCopy(copy: string, source: string): void {
  if (!copy || !source || copy === source) return;
  const copies = screenshotCopies();
  copies.delete(copy);
  copies.set(copy, source);
  if (copies.size > MAX_SCREENSHOT_COPIES) copies.delete(copies.keys().next().value as string);
}

/** The screenshot a path was copied from (see noteScreenshotCopy), or the path itself. */
export function screenshotSourceOf(p: string): string {
  return screenshotCopies().get(p) ?? p;
}

/**
 * Names what a turn's screen text was read from, without storing it: the
 * screenshot paths (queued screenshots get fresh UUID names, so the same paths
 * mean the same picture; a copy counts as its source) and the captured page's
 * text. Undefined for neither.
 */
export function screenSourceKey(from: { imagePaths?: readonly string[]; page?: string }): string | undefined {
  const paths = (from.imagePaths ?? []).filter((p) => typeof p === 'string' && p.length > 0).map(screenshotSourceOf);
  const page = String(from.page ?? '').trim();
  if (!paths.length && !page) return undefined;
  return createHash('sha1').update([...[...paths].sort(), page ? `page:${page}` : ''].join('\n')).digest('hex').slice(0, 16);
}

/** The parts of the state a follow-up is resolved against. */
type FollowUpAnchors = Pick<ConversationState,
  'previousQuestion' | 'activeTopic' | 'activePerson' | 'activeEntities' | 'previousDecision'>;

export interface ConversationState {
  scopeId: string;
  /**
   * The CONVERSATION this state belongs to — `conversationKey(scope)` — as
   * opposed to `scopeId`, the evidence scope of the latest turn. They differ
   * only by the meetingId a turn carries as an evidence filter; see
   * conversationKey for why that must not reset the history. Optional so a
   * state written before this field existed is still readable (it falls back
   * to the exact scopeId comparison).
   */
  conversationId?: string;
  activeTopic?: string;
  /**
   * The PERSON the conversation is about (deep-test D9, 2026-08-01). A single
   * untyped topic slot bound "she" to whatever capitalised token came last —
   * "Does she have Kubernetes experience?" made the topic Kubernetes, and the
   * next "Has she used GCP?" resolved she = Kubernetes. Personal pronouns
   * resolve ONLY against this slot, and it is deliberately sticky: a tech noun
   * can take the topic slot without evicting the person.
   */
  activePerson?: string;
  activeEntities: string[];
  previousQuestion?: string;
  /** What `previousQuestion` itself was resolved against, for a second run of it (see stateBefore). */
  anchorsBefore?: FollowUpAnchors;
  /** A SUMMARY of the assistant's last answer, usable only to resolve
   *  references. Never promoted to evidence.
   *
   *  Retained alongside `turns` because several consumers read it directly; it
   *  is the last ring entry's answer, not a second source of truth. */
  previousAnswerSummary?: string;
  /**
   * The rolling multi-turn history of this scope (2026-08-28).
   *
   * WHY THIS EXISTS
   * `previousQuestion` + `previousAnswerSummary` is a sliding window of ONE
   * turn, and `advance()` resets the summary every turn — so turn 3 could never
   * see turn 1. Measured live: a screenshot described in turn 1 was gone by
   * turn 3, and the community reported exactly that ("shared a ss, then the
   * follow-up acts like it has no idea of that ss", 2026-08-28).
   *
   * This is a REGRESSION, not a missing feature: the legacy path retains 100
   * untruncated turns (ConversationMemoryService) and still does — V3 simply
   * never read it. The ring restores rough parity while keeping V3's contract
   * that state is size-bounded and scope-reset.
   *
   * Still a REFERENT, never evidence (§12.3). Bounding is by construction:
   * MAX_HISTORY_TURNS entries, each answer capped at MAX_TURN_ANSWER_CHARS.
   */
  turns: HistoryTurn[];
  previousEvidenceIds: string[];
  previousSourceIds: string[];
  /**
   * The last RETRIEVAL turn's source-precedence outcome (selected vs ignored
   * sources, with their declared statuses). A "why did you ignore X" follow-up
   * answers from this record. Preserved across intervening FAST turns — a
   * definition question between the price answer and the why must not erase
   * the decision being asked about — and reset with the rest of the state on
   * scope change.
   */
  previousDecision?: PriorTurnDecision;
  /**
   * The source types the last RETRIEVAL turn actually planned (T5, 2026-08-28).
   *
   * A bare follow-up ("Why?", "What did you monitor after that?") produces NO
   * claims of its own — its subject lives in the previous turn — so the plan
   * falls through to the unclaimed-retrieval fallback, which consults document
   * pools only and deliberately excludes identity pools. That exclusion is
   * correct for its own case ("Reverse a linked list in Python" must not
   * retrieve resumes) and wrong here: the follow-up's subject is exactly the
   * thing the previous turn already found a pool for.
   *
   * Preserved across intervening FAST turns for the same reason
   * `previousDecision` is: a definition question between two grounded turns must
   * not erase the pool the follow-up belongs to.
   */
  previousPlannedSourceTypes?: SourceType[];
  unresolvedReferences: string[];
  updatedAt: number;
}

export const MAX_ENTITIES = 8;
export const MAX_SUMMARY_CHARS = 280;
/** Turns retained per scope. Legacy keeps 100; V3 keeps a bounded window.
 *
 *  Was 10, which is a few minutes of an active meeting: measured live
 *  (2026-09-24, tests/meeting-memory typed-long), facts the user typed early in
 *  a 30-exchange session were evicted by count before anyone asked about them.
 *  Retention and prompt cost are now separate decisions — what reaches the
 *  prompt is bounded by the mode's conversation budget in renderHistory (newest
 *  in full, older condensed), not by how many turns the ring keeps.
 *
 *  Was 40 (2026-09-24): an hour-long interview is ~120 exchanges, and the ring
 *  is the ONLY record of typed chat, answers and screenshot analyses (the
 *  meeting index holds speech). 400 covers a long session; renderHistory's
 *  RECALL tier brings back the older exchanges a question is about. Worst case
 *  ~4 MB per session (every turn at every cap), typically a few hundred KB. */
export const MAX_HISTORY_TURNS = 400;
/** Per-answer cap in the ring. Deliberately far above MAX_SUMMARY_CHARS (280),
 *  which truncated a screenshot description mid-sentence and dropped the
 *  details every follow-up then asked about. At 1,200 "Translate it to German" and "Make the last
 *  paragraph friendlier" saw only the first half of a mail (2026-12-25). Twenty long answers in a
 *  row make the prompt 4% longer: what goes out of the ring is limited where the prompt is made. */
export const MAX_TURN_ANSWER_CHARS = 6000;
/** Per-turn cap on the SCREEN transcription, separate from the answer cap.
 *
 *  They were the same constant, and that was wrong in kind rather than in
 *  degree. An answer summary degrades gracefully under truncation — the first
 *  sentences carry the gist. A screen transcription does not: what a follow-up
 *  asks about is an error code, a filename, an identifier, and those sit
 *  wherever they sat on the screen. Cutting the tail deletes the answer while
 *  leaving text that still reads complete. This constant's predecessor already
 *  moved 280 -> 1200 for exactly that reason; 1200 is the same defect at a
 *  larger radius.
 *
 *  8000, not 4000: STRUCTURED_EXTRACTION_SYSTEM_PROMPT now asks for a full
 *  verbatim transcription rather than "key visible text", so a dense screen
 *  produces considerably more than the 2-4k the summarizing prompt did. Sizing
 *  this against the old prompt's output would have quietly re-imposed the
 *  summary the transcription was written to replace. ~2k tokens per screen. */
export const MAX_TURN_SCREEN_CHARS = 8000;
export { SCREEN_TRUNCATION_MARKER };

/** Per-turn cap on the USER side of a history exchange.
 *
 *  This was MAX_SUMMARY_CHARS (280), a cap sized for a one-line referent. But
 *  the user's message is the part of history that holds what they TOLD the
 *  overlay, and people put context first and the ask last. Measured live
 *  (2026-09-24, tests/meeting-memory): a 370-char context message was stored
 *  as "...anything that sound", the go-live date at char ~390 never reached a
 *  later prompt, and the only surviving mention was the assistant's own
 *  "I don't have the 14 November deadline" — which the model then repeated
 *  back, 3 runs out of 3. Same size as the answer cap: the two sides of an
 *  exchange are worth the same room. */
export const MAX_TURN_QUESTION_CHARS = 1200;

/** Append a completed exchange, oldest-evicted. Pure; never mutates `turns`. */
export function appendTurn(
  turns: readonly HistoryTurn[], q: string, a: string, screen?: string, from?: HistoryTurn['from'],
  screenSource?: string,
): HistoryTurn[] {
  const rawQuestion = String(q ?? '');
  // Marked when cut, so a truncated message never reads as the whole of it.
  const question = rawQuestion.length > MAX_TURN_QUESTION_CHARS
    ? `${rawQuestion.slice(0, MAX_TURN_QUESTION_CHARS)}…`
    : rawQuestion;
  const answer = String(a ?? '').slice(0, MAX_TURN_ANSWER_CHARS);
  if (!question.trim() || !answer.trim()) return [...turns];
  const shot = capScreen(screen);
  return [...turns, {
    q: question, a: answer, ...(shot ? { screen: shot } : {}), ...(from ? { from } : {}), ...(shot && screenSource ? { screenSource } : {}),
  }]
    .slice(-MAX_HISTORY_TURNS);
}

/** The screen text as a turn stores it: trimmed, capped, marked when cut. */
function capScreen(screen: unknown): string {
  const raw = String(screen ?? '').trim();
  return raw.length > MAX_TURN_SCREEN_CHARS ? capScreenText(raw, MAX_TURN_SCREEN_CHARS + SCREEN_TRUNCATION_MARKER.length) : raw;
}

/**
 * Fill in the screen text of a turn that is ALREADY recorded (2026-10-01).
 *
 * The live writer records the answer the moment it exists and attaches the
 * screen's text when its transcription arrives, which for a local model can be
 * tens of seconds later. Which turn:
 *   • a writer that HAS the turn it recorded passes it as `opts.turn`: that
 *     turn or none. When it is no longer in the ring (evicted, or the session
 *     was cleared while a 45-second local record was still being written) the
 *     text is dropped — a waiting turn with the same answer is then a
 *     DIFFERENT turn, and filling it would also stop that turn's own text from
 *     ever attaching. `null` means the writer's turn was never recorded.
 *   • a writer WITHOUT the turn (`opts.turn` undefined): the newest turn with
 *     that answer that is still WAITING, i.e. whose screen is
 *     `opts.placeholder` (what the writer recorded in its place).
 * Matching on the answer alone put a first turn's screen on a later turn that
 * happened to give the same answer and never had a screenshot.
 */
export function withTurnScreen(
  turns: readonly HistoryTurn[], a: string, screen: string,
  opts: { turn?: HistoryTurn | null; placeholder?: string } = {},
): HistoryTurn[] | null {
  const answer = String(a ?? '').slice(0, MAX_TURN_ANSWER_CHARS);
  const shot = capScreen(screen);
  if (!shot) return null;
  let at = opts.turn ? turns.indexOf(opts.turn) : -1;
  if (opts.turn === undefined) {
    if (!answer.trim()) return null;
    const waiting = opts.placeholder === undefined ? undefined : capScreen(opts.placeholder);
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i].a === answer && (waiting === undefined || (turns[i].screen ?? '') === waiting)) { at = i; break; }
    }
  }
  if (at < 0) return null;
  const next = [...turns];
  next[at] = { ...next[at], screen: shot };
  return next;
}

const STOP = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'has', 'was',
  'were', 'you', 'your', 'our', 'their', 'about', 'what', 'how', 'why', 'when', 'did', 'does',
  'can', 'could', 'would', 'should', 'they', 'them', 'been', 'into', 'more', 'than', 'then']);

/** Ordinary English words that are capitalised purely because they begin a
 *  sentence. Without this, "Tell me about the Cassandra migration" yields
 *  activeTopic = "Tell", and the next pronoun resolves against a verb — silently
 *  redirecting retrieval at nothing. */
const SENTENCE_STARTERS = new Set(['tell', 'what', 'how', 'why', 'when', 'where', 'who', 'which',
  'can', 'could', 'would', 'should', 'did', 'does', 'do', 'is', 'are', 'was', 'were', 'will',
  'explain', 'describe', 'walk', 'give', 'show', 'let', 'please', 'talk', 'help', 'compare',
  'summarize', 'summarise', 'list', 'write', 'and', 'but', 'so', 'now', 'okay', 'ok', 'also',
  'has', 'have', 'had']);

/** Capitalised tokens and code-ish identifiers — the things a pronoun usually
 *  refers back to. Deliberately conservative: a wrong entity silently redirects
 *  the next retrieval, which is worse than resolving nothing. */
export function extractEntities(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (v: string) => {
    if (seen.has(v)) return;
    seen.add(v);
    if (!STOP.has(v.toLowerCase())) out.push(v);
  };
  // A pasted text can hold thousands of capitals: what stands before one is read
  // backwards from it, and the words with a capital in mid-sentence are collected once.
  const lastBefore = (at: number): string => { let i = at; while (i > 0 && /\s/.test(text[i - 1])) i--; return text[i - 1] ?? ''; };
  let midSentence: Set<string> | undefined;
  const capitalInMidSentence = (token: string): boolean => {
    midSentence ??= new Set([...text.matchAll(/(?<=\s)[A-Z]\w*/g)].filter((m) => /[^.!?]/.test(lastBefore(m.index))).map((m) => m[0]));
    return midSentence.has(token);
  };

  for (const m of text.matchAll(/\b([A-Z][A-Za-z0-9]{2,}(?:\s+[A-Z][A-Za-z0-9]{2,})?)\b/g)) {
    const token = m[1];
    const idx = m.index ?? 0;
    // Sentence-initial = start of string, or preceded only by whitespace after
    // sentence-ending punctuation.
    const sentenceInitial = idx === 0 || /[.!?]/.test(lastBefore(idx));
    if (sentenceInitial && SENTENCE_STARTERS.has(token.split(/\s+/)[0].toLowerCase())) continue;
    // Any sentence's first word is capitalised, so that capital says nothing
    // (2026-09-24). SENTENCE_STARTERS only knew question words, and live STT
    // starts a segment mid-sentence: "Balance or do it layer 4 versus layer
    // 7?" (from "load balancer") made "Balance" an entity, and the next
    // question went out as "And why does it matter? (referring to: Balance)".
    // A plain Titlecase word there counts only when the text also capitalises
    // it mid-sentence; acronyms, CamelCase and two-word names keep their
    // own signal.
    if (sentenceInitial && /^[A-Z][a-z0-9]+$/.test(token)
        && !capitalInMidSentence(token)) continue;
    add(token);
    if (out.length === MAX_ENTITIES) return out;
  }
  for (const m of text.matchAll(/\b([a-z]+[A-Z]\w+|\w+\.\w+|\w+_\w+)\b/g)) {
    add(m[1]);
    if (out.length === MAX_ENTITIES) return out;
  }
  return out;
}

/**
 * Lowercase TOPIC of a question — what capitalisation-gated entity extraction
 * structurally cannot see (Defect D, 2026-08-01).
 *
 * "What does this lecture say about quantum computing?" holds no capitalised
 * token, so activeTopic stayed empty and the follow-up "Can you explain it
 * generally instead?" resolved nothing — the turn was answered about an
 * unrelated retrieved chunk. The topic of a question is usually its
 * about-complement or the definiendum; both are extractable without guessing.
 */
export function extractTopicPhrase(text: string): string | undefined {
  const q = String(text).trim().replace(/[?!.]+$/, '');
  const pats = [
    /\babout ((?:[\w-]+ ){0,4}[\w-]+)$/i,                       // "…about quantum computing"
    /\bwhat (?:is|are) (?:a |an |the )?((?:[\w-]+ ){0,3}[\w-]+)$/i, // "what is a mutex"
    /\b(?:explain|define|describe) (?:a |an |the )?((?:[\w-]+ ){0,3}[\w-]+)$/i,
    // "how do database indexes work" (2026-08-09). This shape is a COMPLETE
    // question whose subject is lowercase, so capitalisation-gated entity
    // extraction saw nothing and the self-contained guard let it inherit a
    // stale topic. The subject sits between the auxiliary and the verb.
    /\bhow (?:do|does|did) (?:a |an |the )?((?:[\w-]+ ){0,3}[\w-]+) (?:work|works|worked|behave|behaves|differ|differs|compare|compares)\b/i,
  ];
  for (const p of pats) {
    const m = q.match(p);
    if (!m) continue;
    const phrase = m[1]
      .split(/\s+/)
      .filter((w) => !STOP.has(w.toLowerCase()) || w.includes('-'))
      .join(' ')
      .trim();
    // A topic must carry substance: pure stop/aux residue resolves the next
    // pronoun at nothing, which silently redirects retrieval.
    if (phrase.length >= 3 && !SENTENCE_STARTERS.has(phrase.toLowerCase())) return phrase;
  }
  return undefined;
}

/**
 * People named in a question — conservative on purpose, like extractEntities.
 * A person is recognised only by an explicit person-shaped cue: a possessive
 * ("Leena's strongest signal"), a person title ("candidate Leena", "Dr Raman"),
 * or a who-question subject ("Who is Leena?"). A bare capitalised token is NOT
 * enough — that is exactly how Kubernetes became "she".
 */
// One shared NAME shape: an optional two-token capitalised name. Kept as a
// source string so the three cue patterns cannot drift apart, and — critically
// — so no cue can apply a case-insensitive flag to it. The title pattern used
// to be built with `/gi`, which made `[A-Z][a-z]{2,}` match ANY letters, and
// the optional second token then swallowed the following lowercase verb:
// "candidate Leena say" yielded the person "Leena say" (2026-08-09).
const PERSON_NAME_SRC = String.raw`[A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,})?`;

// Titles are matched case-insensitively by EXPLICIT alternation rather than the
// `i` flag, so case-insensitivity never leaks into the name group. Longest
// alternatives first so "Mrs" is not consumed as "Mr".
const POSSESSIVE_PERSON_RE = new RegExp(String.raw`\b(${PERSON_NAME_SRC})['’]s\b`, 'g');
const TITLE_PERSON_RE = new RegExp(
  String.raw`\b(?:[Cc]andidate|[Pp]rof(?:essor)?|[Mm]rs|[Mm]s|[Mm]r|[Dd]r)\.?\s+(${PERSON_NAME_SRC})`, 'g');
// `[Ww]ho` rather than a bare `who`: with no `i` flag this pattern could never
// match a sentence-initial "Who", so the who-question cue — one of the three
// documented cues — had never fired for a single real question (2026-08-09).
const WHO_PERSON_RE = new RegExp(String.raw`\b[Ww]ho\s+is\s+(${PERSON_NAME_SRC})\b`, 'g');

/**
 * Drop leading filler from a captured name.
 *
 * The two-token name shape lets a sentence-initial capital be absorbed as the
 * FIRST token — "Does Priya's profile…" captured "Does Priya", which then
 * reached the prompt verbatim as "(referring to: Does Priya)". add()'s own
 * guard could not catch it: it tests the whole captured string against
 * SENTENCE_STARTERS/STOP, and those sets hold single words.
 *
 * Never strips the last remaining token — a single filler word is add()'s job
 * to reject, and stripping to empty here would hide it.
 */
function trimLeadingFiller(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean);
  while (parts.length > 1) {
    const head = parts[0].toLowerCase();
    if (!SENTENCE_STARTERS.has(head) && !STOP.has(head)) break;
    parts.shift();
  }
  return parts.join(' ');
}

/**
 * Words before 's that name no person (2026-12-24). "There's also the import job", "Monday's interview, how long is it?"
 * and "Kafka's retention" each took the place of the person being talked about, so after "Who is Sarah Chen?" the next
 * "What did she say about the deadline?" went out as "(referring to: There)". "April", "May", "June" and "August" stay out
 * of the list, and so do tools that are first names: a colleague may be called that.
 */
const NOT_A_PERSON = new Set(('there here she they one another other each someone somebody anyone anybody everyone everybody nobody nothing something everything '
  + 'today yesterday tomorrow tonight monday tuesday wednesday thursday friday saturday sunday january february march july september october november december '
  + 'sales marketing legal finance engineering product support operations management procurement').split(' '));
const NAMES_AN_ORGANISATION = new Set(('google amazon microsoft apple facebook meta netflix uber airbnb spotify tesla intel nvidia adobe samsung apache natively '
  + 'america europe china india germany france japan canada britain england').split(' '));
const FIRST_NAME_AND_TOOL_RE = /^(?:cassandra|claude|jasmine|jenkins|julia|miro|ruby|travis)$/i;
function personBeforePossessive(captured: string): string | undefined {
  const parts = trimLeadingFiller(captured).split(/\s+/);
  // "Today Sarah's team said ..." is about Sarah.
  if (parts.length > 1 && /^(?:today|yesterday|tomorrow|tonight|there|here)$/i.test(parts[0])) parts.shift();
  const head = parts[0].toLowerCase();
  if (NAMES_AN_ORGANISATION.has(head) || (mentionsToolWord(parts[0]) && !FIRST_NAME_AND_TOOL_RE.test(head))) return undefined;
  return parts.length === 1 && NOT_A_PERSON.has(head) ? undefined : parts.join(' ');
}

export function extractPersonEntities(text: string): string[] {
  const s = String(text);
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (v: string | undefined) => {
    const t = trimLeadingFiller((v ?? '').trim());
    if (!t || seen.has(t) || STOP.has(t.toLowerCase()) || SENTENCE_STARTERS.has(t.toLowerCase())) return;
    seen.add(t); out.push(t);
  };
  for (const m of s.matchAll(POSSESSIVE_PERSON_RE)) add(personBeforePossessive(m[1]));
  for (const m of s.matchAll(TITLE_PERSON_RE)) add(m[1]);
  for (const m of s.matchAll(WHO_PERSON_RE)) add(m[1]);
  return out;
}

/**
 * The shared session bucket used when a caller has no conversation scope of
 * its own (no meeting, no sender). Re-exported by the store as
 * NO_CONVERSATION_SCOPE; defined here because the identity rule below needs it
 * and the store already depends on this module.
 */
export const SHARED_SESSION_BUCKET = 'engine';

/**
 * The identity of a CONVERSATION, which is not the evidence scope of one turn.
 *
 * Inside one meeting the evidence scope DRIFTS by design, because its
 * meetingId is a retrieval filter (scopeAdmits admits JIT chunks only for the
 * id the turn carries), not a name for the conversation:
 *
 *   typed chat, index not live yet   u:local|s:m:<session>
 *   typed chat, index live           u:local|m:live-meeting-current|s:m:<session>
 *   what-to-answer                   u:local|m:<session marker>|s:m:<session>
 *
 * `advance()` compared the full scope and reset on every one of those
 * transitions. Measured live (2026-09-24, tests/meeting-memory): the ring held
 * 7 turns, the JIT index came online, and the next turn saw 1 — everything the
 * user had told the overlay was gone, a few messages into every meeting.
 *
 * A real session id already names the meeting (resolveConversationSessionId
 * derives `m:<meeting>` for one, `s:<sender>` outside one), so under it the
 * meetingId is dropped from the identity. Without a session id, or under the
 * shared bucket, the meetingId IS the only meeting identity and stays in: a
 * different meeting must still reset (§12.3; ConversationState.test's reversal
 * corpus).
 */
export function conversationKey(scope: EvidenceScope): string {
  const session = String(scope.sessionId ?? '').trim();
  if (!session || session === SHARED_SESSION_BUCKET) return scopeKey(scope);
  return scopeKey({ ...scope, meetingId: undefined });
}

/**
 * Whether `scope` continues the conversation `state` was recorded in.
 *
 * A state with NO identity at all was seeded by recordAnswerSummary: a hotkey
 * press (Cmd+1 on a screenshot, Code hint, Brainstorm) that never goes through
 * orchestrate() opened the conversation. It was stored under this very session
 * id, so under a real one it IS this conversation. Treating it as foreign reset
 * the ring on the next typed message (measured 2026-10-29, e2e through the
 * compiled handler): Cmd+1 on a screenshot, then "what port does that use?",
 * and the ring held only the typed turn, the screenshot gone for good. Under
 * the shared bucket the session id names no conversation, so a seed there
 * still resets, as any scope drift does.
 */
export function isSameConversation(state: ConversationState, scope: EvidenceScope): boolean {
  if (state.scopeId === scopeKey(scope)) return true;
  if (state.scopeId === undefined && state.conversationId === undefined) {
    const session = String(scope.sessionId ?? '').trim();
    return Boolean(session) && session !== SHARED_SESSION_BUCKET;
  }
  return state.conversationId !== undefined && state.conversationId === conversationKey(scope);
}

export function emptyState(scope: EvidenceScope): ConversationState {
  return {
    scopeId: scopeKey(scope),
    conversationId: conversationKey(scope),
    activeEntities: [],
    turns: [],
    previousEvidenceIds: [],
    previousSourceIds: [],
    unresolvedReferences: [],
    updatedAt: 0,
  };
}

export interface AdvanceInput {
  scope: EvidenceScope;
  question: string;
  answerSummary?: string;
  evidenceIds?: string[];
  sourceIds?: string[];
  /** This turn's source decision, when it retrieved. Absent ⇒ the previous
   *  decision is PRESERVED, not cleared. */
  decision?: PriorTurnDecision;
  /** This turn's planned source types, when it retrieved. Absent or empty =>
   *  the previous turn's are PRESERVED, not cleared (see the field's note). */
  plannedSourceTypes?: readonly SourceType[];
  at?: number;
}

/** Bounded copy: state is size-capped by contract, and a pathological source
 *  list must not grow it without limit. */
const MAX_DECISION_SOURCES = 8;
const boundDecision = (d: PriorTurnDecision): PriorTurnDecision => ({
  question: d.question.slice(0, MAX_SUMMARY_CHARS),
  selectedSources: d.selectedSources.slice(0, MAX_DECISION_SOURCES),
  ignoredSources: d.ignoredSources.slice(0, MAX_DECISION_SOURCES),
  ...(d.precedenceReason ? { precedenceReason: d.precedenceReason } : {}),
});

const sameWords = (text: string | undefined) => String(text ?? '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}+#]+/gu, ' ').trim();

/**
 * Is `question` the previous question once more: the same words, or a follow-up that was answered too early and has its
 * last words now? The early one counts only while it has no recorded answer: "Why?", answered, then "Why not?" are two.
 */
function isAskedAgain(question: string, state: ConversationState): boolean {
  const before = sameWords(state.previousQuestion);
  const now = sameWords(question);
  if (!before || !now.startsWith(before)) return false;
  return now === before || (now[before.length] === ' ' && isReferentialTurn(state.previousQuestion ?? '')
    && sameWords(state.turns?.[state.turns.length - 1]?.q) !== before);
}

/** The anchors to keep for a second run of `question`, which is about to become the previous question. */
export function anchorsBefore(question: string, state: ConversationState): FollowUpAnchors | undefined {
  if (isAskedAgain(question, state)) return state.anchorsBefore;
  const { previousQuestion, activeTopic, activePerson, activeEntities, previousDecision } = state;
  return { previousQuestion, activeTopic, activePerson, activeEntities, previousDecision };
}

/**
 * The state as it was before `question` was first asked; the state itself for a new question.
 *
 * The same follow-up is often run twice: the hotkey pressed again, a heard question answered before it was finished, a
 * stopped answer asked once more. The first run had already become the previous question, so the second one was sent as
 * "Why did you choose that? (follow-up to: "Why did you choose that?")" and what "that" meant was lost (2026-12-24).
 */
export function stateBefore(question: string, state: ConversationState): ConversationState {
  if (!isAskedAgain(question, state)) return state;
  const own = sameWords(question);
  const turns = [...(state.turns ?? [])];
  while (turns.length && sameWords(turns[turns.length - 1].q) === own) turns.pop();
  return { ...state, ...(state.anchorsBefore ?? {
    previousQuestion: undefined, activeTopic: undefined, activePerson: undefined, activeEntities: [], previousDecision: undefined,
  }), turns };
}

/**
 * Advance the state after a turn.
 *
 * RESETS when the scope changes. A meeting change must not carry the previous
 * meeting's entities forward — the corpus contains two transcripts that REVERSE
 * each other's decisions precisely to make that failure visible.
 */
export function advance(prev: ConversationState | null, input: AdvanceInput): ConversationState {
  const sid = scopeKey(input.scope);
  // Same CONVERSATION, not same evidence scope — see conversationKey.
  const known = prev && isSameConversation(prev, input.scope) ? prev : emptyState(input.scope);
  const base = stateBefore(input.question, known);

  const fresh = extractEntities(input.question);
  // A self-contained question moves the conversation on (2026-09-24): its
  // subject may simply be one no extractor recognises ("How do you find a slow
  // query in production?"), and keeping the older topic then points the next
  // pronoun PAST the question it follows. Measured in a live interview:
  // "Postgres" from an MVCC question survived ten questions of a coding
  // problem, and "Can you write the code for it?" went out as "(referring to:
  // Postgres)". Only a turn that itself leans on the conversation (a pronoun,
  // a bare follow-up, a fragment) carries the topic and entities forward.
  const carries = isReferentialTurn(input.question);
  const merged = carries
    ? [...new Set([...fresh, ...base.activeEntities])].slice(0, MAX_ENTITIES)
    : fresh.slice(0, MAX_ENTITIES);
  const persons = extractPersonEntities(input.question);

  return {
    scopeId: sid,
    conversationId: conversationKey(input.scope),
    // Lowercase topics ("quantum computing", "a mutex") fall back to phrase
    // extraction — capitalisation-gated entities alone left activeTopic empty
    // for exactly the questions whose follow-ups need resolving (Defect D).
    activeTopic: fresh[0] ?? extractTopicPhrase(input.question) ?? (carries ? base.activeTopic : undefined),
    // Sticky: a turn about a technology must not evict the person (D9).
    activePerson: persons[0] ?? base.activePerson,
    activeEntities: merged,
    previousQuestion: input.question,
    anchorsBefore: anchorsBefore(input.question, known),
    previousAnswerSummary: input.answerSummary
      ? input.answerSummary.slice(0, MAX_SUMMARY_CHARS)
      : undefined,
    // The ring is PRESERVED across turns — that preservation is the whole fix.
    // `base` is already scope-aware (emptyState on a scope change), so a new
    // session cannot inherit the previous one's history.
    // An answer is appended here only when the caller already has it; the
    // manual-chat path does not (the stream has not finished), and completes
    // the turn via recordAnswerSummary instead.
    turns: input.answerSummary
      ? appendTurn(known.turns, input.question, input.answerSummary)
      : [...known.turns],
    previousEvidenceIds: input.evidenceIds ?? [],
    previousSourceIds: input.sourceIds ?? [],
    previousDecision: input.decision ? boundDecision(input.decision) : base.previousDecision,
    previousPlannedSourceTypes: input.plannedSourceTypes?.length
      ? [...new Set(input.plannedSourceTypes)]
      : base.previousPlannedSourceTypes,
    unresolvedReferences: [],
    updatedAt: input.at ?? 0,
  };
}

// Split by referent TYPE (deep-test D9, 2026-08-01): a personal pronoun refers
// to a person and must never resolve to a technology topic; the untyped union
// is how "she" became Kubernetes.
const PERSONAL_PRONOUN_RE = /\b(she|he|her|him|his|hers)\b/i;
// `its` added 2026-08-02: "What is its worst-case complexity?" is the canonical
// short follow-up, and the possessive was simply missing — the turn passed
// through unresolved and was answered as a fresh question.
const NONPERSON_PRONOUN_RE = /\b(it|its|that|this|those|these|they|them|the (?:same|latter|former)|there)\b/i;

/**
 * `its own` / `their own` is a fixed idiom meaning "separate / dedicated", and
 * it NEVER points outside the current sentence — its antecedent is always the
 * noun it modifies, which is present locally by construction.
 *
 * Live report 2026-08-12. "Explain mass-energy equivalence. Put the formula on
 * its own line as $$E=mc^2$$." (exactly 12 words, so `shortTurn` held) matched
 * NONPERSON_PRONOUN_RE on the `its` of "its own line" and was rewritten to
 * "... (referring to: Makefile)" — the previous, unrelated turn. That referent
 * then drove retrieval, and the turn came back DOCUMENT_FACT with
 * answerability NONE for a physics question.
 *
 * Stripping ONLY this idiom before pronoun detection is deliberately narrow:
 *
 *   - "What is its time complexity?"  `its` is not followed by `own`, so it is
 *     still a live referential pronoun (the 2026-08-02 canonical case).
 *   - "Put it on its own line."       the separate `it` still matches, so a
 *     genuinely bare follow-up still resolves.
 *
 * Two broader fixes were measured and rejected. Relaxing the explicit-entity
 * guards from `!pronoun` to `!personal` (which is all their own comment's
 * rationale actually supports) fixes this case but breaks "Put it on its own
 * line." and "Can you explain that in the context of Kubernetes?", because
 * extractEntities reports sentence-initial capitals as entities ("Put") and
 * cannot tell an entity BEFORE the pronoun from one after it. Raising or
 * lowering PRONOUN_RESOLUTION_MAX_WORDS just moves the boundary — this question
 * sat exactly on it, which is the fragility the 12-word comment already warns
 * about.
 *
 * The general problem (deciding whether a non-personal pronoun binds locally)
 * is NOT solved here. This closes one idiom that provably cannot bind
 * externally.
 */
const NONREFERENTIAL_POSSESSIVE_RE = /\b(?:its|their)\s+own\b/gi;

/**
 * "this meeting", "this call", "this week": a demonstrative naming the CURRENT
 * conversation or time, which never points at the previous topic (2026-10-15).
 * Typed "Summarize the key decisions from this meeting so far" (9 words, so a
 * short turn) matched NONPERSON_PRONOUN_RE on "this" and was rewritten to
 * "... (referring to: SRE)", the last question heard, which steered retrieval
 * and the answer to that one topic. Only `this` / `these`: "that project" and
 * "that meeting" can name something said earlier, and still resolve.
 */
const CURRENT_CONTEXT_DEMONSTRATIVE_RE = /\b(?:this|these)\s+(?:meeting|call|conversation|discussion|session|transcript|interview|lecture|class|chat|thread|week|month|quarter|year|morning|afternoon)s?\b/gi;

/**
 * An "it" that stands for nothing (2026-12-18): "is it worth mentioning Bradford", "is it ok to skip slide 9", "does it
 * matter which slide I show". The pronoun test read that "it" as a pointer back, the turn went out as a follow-up to
 * the previous question ("do my slides mention parking anywhere"), and 4 of 8 answers were about parking ("it doesn't
 * speak to parking at all"), 0 of 8 as asked. Only when a verb phrase or a clause follows the adjective ("to skip
 * ...", "mentioning ...", "which ...") and something follows that: "is it worth it", "is it true", "is it worth
 * mentioning" and "is it better than Tidewater" keep their "it". NATIVELY_EXPLETIVE_IT=0 gives back the earlier reading.
 */
const EXPLETIVE_IT_RE = /\b(?:is|was|isn['’]t|would|wouldn['’]t|will|does|doesn['’]t|did|could|can|should|might)\s+it\s+(?:be\s+)?(?:worth|ok(?:ay)?|fine|possible|true|safe|better|best|wise|smart|too (?:late|early|soon)|time|necessary|normal|common|rude|fair|legal|allowed|appropriate|a (?:good|bad) idea|make sense|matter|help|hurt)\s+(?=(?:to\s+\w+|\w+ing|that|if|whether|which|how|what|when|who)\s+\S)/gi;
/**
 * Two more "that"s which point at nothing earlier (2026-12-18). Found by replaying 756 recorded meetings through this
 * resolver and reading what was glued on.
 *   - Relative "that": "Write a function that reverses a linked list." went out as "(referring to: API, named in the
 *     previous answer)" and marked as a follow-up; "Implement a function that finds the top items." the same.
 *   - A "that" or "this" which means the sentence just before it IN THE SAME TURN: "I would need visa sponsorship. Is
 *     that possible?" went out as "(referring to: Leeds, named in the previous answer)"; "I am on two months notice.
 *     Is that a problem for you?" as "(referring to: Ines Carvalho ...)". Read so only when the turn opens with a
 *     sentence of four words or more that has no pronoun of its own and is not a bare acknowledgement: "Okay. Is that
 *     included?" and "That makes sense. Does it work offline?" still point back, and so does any "it", "they" or
 *     "them" ("I am moving house next month. Can I pause it?").
 * The resolved text replaces the question for the routing decision, marked as a follow-up, and goes into the prompt
 * (orchestrator, effectiveReq). In the prompt
 * the wrong name changed little: replayed 8 times each way on 12 questions that carried one, 1 of 96 answers differed
 * in substance. Wider readings were tried and dropped, each because it also took a CORRECT link off a real follow-up:
 * existential "there" ("Is there a deadline?" about the project just described), "something ... it", and letting a
 * name in the question outrank the name guessed from the previous answer ("Is it better than Tidewater?").
 * NATIVELY_NONREFERENTIAL_WORDS=0 turns this off.
 */
// Indefinite only ("a function that ...", "something that ..."): "the one that failed" and "the test that broke" name
// something already talked about and keep pointing back.
const RELATIVE_THAT_RE = /\b(?:(?:a|an|some|any|another)\s+(?:[a-z-]+\s+){0,2}?(?:function|method|class|program|script|query|service|algorithm|routine|endpoint|component|tool|test)|something|anything|everything|nothing|someone|anyone)\s+that\s+(?=[a-z])/gi;
const DEMONSTRATIVE_RE = /\b(?:that|this|those|these)\b/gi;
const ACKNOWLEDGEMENT_RE = /^(?:(?:ok(?:ay)?|right|sure|yes|yeah|yep|no|great|good|thanks|thank you|got it|i see|understood|makes sense|fair enough|awesome|brilliant|interesting|perfect|cool|alright|all right|well|so|and|but|hmm|um|uh)[\s,]*)+[.!?]*$/i;
function withoutSameTurnDemonstratives(text: string): string {
  const parts = text.split(/(?<=[.!?])\s+/).filter((x) => x.trim());
  if (parts.length < 2) return text;
  const first = parts[0].trim();
  if (first.split(/\s+/).filter(Boolean).length < 4 || ACKNOWLEDGEMENT_RE.test(first)) return text;
  if (PERSONAL_PRONOUN_RE.test(first) || NONPERSON_PRONOUN_RE.test(first)) return text;
  return `${first} ${parts.slice(1).join(' ').replace(DEMONSTRATIVE_RE, ' ')}`;
}

/** The question as the pronoun tests read it: idioms and words that point at nothing earlier are taken out. */
const pronounTextBefore20261218 = (q: string): string => {
  const base = q.replace(NONREFERENTIAL_POSSESSIVE_RE, ' ').replace(CURRENT_CONTEXT_DEMONSTRATIVE_RE, ' ');
  return process.env.NATIVELY_EXPLETIVE_IT === '0' ? base : base.replace(EXPLETIVE_IT_RE, ' ');
};
/** "How is your Java these days?" went out as "... (referring to: Thursday)": "these days" means nowadays. NATIVELY_THESE_DAYS_IDIOM=0 turns this off. */
const THESE_DAYS_RE = /\bthese\s+days\b/gi;
/**
 * "What have I told them so far?" went out as "... (referring to: rollback plan)", and every answer covered the
 * rollback alone (8 of 8; the cutover date and the budget, both said, were left out). The "them" that "I" TELL is the
 * people in the room, never a thing named earlier. Only "I" or "we" with "tell": "Have you told them the cutover
 * date?", "can you send them?" and "Who used them?" read as before, and so does any other pronoun in the same
 * question. "How do i tell them apart" is about things and reads as before too. NATIVELY_TOLD_THEM_PEOPLE=0 turns
 * this off.
 */
const TOLD_THEM_RE = /(\b(?:i|we)\b[^.?!,;]{0,40}?\b(?:told|tell|telling))\s+them\b(?!\s+(?:apart|from)\b)/gi;
const pronounText = (asked: string): string => {
  const q = process.env.NATIVELY_TOLD_THEM_PEOPLE === '0' ? asked : asked.replace(TOLD_THEM_RE, '$1');
  const text = process.env.NATIVELY_THESE_DAYS_IDIOM === '0' ? pronounTextBefore20261218(q) : pronounTextBefore20261218(q.replace(THESE_DAYS_RE, ' '));
  if (process.env.NATIVELY_NONREFERENTIAL_WORDS === '0') return text;
  return withoutSameTurnDemonstratives(text.replace(RELATIVE_THAT_RE, ' '));
};

/**
 * A pronoun licenses state resolution only in a SHORT turn (2026-08-02).
 *
 * A genuine follow-up is short because its subject lives elsewhere — the same
 * insight FOLLOW_UP_MAX_WORDS encodes in the classifier. A long turn containing
 * "this/that/it" almost always binds the pronoun to its own antecedent: "I paid
 * for the subscription yesterday, but the application still shows the free
 * plan. Please fix this immediately." is fully self-contained, and resolving
 * its "this" against state glued "(referring to: Array)" onto it — the previous
 * turn was a multiple-choice answer — rewriting a support request into
 * nonsense (measured, 2026-08-01). Twelve words is deliberately generous: it
 * admits every measured real follow-up ("Can you explain it generally
 * instead?") while excluding any turn long enough to state its own subject.
 */
const PRONOUN_RESOLUTION_MAX_WORDS = 12;

/**
 * A typed request that names what it is about (2026-12-18): "what do I say if they ask about cycling injuries"
 * (responseRequestNamesItsSubject) or "give me the short version of the bradford plan", "give me three questions to
 * ask them" (requestNamesItsObject). It is a new question. ONE definition for both places that need it: the
 * resolver, which leaves the question as typed, and advance(), which must not carry the older topic past it. With the
 * two apart, "why is that" after "give me three questions to ask them" went out as "(referring to: Leeds)", the
 * subject of the turn before.
 * A request for a bare value ("give me the number") and a relational fragment ("explain the difference") are not
 * such requests: they keep their handling.
 */
function namesItsOwnSubject(q: string): boolean {
  if (process.env.NATIVELY_OWN_SUBJECT_RESPONSE_REQUEST !== '0' && responseRequestNamesItsSubject(q)) return true;
  return requestNamesItsObject(q) && !isContinuationFragment(q) && !isBareFollowUp(q)
    && (!VALUE_RECALL_RE.test(q) || /\b(?:of|for|on|about)\s+\S/i.test(q));
}

/** Does this turn lean on the conversation for its subject? The same triggers
 *  resolveReference answers to: a pronoun in a short turn, a bare follow-up, a
 *  rephrase/refinement request, a continuation fragment. */
function isReferentialTurn(question: string): boolean {
  const q = String(question ?? '').trim();
  if (namesItsOwnSubject(q)) return false;
  const qForPronouns = pronounText(q);
  const shortTurn = q.split(/\s+/).filter(Boolean).length <= PRONOUN_RESOLUTION_MAX_WORDS;
  return (shortTurn && (PERSONAL_PRONOUN_RE.test(qForPronouns) || NONPERSON_PRONOUN_RE.test(qForPronouns)))
    || isBareFollowUp(q) || isResponseRequest(q) || isRefinementFollowUp(q) || isContinuationFragment(q);
}

/**
 * A QUOTED span is the strongest statement of subject a user can make.
 *
 * Live repro 2026-08-09: after "What do you think about remote work?", the turn
 * 'Give me an example answer for "Why do you want this role?"' was rewritten to
 * '… (referring to: remote work)' and the model produced an example answer
 * about remote work. The next turn inherited it too — two wrong answers in a
 * six-question manual run, with nothing in the output to reveal why.
 *
 * The self-contained guard below could not catch it: that guard is skipped
 * whenever the turn has a pronoun or is a response request, and this turn was
 * both ("you", in a short turn, phrased as "give me an example answer for X").
 * A quoted subject has to win regardless of those flags, so it is checked
 * FIRST and independently.
 *
 * Matching is deliberately conservative — a false positive silently disables
 * resolution for an ordinary follow-up:
 *   - double quotes (straight or curly) need 2+ characters between them;
 *   - single quotes additionally need BOUNDARIES on both sides, so the
 *     apostrophes in "doesn't that work?" or "the role's scope" cannot pair up
 *     into a phantom quotation.
 */
const QUOTED_SUBJECT_RES: readonly RegExp[] = [
  /"([^"]{2,})"/,
  /“([^”]{2,})”/,
  /(?:^|[\s(\[:;,—–-])['‘]([^'’]{2,})['’](?=$|[\s).,?!\]:;—–-])/,
];

/**
 * A quoted SUBJECT is a clause; a quoted TERM is a word (2026-08-10).
 *
 * The double-quote branch originally had no discrimination at all — 2+ chars,
 * no boundary rule — and returned ahead of every other gate. So
 * `Did she say "no"?` and `Why did she call it "flaky"?` lost their
 * activePerson binding to a scare-quoted word, and any pasted error string or
 * code snippet did the same.
 *
 * Requiring 2+ WORDS is the discriminator. Every real case this gate exists for
 * quotes a whole question — "Why do you want this role?", "What is your
 * greatest weakness?" — while scare quotes, quoted identifiers and quoted error
 * tokens are single words. Applied to all three branches so the quote style a
 * user happens to type cannot change the outcome.
 */
function hasQuotedSubject(q: string): boolean {
  for (const re of QUOTED_SUBJECT_RES) {
    const m = q.match(re);
    if (m && (m[1] ?? '').trim().split(/\s+/).filter(Boolean).length >= 2) return true;
  }
  return false;
}

/**
 * Nouns that cannot denote on their own — the classifier's own relational set.
 *
 * `extractTopicPhrase` happily returns "difference", "steps", "tradeoffs" as a
 * topic, because for the STATE-ADVANCE path that is fine: it is a reasonable
 * thing to store as `activeTopic`. It is NOT evidence the current question
 * states its own subject, and treating it as such made
 * "Can you explain the difference?" self-contained — pre-empting the
 * continuation-fragment branch that exists precisely for that shape
 * (regression found in review, 2026-08-10).
 *
 * Kept as a literal mirror of turn-classifier's CONTINUATION_NOUN_RE rather
 * than an import, because that regex is unanchored and used for a different
 * question ("does this turn contain a relational noun"); here the test is
 * "is the extracted phrase HEADED by one".
 */
const RELATIONAL_HEAD_RE =
  /^(?:the\s+|a\s+|an\s+)?(?:examples?|details?|alternatives?|options?|differences?|difference|trade-?offs?|pros|cons|benefits?|drawbacks?|advantages?|disadvantages?|use ?cases?|steps?|reasons?|comparisons?|comparison|syntax|summary|explanation|definitions?|definition|specifics?|clarification|more|thoughts?|opinions?|feedback|suggestions?|recommendations?|takeaways?|ideas?)\b/i;

/** Openers that are anaphoric by construction: "what about X" always means
 *  "X, in relation to what we were just discussing". */
const ANAPHORIC_OPENER_RE = /^(?:so\s+|and\s+|but\s+)?(?:what|how)\s+about\b/i;

/**
 * The question's OWN subject, when it states one in lowercase (2026-08-09).
 *
 * `extractEntities` is capitalisation-gated, so the self-contained guard was
 * blind to "How do database indexes work?" and "…a question about salary
 * expectations" — both complete questions that then inherited a stale topic.
 *
 * The pronoun filter is load-bearing, not defensive. extractTopicPhrase returns
 * "it simply" for "Can you explain it more simply?" — a phrase assembled out of
 * pronouns is retrieval residue, not a subject, and accepting it would classify
 * a genuine follow-up as self-contained and stop it resolving. That is the trap
 * this filter exists to avoid; it was measured before the fix, not guessed.
 */
const PRONOUN_TOKEN_RE =
  /\b(?:i|me|my|mine|we|us|our|ours|you|your|yours|he|him|his|she|her|hers|it|its|they|them|their|theirs|this|that|these|those)\b/i;
function ownSubjectPhrase(q: string): string | undefined {
  // "What about X?" is anaphoric however concrete X is.
  if (ANAPHORIC_OPENER_RE.test(q.trim())) return undefined;
  // A relational noun is not a subject — see RELATIONAL_HEAD_RE.
  if (isContinuationFragment(q)) return undefined;
  const phrase = extractTopicPhrase(q);
  if (!phrase || PRONOUN_TOKEN_RE.test(phrase)) return undefined;
  if (RELATIONAL_HEAD_RE.test(phrase.trim())) return undefined;
  return phrase;
}

/** "what does it say about X" — "it" is the material. "Detection, what was it?"
 *  — the subject precedes the pronoun clause. Either way the turn names its own
 *  subject; a stale topic must not be glued on. The bare forms ("what does it
 *  say?", "what was it?") carry no subject and still resolve as before. */
const DOC_SAYS_RE = /\b(?:what|which|where)\s+(?:does|do|did)\s+(?:it|this|that)\s+(?:say|state|mention|list|show)\b/i;
const LEADING_SUBJECT_THEN_PRONOUN_RE = /^(?:(?:so|and|okay|ok|right|um|uh|remind me|tell me|quick one)[,\s]+)*(?:the\s+)?([A-Za-z][\w./-]*(?:\s+[\w./-]+){0,4}),\s*(?:what|how|when|where|who)\s+(?:was|is|were|are|does|did)\s+(?:it|that|this)\b/i;
export function pronounIsDocumentDeictic(q: string): boolean {
  const t = q.trim();
  if (DOC_SAYS_RE.test(t)) {
    const after = t.replace(DOC_SAYS_RE, '').replace(/^\s*(?:about|regarding|on|for|of)\b/i, '').trim();
    return /[A-Za-z0-9]/.test(after.replace(/[?.!]+$/, '')) && !PRONOUN_TOKEN_RE.test(after.split(/\s+/)[0] ?? '');
  }
  const m = t.match(LEADING_SUBJECT_THEN_PRONOUN_RE);
  if (m) { const subj = m[1].trim(); return subj.length >= 3 && !PRONOUN_TOKEN_RE.test(subj) && !/^(?:it|that|this|so|and|ok|okay)$/i.test(subj); }
  return false;
}

export interface ResolvedReference {
  resolved: string;
  usedState: boolean;
  referent?: string;
  /**
   * WHY this outcome — observability only (context-debug logging), never
   * consulted by routing. Stable machine-readable identifiers.
   */
  reason?:
    | 'NO_CONVERSATION_STATE'
    | 'NO_REFERENT_TRIGGER'
    | 'CURRENT_QUESTION_CONTAINS_EXPLICIT_ENTITY'
    | 'PRONOUN_RESOLVED_TO_ACTIVE_PERSON'
    | 'RESOLVED_TO_ACTIVE_TOPIC'
    | 'REPHRASE_ANCHORED_TO_PREVIOUS_QUESTION'
    | 'ANCHORED_TO_PREVIOUS_QUESTION'
    | 'PERSONAL_PRONOUN_NO_KNOWN_PERSON'
    | 'CURRENT_TURN_SELF_CONTAINED'
    // T7 (2026-08-28): the state belongs to a DIFFERENT scope than this turn.
    | 'SCOPE_CHANGED'
    // 2026-09-11: "repeat the number" resolved to the most recent answer in the
    // ring that actually carries one, not to the immediately previous answer.
    | 'VALUE_RECALL_FROM_HISTORY'
    // F-CTX-05 (2026-11-13): the previous question named nothing ("the second
    // one on your resume", "a project you're proud of"); its ANSWER did.
    | 'RESOLVED_FROM_PREVIOUS_ANSWER'
    // 2026-12-31: the same, but the user had answered aloud in other words than the app suggested.
    | 'RESOLVED_FROM_SPOKEN_ANSWER';
}

/** Words an answer commonly opens with that are capitalised only because they start it. */
const ANSWER_OPENERS = new Set(['the', 'a', 'an', 'sure', 'yes', 'yeah', 'no', 'well', 'okay', 'ok', 'right', 'honestly',
  'absolutely', 'great', 'good', 'we', 'it', 'its', 'my', 'our', 'at', 'in', 'on', 'for', 'when', 'while', 'after',
  'before', 'during', 'there', 'here', 'one', 'first', 'second', 'third', 'both', 'each', 'every', 'they', 'he', 'she',
  'you', 'i', 'i\'d', 'i\'m', 'that', 'this', 'these', 'those', 'definitely', 'certainly', 'actually', 'basically',
  'mostly', 'mainly', 'primarily', 'thanks', 'thank', 'hi', 'hello', 'over', 'from', 'with', 'by', 'as', 'to', 'if']);

/**
 * The entity the previous ANSWER named first, when the previous QUESTION named
 * none of its own (F-CTX-05, 2026-11-13).
 *
 * P2-s05: "Okay. What about the second one on your resume?" → "The second is
 * Atlas Search, a Python relevance pipeline." → "And how did you test it?" went
 * out as a follow-up to the QUESTION, which names nothing; only the answer says
 * which project "the second one" is, and the evidence held both. The answer is
 * still never evidence: this is a POINTER, used to say what the follow-up is
 * about and to steer retrieval at it; facts about it come from the evidence.
 *
 * Conservative on purpose — a wrong referent redirects retrieval:
 *  - only when the previous question had no entity of its own (a question that
 *    named "Kafka" keeps Kafka, whatever the answer mentioned first);
 *  - only the answer recorded for THAT question (the ring entry whose question
 *    matches previousQuestion), never an older or a mis-paired one;
 *  - only the first sentence, and only a capitalised name or identifier.
 *
 * NOT A NAME (2026-12-17). Read back from 1,420 recorded requests, 212 carried a referent and most of the ones taken
 * from an answer were the answer's first word: "Not yet. We've paid the deposit" gave "(referring to: Not, named in
 * the previous answer)", and the same for Last, Species, Onboarding, Sage, Twenty, Cash, Below. Any sentence's first
 * word is capitalised, so that capital says nothing (the rule extractEntities has had since 2026-09-24). A plain
 * Titlecase word that opens the sentence now counts only when the conversation also capitalises it mid-sentence, or
 * when the answer introduces it as a name ("Ledgerline, a Go service", "Atlas is a Python pipeline");
 * otherwise the answer names nothing we can trust and there is no referent from it, which is the conservative side: a
 * later capitalised word ("Atlas is a Python pipeline" -> Python) would be a worse guess than none. A weekday, a month
 * or a number word is never the referent ("on Saturday 19 June" gave "(referring to: Saturday)").
 * NATIVELY_REFERENT_OPENER_RULE=0 turns this off.
 */
const CALENDAR_AND_NUMBER_WORDS = new Set(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen',
  'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy',
  'eighty', 'ninety', 'hundred', 'thousand', 'million', 'half', 'today', 'tomorrow', 'yesterday']);
export function previousAnswerReferent(state: ConversationState | null): string | undefined {
  const pq = state?.previousQuestion?.trim();
  if (!state || !pq) return undefined;
  if (extractEntities(pq).length > 0) return undefined;
  const norm = (t: string) => t.replace(/…$/, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const want = norm(pq);
  let answer: string | undefined;
  for (let i = (state.turns?.length ?? 0) - 1; i >= 0; i--) {
    const tq = norm(state.turns[i].q);
    if (tq && (tq === want || (state.turns[i].q.endsWith('…') && want.startsWith(tq)))) { answer = state.turns[i].a; break; }
  }
  if (!answer?.trim()) return undefined;
  const first = answer.trim().split(/(?<=[.!?;])\s+/)[0] ?? '';
  for (const m of first.matchAll(/\b([A-Z][A-Za-z0-9]{2,}(?:\s+[A-Z][A-Za-z0-9]{2,})?|[a-z]+[A-Z]\w+)\b/g)) {
    const token = m[1];
    const head = token.split(/\s+/)[0].toLowerCase();
    if (STOP.has(head) || SENTENCE_STARTERS.has(head) || ANSWER_OPENERS.has(head)) continue;
    if (process.env.NATIVELY_REFERENT_OPENER_RULE === '0') return token;
    if (CALENDAR_AND_NUMBER_WORDS.has(head)) continue;
    const opensSentence = /^[\s*_"'“‘(\[]*$/.test(first.slice(0, m.index ?? 0));
    if (opensSentence && /^[A-Z][a-z0-9]+$/.test(token)) {
      const spoken = [answer, pq, ...(state.turns ?? []).flatMap((t) => [t.q, t.a])].join('\n');
      // On one line only: a question without its "?" ran on into the answer under it, and every opener counted (2026-12-24).
      const midSentence = new RegExp(String.raw`[^.!?;:\s*_]\**[^\S\n]+\**${token}\b`).test(spoken);
      // An answer that INTRODUCES a name opens with it too: "Ledgerline, a Go reconciliation service I led", "Atlas is a
      // Python pipeline". That shape, on a word the conversation never writes in lowercase, is a name.
      const rest = first.slice((m.index ?? 0) + token.length);
      const introduced = /^\**(?:,\s+(?:a|an|the|our|my)\s|\s+(?:is|was)\s+(?:a|an|the|our|my)\s)/i.test(rest)
        && !new RegExp(String.raw`\b${token.toLowerCase()}\b`).test(spoken);
      if (!midSentence && !introduced) return undefined;
    }
    return token;
  }
  return undefined;
}

// "can you repeat the number" / "what was the percentage again" / "remind me
// of the date" ask for a VALUE the assistant already gave. Measured in a
// looking-for-work chain (2026-09-11): after "explain the second point again"
// (a fencing-token answer with no number in it), "can you repeat the number"
// anchored to that answer and the model repeated it, number-less — while the
// 0.8% / 24-hour answers sat two turns back in the same ring. The referent of
// a value-recall is the most recent answer that HOLDS such a value.
const VALUE_RECALL_RE = /\b(?:repeat|say (?:that )?again|remind me(?: of)?|what was|what were|recall|give me|tell me)\b[\s\S]{0,40}?\b(?:number|numbers|figure|figures|percentage|percent|amount|date|dates|value|rate|count|ttl|timeline|cost|price|salary|range|total|deadline|year|years|version)\b/i;
const VALUE_RECALL_MAX_WORDS = 9;
const CARRIES_VALUE_RE = /\d/;
export function valueRecallReferent(question: string, turns: readonly HistoryTurn[] | undefined): string | null {
  const q = question.trim();
  if (!q || !VALUE_RECALL_RE.test(q)) return null;
  if (q.split(/\s+/).filter(Boolean).length > VALUE_RECALL_MAX_WORDS) return null;
  if (!turns?.length) return null;
  const last = turns[turns.length - 1];
  // The immediately previous answer carries a value: the ordinary anchoring
  // below already points at it, and nothing here should second-guess that.
  if (CARRIES_VALUE_RE.test(last.a)) return null;
  for (let i = turns.length - 2; i >= 0; i--) {
    const a = turns[i].a;
    if (!CARRIES_VALUE_RE.test(a)) continue;
    // The first sentence that carries the value, so the referent stays a
    // pointer rather than a second copy of the answer.
    const sentence = a.split(/(?<=[.!?])\s+/).find((t) => CARRIES_VALUE_RE.test(t)) ?? a;
    return sentence.replace(/\s+/g, ' ').trim().slice(0, 200);
  }
  return null;
}

/**
 * Resolve a bare follow-up against state.
 *
 * Returns the question UNCHANGED when there is nothing to resolve against —
 * guessing a referent silently redirects retrieval at a document the user never
 * mentioned, which is worse than asking.
 *
 * REWRITTEN 2026-08-01 (Defect D): detection and resolution previously used
 * DISJOINT gates — `isBareFollowUp` (turn-classifier) flagged "What should I
 * say?" and "Why not?" which PRONOUN_RE could not resolve, while "Can you
 * explain it generally instead?" carried a resolvable pronoun but exceeded the
 * bare-follow-up word cap and was planned as a fresh question. Every reported
 * failure fell in a cell where the two gates disagreed. The resolver now
 * accepts the union of both gates and falls back to the previous QUESTION as
 * the referent when no topic/entity exists — the previous answer stays a
 * referent-only summary, never evidence.
 */
const WHY_OWN_SUBJECT_RE = /^(?:(?:and|so|but|okay|ok|right|well)[,\s]+)*why\s+(.{1,40}?)\?*\s*$/i;
const WHY_POINTS_BACK_RE = /^(?:not|so|then|though|that|this|it|those|these|them|they|he|she|him|her|the|is|was|were|are|did|do|does|would|should|could|can|will)\b/i;
const WHY_SELF_SUBJECT_RE = /^(?:us|here|now|this (?:role|job|company|position|team|industry|sector|field|city|location|site|office|move))$/i;
function whyNamesItsSubject(q: string): boolean {
  if (process.env.NATIVELY_WHY_OWN_SUBJECT === '0') return false;
  const m = WHY_OWN_SUBJECT_RE.exec(q.trim());
  if (!m) return false;
  const rest = m[1].trim();
  if (rest.split(/\s+/).length > 3) return false;
  if (WHY_SELF_SUBJECT_RE.test(rest)) return true;
  return !WHY_POINTS_BACK_RE.test(rest) && !PRONOUN_TOKEN_RE.test(rest);
}

export function resolveReference(
  question: string,
  state: ConversationState | null,
  scope?: EvidenceScope,
  /** `heard`: the question was spoken by the other side (not typed, not the user's own words). Optional so every
   *  existing caller is unchanged; only a reading that is safe for heard questions alone looks at it. `speech`: the
   *  meeting's recent speech ("[ME]: ...", "[INTERVIEWER]: ..."). */
  opts?: { heard?: boolean; modeId?: string; speech?: string },
): ResolvedReference {
  const q = question.trim();
  if (!state) return { resolved: q, usedState: false, reason: 'NO_CONVERSATION_STATE' };

  // T7 (2026-08-28) — SCOPE CHECK. `continuitySourceIds` below has always
  // compared `state.scopeId` before reusing source ids; this function never did,
  // though it reuses something more dangerous: the active TOPIC, which rewrites
  // the retrieval query itself.
  //
  // `advance()` does reset on scope change, but `orchestrate()` resolves the
  // referent BEFORE it advances — so the first turn after any meeting or mode
  // change resolved against the previous scope's topic, and a "that project"
  // follow-up silently pointed at the project from the meeting that just ended.
  // Resetting on write cannot protect a read that happens first.
  //
  // Scope is OPTIONAL so callers that genuinely have none behave exactly as
  // before; only a caller that knows its scope gets the check.
  // Conversation identity, the same rule advance() applies: a meetingId drift
  // inside one session is not a scope change (see conversationKey).
  if (scope && isRetrievalFixEnabled('referentScopeCheck') && !isSameConversation(state, scope)) {
    return { resolved: q, usedState: false, reason: 'SCOPE_CHANGED' };
  }
  const latest = state;
  state = stateBefore(q, state);

  // Pronoun DETECTION only: drop the `its own` / `their own` idiom, which can
  // never refer outside the sentence (see NONREFERENTIAL_POSSESSIVE_RE). `q`
  // itself is untouched — this must not alter the question that gets resolved,
  // word-counted, or handed to retrieval.
  const qForPronouns = pronounText(q);

  const pronounAnywhere = PERSONAL_PRONOUN_RE.test(qForPronouns) || NONPERSON_PRONOUN_RE.test(qForPronouns);
  const qBefore = pronounTextBefore20261218(q);
  const boundInTurn = !pronounAnywhere && (PERSONAL_PRONOUN_RE.test(qBefore) || NONPERSON_PRONOUN_RE.test(qBefore));
  const shortTurn = q.split(/\s+/).filter(Boolean).length <= PRONOUN_RESOLUTION_MAX_WORDS;
  const personal = PERSONAL_PRONOUN_RE.test(qForPronouns) && shortTurn;
  const pronoun = pronounAnywhere && shortTurn;
  const bare = isBareFollowUp(q);
  // A REFINEMENT of the previous answer ("in simple words", "shorter", "as a
  // one-liner") is a rephrasing request too (2026-09-11). Measured in a
  // negotiation chain: "in simple words" after the net-45 answer carried no
  // trigger this resolver knew, retrieved on its own three words, and the
  // model summarised unrelated MSA clauses. The manual surface already knows
  // the shape (FollowUpResolver); sharing it anchors the turn to the previous
  // question so the same sources ground the simpler wording.
  const rephrase = isResponseRequest(q) || isRefinementFollowUp(q);
  const fragment = isContinuationFragment(q);

  // A QUOTED subject beats inherited state UNCONDITIONALLY (2026-08-09), so it
  // is resolved FIRST — ahead of every trigger gate below.
  //
  // Hoisted above the trigger check deliberately. Both of these carry their own
  // quoted subject and must behave identically:
  //
  //   'Give me an example answer for "Why do you want this role?"'          (9 words)
  //   'Give me an example answer for "Tell me about a conflict you resolved"' (11 words)
  //
  // Before this, the first was corrupted with the stale topic and the second
  // escaped only because it exceeded PRONOUN_RESOLUTION_MAX_WORDS — same shape,
  // opposite outcome, decided by word count. Now both return here, with a
  // reason that says why rather than "no trigger".
  if (hasQuotedSubject(q)) {
    return { resolved: q, usedState: false, reason: 'CURRENT_QUESTION_CONTAINS_EXPLICIT_ENTITY' };
  }
  // "What do I say if they ask about cycling injuries" names its own subject (2026-12-18): it is a new question, not a
  // request to rephrase the previous answer, and "they" in it is the audience, not a person to resolve. Returned
  // here, ahead of the pronoun and rephrase branches, for the same reason as the quoted subject above.
  // NATIVELY_OWN_SUBJECT_RESPONSE_REQUEST=0 gives back the earlier reading.
  if (namesItsOwnSubject(q)) {
    return { resolved: q, usedState: false, reason: 'CURRENT_QUESTION_CONTAINS_EXPLICIT_ENTITY' };
  }
  // "Why Bristol?", "Why us?", "Why this role?" name what they ask about (2026-12-18). Two words long, they passed
  // every own-subject guard below (a lone capitalised word after "Why" is not read as an entity) and went out as
  // "Why Bristol? (referring to: Six Sigma)", the topic of an earlier, unrelated answer. Replayed right after a
  // question about a certificate, "Why now?" was answered about the certificate in 6 of 7 with the tail (2 of 3 with
  // only this part off), 0 of 7 without it; at three other moments it made no difference (9 replays each way).
  // "Why is that?", "Why not?" and "Why the change?" point back and resolve as before. Heard questions in Looking for
  // work only: that is where it was measured, and "Why Python?" after a design answer may well mean the design.
  // NATIVELY_WHY_OWN_SUBJECT=0 turns this off.
  if (opts?.heard === true && opts.modeId === 'looking-for-work' && whyNamesItsSubject(q)) {
    return { resolved: q, usedState: false, reason: 'CURRENT_QUESTION_CONTAINS_EXPLICIT_ENTITY' };
  }
  // A HEARD "What about more users?" asks about users (2026-12-18). Five words with "more" made it a request to
  // rework the last answer: after a question about integrations the reply led with the integrations again in 7 of
  // 12 replays, 0 of 12 sent as heard. Sent with no bracket at all: the one that would replace the rephrasing mark
  // ("referring to: Setup, named in the previous answer") pulled that line into 3 of 12 answers, 0 of 12 without.
  // Heard questions only: typed, "any more ideas?" is a request to the assistant and stays one.
  if (opts?.heard === true && comparativeNamesAThing(q)) {
    return { resolved: q, usedState: false, reason: 'CURRENT_QUESTION_CONTAINS_EXPLICIT_ENTITY' };
  }
  // The same goes for a request that names what to work on ("give me the short version of the bradford plan", "give
  // me three questions to ask them"; see namesItsOwnSubject). Two later rules used to tie it to an earlier turn: the
  // value recall below ("give me ... version" reads as "repeat the number") glued on a sentence from two answers
  // back, and "them", the people in the room, was resolved to a name from the previous answer.
  // A value-recall points at the most recent answer that HOLDS a value.
  {
    const valueRef = valueRecallReferent(q, state.turns);
    if (valueRef) {
      return { resolved: `${q} (referring to: ${valueRef})`, usedState: true, referent: valueRef, reason: 'VALUE_RECALL_FROM_HISTORY' };
    }
  }
  // A pronoun that points at the DOCUMENT, not the previous topic (2026-09-07,
  // measured in a 1,000-turn live campaign): "What does it say about the Step
  // 4?" and "Remind me, Detection, what was it?" both carry "it", so every
  // own-subject guard below was skipped and the previous turn's topic was glued
  // on — "(referring to: milestones 2 title)", "(referring to: risks 3 title)"
  // — and the answer came from the wrong file. "What does it say about X" is
  // the material speaking; "<Subject>, what was it?" names its subject before
  // the pronoun. Both are self-contained when they carry a subject of their own.
  if (pronoun && pronounIsDocumentDeictic(q)) {
    return { resolved: q, usedState: false, reason: 'CURRENT_QUESTION_CONTAINS_EXPLICIT_ENTITY' };
  }

  if (!pronoun && !bare && !rephrase) {
    return {
      resolved: q, usedState: false,
      // Distinguish "no trigger at all" from "a pronoun exists but the turn is
      // long enough to bind it internally" — the second is the contamination
      // class this gate closes, and telemetry needs to see it as a decision.
      // A "that" the 2026-12-18 readings bound inside the turn counts here too: the label is unchanged for it.
      reason: pronounAnywhere || boundInTurn ? 'CURRENT_TURN_SELF_CONTAINED' : 'NO_REFERENT_TRIGGER',
    };
  }

  // A LOWERCASE subject counts too (2026-08-09). Checked ahead of the entity
  // guard and — unlike it — also on REPHRASE turns, because "How should I
  // answer a question about salary expectations?" is a response request that
  // nonetheless names exactly what it is about. `!pronoun` is still required:
  // "Has she used GCP?" carries the entity GCP but genuinely needs the person
  // slot, so an entity/topic must never override a live pronoun.
  if (!pronoun && ownSubjectPhrase(q)) {
    return { resolved: q, usedState: false, reason: 'CURRENT_QUESTION_CONTAINS_EXPLICIT_ENTITY' };
  }

  // SELF-CONTAINED questions get no referent (deep-test D9): "How many
  // students used CampusMesh?" is five words starting with "how", so the bare
  // gate fired and glued "(referring to: exact interview process)" onto a
  // question that already names its own subject. An explicit entity in the
  // current question always takes precedence over inherited state.
  if (!pronoun && !rephrase && extractEntities(q).length > 0) {
    return { resolved: q, usedState: false, reason: 'CURRENT_QUESTION_CONTAINS_EXPLICIT_ENTITY' };
  }

  // The previous ANSWER named what this follow-up is about when the previous
  // question named nothing (F-CTX-05). Not for a personal pronoun (people bind
  // to the person slot only) and not for a rephrase request, which is about
  // how to say the previous answer, not about a thing it named.
  if (!personal && !rephrase && (pronoun || bare || fragment)) {
    // TYPED again, "Why?" asks about the answer it just got. HEARD again, it is one spoken question answered twice.
    const fromAnswer = (opts?.heard === true ? undefined : previousAnswerReferent(latest)) ?? previousAnswerReferent(state);
    // The user said something else than the app had suggested: then "it" is in their words (2026-12-31). Suggested "the
    // Kafka setup", said "a billing service", and "How did you test it?" was answered about Kafka, 4 of 4. Not when
    // they named the same thing in other words, and never the referent of later turns: it is a sentence, not a name.
    const suggestion = state.turns?.[state.turns.length - 1]?.a ?? '';
    const aloud = fromAnswer && opts?.heard === true ? answeredAloud(opts.speech, state.previousQuestion, suggestion, 160) : '';
    if (fromAnswer && aloud && !aloud.toLowerCase().includes(fromAnswer.toLowerCase())) {
      return { resolved: `${q} (referring to: what the user answered aloud, "${aloud}")`, usedState: true, reason: 'RESOLVED_FROM_SPOKEN_ANSWER' };
    }
    if (fromAnswer) {
      return {
        resolved: `${q} (referring to: ${fromAnswer}, named in the previous answer)`,
        usedState: true, referent: fromAnswer, reason: 'RESOLVED_FROM_PREVIOUS_ANSWER',
      };
    }
  }

  // Personal pronouns resolve ONLY to a person; everything else resolves to
  // the topic. No known person → anchor to the previous QUESTION rather than
  // guess a topic — a wrong referent silently redirects retrieval.
  const referent = personal
    ? state.activePerson
    : state.activeTopic ?? state.activeEntities[0];

  // "What should I say?" asks how to DELIVER the previous exchange, not a new
  // fact. Embedding the previous question keeps its salient terms in the
  // retrieval query, so the same sources ground the rephrasing.
  if (rephrase && state.previousQuestion) {
    return {
      resolved: `${q} (rephrasing request: how to phrase the answer to "${state.previousQuestion}"${referent ? `, topic: ${referent}` : ''})`,
      usedState: true,
      referent: referent ?? state.previousQuestion,
      reason: 'REPHRASE_ANCHORED_TO_PREVIOUS_QUESTION',
    };
  }

  // A relational fragment takes its antecedent from the turn IMMEDIATELY before
  // it, not from the topic slot (2026-08-02). activeTopic persists across turns
  // and goes stale exactly when a fragment arrives after a turn that set no
  // topic of its own: "qraphql?" is lowercase and matches no topic pattern, so
  // activeTopic stayed on the older "rest api", and resolving "examples"
  // against it would have answered about neither subject. The previous QUESTION
  // is always the fragment's real antecedent. Skipped when that question is
  // itself a fragment, or a chain of them anchors to nothing.
  if (fragment && state.previousQuestion && !isContinuationFragment(state.previousQuestion)) {
    return {
      resolved: `${q} (follow-up to: "${state.previousQuestion}")`,
      usedState: true,
      referent: state.previousQuestion,
      reason: 'ANCHORED_TO_PREVIOUS_QUESTION',
    };
  }

  if (referent) {
    return {
      resolved: `${q} (referring to: ${referent})`, usedState: true, referent,
      reason: personal ? 'PRONOUN_RESOLVED_TO_ACTIVE_PERSON' : 'RESOLVED_TO_ACTIVE_TOPIC',
    };
  }

  // No topic and no entity — a bare follow-up can still anchor to the previous
  // question itself ("Why not?" after "What is a mutex?").
  //
  // Not on the strength of she/he alone (2026-09-24): a person is never a
  // question. In a meeting "she" is usually the other speaker, and "What
  // numbers did she give for the webhook service?" went out as a follow-up to
  // the candidate's own last design answer — which the model then answered
  // about, with the numbers sitting in its evidence. "What did he mean by
  // that?" still anchors, on "that".
  const nonPersonPronoun = shortTurn && NONPERSON_PRONOUN_RE.test(qForPronouns);
  if ((nonPersonPronoun || bare) && state.previousQuestion) {
    return {
      resolved: `${q} (follow-up to: "${state.previousQuestion}")`,
      usedState: true,
      referent: state.previousQuestion,
      reason: 'ANCHORED_TO_PREVIOUS_QUESTION',
    };
  }

  return {
    resolved: q, usedState: false,
    reason: personal ? 'PERSONAL_PRONOUN_NO_KNOWN_PERSON' : 'NO_REFERENT_TRIGGER',
  };
}

/**
 * Prior source ids a follow-up may REUSE — but only as a retrieval hint.
 *
 * §12.4: reused sources must still be authorized, current and version-valid at
 * the time of reuse. This returns candidate ids only; it confers no authority,
 * and the scope/version filter still applies downstream.
 */
export function continuitySourceIds(state: ConversationState | null, scope: EvidenceScope): string[] {
  if (!state || state.scopeId !== scopeKey(scope)) return [];
  return state.previousSourceIds;
}
