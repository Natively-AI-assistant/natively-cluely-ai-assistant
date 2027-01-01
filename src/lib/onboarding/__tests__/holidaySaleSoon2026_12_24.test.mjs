// The holiday sale is shown as soon as the app allows (Evin, 2026-12-24): it ends
// within days, so it does not wait for day one, the 72-hour promo budget or the
// next launch. Real orchestrator and real catalog, with a fake clock, timer queue
// and date. No platform input: the same on macOS and Windows.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

const H = 3_600_000;
const D = 24 * H;
const at = (...d) => new Date(...d).getTime();
const XMAS = at(2026, 11, 27, 15);
const NEW_YEAR = at(2027, 0, 3, 15);

const real = { now: Date.now, performance: globalThis.performance, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
let timers = [];
let mono = 0;
let started = XMAS;
let seq = 0;
const store = new Map();
globalThis.sessionStorage = undefined;
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k), clear: () => store.clear(),
};
const { OnboardingOrchestrator } = await import('../orchestrator.ts');
const { STAGES, QUIET_WINDOW_STAGE } = await import('../stageCatalog.ts');
const { CARDS, applyOutcome, emptyLedger, entryOf } = await import('../../cards/cardPolicy.mjs');

function fake() {
  Date.now = () => started + mono;
  globalThis.performance = { now: () => mono };
  globalThis.setTimeout = (cb) => { timers.push({ id: ++seq, cb }); return seq; };
  globalThis.clearTimeout = (id) => { timers = timers.filter((t) => t.id !== id); };
}
function restore() {
  Date.now = real.now;
  Object.assign(globalThis, { performance: real.performance, setTimeout: real.setTimeout, clearTimeout: real.clearTimeout });
}
beforeEach(() => { store.clear(); });
after(restore);

/** One launch at `now`. `run` answers which cards opened, and after how many seconds. */
function launch(now, ledger, user = {}) {
  timers = []; mono = 0; started = now;
  fake();
  const s = { ledger, seen: [] };
  const orch = new OnboardingOrchestrator();
  orch.start([...STAGES, QUIET_WINDOW_STAGE]);
  orch.emit({ type: 'launcher:mounted' });
  orch.emit({ type: 'foreground:change', isForeground: true });
  orch.setUserState({ adsAvailable: true, premiumInBuild: true, holidaySaleAvailable: true, extensionSupported: true, permsShown: true, hasOwnAiKey: true, ...user, cardLedger: ledger });
  const record = (id, outcome) => { if (CARDS[id]) { s.ledger = applyOutcome(s.ledger, id, outcome, Date.now()); orch.setUserState({ cardLedger: s.ledger }); } };
  s.orch = orch;
  s.active = () => orch.getSnapshot().activeToasterId;
  s.run = (seconds) => {
    for (let i = 0; i < seconds; i++) {
      mono += 1_000;
      for (let k = 0; k < 3; k++) { const due = timers; timers = []; for (const t of due) t.cb(); }
      const a = s.active();
      if (a && s.seen.at(-1)?.[0] !== a) { s.seen.push([a, mono / 1_000]); record(a, 'shown'); }
    }
    return s;
  };
  s.close = (outcome = 'later') => { const a = s.active(); record(a, outcome); orch.markDismissed(a); return s; };
  s.end = () => { orch.stop(); restore(); return s; };
  s.ids = () => s.seen.map(([id]) => id);
  return s;
}
const installed = (now, daysAgo, over = {}) => ({ ...emptyLedger(now - daysAgo * D), launchCount: 20, ...over });

test('someone who updates sees it seconds after the home screen, before every other card', () => {
  for (const [now, id] of [[XMAS, 'xmas_sale'], [NEW_YEAR, 'newyear_sale']]) {
    const s = launch(now, installed(now, 40)).run(30).end();
    assert.deepEqual(s.seen, [[id, 4]]);
  }
});

test('a promo an hour ago, or a server notice, does not hold it back', () => {
  const s = launch(XMAS, installed(XMAS, 40, { lastPromoShownAt: XMAS - H, lastServerNoticeShownAt: XMAS - H })).run(30).end();
  assert.deepEqual(s.ids(), ['xmas_sale']);
});

test('installed today: it shows on the next launch, without waiting a day', () => {
  const s = launch(XMAS, installed(XMAS, 0.1)).run(30).end();
  assert.deepEqual(s.ids(), ['xmas_sale']);
});

test('the first launch: permissions, then Plans, then the sale, a minute apart', () => {
  const s = launch(XMAS, emptyLedger(XMAS), { hasOwnAiKey: false, permsShown: false, welcomeThisLaunch: true });
  s.run(10); assert.equal(s.active(), 'permissions'); s.close();
  s.run(70); assert.equal(s.active(), 'plans'); s.close();
  s.run(50); assert.equal(s.active(), null, 'never straight after another card');
  s.run(20); assert.equal(s.active(), 'xmas_sale'); s.close();
  s.run(600).end();
  assert.deepEqual(s.ids(), ['permissions', 'plans', 'xmas_sale']);
});

test('a card this launch already had does not use up the sale\'s turn', () => {
  const s = launch(XMAS, installed(XMAS, 40), { permsShown: true, permissionsNeedAttention: true });
  s.run(10); assert.equal(s.active(), 'permissions'); s.close();
  s.run(70).end();
  assert.deepEqual(s.ids(), ['permissions', 'xmas_sale']);
});

test('an app left running from Christmas to New Year gets the New Year card without a restart', () => {
  const s = launch(at(2026, 11, 30, 23), installed(XMAS, 40)).run(10);
  s.close(); s.run(120);
  mono += 2 * H;
  s.orch.emit({ type: 'foreground:change', isForeground: true });
  s.run(10).end();
  assert.deepEqual(s.ids(), ['xmas_sale', 'newyear_sale']);
});

test('"Not now" is respected: not again this launch or this week, and no other promo for 72 hours', () => {
  const first = launch(XMAS, installed(XMAS, 40)).run(10).close('later').run(900).end();
  assert.deepEqual(first.ids(), ['xmas_sale']);
  const next = launch(XMAS + 2 * D, first.ledger, { extensionConnected: true }).run(120).end();
  assert.ok(!next.ids().some((id) => id === 'xmas_sale' || CARDS[id].cls === 'promo'), String(next.ids()));
});

test('quit while it is open: it comes back on the next launch', () => {
  const first = launch(XMAS, installed(XMAS, 40)).run(10).end();
  assert.equal(entryOf(first.ledger, 'xmas_sale').shows, 1);
  assert.deepEqual(launch(XMAS + H, first.ledger).run(10).end().ids(), ['xmas_sale']);
});

test('still never in a meeting', () => {
  const s = launch(XMAS, installed(XMAS, 40));
  s.orch.emit({ type: 'meeting:state', isActive: true });
  s.run(60); assert.equal(s.active(), null);
  s.orch.emit({ type: 'meeting:state', isActive: false });
  s.run(10).end();
  assert.deepEqual(s.ids(), ['xmas_sale']);
});
