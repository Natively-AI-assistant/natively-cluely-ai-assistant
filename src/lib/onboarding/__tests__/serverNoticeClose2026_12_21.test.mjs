// src/lib/onboarding/__tests__/serverNoticeClose2026_12_21.test.mjs
//
// Review finding 2 (2026-12-21): after one server notice closed, no other
// could show until the app restarted, because the host called markDismissed,
// which puts the stage in this launch's dismiss list. The host now calls
// markCompleted: the slot frees and the 60 s spacing starts, but whether the
// stage comes back is left to serverNotice, which main's notice client sets
// (it answers null for a notice just shown). Runs the real orchestrator.ts and
// the real server_notice stage under type stripping; no platform branches.
//
// Run: node --test --experimental-strip-types src/lib/onboarding/__tests__/serverNoticeClose2026_12_21.test.mjs

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const D = 86_400_000;

let timerQueue = [];
let timerSeq = 0;
let mockNow = 0;

function installPolyfills() {
  const store = new Map();
  globalThis.sessionStorage = undefined;
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
  globalThis.performance = { now: () => mockNow };
  globalThis.setTimeout = (cb) => { const id = ++timerSeq; timerQueue.push({ id, cb }); return id; };
  globalThis.clearTimeout = (id) => { timerQueue = timerQueue.filter((e) => e.id !== id); };
}
function flush(times = 3) {
  for (let i = 0; i < times; i++) {
    const pending = timerQueue;
    timerQueue = [];
    for (const { cb } of pending) cb();
  }
}

let OnboardingOrchestrator;
let CARD_SPACING_MS;
let SERVER_STAGE;
let policy;
before(async () => {
  installPolyfills();
  ({ OnboardingOrchestrator, CARD_SPACING_MS } = await import(pathToFileURL(join(__dirname, '..', 'orchestrator.ts')).href));
  const { STAGES } = await import(pathToFileURL(join(__dirname, '..', 'stageCatalog.ts')).href);
  SERVER_STAGE = STAGES.find((s) => s.id === 'server_notice');
  policy = await import(pathToFileURL(join(__dirname, '..', '..', 'cards', 'cardPolicy.mjs')).href);
});

function launch(userState) {
  localStorage.clear();
  timerQueue = [];
  mockNow = 0;
  const orch = new OnboardingOrchestrator();
  orch.start([SERVER_STAGE]);
  orch.emit({ type: 'launcher:mounted' });
  orch.emit({ type: 'foreground:change', isForeground: true });
  orch.setUserState({ cardLedger: policy.emptyLedger(Date.now() - 2 * D), ...userState });
  mockNow += 5_000; // past the stage's 4 s on the homepage
  flush();
  return orch;
}
const active = (orch) => orch.getSnapshot().activeToasterId;

test('a server notice shows when main holds one', () => {
  assert.equal(active(launch({ serverNotice: { campaignId: 'campaign-a' } })), 'server_notice');
});

test('markCompleted frees the slot and keeps the 60 s spacing: a just-closed notice cannot come straight back', () => {
  const orch = launch({ serverNotice: { campaignId: 'campaign-a' } });
  orch.markCompleted('server_notice');
  assert.equal(active(orch), null);
  // serverNotice still names it (the refresh from main has not landed yet)
  mockNow += 1_000;
  flush();
  assert.equal(active(orch), null, 'within the spacing nothing shows');
  // main's answer lands: nothing to show (shown, global gap)
  orch.setUserState({ serverNotice: null });
  mockNow += CARD_SPACING_MS;
  flush();
  assert.equal(active(orch), null, 'with nothing in main nothing shows');
});

test('after markCompleted another campaign can show in the same launch', () => {
  const orch = launch({ serverNotice: { campaignId: 'campaign-a' } });
  orch.markCompleted('server_notice');
  orch.setUserState({ serverNotice: null });
  mockNow += CARD_SPACING_MS + 1;
  flush();
  // later in the launch main holds another notice (a test, or after the gap)
  orch.setUserState({ serverNotice: { campaignId: 'campaign-b' } });
  mockNow += 1_000;
  flush();
  assert.equal(active(orch), 'server_notice');
});

test('markDismissed (the old path, still used for a forced showing) keeps it away for the launch', () => {
  const orch = launch({ serverNotice: { campaignId: 'campaign-a' } });
  orch.markDismissed('server_notice');
  orch.setUserState({ serverNotice: { campaignId: 'campaign-b' } });
  mockNow += CARD_SPACING_MS + 1;
  flush();
  assert.equal(active(orch), null);
});
