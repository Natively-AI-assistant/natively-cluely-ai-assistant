// plans_visit: one Plans & Billing visit, summed up when it leaves view
// (added 2026-11-09). The tracker is pure apart from the clock and sender it
// is given, so every rule is checked here without a window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardNameOf, createPlansVisitTracker, isCheckoutUrl, PLANS_VISIT_SECONDS_MAX } from '../plansVisit.mjs';

const CHECKOUT = 'https://checkout.dodopayments.com/buy/pdt_0NrMWztmLVYzyt4L9SQJd';
const TERMS = 'https://natively.software/nativelyapi/t&c';
import { checkFunnelProps } from '../funnelCatalog.mjs';

function rig() {
  let t = 0;
  const sent = [];
  const tracker = createPlansVisitTracker({ now: () => t, send: (p) => sent.push(p) });
  return { tracker, sent, advance: (ms) => { t += ms; } };
}

test('a visit with nothing done reports the bare minimum, and passes the catalogue', () => {
  const { tracker, sent, advance } = rig();
  tracker.start('sidebar');
  advance(3_400);
  const props = tracker.end();
  assert.deepEqual(props, {
    from: 'sidebar', seconds: 3, saw_api_plans: false, saw_packs: false, saw_pro: false, saw_bottom: false,
    plan_cards: 0, saw_max_ultra: false, saw_unlimited: false, rail_scrolled: false, cycle_switched: false, checkouts: 0, refund_opened: false,
    considered: 0, top_card: 'none', cycle_flips: 0,
  });
  assert.deepEqual(sent, [props]);
  assert.equal(checkFunnelProps('plans_visit', props).ok, true);
});

test('what was seen and touched is all counted, once, and passes the catalogue', () => {
  const { tracker, advance } = rig();
  tracker.start('link');
  tracker.cycle('monthly');
  tracker.seen('api_plans'); tracker.seen('api_plans'); tracker.seen('packs'); tracker.seen('pro'); tracker.seen('bottom');
  tracker.seen('nonsense');
  tracker.card('standard'); tracker.card('pro'); tracker.card('pro'); tracker.card('ultra'); tracker.card('unlimited'); tracker.card('mega');
  tracker.railScrolled();
  tracker.cycleSwitched('yearly');
  tracker.opened(CHECKOUT); tracker.opened(CHECKOUT); tracker.opened(TERMS);
  tracker.refundOpened();
  advance(61_000);
  const props = tracker.end();
  assert.deepEqual(props, {
    from: 'link', seconds: 61, saw_api_plans: true, saw_packs: true, saw_pro: true, saw_bottom: true,
    plan_cards: 4, saw_max_ultra: true, saw_unlimited: true, rail_scrolled: true, cycle_switched: true, checkouts: 2, refund_opened: true,
    cycle: 'yearly', considered: 0, top_card: 'none', cycle_flips: 1,
  });
  assert.equal(checkFunnelProps('plans_visit', props).ok, true);
});

test('only a press on the switch to a new value counts as switching', () => {
  const { tracker } = rig();
  // The page moves a yearly subscriber to Yearly by itself: not a switch.
  tracker.start('sidebar');
  tracker.cycle('monthly'); tracker.cycle('yearly'); tracker.cycle('weekly');
  let props = tracker.end();
  assert.equal(props.cycle, 'yearly');
  assert.equal(props.cycle_switched, false);
  // Pressing the value it already shows is not a switch either.
  tracker.start('sidebar');
  tracker.cycle('yearly'); tracker.cycleSwitched('yearly'); tracker.cycleSwitched('weekly');
  props = tracker.end();
  assert.equal(props.cycle_switched, false);
  // Pressing the other value is.
  tracker.start('sidebar');
  tracker.cycle('monthly'); tracker.cycleSwitched('yearly');
  props = tracker.end();
  assert.equal(props.cycle, 'yearly');
  assert.equal(props.cycle_switched, true);
});

test('only Dodo checkout links count as checkouts', () => {
  assert.equal(isCheckoutUrl(CHECKOUT), true);
  assert.equal(isCheckoutUrl(TERMS), false);
  assert.equal(isCheckoutUrl('https://heynatively.com/pricing'), false);
  assert.equal(isCheckoutUrl('not a url'), false);
  assert.equal(isCheckoutUrl(undefined), false);
});

test('time stops while the window is hidden, and is capped', () => {
  const { tracker, advance } = rig();
  tracker.start('sidebar');
  advance(10_000);
  tracker.visibility(false);
  advance(600_000);
  tracker.visibility(true);
  advance(5_000);
  assert.equal(tracker.end().seconds, 15);

  tracker.start('sidebar', { visible: false });
  advance(30_000);
  tracker.visibility(true);
  advance(2_000);
  assert.equal(tracker.end().seconds, 2);

  tracker.start('sidebar');
  advance(10 * 3_600_000);
  assert.equal(tracker.end().seconds, PLANS_VISIT_SECONDS_MAX);
});

test('nothing is recorded or sent outside a visit, and a visit is sent once', () => {
  const { tracker, sent } = rig();
  tracker.seen('packs'); tracker.opened(CHECKOUT); tracker.cycleSwitched('yearly');
  assert.equal(tracker.end(), null);
  tracker.start('sidebar');
  assert.equal(tracker.active, true);
  tracker.end();
  assert.equal(tracker.end(), null);
  assert.equal(tracker.active, false);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].saw_packs, false);
  assert.equal(sent[0].checkouts, 0);
});

test('starting a visit while one is open sends the open one first', () => {
  const { tracker, sent } = rig();
  tracker.start('sidebar');
  tracker.seen('packs');
  tracker.start('link');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].from, 'sidebar');
  assert.equal(sent[0].saw_packs, true);
  assert.equal(tracker.end().saw_packs, false);
});

test('parts on screen are asked to report again at every start', () => {
  const { tracker } = rig();
  let calls = 0;
  const off = tracker.onStart(() => { calls += 1; tracker.seen('api_plans'); });
  tracker.start('sidebar');
  assert.equal(tracker.end().saw_api_plans, true);
  off();
  tracker.start('sidebar');
  assert.equal(tracker.end().saw_api_plans, false);
  assert.equal(calls, 1);
});

test('a sender that throws never breaks the page', () => {
  const tracker = createPlansVisitTracker({ now: () => 0, send: () => { throw new Error('bridge gone'); } });
  tracker.start('sidebar');
  assert.doesNotThrow(() => tracker.end());
});

// 2026-12-04: attention. A mouse or pen resting on a card for 0.6 s or more
// counts, only while the window is visible and in front.
test('a 3 s rest on a card is counted whole, and passes the catalogue', () => {
  const { tracker, advance } = rig();
  tracker.start('sidebar');
  tracker.pointerOn('pro'); advance(3_000); tracker.pointerOff('pro');
  const props = tracker.end();
  assert.equal(props.consider_pro_s, 3);
  assert.equal(props.considered, 1);
  assert.equal(props.top_card, 'pro');
  assert.equal(checkFunnelProps('plans_visit', props).ok, true);
});

test('a pass shorter than 0.6 s counts nothing; rests add up and 1 s is enough for a key', () => {
  const { tracker, advance } = rig();
  tracker.start('sidebar');
  tracker.pointerOn('max'); advance(500); tracker.pointerOff('max');
  tracker.pointerOn('ultra'); advance(700); tracker.pointerOff('ultra');
  tracker.pointerOn('standard'); advance(700); tracker.pointerOff('standard');
  tracker.pointerOn('standard'); advance(700); tracker.pointerOff('standard');
  tracker.pointerOn('standard'); advance(300); tracker.pointerOff('standard');
  const props = tracker.end();
  assert.equal('consider_max_s' in props, false);
  assert.equal('consider_ultra_s' in props, false); // 0.7 s floors to 0
  assert.equal(props.consider_standard_s, 1);
  assert.equal(props.considered, 0);
  assert.equal(props.top_card, 'standard');
  assert.equal(checkFunnelProps('plans_visit', props).ok, true);
});

test('time on a card while the window is hidden counts nothing, and stops and resumes with it', () => {
  const { tracker, advance } = rig();
  tracker.start('sidebar');
  tracker.visibility(false);
  tracker.pointerOn('ultra'); advance(5_000); tracker.pointerOff('ultra');
  tracker.pointerOn('max'); advance(1_000);
  tracker.visibility(true); advance(2_000);
  tracker.visibility(false); advance(9_000);
  tracker.visibility(true); advance(1_000); tracker.pointerOff('max');
  const props = tracker.end();
  assert.equal('consider_ultra_s' in props, false);
  assert.equal(props.consider_max_s, 3);
});

test('a rest still going when the visit ends is counted; moving to another card closes the first', () => {
  const { tracker, advance } = rig();
  tracker.start('sidebar');
  tracker.pointerOn('pro_yearly'); advance(2_500);
  tracker.pointerOn('pack_light'); advance(1_200); // no pointerOff in between
  const props = tracker.end();
  assert.equal(props.consider_pro_yearly_s, 2);
  assert.equal(props.consider_pack_light_s, 1);
  assert.equal(props.considered, 1);
  assert.equal(props.top_card, 'pro_yearly');
});

test('unknown names, a mismatched pointerOff and calls outside a visit are ignored', () => {
  const { tracker, advance } = rig();
  tracker.pointerOn('pro'); advance(5_000); tracker.pointerOff('pro');
  tracker.start('sidebar');
  tracker.pointerOn('mega'); advance(5_000); tracker.pointerOff('mega');
  tracker.pointerOn('pro'); advance(1_000); tracker.pointerOff('max'); advance(1_000); tracker.pointerOff('pro');
  const props = tracker.end();
  assert.deepEqual(Object.keys(props).filter((k) => k.startsWith('consider_')), ['consider_pro_s']);
  assert.equal(props.consider_pro_s, 2);
});

test('a rest does not carry into the next visit', () => {
  const { tracker, advance } = rig();
  tracker.start('sidebar'); tracker.pointerOn('pro'); advance(2_000); tracker.end();
  tracker.start('sidebar'); advance(5_000);
  const props = tracker.end();
  assert.equal('consider_pro_s' in props, false);
  assert.equal(props.top_card, 'none');
});

test('each card is capped at 1800 s, and the longest card is the top card', () => {
  const { tracker, advance } = rig();
  tracker.start('sidebar');
  tracker.pointerOn('unlimited'); advance(2_000_000); tracker.pointerOff('unlimited');
  tracker.pointerOn('pro_lifetime'); advance(60_000); tracker.pointerOff('pro_lifetime');
  const props = tracker.end();
  assert.equal(props.consider_unlimited_s, PLANS_VISIT_SECONDS_MAX);
  assert.equal(props.consider_pro_lifetime_s, 60);
  assert.equal(props.considered, 2);
  assert.equal(props.top_card, 'unlimited');
  assert.equal(checkFunnelProps('plans_visit', props).ok, true);
});

test('three presses on the switch to a new value are three cycle flips', () => {
  const { tracker } = rig();
  tracker.start('sidebar');
  tracker.cycle('monthly');
  tracker.cycleSwitched('yearly'); tracker.cycleSwitched('yearly'); tracker.cycleSwitched('monthly'); tracker.cycleSwitched('yearly');
  assert.equal(tracker.end().cycle_flips, 3);
});

// A stand-in for a DOM element: attributes plus closest() to itself or a parent.
function el(attrs, parent = null) {
  const self = {
    getAttribute: (n) => (n in attrs ? attrs[n] : null),
    closest(sel) {
      const names = sel.split(',').map((s) => s.trim().replace(/^\[|\]$/g, ''));
      for (let n = self; n; n = n.parent) if (names.some((a) => n.getAttribute(a) !== null)) return n;
      return null;
    },
    parent,
  };
  return self;
}

test('cardNameOf reads the licence card before the tier it also carries', () => {
  assert.equal(cardNameOf(el({ 'data-pro': 'yearly', 'data-tier': 'pro' })), 'pro_yearly');
  assert.equal(cardNameOf(el({ 'data-pro': 'lifetime' })), 'pro_lifetime');
  assert.equal(cardNameOf(el({ 'data-pack': 'pack_heavy' })), 'pack_heavy');
  assert.equal(cardNameOf(el({ 'data-tier': 'unlimited' })), 'unlimited');
});

test('cardNameOf finds the card from a child inside it, and knows nothing else', () => {
  const card = el({ 'data-tier': 'max' });
  assert.equal(cardNameOf(el({}, el({}, card))), 'max');
  assert.equal(cardNameOf(el({})), null);
  assert.equal(cardNameOf(el({ 'data-tier': 'platinum' })), null);
  assert.equal(cardNameOf(el({ 'data-pro': 'weekly' })), null);
  assert.equal(cardNameOf(el({ 'data-pack': 'pack_mega' })), null);
  assert.equal(cardNameOf(null), null);
});
