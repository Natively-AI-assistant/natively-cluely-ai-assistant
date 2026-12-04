// The pricing telemetry additions to the funnel catalogue (2026-12-04): which
// plan cards get attention, and the "what stopped you from buying" survey.
// The same names are used by the website's own events (natively-api
// lib/webCatalog.js), so they are pinned here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PLAN_ATTENTION_CARDS, PURCHASE_REASONS, CARD_IDS, checkFunnelProps } from '../funnelCatalog.mjs';

test('the plan cards and the survey answers are the agreed names', () => {
  assert.deepEqual([...PLAN_ATTENTION_CARDS], ['standard', 'pro', 'max', 'ultra', 'unlimited', 'pack_light', 'pack_heavy', 'pro_yearly', 'pro_lifetime']);
  assert.deepEqual([...PURCHASE_REASONS], ['too_expensive', 'not_sure_it_works', 'still_trying', 'using_own_keys', 'payment_failed', 'wrong_plan', 'bought_already', 'other']);
  assert.ok(CARD_IDS.includes('purchase_reason'));
});

test('plans_visit carries the attention fields', () => {
  assert.equal(checkFunnelProps('plans_visit', { from: 'sidebar', consider_pro_s: 4, considered: 1, top_card: 'pro', cycle_flips: 2 }).ok, true);
  assert.equal(checkFunnelProps('plans_visit', { from: 'sidebar', top_card: 'none' }).ok, true);
  assert.equal(checkFunnelProps('plans_visit', { from: 'sidebar', top_card: 'gold' }).ok, false);
  for (const card of PLAN_ATTENTION_CARDS) {
    assert.equal(checkFunnelProps('plans_visit', { from: 'link', [`consider_${card}_s`]: 3 }).ok, true, card);
  }
  assert.equal(checkFunnelProps('plans_visit', { from: 'link', consider_gold_s: 3 }).ok, false);
  assert.equal(checkFunnelProps('plans_visit', { from: 'link', consider_pro_s: 'long' }).ok, false);
});

test('purchase_reason takes only the listed answers', () => {
  assert.equal(checkFunnelProps('purchase_reason', { answer: 'too_expensive', outcome: 'answered', product: 'api_pro', surface: 'api_settings' }).ok, true);
  assert.equal(checkFunnelProps('purchase_reason', { outcome: 'dismissed' }).ok, true);
  assert.equal(checkFunnelProps('purchase_reason', { answer: 'cheaper please' }).ok, false);
  assert.equal(checkFunnelProps('purchase_reason', { outcome: 'ignored' }).ok, false);
  for (const answer of PURCHASE_REASONS) assert.equal(checkFunnelProps('purchase_reason', { answer, outcome: 'answered' }).ok, true, answer);
});
