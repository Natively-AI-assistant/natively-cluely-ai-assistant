// electron/services/__tests__/CredentialsKeychainDeniedAndQuit2026_12_24.test.mjs
//
// Review 2026-12-24: two ways the saved keys were lost for good.
//
// 1. macOS, keychain prompt denied (or keychain locked) at launch: the stored
//    file could not be read, passed for "nothing stored", and the first save of
//    the session deleted it. No user action was needed: Phone Mirror saves its
//    token at launch. Now such a session saves beside the file and leaves it.
// 2. Quitting: the keys are cleared from memory before the process is gone, and
//    a save that landed in between (trial clock, a Codex token refresh) wrote
//    the emptied set over all of them.
// 3. (2026-12-25) After 1 there are two files until the "two key sets" card is
//    answered, and a key removed meanwhile came back from the older one at every
//    launch.
// 4. (2026-12-25) A key bought in such a session: the trial it ended came back
//    from the older file, was over by then, and its end removed the résumé.
//
// Same class as Issue322KeychainPersistence (keyring available, decrypt fails);
// here the keyring itself is unavailable. On Windows safeStorage is available
// once the app is ready, so 1 is a macOS case; 2 is the same on both.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const COMPILED = path.join(repoRoot, 'dist-electron/electron/services/CredentialsManager.js');

let env = null;
const dirs = [];
const originalLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'electron') return env.electron;
  return originalLoad.call(this, request, ...rest);
};
after(() => {
  Module._load = originalLoad;
  delete globalThis.__nativelyCredentialsManagerV1__;
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function profile() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-keys-'));
  dirs.push(userData);
  const state = { available: true };
  env = {
    userData,
    state,
    electron: {
      app: { getPath: () => userData, isPackaged: false, getVersion: () => '0.0.0-test', getName: () => 'Natively' },
      safeStorage: {
        isEncryptionAvailable: () => state.available,
        encryptString: (s) => { if (!state.available) throw new Error('keychain denied'); return Buffer.from(`KC:${s}`); },
        decryptString: (b) => { if (!state.available) throw new Error('keychain denied'); return String(b).slice(3); },
        getSelectedStorageBackend: () => 'unknown',
      },
    },
  };
  return env;
}

/** A launch of the app, with the keychain allowed or denied. */
function launch(e, available = true) {
  e.state.available = available;
  delete require.cache[require.resolve(COMPILED)];
  delete globalThis.__nativelyCredentialsManagerV1__;
  const cm = require(COMPILED).CredentialsManager.getInstance();
  cm.init();
  return cm;
}
const withKeys = () => {
  const e = profile();
  const cm = launch(e);
  cm.setGeminiApiKey('AIza-stored-gemini-key-0123456789');
  cm.setNativelyApiKey('natively_sk_stored_key_0123456789');
  return e;
};
const file = (e, name) => path.join(e.userData, name);
const later = () => new Promise((r) => setTimeout(r, 20));

test('keychain denied at launch: a save keeps the stored file, and the next launch has both', () => {
  const e = withKeys();
  const stored = fs.readFileSync(file(e, 'credentials.enc'));

  const denied = launch(e, false);
  assert.equal(denied.getGeminiApiKey(), undefined, 'this session cannot read them');
  assert.equal(denied.wasExistingStoreUnreadable(), true, 'and knows that there are some');
  denied.setGroqApiKey('gsk_typed_in_again_0123456789');
  assert.equal(denied.getGroqApiKey(), 'gsk_typed_in_again_0123456789', 'saving works in this session');
  assert.deepEqual(fs.readFileSync(file(e, 'credentials.enc')), stored, 'the stored file is untouched (it was deleted)');

  const next = launch(e);
  assert.equal(next.getGeminiApiKey(), 'AIza-stored-gemini-key-0123456789');
  assert.equal(next.getNativelyApiKey(), 'natively_sk_stored_key_0123456789');
  assert.equal(next.getGroqApiKey(), 'gsk_typed_in_again_0123456789');
});

test('denied again at the next launch, after a setting was saved: the keys are still not known', () => {
  const e = withKeys();
  const denied = launch(e, false);
  assert.equal(denied.mayLackStoredKeys(), true);
  denied.setSttLanguage('german');
  for (let i = 0; i < 2; i++) {
    const again = launch(e, false);
    assert.equal(again.getSttLanguage(), 'german');
    assert.equal(again.getNativelyApiKey(), undefined);
    assert.equal(again.mayLackStoredKeys(), true, 'a missing key or trial is no reason to switch Pro off');
    assert.equal(again.wasExistingStoreUnreadable(), false, 'what this session has was read: Phone Mirror may keep its token');
  }
  const next = launch(e);
  assert.equal(next.getNativelyApiKey(), 'natively_sk_stored_key_0123456789');
  assert.equal(next.mayLackStoredKeys(), false);
  next.setSttLanguage('french');
  // Saved from both files, the fallback holds everything: denied once more, nothing is missing.
  const full = launch(e, false);
  assert.equal(full.getNativelyApiKey(), 'natively_sk_stored_key_0123456789');
  assert.equal(full.mayLackStoredKeys(), false);
});

test('allowed later in the same session: the save still does not go over the file nothing read', () => {
  const e = withKeys();
  const denied = launch(e, false);
  e.state.available = true;
  denied.setGroqApiKey('gsk_typed_in_again_0123456789');
  const next = launch(e);
  assert.equal(next.getGeminiApiKey(), 'AIza-stored-gemini-key-0123456789');
  assert.equal(next.getGroqApiKey(), 'gsk_typed_in_again_0123456789');
});

test('with two files waiting for a choice, a key that is removed stays removed', () => {
  const e = withKeys();
  launch(e, false).setGroqApiKey('gsk-typed-in-a-denied-session');
  const keys = (cm) => [cm.getGeminiApiKey(), cm.getNativelyApiKey(), cm.getGroqApiKey()].map((k) => !!k);

  let cm = launch(e);
  assert.deepEqual(keys(cm), [true, true, true], 'both sets are in use');
  cm.setGeminiApiKey('');
  for (const available of [true, true, false, true]) {
    cm = launch(e, available);
    assert.deepEqual(keys(cm), [false, true, true], `at a launch with the keychain ${available ? 'allowed' : 'denied'}`);
    cm.setGroqApiKey(`gsk-changed-${Math.random()}`);   // each session saves something
  }
  assert.ok(cm.getAmbiguousStoreSummary(), 'the choice is still the user\'s: both files are there');

  // Another keyring file in its place (a restored backup) was never united with: its keys are.
  const enc = path.join(e.userData, 'credentials.enc');
  fs.writeFileSync(enc, `KC:${JSON.stringify({ geminiApiKey: 'AIza-from-a-backup' })}`);
  fs.utimesSync(enc, new Date(1000), new Date(1000));
  cm = launch(e);
  assert.equal(cm.getGeminiApiKey(), 'AIza-from-a-backup');
  assert.deepEqual(keys(cm), [true, true, true]);
});

test('denied and nothing saved: the next launch is as if nothing happened', () => {
  const e = withKeys();
  launch(e, false);
  const next = launch(e);
  assert.equal(next.getGeminiApiKey(), 'AIza-stored-gemini-key-0123456789');
  assert.equal(next.getAmbiguousStoreSummary(), null, 'no "two key sets" question');
  assert.equal(next.wasExistingStoreUnreadable(), false);
});

test('a key bought in a denied session ends the trial for good; a session without one leaves it', () => {
  for (const [bought, trial] of [[true, undefined], [false, 'natively_trial_token']]) {
    const e = profile();
    const cm = launch(e);
    cm.setGeminiApiKey('AIza-stored-gemini-key-0123456789');
    cm.setTrialToken('natively_trial_token', '2026-12-25T10:30:00Z', '2026-12-25T10:00:00Z');
    const denied = launch(e, false);
    if (bought) denied.setNativelyApiKey('natively_sk_bought_0123456789');
    else denied.setGroqApiKey('gsk_typed_in_again_0123456789');
    for (const next of [launch(e), launch(e)]) {
      assert.equal(next.getTrialToken(), trial);
      assert.equal(next.getTrialExpiresAt(), trial && '2026-12-25T10:30:00Z');
      assert.equal(next.getGeminiApiKey(), 'AIza-stored-gemini-key-0123456789');
      if (bought) assert.equal(next.getNativelyApiKey(), 'natively_sk_bought_0123456789');
    }
  }
});

test('no keyring and nothing stored is a fresh install, not an unreadable one', () => {
  const e = profile();
  const cm = launch(e, false);
  assert.equal(cm.wasExistingStoreUnreadable(), false);
  assert.equal(cm.mayLackStoredKeys(), false);
  cm.setGeminiApiKey('AIza-first-key-0123456789');
  assert.equal(launch(e, false).getGeminiApiKey(), 'AIza-first-key-0123456789', 'the fallback carries it');
  assert.equal(launch(e).getGeminiApiKey(), 'AIza-first-key-0123456789', 'and moves up once the keyring works');
  assert.ok(fs.existsSync(file(e, 'credentials.enc')));
});

test('clearing all keys in a denied session clears them', () => {
  const e = withKeys();
  const denied = launch(e, false);
  denied.clearAll();
  assert.equal(denied.wasExistingStoreUnreadable(), false);
  assert.equal(denied.mayLackStoredKeys(), false);
  denied.setGroqApiKey('gsk_after_clearing_0123456789');
  const next = launch(e);
  assert.equal(next.getGeminiApiKey(), undefined);
  assert.equal(next.getGroqApiKey(), 'gsk_after_clearing_0123456789', 'and saving goes on');
});

test('quit: a save that lands after the keys left memory does not empty the store', async () => {
  const e = withKeys();
  const cm = launch(e);
  cm.scrubMemory();
  cm.setCodexOAuthTokens({ accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 1e6 });
  cm.setGroqApiKey('gsk_late_0123456789');
  await later();
  const next = launch(e);
  assert.equal(next.getGeminiApiKey(), 'AIza-stored-gemini-key-0123456789');
  assert.equal(next.getNativelyApiKey(), 'natively_sk_stored_key_0123456789');
});

test('quit: a save already waiting for its turn is written, not dropped and not emptied', async () => {
  const e = withKeys();
  const cm = launch(e);
  cm.setTrialToken('trial-token', new Date(Date.now() + 3600e3).toISOString(), new Date().toISOString());
  cm.markTrialEnded(); // saves on the next turn of the event loop
  cm.scrubMemory();
  await later();
  const next = launch(e);
  assert.equal(next.getGeminiApiKey(), 'AIza-stored-gemini-key-0123456789');
  assert.ok(next.credentials.trialEndedAt, 'the trial still ended');
});

test('Pro that cannot be read is not Pro lost: nothing is switched off', () => {
  const ipc = fs.readFileSync(path.join(repoRoot, 'electron/ipcHandlers.ts'), 'utf8');
  const guard = ipc.slice(ipc.indexOf('const proCannotBeRead = '), ipc.indexOf('const standDownIfNoPro = '));
  assert.match(guard, /mayLackStoredKeys\(\)/);
  assert.match(guard, /storedLicenceState\?\.\(\) === 'unreadable'/);
  const down = ipc.slice(ipc.indexOf('const standDownIfNoPro = '), ipc.indexOf('const restorePackStandDown'));
  assert.ok(down.indexOf('if (proCannotBeRead()) return false;') > 0);
  assert.ok(down.indexOf('if (proCannotBeRead()) return false;') < down.indexOf('setKnowledgeMode(false)'));
});
