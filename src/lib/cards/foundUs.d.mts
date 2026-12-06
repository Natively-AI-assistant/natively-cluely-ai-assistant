import type { UserState } from '../onboarding/orchestrator';

export type FoundUsSource =
  | 'google' | 'chatgpt' | 'claude' | 'perplexity' | 'gemini' | 'reddit'
  | 'youtube' | 'x' | 'github' | 'instagram' | 'friend' | 'other';
export type FoundUsOutcome = 'answered' | 'dismissed' | 'never';
export interface FoundUsAnswer { readonly source: FoundUsSource; readonly label: string }

export const FOUND_US_WINDOW_MS: number;
export const FOUND_US_ANSWERS: readonly FoundUsAnswer[];
export const FOUND_US_CARD_OUTCOME: Readonly<Record<FoundUsOutcome, 'acted' | 'later' | 'never'>>;

export function earliestSchedulerTime(ctx: { completed?: Record<string, unknown>; lastShownTimes?: Record<string, unknown> }): number | null;
export function foundUsEligible(s: Partial<UserState> & { meetingActive?: boolean }, now: number, seenAt?: number | null): boolean;
export function foundUsOrder(random?: () => number): FoundUsAnswer[];
export function foundUsProps(outcome: FoundUsOutcome, source?: FoundUsSource): { source?: FoundUsSource; outcome: FoundUsOutcome };
