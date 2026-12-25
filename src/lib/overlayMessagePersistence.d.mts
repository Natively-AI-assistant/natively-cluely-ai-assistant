export function finalizeStreamingByIntentMessages<T extends { id: string; role: string; text: string; intent?: string; isStreaming?: boolean }>(
  prev: T[],
  intent: string,
  text: string,
  idFactory?: () => string,
  streamingMsgId?: string | null,
): T[];

export function prepareIntelligenceStreamPlaceholderMessages<T extends { id: string; role: string; text: string; intent?: string; isStreaming?: boolean }>(
  prev: T[],
  intent: string,
  placeholderId: string,
  keepOpenIds?: ReadonlySet<string> | null,
): T[];

export function applyWhatToAnswerNullFeedbackMessages<T extends { id: string; role: string; text: string; intent?: string; isStreaming?: boolean }>(
  prev: T[],
  feedback: string,
  idFactory?: () => string,
  extra?: Partial<T>,
  rowId?: string | null,
): T[];

export function discardStreamingByIntentMessages<T extends { id: string; role: string; text: string; intent?: string; isStreaming?: boolean }>(
  prev: T[],
  intent?: string,
): T[];

export function dropSealedEmptyByIntentMessages<T extends { id: string; role: string; text: string; intent?: string; isStreaming?: boolean }>(
  prev: T[],
  intent: string,
): T[];

export function dropEmptyRowMessages<T extends { id: string; role: string; text: string; isStreaming?: boolean }>(
  prev: T[],
  rowId: string,
): T[];

export function closeOpenRowsMessages<T extends { id: string; role: string; text: string; isStreaming?: boolean }>(
  prev: T[] | null | undefined,
): T[];
