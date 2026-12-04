// src/lib/cards/purchaseReason.mjs
//
// "What's stopping you?" (2026-12-04, pricing telemetry): an install that
// opened a checkout and has not paid is asked, in the launcher, why. Who is
// asked and what each tap sends, as pure functions; the card is
// src/components/onboarding/PurchaseReasonToaster.tsx, its stage is in
// src/lib/onboarding/stageCatalog.ts, and its spacing (once per 14 days, 3
// showings at most) is the card ledger's (cardPolicy.mjs, class 'survey').
//
// The last checkout comes from the main process (FunnelTelemetry.lastCheckout),
// which answers null while Usage statistics is off, so nothing here needs a
// statistics flag of its own. No platform branches, no I/O.

/** How long after the checkout opened before asking. */
export const PURCHASE_REASON_DELAY_MS = 2 * 60 * 60 * 1000;

/**
 * The answers, in the catalogue's order (PURCHASE_REASONS in
 * src/lib/funnel/funnelCatalog.mjs), with the website survey's labels.
 */
export const PURCHASE_REASON_ANSWERS = Object.freeze([
  Object.freeze({ answer: 'too_expensive', label: 'Too expensive' }),
  Object.freeze({ answer: 'not_sure_it_works', label: 'Not sure it works for me' }),
  Object.freeze({ answer: 'still_trying', label: 'Still trying it' }),
  Object.freeze({ answer: 'using_own_keys', label: 'Using my own keys' }),
  Object.freeze({ answer: 'payment_failed', label: 'Payment did not go through' }),
  Object.freeze({ answer: 'wrong_plan', label: 'Wrong plan for me' }),
  Object.freeze({ answer: 'bought_already', label: 'I already bought' }),
  Object.freeze({ answer: 'other', label: 'Something else' }),
]);

/** The card-ledger outcome each way of closing the card records. */
export const PURCHASE_REASON_CARD_OUTCOME = Object.freeze({
  answered: 'acted',
  dismissed: 'later',
  never: 'never',
});

/**
 * Ask now? A checkout opened at least 2 hours ago while the install had no
 * paid plan, still no paid plan (no licence plan, no Natively key: a buyer who
 * paid in the browser has one), and no meeting running.
 *
 * @param {Partial<import('../onboarding/orchestrator').UserState> & { meetingActive?: boolean }} s
 * @param {number} now
 */
export function purchaseReasonEligible(s, now) {
  const lc = s?.lastCheckout;
  if (!lc || typeof lc.at !== 'number' || !Number.isFinite(lc.at)) return false;
  if (lc.paidAtCheckout) return false;
  if (now - lc.at < PURCHASE_REASON_DELAY_MS) return false;
  if (s.planTier !== 'free' || s.hasNativelyKey) return false;
  if (s.meetingActive) return false;
  return true;
}

/**
 * The purchase_reason event for one tap. An answer carries it; "Not now"
 * (dismissed) and "Don't ask again" (never) carry none. Product and surface
 * are the last checkout's, left out when unknown.
 *
 * @param {'answered' | 'dismissed' | 'never'} outcome
 * @param {import('../../types/lastCheckout').LastCheckout | null | undefined} lastCheckout
 * @param {string} [answer]
 */
export function purchaseReasonProps(outcome, lastCheckout, answer) {
  const props = {};
  if (outcome === 'answered' && typeof answer === 'string') props.answer = answer;
  props.outcome = outcome;
  if (typeof lastCheckout?.product === 'string') props.product = lastCheckout.product;
  if (typeof lastCheckout?.surface === 'string') props.surface = lastCheckout.surface;
  return props;
}
