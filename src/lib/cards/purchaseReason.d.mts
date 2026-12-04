import type { UserState } from '../onboarding/orchestrator';
import type { LastCheckout } from '../../types/lastCheckout';

export type PurchaseReason =
  | 'too_expensive' | 'not_sure_it_works' | 'still_trying' | 'using_own_keys'
  | 'payment_failed' | 'wrong_plan' | 'bought_already' | 'other';
export type PurchaseReasonOutcome = 'answered' | 'dismissed' | 'never';

export const PURCHASE_REASON_DELAY_MS: number;
export const PURCHASE_REASON_ANSWERS: readonly { readonly answer: PurchaseReason; readonly label: string }[];
export const PURCHASE_REASON_CARD_OUTCOME: Readonly<Record<PurchaseReasonOutcome, 'acted' | 'later' | 'never'>>;

export function purchaseReasonEligible(s: Partial<UserState> & { meetingActive?: boolean }, now: number): boolean;
export function purchaseReasonProps(
  outcome: PurchaseReasonOutcome,
  lastCheckout: LastCheckout | null | undefined,
  answer?: PurchaseReason,
): { answer?: PurchaseReason; outcome: PurchaseReasonOutcome; product?: string; surface?: string };
