export function shouldFlushPreviousStream(
  activeIntent: string | null,
  incomingIntent: string,
  activeMsgId: string | null,
): boolean;

export function resolveStreamingMessageId(
  messages: Array<{ id: string; role: string; intent?: string; isStreaming?: boolean }>,
  activeMsgId: string | null,
  intent: string,
  idFactory: () => string,
): string;

export function applyFirstStreamingToken<T extends { id: string; role: string; text: string; intent?: string; isStreaming?: boolean }>(
  messages: T[],
  params: { id: string; token: string; intent: string },
): T[];

export function commitStreamingFlush<T extends { id: string; text: string; isStreaming?: boolean }>(
  messages: T[],
  msgId: string,
  text: string,
): T[];

export function finalizeImperativeStreamMessages<T extends { id: string; role?: string; text: string; intent?: string; isStreaming?: boolean }>(
  messages: T[],
  params: { msgId: string | null; intent?: string; bufferedText: string; finalText?: string | null },
): T[];

export interface ParkedStream {
  msgId: string;
  text: string;
}

export function shouldParkDisplacedStream(params: {
  activeMsgId: string | null;
  activeIntent: string | null;
  incomingIntent: string;
  activeStreamDone: boolean;
  parkSameIntent?: boolean;
}): boolean;

export function isParkedStreamToken(
  parked: ReadonlyMap<string, ParkedStream>,
  activeIntent: string | null,
  incomingIntent: string,
): boolean;

export function isParkedRowId(
  parked: ReadonlyMap<string, ParkedStream>,
  msgId: string | null | undefined,
): boolean;

export function updateParkedStreamRow<T extends { id: string; text: string; isStreaming?: boolean }>(
  messages: T[],
  msgId: string,
  text: string,
): T[];

export function finalizeParkedStreamRow<T extends { id: string; text: string; isStreaming?: boolean }>(
  messages: T[],
  msgId: string,
  text: string,
): T[];

/** A late end of an idle-sealed parked stream: finalized, or added back if the seal removed it (review 2026-12-13). */
export function finalizeOrRestoreParkedRow<T extends { id: string; text: string; isStreaming?: boolean }>(
  messages: T[],
  msgId: string,
  text: string,
  intent: string,
  row?: Record<string, unknown>,
): T[];

/** Late words of an idle-sealed parked stream: its row opened again, or added back (review 2026-12-13). */
export function reopenParkedStreamRow<T extends { id: string; text: string; isStreaming?: boolean }>(
  messages: T[],
  msgId: string,
  text: string,
  intent: string,
): T[];

export function sealStreamingRowsExcept<T extends { id: string; isStreaming?: boolean }>(
  messages: T[],
  keepOpenIds: ReadonlySet<string> | null,
): T[];

export function parkedRowIds(parked: ReadonlyMap<string, ParkedStream>): Set<string>;

export function idleSealedDoneMatches(sealedStreamId: number | null | undefined, eventStreamId: number | null | undefined): boolean;
