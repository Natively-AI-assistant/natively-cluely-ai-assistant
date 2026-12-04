// The "what's stopping you?" card (2026-12-04, pricing telemetry): asked once
// in a while of an install that opened a checkout and did not pay. Who may be
// asked, what each tap sends, and where the stage sits. Pure; nothing here
// reads process.platform, so it is the same on macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  PURCHASE_REASON_DELAY_MS, PURCHASE_REASON_ANSWERS, PURCHASE_REASON_CARD_OUTCOME,
  purchaseReasonEligible, purchaseReasonProps,
} from '../purchaseReason.mjs';
import { PURCHASE_REASONS, checkFunnelProps } from '../../funnel/funnelCatalog.mjs';
import { CARDS } from '../cardPolicy.mjs';
import { STAGES } from '../../onboarding/stageCatalog.ts';
import { DEFAULT_USER_STATE } from '../../onboarding/orchestrator.ts';

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 10, 12);
const checkout = (over = {}) => ({ at: NOW - 3 * H, product: 'api_pro', surface: 'plans_card', paidAtCheckout: false, ...over });
const user = (over = {}) => ({ ...DEFAULT_USER_STATE, lastCheckout: checkout(), ...over });

// ── who is asked ─────────────────────────────────────────────────────────────

test('asked 2 hours after the checkout, not before', () => {
  assert.equal(PURCHASE_REASON_DELAY_MS, 2 * H);
  assert.equal(purchaseReasonEligible(user({ lastCheckout: checkout({ at: NOW - 2 * H - 1 }) }), NOW), true);
  assert.equal(purchaseReasonEligible(user({ lastCheckout: checkout({ at: NOW - 2 * H }) }), NOW), true, 'at exactly 2 hours');
  assert.equal(purchaseReasonEligible(user({ lastCheckout: checkout({ at: NOW - (H + 59 * 60_000) }) }), NOW), false, '1 h 59 min');
  assert.equal(purchaseReasonEligible(user({ lastCheckout: checkout({ at: NOW + H }) }), NOW), false, 'a checkout in the future (clock moved back)');
});

test('never without a checkout', () => {
  assert.equal(purchaseReasonEligible(user({ lastCheckout: null }), NOW), false);
  assert.equal(purchaseReasonEligible(user({ lastCheckout: undefined }), NOW), false);
  assert.equal(purchaseReasonEligible(user({ lastCheckout: checkout({ at: Number.NaN }) }), NOW), false);
});

test('never when the install already had a paid plan at checkout', () => {
  assert.equal(purchaseReasonEligible(user({ lastCheckout: checkout({ paidAtCheckout: true }) }), NOW), false);
});

test('never once a paid plan has appeared since: a licence plan, or a Natively key (paid in the browser)', () => {
  for (const planTier of ['pro', 'max', 'ultra', 'unlimited', 'other']) {
    assert.equal(purchaseReasonEligible(user({ planTier }), NOW), false, planTier);
  }
  assert.equal(purchaseReasonEligible(user({ hasNativelyKey: true }), NOW), false, 'hasNativelyKey');
  assert.equal(purchaseReasonEligible(user({ planTier: 'free', hasNativelyKey: false }), NOW), true);
});

test('never while a meeting is running', () => {
  assert.equal(purchaseReasonEligible(user({ meetingActive: true }), NOW), false);
});

// ── what a tap sends ─────────────────────────────────────────────────────────

test('the eight answers are the catalogue\'s, in order, with the website\'s labels', () => {
  assert.deepEqual(PURCHASE_REASON_ANSWERS.map((a) => a.answer), [...PURCHASE_REASONS]);
  assert.deepEqual(PURCHASE_REASON_ANSWERS.map((a) => a.label), [
    'Too expensive', 'Not sure it works for me', 'Still trying it', 'Using my own keys',
    'Payment did not go through', 'Wrong plan for me', 'I already bought', 'Something else',
  ]);
});

test('an answer is the card acted; "Not now" a later; "Don\'t ask again" a never', () => {
  assert.deepEqual({ ...PURCHASE_REASON_CARD_OUTCOME }, { answered: 'acted', dismissed: 'later', never: 'never' });
});

test('an answer sends the answer with the last checkout\'s product and surface', () => {
  assert.deepEqual(purchaseReasonProps('answered', checkout(), 'too_expensive'),
    { answer: 'too_expensive', outcome: 'answered', product: 'api_pro', surface: 'plans_card' });
});

test('"Not now" and "Don\'t ask again" send no answer', () => {
  assert.deepEqual(purchaseReasonProps('dismissed', checkout()), { outcome: 'dismissed', product: 'api_pro', surface: 'plans_card' });
  assert.deepEqual(purchaseReasonProps('never', checkout(), 'too_expensive'), { outcome: 'never', product: 'api_pro', surface: 'plans_card' });
});

test('a missing product or checkout leaves those keys out', () => {
  assert.deepEqual(purchaseReasonProps('answered', checkout({ product: null }), 'other'), { answer: 'other', outcome: 'answered', surface: 'plans_card' });
  assert.deepEqual(purchaseReasonProps('dismissed', null), { outcome: 'dismissed' });
  assert.deepEqual(purchaseReasonProps('never', undefined), { outcome: 'never' });
});

test('every tap builds an event the catalogue accepts', () => {
  for (const lc of [checkout(), checkout({ product: null }), null]) {
    for (const { answer } of PURCHASE_REASON_ANSWERS) {
      const props = purchaseReasonProps('answered', lc, answer);
      assert.deepEqual(checkFunnelProps('purchase_reason', props), { ok: true, props }, answer);
    }
    for (const outcome of ['dismissed', 'never']) {
      const props = purchaseReasonProps(outcome, lc);
      assert.deepEqual(checkFunnelProps('purchase_reason', props), { ok: true, props }, outcome);
    }
  }
});

// ── the stage ────────────────────────────────────────────────────────────────

test('the stage is the purchase_reason card, after every promo, on Home only, never in a meeting', () => {
  const stage = STAGES.find((s) => s.id === 'purchase_reason');
  assert.ok(stage, 'a purchase_reason stage');
  assert.equal(stage.card, 'purchase_reason');
  assert.ok(CARDS[stage.card], 'its card is in the ledger');
  const promoOrders = STAGES.filter((s) => s.card && CARDS[s.card].cls === 'promo').map((s) => s.order);
  assert.ok(stage.order > Math.max(...promoOrders), 'after the promo stages');
  assert.deepEqual(stage.triggers, {
    requiresHomepageMounted: true, requiresHomepageDuration: 10_000, requiresForeground: true, requiresMeetingInactive: true,
  });
  assert.equal(stage.skipWhen, undefined, 'decided by predicate, never a persisted skip');
  // The orchestrator keeps the meeting on the context, not the user state: the predicate reads it there too.
  const ctx = (us, meetingActive = false) => ({ userState: us, meetingActive });
  assert.equal(stage.customPredicate(ctx(user({ lastCheckout: checkout({ at: Date.now() - 3 * H }) }))), true);
  assert.equal(stage.customPredicate(ctx(user({ lastCheckout: checkout({ at: Date.now() - 3 * H }) }), true)), false, 'meeting running');
  assert.equal(stage.customPredicate(ctx(user({ lastCheckout: checkout({ at: Date.now() - H }) }))), false);
  assert.equal(stage.customPredicate(ctx(user({ lastCheckout: null }))), false);
});
