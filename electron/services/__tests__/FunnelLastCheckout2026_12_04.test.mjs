// The app remembers its last checkout (2026-12-04), for the "what stopped you
// from buying?" survey card: when it was opened, for which product, from which
// screen, and whether the install already had a paid plan at that moment.
//
// EXECUTED out of the compiled bundle. Part one loads a fresh FunnelTelemetry
// per case (switches, stored state); part two goes through the real IPC
// handlers (funnel:track for the new survey event, funnel:last-checkout).
//
// No platform branch is under test: nothing here reads process.platform.
//
// Run via: npm run build:electron && node scripts/run-with-env.mjs --set ELECTRON_RUN_AS_NODE=1 -- electron --test electron/services/__tests__/FunnelLastCheckout2026_12_04.test.mjs
import { test, describe, afterEach, before } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const FT = path.join(ROOT, 'dist-electron/electron/services/FunnelTelemetry.js');
const IPC = path.join(ROOT, 'dist-electron/electron/ipcHandlers.js');
const HAVE_BUILD = fs.existsSync(FT) && fs.existsSync(IPC);
const PRO_LINK = 'https://checkout.dodopayments.com/buy/pdt_0NcM6Aw0IWdspbsgUeCLA';
const ENV_KEYS = ['NATIVELY_FUNNEL_ENDPOINT', 'NATIVELY_FUNNEL_ENABLED', 'NATIVELY_API_URL'];

const origLoad = Module._load;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const origFetch = globalThis.fetch;
const noop = () => {};

function fakeElectronFor(userData, packaged, extra = {}) {
  return {
    app: {
      getPath: () => userData, getAppPath: () => ROOT, isPackaged: packaged,
      getVersion: () => '9.9.9-test', getName: () => 'natively',
      on: noop, once: noop, off: noop, removeAllListeners: noop,
      whenReady: () => Promise.resolve(), isReady: () => true,
    },
    safeStorage: { isEncryptionAvailable: () => false },
    BrowserWindow: { getAllWindows: () => [] }, ipcMain: { handle: noop, on: noop },
    shell: {}, dialog: {}, nativeTheme: { on: noop }, screen: { on: noop },
    ...extra,
  };
}

/** A fresh FunnelTelemetry against a fresh user-data directory. */
function load({ packaged = true, settings, state, rawState } = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'funnel-lastco-'));
  if (settings) fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify(settings));
  if (state) fs.writeFileSync(path.join(userData, 'funnel_state.json'), JSON.stringify(state));
  if (rawState !== undefined) fs.writeFileSync(path.join(userData, 'funnel_state.json'), rawState);
  for (const k of ENV_KEYS) delete process.env[k];
  const electron = fakeElectronFor(userData, packaged);
  Module._load = function patched(request, ...rest) {
    if (request === 'electron') return electron;
    return origLoad.call(this, request, ...rest);
  };
  delete require.cache[FT];
  delete globalThis.__nativelySettingsManagerV1__;
  const { FunnelTelemetry } = require(FT);
  const ft = FunnelTelemetry.getInstance();
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/challenge')) return { ok: true, status: 200, json: async () => ({ ok: true, challenge: 'fic1.t.sig', difficulty: 6 }) };
    if (String(url).endsWith('/register')) return { ok: true, status: 200, json: async () => ({ ok: true, install_token: 'fit1.t.sig' }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, rejected_ids: [] }) };
  };
  return {
    ft, userData,
    state: () => { try { return JSON.parse(fs.readFileSync(path.join(userData, 'funnel_state.json'), 'utf8')); } catch { return null; } },
  };
}

const snapshot = (entitlement) => ({ entitlement, hasOwnAi: false, hasApiKey: false, hasPro: false, meetingAi: 'none' });
const CHECKOUT = { product: 'api_pro', surface: 'trial_card', opened: true };

describe('the last checkout, in FunnelTelemetry', { skip: HAVE_BUILD ? false : 'run `npm run build:electron` first' }, () => {
  afterEach(() => {
    Module._load = origLoad;
    globalThis.fetch = origFetch;
    for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
  });

  test('a queued checkout_opened is remembered, with its product and surface, and survives a restart', () => {
    const h = load({ packaged: true, state: { firstRunSent: true } });
    h.ft.setSnapshotResolver(() => snapshot('trial'));
    assert.equal(h.ft.lastCheckout(), null);
    const before = Date.now();
    assert.equal(h.ft.track('checkout_opened', CHECKOUT), 'queued');
    const last = h.ft.lastCheckout();
    assert.deepEqual({ ...last, at: typeof last.at }, { at: 'number', product: 'api_pro', surface: 'trial_card', paidAtCheckout: false });
    assert.ok(last.at >= before && last.at <= Date.now());
    assert.deepEqual(h.state().lastCheckout, last, 'written to the state file');
    // A later launch reads it back.
    const again = load({ packaged: true, state: h.state() });
    assert.deepEqual(again.ft.lastCheckout(), last);
  });

  test('a checkout with no product keeps product null', () => {
    const h = load({ packaged: true, state: { firstRunSent: true } });
    assert.equal(h.ft.track('checkout_opened', { surface: 'other', opened: true }), 'queued');
    assert.equal(h.ft.lastCheckout().product, null);
    assert.equal(h.ft.lastCheckout().surface, 'other');
  });

  test('paidAtCheckout comes from the entitlement when the checkout was queued: api, pro and api_pro are paid', () => {
    for (const [entitlement, paid] of [['api', true], ['pro', true], ['api_pro', true], ['trial', false], ['byok', false], ['none', false]]) {
      const h = load({ packaged: true, state: { firstRunSent: true } });
      h.ft.setSnapshotResolver(() => snapshot(entitlement));
      assert.equal(h.ft.track('checkout_opened', CHECKOUT), 'queued', entitlement);
      assert.equal(h.ft.lastCheckout().paidAtCheckout, paid, entitlement);
    }
    // No snapshot resolver yet: nothing is guessed, the install is not called paid.
    const h = load({ packaged: true, state: { firstRunSent: true } });
    assert.equal(h.ft.track('checkout_opened', CHECKOUT), 'queued');
    assert.equal(h.ft.lastCheckout().paidAtCheckout, false);
  });

  test('the newest checkout replaces the one before it', async () => {
    const h = load({ packaged: true, state: { firstRunSent: true } });
    h.ft.setSnapshotResolver(() => snapshot('trial'));
    h.ft.track('checkout_opened', CHECKOUT);
    h.ft.track('checkout_opened', { product: 'pack_light', surface: 'api_settings', opened: true });
    assert.deepEqual([h.ft.lastCheckout().product, h.ft.lastCheckout().surface], ['pack_light', 'api_settings']);
  });

  test('with Usage statistics off, nothing is remembered', () => {
    const h = load({ packaged: true, settings: { telemetryEnabled: false }, state: { firstRunSent: true } });
    assert.equal(h.ft.track('checkout_opened', CHECKOUT), 'disabled');
    assert.equal(h.ft.lastCheckout(), null);
    assert.ok(!h.state()?.lastCheckout);
  });

  test('Usage statistics turned off later hides the remembered checkout; turned back on, it is there again', () => {
    // The survey card reads only this: with statistics off it never asks.
    const h = load({ packaged: true, state: { firstRunSent: true } });
    h.ft.setSnapshotResolver(() => snapshot('trial'));
    assert.equal(h.ft.track('checkout_opened', CHECKOUT), 'queued');
    const last = h.ft.lastCheckout();
    assert.equal(last?.product, 'api_pro', 'statistics on: the checkout');
    const settings = globalThis.__nativelySettingsManagerV1__;
    assert.equal(settings.set('telemetryEnabled', false), true);
    assert.equal(h.ft.lastCheckout(), null, 'statistics off: nothing');
    assert.deepEqual(h.state().lastCheckout, last, 'kept on disk, not deleted');
    assert.equal(settings.set('telemetryEnabled', true), true);
    assert.deepEqual(h.ft.lastCheckout(), last, 'statistics back on: the same checkout');
  });

  test('an unpackaged build remembers nothing', () => {
    const h = load({ packaged: false });
    assert.equal(h.ft.track('checkout_opened', CHECKOUT), 'disabled');
    assert.equal(h.ft.lastCheckout(), null);
    assert.equal(h.state(), null);
  });

  test('an event the catalogue refuses is not remembered', () => {
    const h = load({ packaged: true, state: { firstRunSent: true } });
    assert.equal(h.ft.track('checkout_opened', { product: 'nope' }), 'invalid');
    assert.equal(h.ft.lastCheckout(), null);
  });

  test('other events do not touch it', () => {
    const h = load({ packaged: true, state: { firstRunSent: true } });
    assert.equal(h.ft.track('trial_expired'), 'queued');
    assert.equal(h.ft.lastCheckout(), null);
  });

  test('a malformed stored value loads as null and the rest of the state still loads', () => {
    for (const bad of [
      'a string', 42, [], { at: 'yesterday', product: 'api_pro', surface: 'trial_card', paidAtCheckout: false },
      { at: 1, product: 'api_pro', surface: 'trial_card' }, { at: 1, product: 7, surface: 'trial_card', paidAtCheckout: false },
      { at: 1, product: 'api_pro', surface: 9, paidAtCheckout: false }, { at: -5, product: null, surface: 'x', paidAtCheckout: true },
      { at: Number.NaN, product: null, surface: 'x', paidAtCheckout: true },
    ]) {
      const h = load({ packaged: true, state: { firstRunSent: true, featuresDay: '2026-12-01', lastCheckout: bad } });
      assert.equal(h.ft.lastCheckout(), null, JSON.stringify(bad));
      assert.equal(h.ft.track('trial_expired'), 'queued', 'the rest of the state is intact');
    }
    const h = load({ packaged: true, rawState: '{ not json' });
    assert.equal(h.ft.lastCheckout(), null);
  });

  test('a well-formed stored value is read back as it was written', () => {
    const stored = { at: 1764800000000, product: 'api_max', surface: 'plans_page', paidAtCheckout: true };
    const h = load({ packaged: true, state: { firstRunSent: true, lastCheckout: stored } });
    assert.deepEqual(h.ft.lastCheckout(), stored);
  });
});

describe('the last checkout and the survey event, through the real IPC handlers', { skip: HAVE_BUILD ? false : 'run `npm run build:electron` first' }, () => {
  const handlers = new Map();
  let userData;
  const call = (channel, ...args) => handlers.get(channel)({}, ...args);
  const queue = () => {
    try { return JSON.parse(fs.readFileSync(path.join(userData, 'funnel_queue.json'), 'utf8')).events; } catch { return []; }
  };

  before(() => {
    userData = fs.mkdtempSync(path.join(os.tmpdir(), 'funnel-lastco-ipc-'));
    process.env.NATIVELY_FUNNEL_ENDPOINT = 'http://127.0.0.1:9/never-dispatched';
    delete process.env.NATIVELY_FUNNEL_ENABLED;
    const win = { isDestroyed: () => false, webContents: { send: noop } };
    const fakeElectron = {
      ...fakeElectronFor(userData, false),
      BrowserWindow: Object.assign(function BrowserWindow() {}, { getAllWindows: () => [win] }),
      ipcMain: {
        handle: (channel, fn) => handlers.set(channel, fn),
        handleOnce: (channel, fn) => handlers.set(channel, fn),
        on: noop, once: noop, off: noop, removeHandler: noop, removeListener: noop, removeAllListeners: noop,
        listenerCount: () => 0, emit: noop,
      },
      desktopCapturer: {}, systemPreferences: {},
      shell: { openExternal: async () => {} },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s, 'utf8'),
        decryptString: (b) => Buffer.from(b).toString('utf8'),
        getSelectedStorageBackend: () => 'basic_text',
      },
      session: {}, globalShortcut: {}, Menu: {}, Tray: {}, clipboard: {},
    };
    const fakeNative = new Proxy({ getHardwareId: () => 'funnel-lastco-test-hardware-id' }, {
      get: (target, key) => (key in target ? target[key] : key === 'then' ? undefined : function nativeStub() {}),
    });
    Module._load = function patched(request, ...rest) {
      if (request === 'electron') return fakeElectron;
      if (/[\\/]native-module[\\/]index\.[^\\/]+\.node$/.test(request)) return fakeNative;
      return origLoad.call(this, request, ...rest);
    };
    delete require.cache[IPC];
    delete globalThis.__nativelySettingsManagerV1__;
    globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({ error: 'not_stubbed' }) });
    const mod = require(IPC);
    const appState = {
      processingHelper: { getLLMHelper: () => ({ setModel() {}, setNativelyKey() {} }) },
      sendModelChanged() {}, reconfigureSttProvider: async () => {}, getKnowledgeOrchestrator: () => null,
    };
    try { mod.initializeIpcHandlers(appState); } catch { /* app-lifecycle wiring only */ }
  });

  afterEach(() => { /* handlers stay registered for the next case */ });

  test('the harness reached the handlers under test', () => {
    for (const channel of ['open-external', 'funnel:track', 'funnel:last-checkout']) {
      assert.ok(handlers.has(channel), `${channel} must be registered`);
    }
  });

  test('funnel:last-checkout is null before any checkout, then the checkout a link opened', async () => {
    assert.equal(await call('funnel:last-checkout'), null);
    assert.deepEqual(await call('open-external', PRO_LINK, { surface: 'trial_card' }), { ok: true });
    const last = await call('funnel:last-checkout');
    assert.deepEqual({ ...last, at: typeof last.at }, { at: 'number', product: 'api_pro', surface: 'trial_card', paidAtCheckout: false });
  });

  test('purchase_reason from the renderer is accepted when it is valid, refused when it is not', async () => {
    const before = queue().length;
    assert.deepEqual(
      await call('funnel:track', 'purchase_reason', { answer: 'too_expensive', outcome: 'answered' }),
      { ok: true, result: 'queued' },
    );
    const e = queue().slice(before);
    assert.deepEqual(e.map((x) => [x.event_type, x.props]), [['purchase_reason', { answer: 'too_expensive', outcome: 'answered' }]]);
    for (const [props, error] of [
      [{ answer: 'x' }, 'bad_prop:answer'],
      [{ answer: 'too_expensive', outcome: 'maybe' }, 'bad_prop:outcome'],
      [{ answer: 'too_expensive', outcome: 'answered', note: 'free text' }, 'unknown_prop:note'],
    ]) {
      const r = await call('funnel:track', 'purchase_reason', props);
      assert.deepEqual(r, { ok: false, error }, JSON.stringify(props));
    }
    assert.equal(queue().length, before + 1, 'refused events are not queued');
  });
});
