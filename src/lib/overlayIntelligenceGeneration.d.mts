export function shouldAcceptIntelligenceIpc(params: {
  eventIntent: string;
  activeStreamIntent: string | null;
  hasActiveOpenStream: boolean;
  /** Whether the answer has words (default: none). */
  hasText?: boolean;
}): boolean;
