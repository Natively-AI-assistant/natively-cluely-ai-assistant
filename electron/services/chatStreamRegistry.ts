/**
 * Chat-stream registry invalidation (Defect G fix, 2026-08-01).
 *
 * `ipcHandlers.ts` tracks one in-flight manual-chat stream per sender in
 * `_chatStreamsBySender`, and ~10 supersession guards all take the form
 * `_chatStreamsBySender.get(senderId)?.streamId !== myStreamId`.
 *
 * The `modes:set-active` handler used to only `abort()` each entry's
 * controller. That is a RACE, not a decision: the provider HTTP stream can
 * complete before the abort lands, and because the registry entry survived,
 * every streamId guard still evaluated to "I am current" — so an answer
 * generated under the OLD mode was emitted into a UI whose badge already
 * showed the NEW mode.
 *
 * Deleting the entry (mirroring the `gemini-chat-stream-stop` handler) is the
 * load-bearing half: once the entry is gone, every streamId guard reports
 * "superseded" DETERMINISTICALLY, regardless of how the abort raced the
 * provider. Extracted here (rather than inlined in the handler) so the
 * semantics are unit-testable — `ipcHandlers.ts` cannot be functionally
 * isolated under node:test.
 */

export interface ChatStreamEntry {
  streamId: number;
  controller: { abort(): void };
}

/**
 * Abort every in-flight chat stream AND remove it from the registry, so all
 * `get(senderId)?.streamId !== myStreamId` supersession guards become
 * deterministic for the aborted streams. Returns how many entries were
 * invalidated (log/telemetry convenience only).
 */
export function abortAndInvalidateChatStreams<T extends ChatStreamEntry>(
  streams: Map<number, T>,
): number {
  let invalidated = 0;
  for (const [senderId, entry] of streams) {
    try {
      entry.controller.abort();
    } catch {
      /* already finished — the delete below still must happen */
    }
    // Deleting while iterating a Map is safe in JS (spec-defined).
    streams.delete(senderId);
    invalidated += 1;
  }
  return invalidated;
}

/**
 * How many overlay questions may be answered at once (2026-12-13). A question
 * asked while an earlier one is still being answered no longer stops it: both
 * answers keep streaming, each into its own card. A fourth question stops the
 * oldest, so repeated presses cannot start an unbounded number of paid calls.
 * The overlay closes the cards of the streams it stopped (gemini-stream-started
 * names them; src/lib/parallelChatAnswers.mjs).
 */
export const MAX_PARALLEL_CHAT_ANSWERS = 3;

/** Why a stream was stopped: a newer question, the user (or a session reset), a mode switch. */
export type ChatStreamStop = 'superseded' | 'user_stopped' | 'mode_changed';

/**
 * Every in-flight manual-chat stream, per sender (2026-12-13; was one stream
 * per sender in `_chatStreamsBySender`). A stream is live until it finishes or
 * is aborted, and an aborted stream is removed at once, so each guard
 * (`isLive(senderId, myStreamId)`) answers deterministically however the abort
 * raced the provider (the Defect G rule above).
 *
 * `start` with `parallel` keeps the sender's other streams (up to `max` in
 * all, the oldest stopped first); without it every other stream of that
 * sender is stopped, as before (the launcher's chat, the E2E harness).
 */
export class ChatStreamRegistry {
  private readonly bySender = new Map<number, Map<number, { abort(): void }>>();
  /** For the diagnostics only. Not an abort reason: a provider's fetch would throw that instead of its AbortError. */
  private readonly stops = new WeakMap<object, ChatStreamStop>();

  /** Registers a stream; returns the ids of the streams it stopped. */
  start(
    senderId: number,
    streamId: number,
    controller: { abort(): void },
    opts: { parallel?: boolean; max?: number } = {},
  ): number[] {
    let live = this.bySender.get(senderId);
    if (!live) { live = new Map(); this.bySender.set(senderId, live); }
    const keep = opts.parallel ? Math.max(1, Math.floor(opts.max ?? MAX_PARALLEL_CHAT_ANSWERS)) - 1 : 0;
    const stopped: number[] = [];
    // Ids rise, and a Map keeps insertion order: the first entries are the oldest.
    for (const [id, other] of live) {
      if (live.size <= keep) break;
      this.stops.set(other, 'superseded');
      try { other.abort(); } catch { /* already finished: the delete below still happens */ }
      live.delete(id);
      stopped.push(id);
    }
    live.set(streamId, controller);
    return stopped;
  }

  /** Whether the stream is still wanted: not finished, stopped or replaced. */
  isLive(senderId: number, streamId: number): boolean {
    return this.bySender.get(senderId)?.has(streamId) === true;
  }

  /** The stream ended on its own (its handler's finally). */
  finish(senderId: number, controller: { abort(): void } | null): void {
    const live = this.bySender.get(senderId);
    if (!live || !controller) return;
    for (const [id, c] of live) if (c === controller) live.delete(id);
    if (live.size === 0) this.bySender.delete(senderId);
  }

  /** Stop every stream of one sender (its Stop, a session reset). */
  abortSender(senderId: number, why: ChatStreamStop = 'user_stopped'): number {
    const live = this.bySender.get(senderId);
    if (!live) return 0;
    for (const controller of live.values()) this.stops.set(controller, why);
    const n = abortAndInvalidateChatStreams(new Map([...live].map(([id, controller]) => [id, { streamId: id, controller }])));
    this.bySender.delete(senderId);
    return n;
  }

  /** Stop every stream of every sender (a mode switch). */
  abortAll(): number {
    let n = 0;
    for (const senderId of [...this.bySender.keys()]) n += this.abortSender(senderId, 'mode_changed');
    return n;
  }

  /** Why a stream was stopped; undefined for one that ended on its own. */
  stoppedBy(controller: { abort(): void } | null | undefined): ChatStreamStop | undefined {
    return controller ? this.stops.get(controller) : undefined;
  }

  /** How many streams of a sender are live (tests, logs). */
  liveCount(senderId: number): number {
    return this.bySender.get(senderId)?.size ?? 0;
  }
}
