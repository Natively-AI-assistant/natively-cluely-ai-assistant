export interface CodeCheck<M> { rowId: string; change: Partial<M> }

/** Which results can go to their card now, and which wait until it has finished writing itself out. One whose card is gone is in neither. */
export function splitCodeChecks<M extends { id: string; role: string; isStreaming?: boolean }>(
  messages: M[],
  checks: CodeCheck<M>[],
): { due: CodeCheck<M>[]; waiting: CodeCheck<M>[] };

/** The messages with each result on its card (the same array when no card is there). */
export function withCodeChecks<M extends { id: string }>(messages: M[], due: CodeCheck<M>[]): M[];
