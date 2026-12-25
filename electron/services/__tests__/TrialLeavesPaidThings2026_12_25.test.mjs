// A free trial never takes what a customer has paid for (ipcHandlers.ts), 2026-12-25.
//
//  - macOS asks for the keychain and the user says no: the session knows no keys, looks like a new
//    user's, and a meeting (or "Start free trial") put the trial over the paid key. After its 30 minutes
//    the key, the model, the résumé and the job description were gone.
//  - Pro bought while the trial ran, then "End trial, use my own keys": the licence was given back, the
//    Pro mode, the résumé and the job description deleted.
//  - The trial's time was over while the licence file could not be read: the Pro mode was off for good.
//
// The real handlers, key store, licence and modes; stand-ins for the keychain, the servers and the
// profile. A keychain that can be denied is macOS's; the rest is the same on Windows.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadHandlers, sleep, stub } from './ipcHandlersHarness.mjs';

const PAID = 'natively_sk_paid_0123456789';
const TRIAL = '__trial__';
const MIN = 60_000;
const os = { keychain: true, licence: true };
const server = { asked: 0, begin: Date.now() };
let deleted = [];
const profile = stub({ setKnowledgeMode: (on) => { if (!on) deleted.push('switched off'); }, deleteDocumentsByType: (type) => deleted.push(type), isKnowledgeModeSwitchedOn: () => false });

const h = loadHandlers({
  inside: ['CredentialsManager', 'LicenseManager', 'ModesManager'],
  appState: {
    getIsMeetingActive: () => true, getKnowledgeOrchestrator: () => profile, reconfigureSttProvider: async () => {}, rebuildSttIfCredentialsChanged: async () => {},
    processingHelper: stub({ getLLMHelper: () => stub({ isUsingOllama: () => false, getCodexCliConfig: () => ({ enabled: false }) }) }),
  },
  electron: {
    safeStorage: {
      isEncryptionAvailable: () => os.keychain, getSelectedStorageBackend: () => 'keychain',
      encryptString: (text) => { if (!os.keychain) throw new Error('Encryption is not available.'); return Buffer.from(text, 'utf8'); },
      decryptString: (bytes) => {
        const text = Buffer.from(bytes).toString('utf8');
        if (!os.keychain || (!os.licence && text.includes('"activatedAt"'))) throw new Error('Error while decrypting the ciphertext');
        return text;
      },
    },
  },
  fetch: async (url) => {
    if (!String(url).endsWith('/v1/trial/start')) return new Response('{}', { status: 503 });
    server.asked++;
    return new Response(JSON.stringify({
      ok: true, trial_token: 'tok', expired: false, already_used: false, usage: {}, limits: { duration_ms: 30 * MIN },
      started_at: new Date(server.begin).toISOString(), expires_at: new Date(server.begin + 30 * MIN).toISOString(),
    }), { status: 200, headers: { date: new Date(server.begin).toUTCString() } });
  },
});
let cm, licence, modes, window;
const file = (name) => path.join(h.userData, name);
const stored = () => fs.readdirSync(h.userData).filter((name) => name.startsWith('credentials'));
/** The app is started again. */
const launch = ({ keychain = true, licenceReadable = true } = {}) => {
  os.keychain = keychain; os.licence = licenceReadable;
  cm.credentials = {}; cm.init();
  licence.cachedPremium = null; licence.unreadAt = null;
  h.sends.length = 0; deleted = []; server.asked = 0;
};
const buyPro = () => {
  fs.writeFileSync(file('license.enc'), JSON.stringify({ key: 'natively_sk_licence', hwid: '', activatedAt: new Date().toISOString(), provider: 'natively_api', plan: 'pro' }));
  licence.cachedPremium = null; licence.unreadAt = null;
  assert.equal(licence.isPremium(), true, 'precondition');
};
const proMode = () => { const mode = modes.getModes().find((m) => m.templateType === 'technical-interview'); modes.setActiveMode(mode.id); return mode.id; };
const meetingStarts = async () => { h.state.autoStartTrialForMeeting(); for (let i = 0; i < 400 && !h.state.autoTrialSettled(); i++) await sleep(10); };
const heard = (channel) => h.sends.filter((s) => s.channel === channel).map((s) => s.data);

before(() => {
  h.start();
  cm = h.inside.CredentialsManager.getInstance(); licence = h.inside.LicenseManager.getInstance(); modes = h.inside.ModesManager.getInstance();
  licence.getHardwareId = () => 'test-computer';
  window = h.windowOf(1);
});
after(() => h.remove());
beforeEach(() => {
  for (const name of [...stored(), 'license.enc']) fs.rmSync(file(name), { force: true });
  server.begin += 1000; // each test has a trial of its own
  modes.setActiveMode(null);
  launch();
});

for (const [how, begin] of [['a meeting starts', meetingStarts], ['"Start free trial"', () => window.invoke('trial:start', 'api_settings')]]) {
  test(`the keychain was denied at this start, ${how}: no trial over the paid key`, async () => {
    cm.setNativelyApiKey(PAID); cm.setOpenaiApiKey('sk-own-0123456789');
    launch({ keychain: false });
    assert.equal(cm.getNativelyApiKey() ?? null, null, 'precondition: this session knows no key');
    const answer = await begin();
    if (answer) assert.deepEqual(answer, { ok: false, error: 'credential_store_unreadable' });
    assert.equal(server.asked, 0, 'the one trial of this computer is not used up either');
    assert.notEqual(cm.getNativelyApiKey(), TRIAL);

    launch();
    assert.equal(cm.getNativelyApiKey(), PAID);
    assert.equal(cm.getOpenaiApiKey(), 'sk-own-0123456789');
    assert.equal(cm.getDefaultModel(), 'natively');
  });

  test(`the keychain was denied from the very first start, ${how}: a new user gets the trial`, async () => {
    launch({ keychain: false });
    await begin();
    assert.equal(server.asked, 1);
    assert.equal(cm.getNativelyApiKey(), TRIAL);
    assert.equal(heard('trial-started').length, 1);
  });
}

test('Pro bought while the trial runs, then "End trial, use my own keys": the trial ends, nothing else does', async () => {
  await window.invoke('trial:start', 'api_settings');
  buyPro();
  const mode = proMode();
  h.sends.length = 0; deleted = [];
  assert.deepEqual(await window.invoke('trial:end-byok', {}), { success: true, wipeIncomplete: false });

  assert.ok(!cm.getTrialToken());
  assert.notEqual(cm.getNativelyApiKey(), TRIAL);
  assert.deepEqual(heard('trial-ended'), [{ choice: 'byok' }]);
  assert.equal(licence.isPremium(), true);
  assert.ok(fs.existsSync(file('license.enc')));
  assert.equal(modes.getStoredActiveMode()?.id, mode);
  assert.deepEqual(deleted, [], 'the résumé and the job description stay');
  assert.deepEqual(heard('license-status-changed'), [], 'and no window is told that Pro is off');
});

test('the same without a licence: the trial takes its Pro data with it, as before', async () => {
  await window.invoke('trial:start', 'api_settings');
  proMode();
  h.sends.length = 0; deleted = [];
  assert.deepEqual(await window.invoke('trial:end-byok', {}), { success: true, wipeIncomplete: false });
  assert.ok(!cm.getTrialToken());
  assert.deepEqual(deleted, ['switched off', 'resume', 'job_description']);
  assert.equal(modes.getStoredActiveMode() ?? null, null);
  assert.deepEqual(heard('license-status-changed'), [{ isPremium: false }]);
});

for (const readable of [false, true]) {
  test(`the trial's time is over while the licence ${readable ? 'is there' : 'cannot be read'}: the Pro mode and the résumé stay`, async () => {
    await window.invoke('trial:start', 'api_settings');
    buyPro();
    const mode = proMode();
    cm.setTrialToken('tok', new Date(Date.now() - MIN).toISOString(), new Date(server.begin - 31 * MIN).toISOString());
    launch({ licenceReadable: readable });
    assert.equal(licence.isPremium(), readable, 'precondition');
    await window.invoke('trial:get-local'); await window.invoke('trial:status'); await sleep(20);
    assert.notEqual(cm.getNativelyApiKey(), TRIAL, 'the trial itself is over');
    assert.equal(modes.getStoredActiveMode()?.id, mode);
    assert.deepEqual(deleted.filter((what) => what !== 'switched off'), []);
    launch();
    assert.equal(licence.isPremium(), true);
    assert.equal(modes.getStoredActiveMode()?.id, mode);
  });
}

test("the trial's time is over and there is no licence: its data goes once, as before", async () => {
  await window.invoke('trial:start', 'api_settings');
  proMode();
  cm.setTrialToken('tok', new Date(Date.now() - MIN).toISOString(), new Date(server.begin - 31 * MIN).toISOString());
  launch();
  await window.invoke('trial:get-local'); await sleep(20);
  assert.deepEqual(deleted.filter((what) => what !== 'switched off'), ['resume', 'job_description']);
  assert.equal(modes.getStoredActiveMode() ?? null, null);
  await window.invoke('trial:get-local'); await sleep(20);
  assert.equal(deleted.filter((what) => what === 'resume').length, 1);
});
