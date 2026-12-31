// Saving a Natively key must rebuild speech-to-text whenever the live providers
// hold other credentials, not only when the speech PROVIDER changes.
//
// 14 Dec 2026, Windows 3.3.1: a buyer's free-trial meeting transcribed fine; she
// pasted the key she had just bought and every meeting after that had no
// transcript. The providers are built once per app run and keep the key they
// were built with. Trial → bought key keeps the provider on 'natively', so
// `set-natively-api-key` rebuilt nothing; the purchase then cleared the trial
// token, and the providers, still holding the trial sentinel, sent no key at
// all. Railway logged 37 `auth_required for MISSING` refusals from her IP in
// 32 minutes; the client treats that error as final, so it never recovered.
//
// Executes the real handlers out of the compiled bundle (harness from
// TrialEndsOnlyOnPurchaseOrByok2026_09_25.test.mjs). AppState is modelled: the
// app-side safety net at meeting start is pinned at the end. Platform-neutral:
// no process.platform branch is involved, so it runs the same on macOS and
// Windows.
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
const REAL_KEY = 'natively_sk_test_key_0123456789';

const handlers = new Map();
let sends = [];
let modelChanged = [];
let llmCalls = [];
let verifyReply = { status: 503, body: {} };
let cm;
let sig;
let built = null;
let reconfigures = [];
let rebuildCalls = [];

const inMinutes = (n) => new Date(Date.now() + n * 60_000).toISOString();
const currentSig = () => sig.sttCredentialSignature(cm.getSttProvider(), cm.getNativelyApiKey());

/** A running trial whose meeting already built the STT providers (with the sentinel). */
function trialWithLiveProviders() {
  cm.setTrialToken('trial_tok_test', inMinutes(20), new Date().toISOString());
  cm.setNativelyApiKey(SENTINEL);
  assert.equal(cm.getSttProvider(), 'natively', 'precondition: the trial put speech on Natively');
  built = currentSig();
  sends = []; modelChanged = []; llmCalls = []; reconfigures = []; rebuildCalls = [];
}

before(() => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'stt-rebuild-key-'));
  const win = { isDestroyed: () => false, webContents: { send: (channel, data) => sends.push({ channel, data }) } };
  const noop = () => {};
  const fakeElectron = {
    app: {
      getPath: () => userData, getAppPath: () => ROOT, isPackaged: false,
      getVersion: () => '0.0.0-test', getName: () => 'natively',
      on: noop, once: noop, off: noop, removeAllListeners: noop,
      whenReady: () => Promise.resolve(),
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

  sig = require(path.join(ROOT, 'dist-electron/electron/audio/sttCredentialSignature.js'));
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
    // A model of AppState's STT providers: `built` is the signature they were
    // built for (null: none live). reconfigureSttProvider outside a meeting drops
    // them; rebuildSttIfCredentialsChanged is the real decision (the compiled
    // sttCredentialSignature module) against the real stored credentials.
    reconfigureSttProvider: async () => { reconfigures.push(currentSig()); built = null; },
    rebuildSttIfCredentialsChanged: async (reason) => {
      rebuildCalls.push({ reason, key: cm.getNativelyApiKey(), trialToken: cm.getTrialToken(), provider: cm.getSttProvider() });
      if (built === null || !sig.hasStaleSttProvider([built], currentSig())) return false;
      await appState.reconfigureSttProvider();
      return true;
    },
    getKnowledgeOrchestrator: () => null,
  };
  try { mod.initializeIpcHandlers(appState); } catch { /* lifecycle wiring only */ }

  cm = require(path.join(ROOT, 'dist-electron/electron/services/CredentialsManager.js'))
    .CredentialsManager.getInstance();
});

describe('sttCredentialSignature', () => {
  test('a different Natively key is a different signature; the key itself never appears', () => {
    const a = sig.sttCredentialSignature('natively', SENTINEL);
    const b = sig.sttCredentialSignature('natively', REAL_KEY);
    assert.notEqual(a, b);
    assert.ok(!b.includes(REAL_KEY) && !b.includes('0123456789'), 'only a hash may be kept');
    assert.equal(b, sig.sttCredentialSignature('natively', `  ${REAL_KEY} `), 'a stray space is the same key');
  });
  test('no key is its own signature, so a keyless provider is rebuilt once a key lands', () => {
    assert.equal(sig.sttCredentialSignature('natively', ''), 'natively:nokey');
    assert.equal(sig.sttCredentialSignature('natively', undefined), 'natively:nokey');
    assert.notEqual(sig.sttCredentialSignature('natively', REAL_KEY), 'natively:nokey');
  });
  test('other providers: the provider alone (their own key saves rebuild already)', () => {
    assert.equal(sig.sttCredentialSignature('deepgram', REAL_KEY), 'deepgram');
    assert.equal(sig.sttCredentialSignature(undefined, undefined), 'unset');
  });
  test('stale when any live provider differs; untracked counts as stale; none live is not stale', () => {
    const cur = sig.sttCredentialSignature('natively', REAL_KEY);
    assert.equal(sig.hasStaleSttProvider([cur, cur], cur), false);
    assert.equal(sig.hasStaleSttProvider([cur, 'natively:nokey'], cur), true);
    assert.equal(sig.hasStaleSttProvider([undefined], cur), true);
    assert.equal(sig.hasStaleSttProvider([], cur), false);
  });
});

describe('trial → bought key rebuilds speech-to-text (the 14 Dec bug)', () => {
  test('the providers are rebuilt for the real key, after the trial token is gone', async () => {
    trialWithLiveProviders();
    verifyReply = { status: 200, body: { ok: true, has_pro: true, plan: 'pro' } };

    const res = await handlers.get('set-natively-api-key')({}, REAL_KEY);

    assert.equal(res.success, true, `save failed: ${JSON.stringify(res)}`);
    assert.equal(cm.getSttProvider(), 'natively', 'the provider did not change: the case the old check missed');
    assert.equal(cm.getTrialToken(), undefined, 'the purchase ended the trial');
    const last = rebuildCalls.at(-1);
    assert.ok(last, 'the save must ask for an STT rebuild');
    assert.equal(last.key, REAL_KEY, 'asked once the real key is stored');
    assert.equal(last.trialToken, undefined, 'and once the trial token is gone, so nothing can still lean on it');
    assert.equal(reconfigures.length, 1, 'the sentinel-built providers must be rebuilt exactly once');
    assert.equal(built, null, 'outside a meeting they are dropped; the next meeting builds them with the key');
  });

  test('a second save of the same key rebuilds nothing', async () => {
    built = currentSig(); // the next meeting built them with the real key
    reconfigures = [];
    const res = await handlers.get('set-natively-api-key')({}, REAL_KEY);
    assert.equal(res.success, true);
    assert.equal(reconfigures.length, 0, 'providers already built for this key are left alone');
  });

  test('a provider built with no key (pre-warmed before the key) is rebuilt by the save', async () => {
    cm.clearTrialToken();
    cm.setNativelyApiKey(REAL_KEY);
    cm.setSttProvider?.('natively');
    built = sig.sttCredentialSignature('natively', '');
    reconfigures = [];
    verifyReply = { status: 200, body: { ok: true, has_pro: true, plan: 'pro' } };
    await handlers.get('set-natively-api-key')({}, REAL_KEY);
    assert.equal(reconfigures.length, 1, 'a keyless provider must not survive a key being saved');
  });
});

describe('a refused key hands the trial back, speech included', () => {
  test('the providers end up built for the trial again, not the refused key', async () => {
    trialWithLiveProviders();
    verifyReply = { status: 401, body: { ok: false, error: 'key_not_found' } };

    const res = await handlers.get('set-natively-api-key')({}, REAL_KEY);

    assert.equal(res.success, false);
    assert.equal(cm.getNativelyApiKey(), SENTINEL, 'the trial got its route back');
    assert.ok(cm.getTrialToken(), 'and its token');
    const last = rebuildCalls.at(-1);
    assert.ok(last, 'the final check still runs after a refusal');
    assert.equal(last.key, SENTINEL, 'it compares against the restored trial, the key actually in use');
    if (built !== null) {
      assert.equal(built, currentSig(), 'whatever is live must match the restored trial');
    }
  });
});

describe('app side: every STT provider records its credentials, meeting start drops stale ones', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8');
  test('createSTTProvider records what it was built for', () => {
    const fn = main.slice(main.indexOf('private createSTTProvider('), main.indexOf('private currentSttCredentialSignature('));
    assert.match(fn, /this\._sttBuiltFor\.set\(stt as object, this\.currentSttCredentialSignature\(\)\);\s*return stt;/,
      'the one place providers are built must record the signature right before returning');
  });
  test('meeting start drops stale providers before any stream opens', () => {
    const i = main.indexOf("this.dropStaleSttProviders('Meeting start');");
    assert.ok(i > 0, 'meeting start must check');
    const before = main.slice(main.lastIndexOf('this.setMeetingWithoutAudio(this._ambientChatEnabled);', i), i);
    assert.ok(!/\.start\(|reconfigureAudio\(|setupSystemAudioPipeline\(/.test(before), 'nothing may start a stream before the check');
    const after = main.slice(i, i + 4000);
    assert.ok(after.indexOf('applyVoiceLabels(this.googleSTT') > 0 && after.indexOf('await this.reconfigureAudio(') > after.indexOf('applyVoiceLabels(this.googleSTT'),
      'the check comes before voice labels and the audio set-up that opens streams');
  });
  test('the trial start rebuilds a keyless provider when the provider is unchanged', () => {
    const ipc = fs.readFileSync(path.join(ROOT, 'electron/ipcHandlers.ts'), 'utf8');
    assert.match(ipc, /if \(sttProviderChanged\) await appState\.reconfigureSttProvider\(\{ keepWithoutAudio: true \}\);\s*\/\/[^\n]*\n[^\n]*\n\s*else \{\s*try \{ await appState\.rebuildSttIfCredentialsChanged\('Free trial started', \{ keepWithoutAudio: true \}\)/);
  });
});
