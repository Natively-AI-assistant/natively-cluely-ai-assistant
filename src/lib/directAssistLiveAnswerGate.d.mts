export interface LiveAnswerGate {
  close(): void;
  openAfter(generationId: number | null | undefined): void;
  open(): void;
  allowsToken(generationId: number | null | undefined, directAssistActive: boolean): boolean;
  allowsFinal(generationId: number | null | undefined, directAssistActive: boolean): boolean;
}

export function createLiveAnswerGate(): LiveAnswerGate;
