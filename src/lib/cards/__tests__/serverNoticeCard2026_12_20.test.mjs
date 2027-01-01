// The server notice card class (2026-12-20, docs/superpowers/plans/2026-12-20-server-notices.md Task 10).
// Skips the 72 h promo budget and day one, is separated from promo cards by 24 h in
// both directions, and is never retired by later/never/acted (per-campaign limits
// live in the notice client). Expected values are written out by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DAY_MS, CARDS, emptyLedger, entryOf, applyOutcome, msUntilCardAllowed, pickPromotional,
  isCardAvailable, SERVER_PROMO_SEPARATION_MS, PROMO_BUDGET_MS,
} from '../cardPolicy.mjs';
import { STAGES, STAGE_ORDER } from '../../onboarding/stageCatalog.ts';
import { DEFAULT_USER_STATE } from '../../onboarding/orchestrator.ts';

const T0 = Date.UTC(2026, 11, 1); // 2026-12-01
const H = 3_600_000;
const D = 86_400_000;
const LATE = T0 + 10 * D; // well past day one

const apply = (ledger, id, ...steps) => steps.reduce((l, [o, t, meta]) => applyOutcome(l, id, o, t, meta), ledger);

test('the card is class server, no priority; the separation is 24 hours', () => {
  assert.deepEqual({ ...CARDS.server_notice }, { cls: 'server', priority: null });
  assert.equal(SERVER_PROMO_SEPARATION_MS, 24 * H);
  assert.equal(SERVER_PROMO_SEPARATION_MS, DAY_MS);
});

test('a fresh ledger has no server notice shown', () => {
  assert.equal(emptyLedger(T0).lastServerNoticeShownAt, null);
});

test('shown: counts the showing, stamps lastServerNoticeShownAt, leaves the promo budget alone', () => {
  const l = apply(emptyLedger(T0), 'server_notice', ['shown', LATE]);
  assert.equal(l.lastServerNoticeShownAt, LATE);
  assert.equal(entryOf(l, 'server_notice').lastShownAt, LATE);
  assert.equal(entryOf(l, 'server_notice').shows, 1);
  assert.equal(l.lastPromoShownAt, null, 'a notice does not spend the promo budget');
  assert.equal(entryOf(l, 'server_notice').retired, false, 'many showings never retire it');
});

test('three later outcomes, never and acted do not retire or delay a server notice', () => {
  const base = apply(emptyLedger(T0), 'server_notice', ['shown', LATE]);
  for (const outcome of ['later', 'never', 'acted']) {
    let l = base;
    for (let i = 1; i <= 3; i++) l = applyOutcome(l, 'server_notice', outcome, LATE + i * D);
    assert.deepEqual(l, base, `${outcome} changes nothing`);
    assert.equal(isCardAvailable(l, 'server_notice', LATE + 4 * D), true, outcome);
  }
});

test('interrupted still changes nothing', () => {
  const l = emptyLedger(T0);
  assert.equal(applyOutcome(l, 'server_notice', 'interrupted', LATE), l);
});

test('a server notice skips day one and the promo budget', () => {
  const fresh = emptyLedger(T0);
  assert.equal(msUntilCardAllowed(fresh, 'server_notice', T0 + 1000), 0, 'day one');
  const promoJustShown = apply(fresh, 'support', ['shown', LATE - 25 * H]);
  // 25 h after a promo: promo budget (72 h) still closed, notice is allowed.
  assert.equal(msUntilCardAllowed(promoJustShown, 'server_notice', LATE), 0);
  assert.ok(msUntilCardAllowed(promoJustShown, 'review_prompt', LATE) > 0, 'a promo card still waits for the 72 h budget');
});

test('server notice shown: promo waits 24 h after it, even with the budget open', () => {
  const l = apply(emptyLedger(T0), 'server_notice', ['shown', LATE]);
  assert.equal(msUntilCardAllowed(l, 'support', LATE), 24 * H);
  assert.equal(msUntilCardAllowed(l, 'support', LATE + 10 * H), 14 * H);
  assert.equal(msUntilCardAllowed(l, 'support', LATE + 24 * H), 0);
  assert.equal(pickPromotional(['support', 'jd_ad'], l, LATE + 24 * H - 1), null);
  assert.equal(pickPromotional(['support', 'jd_ad'], l, LATE + 24 * H), 'jd_ad');
});

test('promo shown: a server notice waits 24 h after it', () => {
  const l = apply(emptyLedger(T0), 'support', ['shown', LATE]);
  assert.equal(msUntilCardAllowed(l, 'server_notice', LATE), 24 * H);
  assert.equal(msUntilCardAllowed(l, 'server_notice', LATE + 6 * H), 18 * H);
  assert.equal(msUntilCardAllowed(l, 'server_notice', LATE + 24 * H), 0, 'not the 72 h budget');
  assert.equal(PROMO_BUDGET_MS, 72 * H);
});

test('a server notice after another server notice has no ledger wait (the global gap is the notice client\'s)', () => {
  const l = apply(emptyLedger(T0), 'server_notice', ['shown', LATE]);
  assert.equal(msUntilCardAllowed(l, 'server_notice', LATE + 1000), 0);
});

test('onboarding and survey timing is unchanged by a server notice', () => {
  const plain = emptyLedger(T0);
  const withNotice = apply(emptyLedger(T0), 'server_notice', ['shown', LATE]);
  for (const id of ['plans', 'browser_extension', 'trial_promo', 'demo_video', 'natively_api_new', 'purchase_reason', 'found_us', 'auto_answer_paid', 'auto_answer_free']) {
    assert.equal(msUntilCardAllowed(withNotice, id, LATE + H), msUntilCardAllowed(plain, id, LATE + H), id);
  }
  // an onboarding card that showed does not delay a notice
  const ob = apply(emptyLedger(T0), 'plans', ['shown', LATE]);
  assert.equal(msUntilCardAllowed(ob, 'server_notice', LATE + 1000), 0);
});

test('a ledger from an older build (no lastServerNoticeShownAt) behaves as never shown', () => {
  const old = { version: 1, firstLaunchAt: T0, launchCount: 3, lastPromoShownAt: null, imported: {}, cards: {} };
  assert.equal(msUntilCardAllowed(old, 'support', LATE), 0);
  assert.equal(pickPromotional(['support'], old, LATE), 'support');
});

// ── the stage ────────────────────────────────────────────────────────────
const stage = STAGES.find((s) => s.id === 'server_notice');
const ctx = (user = {}, extra = {}) => ({
  startupCount: 0, totalUsageMs: 0, turnCount: 0, homepageMountedFor: 5000,
  appInForeground: true, homepageCurrentlyMounted: true, meetingActive: false,
  completed: {}, skipped: new Set(), lastShownTimes: {}, now: LATE,
  userState: { ...DEFAULT_USER_STATE, cardLedger: emptyLedger(T0), ...user },
  ...extra,
});

test('the stage: order 1.6, card server_notice, after auto_answer_free in STAGE_ORDER', () => {
  assert.ok(stage);
  assert.equal(stage.order, 1.6);
  assert.equal(stage.card, 'server_notice');
  assert.equal(stage.triggers.requiresHomepageDuration, 4_000);
  assert.equal(stage.triggers.requiresMeetingInactive, true);
  const i = STAGE_ORDER.indexOf('server_notice');
  assert.equal(STAGE_ORDER[i - 1], 'auto_answer_free');
  assert.deepEqual(STAGE_ORDER.slice(i + 1, i + 4), ['xmas_sale', 'newyear_sale', 'plans'], 'the dated sale (2026-12-24), then Plans');
});

test('the stage: default user state has no server notice', () => {
  assert.equal(DEFAULT_USER_STATE.serverNotice, null);
});

test('the stage predicate: true with a notice, false without, false during a meeting', () => {
  const withNotice = { serverNotice: { campaignId: 'c1' } };
  assert.equal(stage.customPredicate(ctx(withNotice)), true);
  assert.equal(stage.customPredicate(ctx({ serverNotice: null })), false);
  assert.equal(stage.customPredicate(ctx(withNotice, { meetingActive: true })), false);
});

test('the stage predicate: false on the Welcome launch, true otherwise', () => {
  const withNotice = { serverNotice: { campaignId: 'c1' } };
  assert.equal(stage.customPredicate(ctx(withNotice, { welcomeLaunch: true })), false);
  assert.equal(stage.customPredicate(ctx(withNotice, { welcomeLaunch: false })), true);
  assert.equal(stage.customPredicate(ctx(withNotice)), true, 'a ctx without the flag is not a Welcome launch');
});

test('the stage passes the one-card-per-launch cap only while a notice waits', () => {
  assert.equal(stage.bypassesLaunchCap({ serverNotice: { campaignId: 'c1' } }, {}), true);
  assert.equal(stage.bypassesLaunchCap({ serverNotice: null }, {}), false);
});
