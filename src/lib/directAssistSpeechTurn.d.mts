export interface SpokenLine {
  text: string;
  at: number;
}

export interface DirectAssistSpeechTurn {
  hear(piece: { speaker: string; text: string; final: boolean }): void;
  take(): { id: number; request: string };
  unanswered(id: number): void;
  answered(question: string | null | undefined): void;
  reset(): void;
  size(): number;
}

export function createDirectAssistSpeechTurn(options: {
  isOwnQuestion: (line: SpokenLine, others: SpokenLine[]) => boolean;
  now?: () => number;
}): DirectAssistSpeechTurn;
