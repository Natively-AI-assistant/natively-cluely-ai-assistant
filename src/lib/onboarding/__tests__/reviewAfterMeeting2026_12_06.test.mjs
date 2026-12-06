// The review card asks right after a meeting ends, once five meetings are
// saved (the owner, 2026-12-06). Runs the REAL orchestrator with the REAL
// review_prompt stage from stageCatalog.ts (same harness as
// launchCardLimit2026_11_09.test.mjs).
//
// Run: node --experimental-strip-types --test src/lib/onboarding/__tests__/reviewAfterMeeting2026_12_06.test.mjs
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const D = 86_400_000;

let timerQueue = [];
let mockNow = 0;
const local = new Map();
const session = new Map();
const storage = (m) => ({
  getItem: (k) => (m.has(k) ? m.get(k) : null),
  setItem: (k, v) => m.set(k, String(v)),
  removeItem: (k) => m.delete(k),
  clear: () => m.clear(),
});
function installPolyfills() {
  globalThis.localStorage = storage(local);
  globalThis.sessionStorage = storage(session);
  globalThis.performance = { now: () => mockNow };
  let seq = 0;
  globalThis.setTimeout = (cb) => { const id = ++seq; timerQueue.push({ id, cb }); return id; };
  globalThis.clearTimeout = (id) => { timerQueue = timerQueue.filter((e) => e.id !== id); };
}
function flush(times = 3) {
  for (let i = 0; i < times; i++) {
    const pending = timerQueue;
    timerQueue = [];
    for (const { cb } of pending) cb();
  }
}

let OnboardingOrchestrator, policy, catalog, REVIEW;
before(async () => {
  installPolyfills();
  ({ OnboardingOrchestrator } = await import(pathToFileURL(join(__dirname, '..', 'orchestrator.ts')).href));
  policy = await import(pathToFileURL(join(__dirname, '..', '..', 'cards', 'cardPolicy.mjs')).href);
  catalog = await import(pathToFileURL(join(__dirname, '..', 'stageCatalog.ts')).href);
  REVIEW = catalog.STAGES.find((s) => s.id === 'review_prompt');
});
beforeEach(() => { local.clear(); session.clear(); timerQueue = []; mockNow = 0; });

const T = { requiresHomepageMounted: true, requiresHomepageDuration: 1_000, requiresForeground: true, requiresMeetingInactive: true };
const EXT = { id: 'browser_extension', order: 2, triggers: T, card: 'browser_extension' };

/** Past day one, engaged by launches, promo budget open. */
const ledger = () => ({ ...policy.emptyLedger(Date.now() - 10 * D), launchCount: 12 });

function boot(stages, user = {}) {
  timerQueue = [];
  mockNow = 0;
  const orch = new OnboardingOrchestrator();
  orch.start(stages);
  orch.emit({ type: 'launcher:mounted' });
  orch.emit({ type: 'foreground:change', isForeground: true });
  orch.setUserState({ cardLedger: ledger(), planTier: 'pro', ...user });
  mockNow += 2_000;
  flush();
  return orch;
}
const active = (o) => o.getSnapshot().activeToasterId;
const wait = (o, ms) => { mockNow += ms; flush(); return active(o); };
const meeting = (o) => {
  o.emit({ type: 'meeting:state', isActive: true });
  mockNow += 30 * 60_000;
  o.emit({ type: 'meeting:state', isActive: false });
};

test('the rule: five saved meetings and a meeting ended this launch', () => {
  const { reviewAfterMeetingMet, REVIEW_PROMPT_MIN_MEETINGS } = catalog;
  assert.equal(REVIEW_PROMPT_MIN_MEETINGS, 5);
  const ctx = (n, ended) => ({ meetingEndedThisLaunch: ended, userState: { savedMeetingCount: n } });
  assert.equal(reviewAfterMeetingMet(ctx(5, true)), true);
  assert.equal(reviewAfterMeetingMet(ctx(9, true)), true);
  assert.equal(reviewAfterMeetingMet(ctx(4, true)), false, 'four meetings are not enough');
  assert.equal(reviewAfterMeetingMet(ctx(5, false)), false, 'not at launch: only after a meeting');
});

test('not at launch, even with many meetings saved', () => {
  const orch = boot([REVIEW], { savedMeetingCount: 20 });
  assert.equal(wait(orch, 60_000), null);
  orch.stop();
});

test('after a meeting ends, with five saved, the card opens on the home screen', () => {
  const orch = boot([REVIEW], { savedMeetingCount: 5 });
  assert.equal(active(orch), null);
  meeting(orch);
  assert.equal(wait(orch, 11_000), 'review_prompt');
  orch.stop();
});

test('after a meeting ends with only four saved, nothing', () => {
  const orch = boot([REVIEW], { savedMeetingCount: 4 });
  meeting(orch);
  assert.equal(wait(orch, 11_000), null);
  orch.setUserState({ savedMeetingCount: 5 });
  assert.equal(wait(orch, 1_000), 'review_prompt', 'the fifth meeting saved counts once the list updates');
  orch.stop();
});

test('the card this launch already showed does not hold it back after a meeting', () => {
  const orch = boot([EXT, REVIEW], { savedMeetingCount: 6 });
  assert.equal(active(orch), 'browser_extension');
  orch.markDismissed('browser_extension');
  assert.equal(wait(orch, 5 * 60_000), null, 'one card per launch, as before');
  meeting(orch);
  assert.equal(wait(orch, 61_000), 'review_prompt');
  orch.stop();
});

test('still no card during the meeting', () => {
  const orch = boot([REVIEW], { savedMeetingCount: 6 });
  meeting(orch);
  orch.emit({ type: 'meeting:state', isActive: true });
  assert.equal(wait(orch, 11_000), null);
  orch.stop();
});

test('the ledger still rules: a promo inside the 72 h budget waits', () => {
  const orch = boot([REVIEW], {
    savedMeetingCount: 6,
    cardLedger: { ...ledger(), lastPromoShownAt: Date.now() - 3_600_000 },
  });
  meeting(orch);
  assert.equal(wait(orch, 11_000), null);
  orch.stop();
});

test('the Launcher feeds the saved count without the demo meeting', () => {
  const src = readFileSync(join(__dirname, '../../../components/Launcher.tsx'), 'utf8');
  assert.match(src, /savedMeetingCount: meetings\.filter\(\(m\) => m\.id !== 'demo-meeting'\)\.length/);
});
