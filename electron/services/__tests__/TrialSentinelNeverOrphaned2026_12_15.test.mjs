// Clearing the trial token must never strand the trial sentinel.
//
// 14 Dec 2026, macOS 3.3.1: a user on their own AI keys sat in a 12-hour meeting
// with no transcript. Railway logged 198 `auth_required for MISSING` refusals:
// speech-to-text dialled with the trial sentinel and no trial token. There was
// no trial_expired event: endExpiredTrialRuntime never ran. settleExpiredTrial
// (run on EVERY credentials change) cleared the expired token first, because an
// own AI key supersedes the trial, and endExpiredTrialRuntime needs the token to
// act, so the sentinel, the 'natively' model and STT provider stayed for good.
// Nothing else ever clears a sentinel, so it survived every relaunch.
//
// Now the route is stood down before the token goes, and an install already
// holding a sentinel with no token is healed on the next credentials change or
// startup read. Executes the real handlers from the compiled bundle (harness
// from TrialEndsOnlyOnPurchaseOrByok2026_09_25.test.mjs). No platform branch:
// the same on macOS and Windows.
import { test, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SENTINEL = '__trial__';
const OWN_GEMINI = 'AIza' + 'x'.repeat(35);

const handlers = new Map();
let sends = [];
let modelChanged = [];
let llmCalls = [];
let verifyReply = { status: 503, body: {} };
let cm;
let sttRebuilds = 0;

const inMinutes = (n) => new Date(Date.now() + n * 60_000).toISOString();
const tick = () => new Promise((r) => setTimeout(r, 20));

before(() => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'trial-orphan-'));
  const win = { isDestroyed: () => false, webContents: { send: (channel, data) => sends.push({ channel, data }) } };
  const noop = () => {};
  const fakeElectron = {
    app: {
      getPath: () => userData, getAppPath: () => ROOT, isPackaged: false,
      getVersion: () => '0.0.0-test', getName: () => 'natively',
      on: noop, once: noop, off: noop, removeAllListeners: noop,
      whenReady: () => Promise.resolve(), isReady: () => true,
    },
    BrowserWindow: Object.assign(function BrowserWindow() {}, { getAllWindows: () => [win] }),
    ipcMain: {
      handle: (channel, fn) => handlers.set(channel, fn),
      handleOnce: (channel, fn) => handlers.set(channel, fn),
      on: noop, once: noop, off: noop,
      removeHandler: noop, removeListener: noop, removeAllListeners: noop,
      listenerCount: () => 0, emit: noop,
    },
    dialog: {}, desktopCapturer: {}, shell: {}, systemPreferences: {},
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s, 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8'),
      getSelectedStorageBackend: () => 'basic_text',
    },
    nativeTheme: { on: noop }, screen: { on: noop },
    session: {}, globalShortcut: {}, Menu: {}, Tray: {}, clipboard: {},
  };

  const origLoad = Module._load;
  Module._load = function patched(request, ...rest) {
    if (request === 'electron') return fakeElectron;
    return origLoad.call(this, request, ...rest);
  };

  // Nothing in this file may reach the real API. /v1/trial/start in particular
  // spends this machine's one trial per hardware id, and it is not re-issued.
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/v1/pro/verify')) {
      return { ok: verifyReply.status < 300, status: verifyReply.status, json: async () => verifyReply.body };
    }
    return { ok: false, status: 503, json: async () => ({ error: 'not_stubbed' }) };
  };

  const mod = require(path.join(ROOT, 'dist-electron/electron/ipcHandlers.js'));
  const appState = {
    processingHelper: {
      getLLMHelper: () => ({
        setModel: (modelId) => llmCalls.push(['setModel', modelId]),
        setNativelyKey: (key) => llmCalls.push(['setNativelyKey', key]),
        getCodexCliConfig: () => ({ enabled: false }),
      }),
    },
    sendModelChanged: (modelId) => modelChanged.push(modelId),
    reconfigureSttProvider: async () => { sttRebuilds++; },
    rebuildSttIfCredentialsChanged: async () => false,
    getKnowledgeOrchestrator: () => null,
  };
  try { mod.initializeIpcHandlers(appState); } catch { /* lifecycle wiring only */ }

  cm = require(path.join(ROOT, 'dist-electron/electron/services/CredentialsManager.js'))
    .CredentialsManager.getInstance();
});

describe('an expired trial superseded by an own AI key', () => {
  test('stands the route down before the token goes: no sentinel is left behind', async () => {
    cm.setGeminiApiKey('');
    cm.setTrialToken('trial_tok_test', inMinutes(-5), new Date(Date.now() - 35 * 60_000).toISOString());
    cm.setNativelyApiKey(SENTINEL);
    assert.equal(cm.getSttProvider(), 'natively', 'precondition: the trial put speech on Natively');
    sends = []; sttRebuilds = 0;

    // The user has their own Gemini key; the trial has run out. Any credentials
    // change then settles the expired trial (own AI supersedes it). A light
    // handler stands in for it: set-gemini-api-key also refreshes the live model
    // list over the network, which a test must not do.
    cm.setGeminiApiKey(OWN_GEMINI);
    await handlers.get('set-disabled-providers')({}, []);
    await tick();

    assert.equal(cm.getTrialToken(), undefined, 'the superseded trial is over');
    assert.notEqual(cm.getNativelyApiKey(), SENTINEL, 'and its sentinel must not outlive it');
    assert.notEqual(cm.getSttProvider(), 'natively', 'speech must come off the dead trial route');
    assert.ok(sttRebuilds >= 1, 'and the live STT providers must be rebuilt');
    assert.ok(sends.some((s) => s.channel === 'trial-ended'), 'windows are still told the trial ended');
  });
});

describe('an install already holding a sentinel with no token is healed', () => {
  test('at the startup read', async () => {
    cm.clearTrialToken();
    cm.setNativelyApiKey(SENTINEL);
    assert.equal(cm.getTrialToken(), undefined);
    sttRebuilds = 0;

    const local = await handlers.get('trial:get-local')({});
    await tick();

    assert.equal(local.hasToken, false, 'the read still reports no trial');
    assert.notEqual(cm.getNativelyApiKey(), SENTINEL, 'the orphaned sentinel is cleared');
    assert.notEqual(cm.getSttProvider(), 'natively', 'and speech comes off the route it cannot use');
    assert.ok(sttRebuilds >= 1, 'with the STT providers rebuilt');
  });

  test('a running trial (token present) is never touched', async () => {
    cm.setTrialToken('trial_tok_test', inMinutes(20), new Date().toISOString());
    cm.setNativelyApiKey(SENTINEL);
    await handlers.get('trial:get-local')({});
    await tick();
    assert.equal(cm.getNativelyApiKey(), SENTINEL, 'a live trial keeps its sentinel');
    assert.ok(cm.getTrialToken(), 'and its token');
  });

  test('a real key is never touched', async () => {
    cm.clearTrialToken();
    cm.setNativelyApiKey('natively_sk_test_key_0123456789');
    await handlers.get('trial:get-local')({});
    await tick();
    assert.equal(cm.getNativelyApiKey(), 'natively_sk_test_key_0123456789');
  });

  test('a refused key write (credential store degraded) does not recurse', async () => {
    cm.clearTrialToken();
    cm.setNativelyApiKey(SENTINEL);
    const realSet = cm.setNativelyApiKey;
    let writes = 0;
    cm.setNativelyApiKey = () => { writes++; }; // refuses, as a degraded store does
    llmCalls = []; sttRebuilds = 0;
    try {
      const local = await handlers.get('trial:get-local')({});
      await tick();
      assert.equal(local.hasToken, false, 'the startup read still answers');
      assert.ok(writes >= 1 && writes < 5, `one attempt per pass, not a loop (saw ${writes})`);
      assert.equal(cm.getNativelyApiKey(), SENTINEL, 'nothing changed, and nothing crashed');
      assert.deepEqual(llmCalls.filter((c) => c[0] === 'setNativelyKey'), [], 'the AI route is not torn down around a key still stored');
      assert.equal(sttRebuilds, 0, 'and speech is not rebuilt for nothing');
    } finally {
      cm.setNativelyApiKey = realSet;
      cm.setNativelyApiKey('');
    }
  });
});
