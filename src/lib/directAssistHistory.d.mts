export const DIRECT_HISTORY_MAX_CHARS: number;

export function directHistoryToSend<T extends { content: string }>(turns: readonly T[]): T[];
