// "Where did you find us?" (the owner, 2026-12-06): asked on the first launch,
// right after Plans; a new install only; only while the answer can be sent.
// The rules (src/lib/cards/foundUs.mjs), its ledger spacing, its card inputs,
// and the REAL orchestrator with the REAL stages from stageCatalog.ts (same
// harness as reviewAfterMeeting2026_12_06.test.mjs).
//
// Run: node --experimental-strip-types --test src/lib/onboarding/__tests__/foundUs2026_12_06.test.mjs
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const D = 86_400_000;
const src = (rel) => readFileSync(join(__dirname, '../../../..', rel), 'utf8');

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

let OnboardingOrchestrator, policy, catalog, fu, funnel, inputs, STAGES;
before(async () => {
  installPolyfills();
  ({ OnboardingOrchestrator } = await import(pathToFileURL(join(__dirname, '..', 'orchestrator.ts')).href));
  policy = await import(pathToFileURL(join(__dirname, '..', '..', 'cards', 'cardPolicy.mjs')).href);
  catalog = await import(pathToFileURL(join(__dirname, '..', 'stageCatalog.ts')).href);
  fu = await import(pathToFileURL(join(__dirname, '..', '..', 'cards', 'foundUs.mjs')).href);
  funnel = await import(pathToFileURL(join(__dirname, '..', '..', 'funnel', 'funnelCatalog.mjs')).href);
  inputs = await import(pathToFileURL(join(__dirname, '..', '..', 'cards', 'cardInputs.mjs')).href);
  const pick = new Set(['permissions', 'plans', 'demo_video', 'found_us']);
  STAGES = catalog.STAGES.filter((s) => pick.has(s.id));
});
beforeEach(() => { local.clear(); session.clear(); timerQueue = []; mockNow = 0; });

// ── The rules ──────────────────────────────────────────────────────────────

/** A ledger whose first launch was `ageMs` before `at` (one clock reading, so the 7-day edge is exact). */
const fresh = (ageMs = 3_600_000, at = Date.now()) => ({ ...policy.emptyLedger(at - ageMs), launchCount: 1 });

test('asked only while the answer can be sent, in the first 7 days, outside a meeting', () => {
  const now = Date.now();
  const s = (over) => ({ usageStatsOn: true, cardLedger: fresh(3_600_000, now), ...over });
  assert.equal(fu.FOUND_US_WINDOW_MS, 7 * D);
  assert.equal(fu.foundUsEligible(s(), now), true);
  assert.equal(fu.foundUsEligible(s({ usageStatsOn: false }), now), false, 'Usage statistics off: never asked');
  assert.equal(fu.foundUsEligible(s({ usageStatsOn: undefined }), now), false, 'main has not answered: not asked');
  assert.equal(fu.foundUsEligible(s({ cardLedger: null }), now), false, 'no ledger yet');
  assert.equal(fu.foundUsEligible(s({ cardLedger: fresh(6 * D, now) }), now), true, 'day 6 still asks');
  assert.equal(fu.foundUsEligible(s({ cardLedger: fresh(7 * D, now) }), now), false, 'an install a week old is never asked');
  assert.equal(fu.foundUsEligible(s({ cardLedger: fresh(90 * D, now) }), now), false, 'an existing user is never asked');
  assert.equal(fu.foundUsEligible(s({ meetingActive: true }), now), false);
});

test('the answers are the catalogue\'s sources, and "Elsewhere" stays last whatever the shuffle', () => {
  assert.deepEqual(fu.FOUND_US_ANSWERS.map((a) => a.source), [...funnel.FOUND_US_SOURCES]);
  for (const r of [() => 0, () => 0.999999, Math.random, Math.random]) {
    const order = fu.foundUsOrder(r);
    assert.equal(order.length, 12);
    assert.equal(order.at(-1).source, 'other');
    assert.deepEqual(order.map((a) => a.source).sort(), [...funnel.FOUND_US_SOURCES].sort());
  }
  assert.notDeepEqual(fu.foundUsOrder(() => 0).map((a) => a.source), fu.foundUsOrder(() => 0.999999).map((a) => a.source), 'the order really moves');
});

test('each tap sends one valid found_us event: a source only with an answer', () => {
  assert.deepEqual(fu.foundUsProps('answered', 'reddit'), { source: 'reddit', outcome: 'answered' });
  assert.deepEqual(fu.foundUsProps('dismissed', 'reddit'), { outcome: 'dismissed' });
  assert.deepEqual(fu.foundUsProps('never'), { outcome: 'never' });
  for (const p of [fu.foundUsProps('answered', 'chatgpt'), fu.foundUsProps('dismissed'), fu.foundUsProps('never')]) {
    assert.equal(funnel.checkFunnelProps('found_us', p).ok, true, JSON.stringify(p));
  }
  assert.equal(funnel.checkFunnelProps('found_us', { source: 'tiktok.com/@someone', outcome: 'answered' }).ok, false, 'no free text');
  assert.ok(funnel.CARD_IDS.includes('found_us'), 'its card events are accepted too');
});

test('each way of closing records its outcome: an answer is acted, Not now a later, Don\'t ask again a never', () => {
  assert.deepEqual({ ...fu.FOUND_US_CARD_OUTCOME }, { answered: 'acted', dismissed: 'later', never: 'never' });
});

test('install age: a rebuilt card ledger does not make an old install look new', () => {
  const now = Date.now();
  const s = { usageStatsOn: true, cardLedger: fresh(3_600_000, now) };
  assert.equal(fu.foundUsEligible(s, now, now - 2 * D), true, 'scheduler says 2 days: still new');
  assert.equal(fu.foundUsEligible(s, now, now - 120 * D), false, 'scheduler remembers 4 months: an existing user');
  assert.equal(fu.foundUsEligible(s, now, null), true, 'nothing recorded yet: the ledger decides');
  assert.equal(fu.earliestSchedulerTime({
    completed: { permissions: now - 120 * D, _turnCountAtQuietStart: 3 },
    lastShownTimes: { plans: now - 5 * D },
  }), now - 120 * D, 'timestamps only; counters in the same map are ignored');
  assert.equal(fu.earliestSchedulerTime({ completed: {}, lastShownTimes: {} }), null);
  const stage = catalog.STAGES.find((x) => x.id === 'found_us');
  const ctx = (completed) => ({ meetingActive: false, now, completed, lastShownTimes: {}, userState: s });
  assert.equal(stage.customPredicate(ctx({ permissions: now - 60_000 })), true);
  assert.equal(stage.customPredicate(ctx({ permissions: now - 200 * D })), false, 'the stage passes the scheduler\'s record on');
});

test('ledger: a survey card, 2 days after a showing, retired at the second', () => {
  const t0 = Date.now();
  let l = fresh();
  assert.equal(policy.CARDS.found_us.cls, 'survey');
  l = policy.applyOutcome(l, 'found_us', 'shown', t0);
  l = policy.applyOutcome(l, 'found_us', 'later', t0);
  assert.equal(policy.msUntilCardAllowed(l, 'found_us', t0), 2 * D);
  assert.equal(policy.msUntilCardAllowed(l, 'found_us', t0 + 2 * D), 0);
  l = policy.applyOutcome(l, 'found_us', 'shown', t0 + 2 * D);
  assert.equal(policy.msUntilCardAllowed(l, 'found_us', t0 + 30 * D), null, 'asked twice at most');
  assert.equal(policy.msUntilCardAllowed(policy.applyOutcome(fresh(), 'found_us', 'acted', t0), 'found_us', t0), null, 'answered: never again');
});

test('card inputs: only main\'s own boolean says whether statistics are on', () => {
  assert.equal(inputs.cardInputsFromSources({ funnelEnabled: true }).usageStatsOn, true);
  assert.equal(inputs.cardInputsFromSources({ funnelEnabled: false }).usageStatsOn, false);
  assert.equal('usageStatsOn' in inputs.cardInputsFromSources({}), false, 'an older main says nothing');
  assert.match(src('src/App.tsx'), /api\?\.funnelEnabled\?\.\(\)\.catch\(\(\) => undefined\)/);
  assert.match(src('electron/ipcHandlers.ts'), /safeHandle\('funnel:enabled', async \(\) => funnelTelemetry\.isEnabled\(\)\)/);
  assert.match(src('electron/ipcHandlers.ts'), /RENDERER_FUNNEL_EVENTS = new Set\(\[[^\]]*'found_us'\]\)/);
});

// ── The REAL orchestrator ──────────────────────────────────────────────────

/** A new install on the free plan, no keys: Plans and the demo film are due. */
const NEW_USER = { planTier: 'free', isPremium: false, hasNativelyKey: false, hasOwnAiKey: false, usageStatsOn: true };

function boot(user = {}) {
  timerQueue = [];
  mockNow = 0;
  const orch = new OnboardingOrchestrator();
  orch.start(STAGES);
  orch.emit({ type: 'launcher:mounted' });
  orch.emit({ type: 'foreground:change', isForeground: true });
  orch.setUserState({ cardLedger: fresh(), ...NEW_USER, ...user });
  mockNow += 2_500;
  flush();
  return orch;
}
const active = (o) => o.getSnapshot().activeToasterId;
const wait = (o, ms) => { mockNow += ms; flush(); return active(o); };
const close = (o) => { const id = active(o); o.markDismissed(id); return id; };

test('first launch: Welcome → permissions → Plans → where did you find us', () => {
  const orch = boot({ welcomeThisLaunch: true, permsShown: false });
  assert.equal(active(orch), 'permissions');
  close(orch);
  assert.equal(wait(orch, 61_000), 'plans');
  close(orch);
  assert.equal(wait(orch, 61_000), 'found_us', 'the Welcome launch lets it follow Plans');
  close(orch);
  assert.equal(wait(orch, 10 * 60_000), null, 'and nothing after it');
  orch.stop();
});

test('the first-run guide that starts after Plans holds it back until the guide ends', () => {
  const orch = boot({ welcomeThisLaunch: true, permsShown: false });
  close(orch);
  assert.equal(wait(orch, 61_000), 'plans');
  close(orch);
  assert.equal(orch.claimExternalCard('first_run_guide', { force: true }), true, 'the guide takes the slot (App.tsx)');
  assert.equal(wait(orch, 10 * 60_000), null, 'never over the guide');
  orch.releaseExternalCard('first_run_guide');
  assert.equal(wait(orch, 30_000), null, 'the usual spacing after it');
  assert.equal(wait(orch, 31_000), 'found_us');
  orch.stop();
});

test('first launch with statistics off: Plans is the last card', () => {
  const orch = boot({ welcomeThisLaunch: true, permsShown: false, usageStatsOn: false });
  close(orch);
  assert.equal(wait(orch, 61_000), 'plans');
  close(orch);
  assert.equal(wait(orch, 10 * 60_000), null);
  orch.stop();
});

test('first launch without Plans (a key already): the card waits for a later launch, never a third card', () => {
  const orch = boot({ welcomeThisLaunch: true, permsShown: false, hasNativelyKey: true });
  assert.equal(active(orch), 'permissions');
  close(orch);
  assert.equal(wait(orch, 61_000), 'demo_video', 'the one card after permissions');
  close(orch);
  assert.equal(wait(orch, 10 * 60_000), null, 'the limit holds: it only follows Plans');
  orch.stop();
});

test('a later launch: an onboarding card that is due keeps the one slot', () => {
  const orch = boot({ permsShown: true });
  assert.equal(wait(orch, 5_000), 'plans', 'order: Plans before this card');
  close(orch);
  assert.equal(wait(orch, 10 * 60_000), null, 'one card per launch outside the Welcome launch');
  orch.stop();
});

test('a later launch with nothing else due asks then', () => {
  let l = fresh();
  for (const id of ['plans', 'demo_video']) l = policy.applyOutcome(l, id, 'never', Date.now());
  const orch = boot({ permsShown: true, cardLedger: l });
  assert.equal(wait(orch, 5_000), 'found_us');
  orch.stop();
});

test('an existing install is never asked, Welcome launch or not', () => {
  const orch = boot({ welcomeThisLaunch: true, permsShown: false, cardLedger: { ...fresh(60 * D), launchCount: 40 } });
  close(orch);
  assert.equal(wait(orch, 61_000), 'plans');
  close(orch);
  assert.equal(wait(orch, 10 * 60_000), null);
  orch.stop();
});

test('the tap is reported at once, before the close animation, and the close only dismisses', () => {
  const host = src('src/components/onboarding/OrchestratedToasterHost.tsx');
  const card = src('src/components/onboarding/FoundUsToaster.tsx');
  assert.match(host, /case 'found_us':\s*return <FoundUsToaster isOpen=\{true\} onChoice=\{chooseFoundUs\} onClose=\{onDismiss\('found_us'\)\} \/>/);
  assert.match(host, /funnelTrack\?\.\('found_us', props\)/);
  assert.match(host, /recorder\.outcome\(FOUND_US_CARD_OUTCOME\[choice\.outcome\]\)/);
  assert.doesNotMatch(host, /await[^\n]*'found_us'/, 'nothing waits on the reply');
  const choose = card.slice(card.indexOf('const choose = '), card.indexOf('const notNow = '));
  assert.ok(choose.indexOf('onChoice(choice)') > 0 && choose.indexOf('onChoice(choice)') < choose.indexOf('setTimeout'), 'reported before the close timer');
});

test('the card keeps the purchase card\'s size: 520 px wide, three columns of four rows', () => {
  const card = src('src/components/onboarding/FoundUsToaster.tsx');
  const purchase = src('src/components/onboarding/PurchaseReasonToaster.tsx');
  const wrap = /wrapStyle=\{\{ width: '(\d+)px'/;
  assert.equal(card.match(wrap)[1], '520');
  assert.equal(card.match(wrap)[1], purchase.match(wrap)[1]);
  assert.match(card, /gridTemplateColumns: '1fr 1fr 1fr'/);
  assert.equal(Math.ceil(fu.FOUND_US_ANSWERS.length / 3), 4, 'twelve in three columns: the same four rows as eight in two');
  for (const { source } of fu.FOUND_US_ANSWERS) {
    assert.match(card, new RegExp(`\\n  ${source}: +\\{ Icon: `), `${source} has a mark`);
  }
  assert.ok(!/\p{Extended_Pictographic}/u.test(card), 'no emoji in the card');
  assert.match(card, /setTimeout\(\(\) => setOpen\(false\), reduced \? 140 : 460\)/, 'a tap is seen to land before the card closes');
  const pad = /padding: '40px 40px 30px'/;
  assert.match(card, pad);
  assert.match(purchase, pad);
});
