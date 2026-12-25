// Start with a refused microphone says why, also during the first-run guide (2026-12-25).
//
// macOS, a new user who refused the microphone: the guide's first step says "Start your
// first meeting", main refuses it, and the permissions card is the only thing that says so.
// The guide held the card slot, so nothing at all happened however often they pressed. Without
// the guide the card waited out the minute after the last card. (Windows has no such refusal:
// ensureMacMicrophoneAccess lets every start through there, so this card is never asked for.)
//
// The real scheduler and the real catalog on a clock of this test's own.
// Run: node --experimental-strip-types --test src/lib/onboarding/__tests__/startWithoutMicrophone2026_12_25.test.mjs
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const REAL = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, now: Date.now, performance: globalThis.performance, log: console.log };
let clock = 0; let wall = Date.parse('2026-12-26T10:00:00Z'); let seq = 0;
const timers = new Map();
function advance(ms) {
  const end = clock + ms;
  for (;;) {
    const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
    if (!next) break;
    timers.delete(next[0]);
    wall += next[1].at - clock; clock = next[1].at;
    next[1].fn();
  }
  wall += end - clock; clock = end;
}
const storage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear() }; };

let OnboardingOrchestrator, STAGES;
before(async () => {
  ({ OnboardingOrchestrator } = await import('../orchestrator.ts'));
  ({ STAGES } = await import('../stageCatalog.ts'));
  globalThis.setTimeout = (fn, ms = 0) => { const id = ++seq; timers.set(id, { at: clock + Math.max(0, ms), fn }); return id; };
  globalThis.clearTimeout = (id) => { timers.delete(id); };
  Date.now = () => wall;
  Object.defineProperty(globalThis, 'performance', { value: { now: () => clock }, configurable: true, writable: true });
  console.log = () => {};
});
after(() => {
  Object.assign(globalThis, { setTimeout: REAL.setTimeout, clearTimeout: REAL.clearTimeout });
  Object.defineProperty(globalThis, 'performance', { value: REAL.performance, configurable: true, writable: true });
  Date.now = REAL.now; console.log = REAL.log;
});
beforeEach(() => { timers.clear(); globalThis.localStorage = storage(); globalThis.sessionStorage = storage(); });

const open = (o) => o.getSnapshot().activeToasterId;
/** How long until a card is open, looked at every 100 ms. */
function until(o, id, max) {
  for (let t = 0; t <= max; t += 100) { if (open(o) === id) return t; advance(100); }
  return null;
}
/** What App.tsx does when main answers 'mic-permission-denied'. */
const startRefused = (o) => {
  o.emit({ type: 'turn:done', surface: 'meeting' });
  o.setUserState({ permissionsNeedAttention: true, permissionsRecoveryRequested: true });
};
/** First launch, the permissions card seen and closed with the microphone refused. */
function newUser() {
  const o = new OnboardingOrchestrator();
  o.setUserState({ cardLedger: { version: 1, firstLaunchAt: wall, launchCount: 1, cards: {} }, welcomeThisLaunch: true, permissionsNeedAttention: true, premiumInBuild: true });
  o.start(STAGES);
  o.emit({ type: 'foreground:change', isForeground: true });
  o.emit({ type: 'launcher:mounted' });
  assert.notEqual(until(o, 'permissions', 10_000), null, 'the card of the first launch');
  o.markDismissed('permissions');
  o.setUserState({ permsShown: true, permissionsNeedAttention: false });
  return o;
}

test('during the first-run guide: the card opens at once, and the guide keeps its place', () => {
  const o = newUser();
  assert.notEqual(until(o, 'plans', 120_000), null);
  o.markDismissed('plans');
  assert.equal(o.claimExternalCard('first_run_guide', { force: true }), true);
  advance(5_000);
  assert.equal(open(o), null, 'nothing over the guide by itself');

  startRefused(o);
  assert.ok(until(o, 'permissions', 1_000) !== null, 'within a second of the press');
  assert.equal(o.getExternalCard(), 'first_run_guide');

  // Closed: it stays closed, no other card comes over the guide, and the next refused Start brings it back.
  o.markDismissed('permissions');
  advance(600_000);
  assert.equal(open(o), null);
  startRefused(o);
  assert.ok(until(o, 'permissions', 1_000) !== null);
});

test('without the guide: it does not wait out the minute after the last card', () => {
  const o = newUser();
  advance(3_000);
  startRefused(o);
  assert.ok(until(o, 'permissions', 1_000) !== null);
  // The next card of the launch still keeps its distance.
  o.markDismissed('permissions');
  advance(50_000);
  assert.equal(open(o), null);
});

test('another card on the screen is never covered', () => {
  const o = newUser();
  advance(90_000);
  if (open(o)) o.markDismissed(open(o));
  assert.equal(o.claimExternalCard('update', { force: true }), true);
  startRefused(o);
  advance(60_000);
  assert.equal(open(o), null, 'the update card is one');
  o.releaseExternalCard('update');
  assert.ok(until(o, 'permissions', 1_000) !== null, 'then it says why');
});

test('and only a refused Start may do it: a missing permission alone waits for the guide', () => {
  const o = newUser();
  advance(90_000);
  if (open(o)) o.markDismissed(open(o));
  o.claimExternalCard('first_run_guide', { force: true });
  o.setUserState({ permissionsNeedAttention: true });
  advance(600_000);
  assert.equal(open(o), null);
});
