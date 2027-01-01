// electron/context-intelligence/question/conversation-state-store.ts
//
// The process-wide home for V3 conversation state.
//
// WHY THIS EXISTS
// conversation-state.ts shipped complete and tested with ZERO production
// callers — question-resolver lowered confidence on follow-ups "expecting the
// caller to resolve against conversation state", and no caller did. The live
// result, measured across four modes in one session: "Why not?" produced a
// clarification about the wrong turn, "Can you explain it generally instead?"
// lost its referent entirely. The module worked; nothing fed it.
//
// WHY globalThis
// Same rule as ModesManager's active-mode snapshot and the answer-policy
// store: esbuild inlines this module per entry bundle, and harness runs
// co-load bundles. State written by one copy must be visible to every copy.
//
// BOUNDED BY CONSTRUCTION
// One ConversationState per session key, hard cap on sessions, oldest evicted.
// Prior answers are stored only as capped SUMMARIES (MAX_SUMMARY_CHARS) — a
// referent aid, never evidence (§12.3).

import type { EvidenceScope } from '../contracts/types';
import { isProviderTransportError } from '../../llm/answerPolish';
import {
  advance, anchorsBefore, appendTurn, withTurnScreen, resolveReference, MAX_SUMMARY_CHARS, MAX_TURN_ANSWER_CHARS, SHARED_SESSION_BUCKET,
  type ConversationState, type HistoryTurn, type ResolvedReference,
} from './conversation-state';

const STORE_KEY = '__nativelyV3ConversationStateV1__';
const MAX_SESSIONS = 32;

type Store = Map<string, ConversationState>;

function store(): Store {
  const g = globalThis as unknown as Record<string, unknown>;
  let s = g[STORE_KEY] as Store | undefined;
  if (!s) { s = new Map(); g[STORE_KEY] = s; }
  return s;
}

export function getConversationState(sessionId: string): ConversationState | null {
  return store().get(sessionId) ?? null;
}

/**
 * THE session key for V3 conversation state. Every writer and every reader must
 * derive its key from here.
 *
 * It exists because they did not. Typed chat wrote the ring under
 * `String(senderId)` (a webContents id) while what-to-answer read it under
 * `meetingId ?? meetingMarker` — two namespaces, so a screenshot described in
 * typed chat was invisible to the spoken surface and vice versa, and neither
 * surface's history could ever contain the other's. The bug is invisible in
 * isolation: each surface is internally consistent and passes its own tests.
 *
 * The meeting wins when there is one, because THAT is the conversation a user
 * means; the sender/session id is only a fallback for chat outside a meeting.
 * Prefixed so a meeting id can never collide with a sender id.
 */
/**
 * The key returned when there is NO real conversation scope — no meeting and no
 * session. It is a shared bucket by construction, so a caller that has its own
 * scope (a webContents id, say) must prefer that instead of collapsing into it.
 */
export const NO_CONVERSATION_SCOPE = SHARED_SESSION_BUCKET;

export function resolveConversationSessionId(
  meetingId: string | null | undefined,
  fallback: string | number | null | undefined,
): string {
  const meeting = typeof meetingId === 'string' ? meetingId.trim() : '';
  if (meeting) return `m:${meeting}`;
  const key = fallback === null || fallback === undefined ? '' : String(fallback).trim();
  return key ? `s:${key}` : NO_CONVERSATION_SCOPE;
}

/**
 * The conversation key for the engine's surfaces, from what the engine knows
 * about the current meeting. Pure so the choice is testable.
 *
 * `meetingConversationId` is minted at EVERY meeting start and cleared at its
 * end. It exists because the only other per-meeting marker, the dynamic-action
 * session id, is minted only when a mode is ACTIVE — and with no active mode
 * (the default state) every meeting fell back to one constant key: 'engine' on
 * what-to-answer, the overlay's webContents id on typed chat. Measured live
 * (2026-09-24): the typed-chat ring grew 6 → 7 → 8 → 9 → 10 across four
 * separate meetings, and a new meeting's first question carried the previous
 * meeting's questions and answers in its history.
 *
 * Outside a meeting (and with no mode) this is OVERLAY_CONVERSATION_SCOPE, not
 * the shared bucket — see there.
 */
export function meetingConversationKey(parts: {
  meetingConversationId?: string | null;
  dynamicSessionId?: string | null;
  calendarEventId?: string | null;
  metadataMeetingId?: string | null;
}): string {
  const marker = parts.meetingConversationId || parts.dynamicSessionId || parts.calendarEventId || null;
  if (!parts.metadataMeetingId && !marker) return OVERLAY_CONVERSATION_SCOPE;
  return resolveConversationSessionId(parts.metadataMeetingId || marker, marker);
}

/**
 * The overlay's conversation outside a meeting: its typed chat AND every hotkey
 * answer (What to answer, Answer, Code hint, Brainstorm) share it.
 *
 * Reported 2026-10-28: "Cmd+1 doesn't remember the context, manual chat does".
 * Outside a meeting the hotkeys wrote to the shared bucket ('engine') and the
 * overlay's typed chat to `s:<its webContents id>`, so a screenshot asked
 * about in typed chat was invisible to the next Cmd+1 and the other way round.
 * And because the shared bucket is not a conversation identity, the bridge
 * dropped every one of its exchanges that had no screen, so Cmd+1 did not
 * remember its own previous answers either.
 *
 * A named key rather than the overlay's webContents id: the engine knows no
 * window. The launcher's chat is another conversation and keeps its own
 * `s:<sender>` key (chatConversationKey).
 */
export const OVERLAY_CONVERSATION_SCOPE = 's:overlay';

/** The key a chat window uses outside a meeting. */
export function outOfMeetingConversationKey(sender: { id: string | number; isOverlay: boolean }): string {
  return sender.isOverlay ? OVERLAY_CONVERSATION_SCOPE : resolveConversationSessionId(null, sender.id);
}

/**
 * The key a typed-chat turn reads and writes: the engine's key while a meeting
 * (or a mode session) names the conversation, otherwise the window's own
 * out-of-meeting key, which for the overlay is the one its hotkeys use.
 */
export function chatConversationKey(
  engineKey: string | null | undefined,
  sender: { id: string | number; isOverlay: boolean },
): string {
  if (engineKey && engineKey !== NO_CONVERSATION_SCOPE && engineKey !== OVERLAY_CONVERSATION_SCOPE) return engineKey;
  return outOfMeetingConversationKey(sender);
}

export interface AdvanceTurnInput {
  sessionId: string;
  scope: EvidenceScope;
  question: string;
  evidenceIds?: string[];
  sourceIds?: string[];
  decision?: import('../contracts/types').PriorTurnDecision;
  /** This turn's planned source types (T5) — a bare follow-up reuses them. */
  plannedSourceTypes?: readonly import('../contracts/types').SourceType[];
  /**
   * This turn's answer, when the caller already has it.
   *
   * `AdvanceInput.answerSummary` has existed and been consumed by `advance()`
   * since the module shipped, but this input never carried it — so every
   * advance reset `previousAnswerSummary` to undefined and the carry-forward
   * was designed and never wired. Callers that only know the answer after the
   * stream (manual chat) still use `recordAnswerSummary`.
   */
  answerSummary?: string;
}

/** Advance after a decided turn. Called by orchestrate(); scope changes reset. */
export function advanceConversationState(input: AdvanceTurnInput): ConversationState {
  const s = store();
  const next = advance(s.get(input.sessionId) ?? null, {
    scope: input.scope,
    question: input.question,
    evidenceIds: input.evidenceIds,
    sourceIds: input.sourceIds,
    decision: input.decision,
    plannedSourceTypes: input.plannedSourceTypes,
    answerSummary: input.answerSummary,
    at: 0,
  });
  s.delete(input.sessionId);           // re-insert to refresh LRU position
  s.set(input.sessionId, next);
  while (s.size > MAX_SESSIONS) {
    const oldest = s.keys().next().value;
    if (oldest === undefined) break;
    s.delete(oldest);
  }
  return next;
}

/**
 * The conversation a turn that started under `startedUnder` is recorded in
 * once it finishes, or null when that was a meeting which has ended since: its
 * conversation was cleared with it, and recording under the key now in force
 * would put the meeting's exchange into the overlay's own conversation.
 */
export function finishedTurnKey(startedUnder: string, current: string): string | null {
  return startedUnder.startsWith('m:') && startedUnder !== current ? null : startedUnder;
}

/**
 * Attach the answer summary AFTER the stream completes. Split from
 * advanceConversationState because the caller has the final text only after
 * the provider finishes; the referent for the NEXT turn should include what
 * was just answered, not only what was asked.
 */
export function recordAnswerSummary(
  sessionId: string, answerText: string, screenContext?: string,
  /** Seeds state when the turn never went through orchestrate() — a legacy or
   *  V3-off turn, whose answer would otherwise leave no antecedent at all.
   *  Only passed by callers that HAVE a question: `appendTurn` refuses a
   *  question-less turn, and seeding one with '' would create a permanently
   *  unappendable state rather than fixing anything. */
  question?: string,
  opts?: {
    /**
     * True when this write is a turn that completed SYNCHRONOUSLY and is
     * certainly the newest — the live RAG turn (task 7b, issue #552,
     * live-verified). An anchored write moves `previousQuestion` too, so the
     * next follow-up ("expand on that") resolves against THIS turn instead
     * of whichever typed question happened to advance the state last.
     *
     * The deferred what-to-answer writer (IntelligenceEngine ~1491) must
     * NEVER anchor: it awaits a transcription and can land after the NEXT
     * turn has already advanced the state, so treating it as "certainly
     * newest" would move the anchor BACKWARDS onto a stale question.
     */
    anchor?: boolean;
    /** Who asked — see HistoryTurn.from. Live surfaces pass 'meeting'. */
    from?: 'meeting';
    /**
     * Kept in the ring, screenshot and all, without becoming what the next
     * follow-up refers to (Brainstorm): `previousAnswerSummary` stays on the
     * last real answer, so "explain that" after it still means that answer.
     */
    aside?: boolean;
    /** What the turn's screen text was read from, as screenSourceKey names it. */
    screenSource?: string;
  },
): HistoryTurn | null {
  // The provider's failure, shown instead of an answer: the turn stays open, as
  // it does for an answer that was cut off.
  if (isProviderTransportError(String(answerText ?? ''))) return null;
  const s = store();
  let cur = s.get(sessionId);
  if (!cur && question?.trim()) {
    // Every field a state has except its identity (see isSameConversation): the
    // next typed turn now continues this state, and advance() and the referent
    // resolver read its lists. A bare `{ previousQuestion, turns }` made
    // `[...base.activeEntities]` throw on the first follow-up with a pronoun.
    cur = {
      previousQuestion: question.trim(), turns: [], activeEntities: [],
      previousEvidenceIds: [], previousSourceIds: [], unresolvedReferences: [], updatedAt: 0,
    } as unknown as ConversationState;
  }
  if (!cur) return null;
  // THE question this answer answers, captured by the caller at turn time.
  //
  // `cur.previousQuestion` is read HERE, at write time, and that is wrong twice
  // over. It is only ever updated by advance(), so on any path that does not
  // reach orchestrate() it keeps the FIRST question forever — measured, three
  // turns each passing their own question were all recorded under the first, so
  // a screenshot attached on turn 3 reached the model as the answer to turn 1.
  // And because the live writer defers behind an awaited transcription, a turn
  // that lands after the NEXT turn has advanced the state would be filed under
  // that later question instead.
  //
  // Falling back to previousQuestion keeps the typed-chat path byte-identical:
  // it passes no question because advance() has already set the right one for
  // this very turn.
  const turnQuestion = question?.trim() || cur.previousQuestion || '';
  const text = String(answerText ?? '');
  const before = cur.turns ?? [];
  const turns = appendTurn(before, turnQuestion, text, screenContext, opts?.from, opts?.screenSource);
  s.set(sessionId, {
    ...cur,
    previousAnswerSummary: opts?.aside ? cur.previousAnswerSummary : text.slice(0, MAX_SUMMARY_CHARS) || undefined,
    // COMPLETES the open turn: `advance()` recorded the question when the turn
    // started, and this is the first moment its answer exists. Appending here
    // (rather than only overwriting a single slot) is what lets turn N see
    // turn N-2. A turn whose stream was truncated never reaches this call, so
    // it correctly leaves no half-turn behind.
    turns,
    // An ANCHORED write also moves the follow-up anchor (task 7b, issue #552,
    // live-verified): a voice turn answered and recorded via the live RAG
    // path, but the next TYPED "expand on that" resolved against whichever
    // typed question had last gone through orchestrate() — because only
    // advance() ever set `previousQuestion`, and this call never reached it.
    // Only a caller passing `{ anchor: true }` may do this — see the
    // parameter's docblock for why the deferred what-to-answer writer must
    // not.
    ...(opts?.anchor && !opts.aside && turnQuestion
      ? { previousQuestion: turnQuestion, anchorsBefore: anchorsBefore(turnQuestion, cur) } : {}),
  });
  // The turn this call wrote, for a writer that completes it later (the screen
  // text). null when appendTurn refused it (no question, or no answer).
  const last = turns[turns.length - 1];
  return last && !before.includes(last) ? last : null;
}

/**
 * Attach the screen text to an already-recorded turn (see withTurnScreen):
 * `opts.turn`, the turn recordAnswerSummary returned, when it is still there;
 * otherwise the newest turn that gave `answerText` and is still waiting for its
 * text. Returns whether a turn was updated. Never adds a turn and never moves
 * the follow-up anchor: it completes a record, it is not a new one.
 */
export function attachScreenToAnsweredTurn(
  sessionId: string, answerText: string, screenText: string,
  opts: { turn?: HistoryTurn | null; placeholder?: string } = {},
): boolean {
  const s = store();
  const cur = s.get(sessionId);
  if (!cur) return false;
  const turns = withTurnScreen(cur.turns ?? [], answerText, screenText, opts);
  if (!turns) return false;
  s.set(sessionId, { ...cur, turns });
  return true;
}

/**
 * Writes the screen text of `turn` (null: it was never recorded, nothing is
 * written), as often as more of it has been read. Every write puts a new object
 * into the ring, so the writer follows its turn.
 */
export function turnScreenWriter(sessionId: string, turn: HistoryTurn | null): (screenText: string) => void {
  let mine = turn;
  return (screenText) => {
    const at = mine ? (getConversationState(sessionId)?.turns ?? []).indexOf(mine) : -1;
    if (at >= 0 && attachScreenToAnsweredTurn(sessionId, mine!.a, screenText, { turn: mine })) mine = getConversationState(sessionId)!.turns![at];
  };
}

/**
 * Remove the newest recorded turn that gave `answerText`. For an answer that a
 * retry REPLACED (the assessment-refusal retry): both were recorded, so the
 * ring held the refusal next to the real answer, each carrying the same
 * screenshot, and the refusal steered later follow-ups toward refusing too.
 *
 * `skipNewest`: the newest turn is the retry's own and stands whatever it said.
 * A retry that refused again gives the very same text, and the newest match
 * was then the retry, so the full-screen refusal was the one kept.
 */
export function removeAnsweredTurn(sessionId: string, answerText: string, opts: { skipNewest?: boolean } = {}): boolean {
  const s = store();
  const cur = s.get(sessionId);
  if (!cur?.turns?.length) return false;
  const answer = String(answerText ?? '').slice(0, MAX_TURN_ANSWER_CHARS);
  for (let i = cur.turns.length - (opts.skipNewest ? 2 : 1); i >= 0; i--) {
    if (cur.turns[i].a !== answer) continue;
    s.set(sessionId, { ...cur, turns: [...cur.turns.slice(0, i), ...cur.turns.slice(i + 1)] });
    return true;
  }
  return false;
}

/** Resolve a question against the session's state. Pure pass-through when no state. */
export function resolveAgainstSession(
  sessionId: string,
  question: string,
  scope?: EvidenceScope,
  opts?: { heard?: boolean; modeId?: string; speech?: string },
): ResolvedReference {
  // `scope` (T7): when the caller knows this turn's scope, a referent from a
  // DIFFERENT scope is not resolved against. Optional so existing callers are
  // byte-for-byte unchanged.
  return resolveReference(question, getConversationState(sessionId), scope, opts);
}

/** Mode switches and session resets must not carry referents across. */
export function clearConversationState(sessionId?: string): void {
  if (sessionId === undefined) store().clear();
  else store().delete(sessionId);
}
