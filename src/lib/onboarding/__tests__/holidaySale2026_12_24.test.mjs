// The holiday sale card in the schedule: one stage per season, for people who
// can take the offer, ahead of the promos that can wait; and the ledger keeps
// the two seasons apart. No platform input: the same on macOS and Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STAGES } from '../stageCatalog.ts';
import { DEFAULT_USER_STATE } from '../orchestrator.ts';
import { applyOutcome, emptyLedger, msUntilCardAllowed, pickPromotional, DAY_MS } from '../../cards/cardPolicy.mjs';
import { cardInputsFromSources } from '../../cards/cardInputs.mjs';

const byId = Object.fromEntries(STAGES.map((s) => [s.id, s]));
const at = (...d) => new Date(...d).getTime();
const XMAS = at(2026, 11, 26, 15);
const NEW_YEAR = at(2027, 0, 3, 15);
const ctx = (now, user = {}) => ({
  now, meetingActive: false, completed: {}, skipped: new Set(), lastShownTimes: {},
  userState: { ...DEFAULT_USER_STATE, holidaySaleAvailable: true, ...user },
});
const shows = (id, now, user) => byId[id].customPredicate(ctx(now, user));

test('one card per season, never both, none after 10 January', () => {
  assert.deepEqual([shows('xmas_sale', XMAS), shows('newyear_sale', XMAS)], [true, false]);
  assert.deepEqual([shows('xmas_sale', NEW_YEAR), shows('newyear_sale', NEW_YEAR)], [false, true]);
  const over = at(2027, 0, 11);
  assert.deepEqual([shows('xmas_sale', over), shows('newyear_sale', over)], [false, false]);
});

test('who sees it', () => {
  const rows = [
    ['a free user', {}, true],
    ['own AI keys', { hasOwnAiKey: true }, true],
    ['a Pro licence, own keys', { isPremium: true, planTier: 'other' }, true],
    ['a Standard subscriber', { hasNativelyKey: true, apiBilling: 'monthly' }, true],
    ['a monthly Pro subscriber', { isPremium: true, planTier: 'pro', hasNativelyKey: true, apiBilling: 'monthly' }, true],
    ['a yearly Pro subscriber', { isPremium: true, planTier: 'pro', hasNativelyKey: true, apiBilling: 'yearly' }, false],
    ['a lapsed subscriber', { hasNativelyKey: true, apiBilling: 'none' }, true],
    ['a key whose plan is not known yet', { hasNativelyKey: true, apiBilling: null }, false],
    ['a Max subscriber', { isPremium: true, planTier: 'max', hasNativelyKey: true, apiBilling: 'monthly' }, false],
    ['an Ultra subscriber', { isPremium: true, planTier: 'ultra', hasNativelyKey: true, apiBilling: 'monthly' }, false],
    ['an Unlimited subscriber', { isPremium: true, planTier: 'unlimited', hasNativelyKey: true, apiBilling: 'monthly' }, false],
    ['someone on the free trial', { hasTrialToken: true }, false],
    ['a build without the codes', { holidaySaleAvailable: false }, false],
  ];
  for (const [who, user, want] of rows) {
    assert.equal(shows('xmas_sale', XMAS, user), want, who);
    assert.equal(shows('newyear_sale', NEW_YEAR, user), want, who);
  }
});

test('never in a meeting, and only on the launcher\'s home screen in front', () => {
  for (const id of ['xmas_sale', 'newyear_sale']) {
    const t = byId[id].triggers;
    assert.equal(t.requiresMeetingInactive && t.requiresForeground && t.requiresHomepageMounted, true, id);
    assert.equal(byId[id].bypassesLaunchCap, undefined, `${id}: still one card per launch`);
  }
});

test('it goes before the other promos, and spends the same 72-hour budget', () => {
  const old = emptyLedger(XMAS - 30 * DAY_MS);
  assert.equal(pickPromotional(['profile_ad', 'max_ultra', 'support', 'xmas_sale'], old, XMAS), 'xmas_sale');
  const shown = applyOutcome(old, 'xmas_sale', 'shown', XMAS);
  assert.equal(msUntilCardAllowed(shown, 'max_ultra', XMAS), 3 * DAY_MS);
  assert.ok(msUntilCardAllowed(emptyLedger(XMAS), 'xmas_sale', XMAS) > 0, 'not on the first day');
});

test('"Not now" or a checkout at Christmas leaves the New Year card its own turn', () => {
  const start = emptyLedger(XMAS - 30 * DAY_MS);
  for (const outcome of ['later', 'acted', 'never']) {
    const l = applyOutcome(applyOutcome(start, 'xmas_sale', 'shown', XMAS), 'xmas_sale', outcome, XMAS);
    const wait = msUntilCardAllowed(l, 'xmas_sale', at(2026, 11, 30));
    assert.ok(wait === null || wait > DAY_MS, `${outcome}: Christmas is done`);
    assert.equal(msUntilCardAllowed(l, 'newyear_sale', at(2026, 11, 31)), 0, `${outcome}: New Year may show`);
  }
});

test('how the key is paid for comes from the server\'s own answer', () => {
  const billing = (usage, creds = { hasNativelyKey: true }) => cardInputsFromSources({ creds, usage }).apiBilling;
  assert.equal(billing({ ok: true, plan: 'pro', billing_period: 'yearly' }), 'yearly');
  assert.equal(billing({ ok: true, plan: 'pro', billing_period: 'monthly' }), 'monthly');
  assert.equal(billing({ ok: true, plan: 'pack_light', billing_period: 'pack' }), 'pack');
  assert.equal(billing({ ok: true, plan: 'pro' }), 'monthly', 'a server that predates billing_period');
  assert.equal(billing({ ok: false, status: 401, error: 'subscription_inactive' }), 'none');
  assert.equal(billing({ ok: false, status: 403 }), 'none');
  assert.equal(billing({ ok: false, status: 503 }), null, 'an outage says nothing');
  assert.equal(billing({ ok: false, error: 'network_error' }), null);
  assert.equal(billing(undefined, { hasNativelyKey: false }), null);
  assert.ok(!('apiBilling' in cardInputsFromSources({ creds: { hasNativelyKey: true } })), 'no answer changes nothing');
});
