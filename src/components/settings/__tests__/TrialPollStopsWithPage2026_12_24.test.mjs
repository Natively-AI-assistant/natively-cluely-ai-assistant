// 2026-12-24: while a trial runs, the plans page asks the server every 15 to 30 s how it
// stands, and stops when the page is left. But left while the trial was still being started
// (or looked up, right after opening), the page set that timer after it had cleaned up. Nobody
// could stop it any more: it went on asking until the app was quit.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { loadReal } from '../../__tests__/mountRealFixture.mjs';

const TRIAL = { expires_at: new Date(Date.now() + 1_800_000).toISOString(), started_at: new Date().toISOString(), usage: { ai: 0, ai_tokens: 0, stt_seconds: 0, search: 0 } };

/** The slow timers that are running. fire() lets each one tick, instead of waiting 30 s. */
const slow = new Map();
const real = { setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval };
beforeEach(() => {
  slow.clear();
  globalThis.setInterval = (fn, ms, ...rest) => {
    if (ms < 10_000) return real.setInterval(fn, ms, ...rest);
    const timer = { unref() {} };
    slow.set(timer, fn);
    return timer;
  };
  globalThis.clearInterval = (timer) => { if (!slow.delete(timer)) real.clearInterval(timer); };
});
afterEach(() => { Object.assign(globalThis, real); });

/** The page, with main's answers to "is there a trial" and "start one" held back until the test gives them. */
async function openPage({ hasTrial }) {
  const held = {};
  const app = await loadReal(`export { NativelyApiSettings } from './src/components/settings/NativelyApiSettings';`, { api: {
    getStoredCredentials: async () => ({}),
    getLocalTrial: () => (hasTrial ? new Promise((answer) => { held.lookUp = () => answer({ hasToken: true, expired: false, expiresAt: TRIAL.expires_at, startedAt: TRIAL.started_at }); }) : Promise.resolve({ hasToken: false })),
    startTrial: () => new Promise((answer) => { held.start = () => answer({ ok: true, expired: false, ...TRIAL }); }),
    getTrialStatus: async () => ({ ok: true, expired: false, ...TRIAL }),
  } });
  const page = await app.mount(app.NativelyApiSettings, {});
  await app.settle(100);
  return { app, page, held,
    pressStart: () => app.click(app.body.querySelectorAll('button').find((b) => /Start free trial/.test(b.textContent)), 60),
    /** How often the server is asked when every slow timer ticks once. */
    async tick() {
      const before = app.callsTo('getTrialStatus').length;
      await app.act(async () => { for (const fn of [...slow.values()]) fn(); });
      return app.callsTo('getTrialStatus').length - before;
    } };
}

test('a page that is left while the trial is being started asks nothing afterwards', async () => {
  const { app, page, held, pressStart, tick } = await openPage({ hasTrial: false });
  await pressStart();
  await page.unmount();
  held.start();
  await app.settle(60);
  assert.equal(await tick(), 0);
});

test('nor one that is left while the trial is being looked up', async () => {
  const { app, page, held, tick } = await openPage({ hasTrial: true });
  await page.unmount();
  held.lookUp();
  await app.settle(60);
  assert.equal(await tick(), 0);
});

test('a page that stays open asks once per tick, until it is left', async () => {
  for (const hasTrial of [false, true]) {
    const { app, page, held, pressStart, tick } = await openPage({ hasTrial });
    if (!hasTrial) await pressStart();
    (held.lookUp ?? held.start)();
    await app.settle(60);
    assert.equal(await tick(), 1);
    await page.unmount();
    assert.equal(await tick(), 0);
  }
});
