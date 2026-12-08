export declare const AA_FEEDBACK_WINDOW_MS: number;
export type AaMode =
  | 'none' | 'custom' | 'general' | 'looking_for_work' | 'sales' | 'recruiting' | 'team_meet' | 'lecture'
  | 'technical_interview' | 'seminar' | 'call_center';
export type AaModel = 'none' | 'int8' | 'q4' | 'other';
export declare const AA_MODES: readonly AaMode[];
export declare const AA_MODELS: readonly AaModel[];
export declare function aaModeOf(mode: unknown): AaMode;
export declare function aaModelOf(variant: unknown): AaModel;
export declare class AutoAnswerMeeting {
  constructor();
  reset(): void;
  engineEvent(
    e: { name?: string; questionId?: string; judgeOutcome?: string; action?: string; feedback?: string } | null | undefined,
    now: number,
    ctx?: { mode?: unknown; model?: unknown },
  ): void;
  deciderEvent(e: { decisionMode?: string; decisionBackend?: string; decisionAction?: string; escalated?: boolean } | null | undefined): void;
  answerShown(): void;
  answerDiscarded(): void;
  manualPress(now: number, autoAnswerOn: boolean, ctx?: { mode?: unknown; model?: unknown }): void;
  noteContext(ctx: { mode?: unknown; model?: unknown } | undefined): void;
  props(): Record<string, number | string>;
}
