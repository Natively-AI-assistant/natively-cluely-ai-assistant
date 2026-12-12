export declare const MAX_PARALLEL_CHAT_ANSWERS: number;
export declare function boundChatKey(msgId: string): string;
export declare function isBoundChatKey(key: unknown): boolean;
export type BoundChatRoute =
  | { kind: 'unbound' }
  | { kind: 'slot'; msgId: string }
  | { kind: 'parked'; msgId: string; key: string }
  | { kind: 'sealed'; msgId: string; key: string };
export declare function routeBoundChatEvent(args: {
  streamId: unknown;
  rowByStream: Map<number, string> | null | undefined;
  slotMsgId: string | null;
  slotIntent: string | null;
  parked: { has(key: string): boolean } | null | undefined;
}): BoundChatRoute;
export declare function cardsOfStoppedStreams(stoppedStreamIds: unknown, rowByStream: Map<number, string> | null | undefined): string[];
export declare function startedIsNewestQuestion(clientRequestId: unknown, newestRowId: string | null): boolean;
