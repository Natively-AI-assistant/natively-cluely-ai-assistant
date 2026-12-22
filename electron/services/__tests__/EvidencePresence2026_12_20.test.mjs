// Purchase evidence check-ins (2026-12-20): the app tells natively-api when a
// licence is activated, and once a UTC day while a licence or API key is
// saved in the app (POST /v1/evidence/presence). The server records the IP and the time
// as dispute evidence; the app ignores the answer.
//
// What must never happen: the raw licence key in the request, more than one
// daily check-in a UTC day, a check-in from a dev build pointed at production,
// a throw into the caller.
//
// Platform: there is no platform branch. The same pure core runs on darwin and
// win32 (fetch, the clock and the store are passed in), which is why one suite
// covers both.
import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createEvidencePresence } from '../evidencePresenceCore.mjs';
import { createJsonFile } from '../telemetry/relayFiles.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const ENDPOINT = 'https://api.natively.software/v1/evidence/presence';
const INSTALL = '3f1c2a9e-1111-4222-8333-444455556666';
const HWID = 'a'.repeat(64);
const DODO = 'lk_test_0123456789ABCDEFabcdef';
const DODO_HASH = '69b1fa7d587edb6c3d35eeae3b6ef0cb58f6a82bf40a1c080c511c921c2544eb';
const API_KEY = 'natively_sk_0123456789abcdef0123';
const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function memoryStore(initial = null) {
  let data = initial;
  return {
    load: () => (data ? JSON.parse(JSON.stringify(data)) : null),
    save: async (r) => { data = r(); return true; },
    get data() { return data; },
  };
}

/**
 * One client. `identity` is what nativelyIdentityHeaders() would answer;
 * `fail` makes that many fetches reject before they start answering 204.
 */
function harness({ enabled = true, identity = { 'x-natively-device': HWID }, apiKey, store = memoryStore(), fail = 0, at = '2026-12-20T09:00:00Z', installId = INSTALL, userAgent } = {}) {
  const clock = { t: Date.parse(at) };
  const calls = [];
  const logs = [];
  const state = { fail };
  const presence = createEvidencePresence({
    endpoint: ENDPOINT,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init.method, headers: { ...init.headers }, body: JSON.parse(init.body), redirect: init.redirect });
      if (state.fail > 0) { state.fail--; throw new TypeError('fetch failed'); }
      return new Response(null, { status: 204 });
    },
    headers: () => ({ ...identity }),
    installId: () => installId,
    apiKey: () => apiKey,
    store,
    isEnabled: () => enabled,
    now: () => clock.t,
    log: (line) => logs.push(line),
    userAgent,
  });
  return { presence, calls, logs, store, clock, state };
}

describe('createEvidencePresence', () => {
  beforeEach(() => mock.timers.enable({ apis: ['setTimeout'] }));
  afterEach(() => mock.timers.reset());

  // ── Licence activated ──────────────────────────────────────────────────────
  test('a Dodo licence: one POST with the hash of the trimmed key, never the key', async () => {
    const h = harness();
    h.presence.licenceActivated({ key: ' K ', provider: 'dodo' });
    await settle();
    assert.equal(h.calls.length, 1);
    const [c] = h.calls;
    assert.equal(c.url, ENDPOINT);
    assert.equal(c.method, 'POST');
    assert.equal(c.headers['content-type'], 'application/json');
    assert.equal(c.headers['x-natively-licence'], sha256('K'));
    assert.equal(c.headers['x-natively-device'], HWID, 'the identity headers go too');
    assert.equal(c.headers['x-natively-key'], undefined);
    assert.deepEqual(c.body, { kind: 'licence_activated', install_id: INSTALL });
    assert.ok(!JSON.stringify(c).includes('K'), 'the raw key is nowhere in the request');
  });

  test('a Gumroad licence: the hash too', async () => {
    const h = harness();
    h.presence.licenceActivated({ key: DODO, provider: 'gumroad' });
    await settle();
    assert.equal(h.calls[0].headers['x-natively-licence'], DODO_HASH);
    assert.ok(!JSON.stringify(h.calls[0]).includes(DODO));
  });

  test('natively_api: the key as x-natively-key, no licence header, not even a stale one from before', async () => {
    const h = harness({ identity: { 'x-natively-device': HWID, 'x-natively-licence': DODO_HASH } });
    h.presence.licenceActivated({ key: API_KEY, provider: 'natively_api' });
    await settle();
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].headers['x-natively-key'], API_KEY);
    assert.equal(h.calls[0].headers['x-natively-licence'], undefined);
    assert.deepEqual(h.calls[0].body, { kind: 'licence_activated', install_id: INSTALL });
  });

  test('a licence with no key, or a seller we do not know: nothing is sent', async () => {
    const h = harness();
    for (const l of [null, undefined, {}, { provider: 'dodo' }, { key: '   ', provider: 'dodo' }, { key: DODO }, { key: DODO, provider: 'paypal' }]) h.presence.licenceActivated(l);
    await settle();
    assert.equal(h.calls.length, 0);
  });

  test('a redirect is refused: the key goes to this address and no other', async () => {
    const h = harness();
    h.presence.licenceActivated({ key: API_KEY, provider: 'natively_api' });
    await settle();
    assert.equal(h.calls[0].redirect, 'error');
  });

  test('the app\'s user agent goes with every check-in, licence and daily alike', async () => {
    for (const platform of ['darwin', 'win32']) {
      const ua = `Natively/3.3.2 (${platform}; 25.0.0; arm64)`;
      const h = harness({ userAgent: ua, apiKey: API_KEY });
      h.presence.licenceActivated({ key: DODO, provider: 'dodo' });
      h.presence.dailyTick();
      await settle();
      assert.equal(h.calls.length, 2, platform);
      for (const c of h.calls) assert.equal(c.headers['user-agent'], ua, `${platform} ${c.body.kind}`);
    }
  });

  test('no user agent given: no user-agent header of our own', async () => {
    const h = harness();
    h.presence.licenceActivated({ key: DODO, provider: 'dodo' });
    await settle();
    assert.equal(h.calls[0].headers['user-agent'], undefined);
  });

  // ── Daily ──────────────────────────────────────────────────────────────────
  test('daily: at most once per UTC day, kept across launches', async () => {
    const store = memoryStore();
    const h = harness({ store, apiKey: API_KEY });
    h.presence.dailyTick();
    h.presence.dailyTick();
    await settle();
    h.presence.dailyTick();
    await settle();
    assert.equal(h.calls.length, 1);
    assert.deepEqual(h.calls[0].body, { kind: 'daily', install_id: INSTALL });
    assert.equal(h.calls[0].headers['x-natively-key'], API_KEY);
    assert.equal(h.calls[0].headers['x-natively-device'], HWID);
    assert.deepEqual(store.data, { lastDay: '2026-12-20' });

    h.clock.t = Date.parse('2026-12-21T00:00:01Z');
    h.presence.dailyTick();
    await settle();
    assert.equal(h.calls.length, 2, 'a new UTC day');
    assert.deepEqual(store.data, { lastDay: '2026-12-21' });

    const next = harness({ store, apiKey: API_KEY, at: '2026-12-21T10:00:00Z' });
    next.presence.dailyTick();
    await settle();
    assert.equal(next.calls.length, 0, 'a new launch the same UTC day sends nothing');
  });

  test('daily: a stored Dodo or Gumroad licence alone is enough; its header goes as it is', async () => {
    const h = harness({ identity: { 'x-natively-device': HWID, 'x-natively-licence': DODO_HASH } });
    h.presence.dailyTick();
    await settle();
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].headers['x-natively-licence'], DODO_HASH);
    assert.equal(h.calls[0].headers['x-natively-key'], undefined);
  });

  test('daily: no licence and no API key: nothing is sent, and the day is not used up', async () => {
    const store = memoryStore();
    const h = harness({ store });
    h.presence.dailyTick();
    await settle();
    assert.equal(h.calls.length, 0);
    assert.equal(store.data, null);
  });

  test('daily: a free trial (the __trial__ placeholder where the key goes) and no licence: nothing is sent, the day is not used up', async () => {
    for (const apiKey of ['__trial__', ' __trial__ ', 'not-a-key', 'natively_sk_', 'natively_sk_short', `natively_sk_${'x'.repeat(8)} trailing`]) {
      const store = memoryStore();
      const h = harness({ store, apiKey });
      h.presence.dailyTick();
      await settle();
      assert.equal(h.calls.length, 0, apiKey);
      assert.equal(store.data, null, apiKey);
    }
  });

  test('daily: a free trial with a Dodo licence stored sends the licence, never the placeholder', async () => {
    const h = harness({ apiKey: '__trial__', identity: { 'x-natively-device': HWID, 'x-natively-licence': DODO_HASH } });
    h.presence.dailyTick();
    await settle();
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].headers['x-natively-licence'], DODO_HASH);
    assert.equal(h.calls[0].headers['x-natively-key'], undefined);
  });

  test('natively_api activation with something that is not a key (the trial placeholder): nothing is sent', async () => {
    const h = harness();
    h.presence.licenceActivated({ key: '__trial__', provider: 'natively_api' });
    h.presence.licenceActivated({ key: 'lk_not_a_natively_key', provider: 'natively_api' });
    await settle();
    assert.equal(h.calls.length, 0);
  });

  test('daily: no install id: nothing is sent', async () => {
    const h = harness({ apiKey: API_KEY, installId: null });
    h.presence.dailyTick();
    h.presence.licenceActivated({ key: DODO, provider: 'dodo' });
    await settle();
    assert.equal(h.calls.length, 0);
  });

  // ── Failures ───────────────────────────────────────────────────────────────
  test('a network error: one retry after 60 s, then silence; nothing throws', async () => {
    const h = harness({ fail: 10 });
    assert.doesNotThrow(() => h.presence.licenceActivated({ key: DODO, provider: 'dodo' }));
    await settle();
    assert.equal(h.calls.length, 1);
    mock.timers.tick(59_999);
    await settle();
    assert.equal(h.calls.length, 1, 'not before 60 s');
    mock.timers.tick(1);
    await settle();
    assert.equal(h.calls.length, 2, 'the retry');
    assert.deepEqual(h.calls[1].headers, h.calls[0].headers);
    assert.deepEqual(h.calls[1].body, h.calls[0].body);
    mock.timers.tick(10 * 60_000);
    await settle();
    assert.equal(h.calls.length, 2, 'then silence');
  });

  test('the retry that works ends it', async () => {
    const h = harness({ fail: 1 });
    h.presence.licenceActivated({ key: DODO, provider: 'dodo' });
    await settle();
    mock.timers.tick(60_000);
    await settle();
    mock.timers.tick(10 * 60_000);
    await settle();
    assert.equal(h.calls.length, 2);
  });

  test('an answer that is not 204 is not retried: the app ignores the answer', async () => {
    const h = harness({ apiKey: API_KEY });
    const calls = [];
    const p = createEvidencePresence({
      endpoint: ENDPOINT,
      fetchImpl: async (url, init) => { calls.push(init); return new Response('{}', { status: 422 }); },
      headers: () => ({}), installId: () => INSTALL, apiKey: () => API_KEY, store: memoryStore(), isEnabled: () => true, now: () => h.clock.t,
    });
    p.dailyTick();
    await settle();
    mock.timers.tick(10 * 60_000);
    await settle();
    assert.equal(calls.length, 1);
  });

  // Controller ruling R2: the day is used up once the attempt has finished,
  // whether it worked or failed after its one retry.
  test('daily: failed twice, the day is used up; a later tick the same UTC day posts nothing', async () => {
    const store = memoryStore();
    const h = harness({ store, apiKey: API_KEY, fail: 2 });
    h.presence.dailyTick();
    await settle();
    assert.equal(h.calls.length, 1);
    h.presence.dailyTick();
    await settle();
    assert.equal(h.calls.length, 1, 'a tick while the attempt runs adds nothing');
    mock.timers.tick(60_000);
    await settle();
    assert.equal(h.calls.length, 2);
    assert.deepEqual(store.data, { lastDay: '2026-12-20' });
    h.clock.t += 60 * 60_000;
    h.presence.dailyTick();
    await settle();
    mock.timers.tick(60_000);
    await settle();
    assert.equal(h.calls.length, 2);
  });

  test('a fetch that throws at once, headers or a store that throw: never into the caller', async () => {
    const p = createEvidencePresence({
      endpoint: ENDPOINT,
      fetchImpl: () => { throw new Error('boom'); },
      headers: () => { throw new Error('boom'); },
      installId: () => INSTALL, apiKey: () => API_KEY,
      store: { load: () => { throw new Error('boom'); }, save: () => { throw new Error('boom'); } },
      isEnabled: () => true,
    });
    assert.doesNotThrow(() => p.dailyTick());
    assert.doesNotThrow(() => p.licenceActivated({ key: DODO, provider: 'dodo' }));
    await settle();
    mock.timers.tick(60_000);
    await settle();
  });

  test('switched off: nothing is sent, and the day is not used up', async () => {
    const store = memoryStore();
    const h = harness({ enabled: false, store, apiKey: API_KEY, identity: { 'x-natively-licence': DODO_HASH } });
    h.presence.licenceActivated({ key: DODO, provider: 'dodo' });
    h.presence.dailyTick();
    await settle();
    assert.equal(h.calls.length, 0);
    assert.equal(store.data, null);
  });

  test('no log line holds the key, its hash or the install id', async () => {
    const h = harness({ fail: 10, apiKey: API_KEY });
    h.presence.licenceActivated({ key: DODO, provider: 'dodo' });
    h.presence.licenceActivated({ key: API_KEY, provider: 'natively_api' });
    h.presence.dailyTick();
    await settle();
    mock.timers.tick(60_000);
    await settle();
    assert.ok(h.logs.length > 0);
    for (const line of h.logs) for (const secret of [DODO, DODO_HASH, API_KEY, INSTALL]) assert.ok(!line.includes(secret), line);
  });
});

// The real store (relayFiles.mjs createJsonFile), on a path with a space and
// non-ASCII letters, as a Windows or macOS profile can have.
test('daily: the day is kept in the real JSON file across launches', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively presence ü-'));
  try {
    const file = path.join(dir, 'evidence-presence.json');
    const a = harness({ store: createJsonFile({ file, fs }), apiKey: API_KEY });
    a.presence.dailyTick();
    for (let i = 0; i < 50 && !fs.existsSync(file); i++) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { lastDay: '2026-12-20' });
    const b = harness({ store: createJsonFile({ file, fs }), apiKey: API_KEY, at: '2026-12-20T23:59:59Z' });
    b.presence.dailyTick();
    await settle();
    assert.equal(b.calls.length, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── The app around the core ──────────────────────────────────────────────────
describe('wiring', () => {
  test('startNativelyIdentity builds the client: our server, the userData file, the Gumroad identifier\'s switch, a tick 60 s after the read and then hourly', () => {
    const src = read('electron/services/nativelyIdentityWiring.ts');
    assert.match(src, /endpoint: `\$\{nativelyApiBase\(\)\}\/v1\/evidence\/presence`/);
    assert.match(src, /path\.join\(app\.getPath\('userData'\), 'evidence-presence\.json'\)/);
    assert.equal(src.match(/isEnabled: \(\) => app\.isPackaged === true \|\| !!process\.env\.NATIVELY_API_URL/g)?.length, 2, 'the same switch as the Gumroad identifier');
    assert.match(src, /getNativelyApiKey\(\)/);
    assert.match(src, /setTimeout\(\(\) => \{[\s\S]*?presence\.dailyTick\(\);[\s\S]*?setInterval\([\s\S]*?\)\.unref\?\.\(\);[\s\S]*?\}, readAfterMs \+ DAILY_FIRST_AFTER_MS\)\.unref\?\.\(\);/);
    // The user agent names the platform as a value in a string; that is the
    // one use of process.platform allowed here, and it is not a branch.
    const UA = 'userAgent: `Natively/${app.getVersion()} (${process.platform}; ${os.release()}; ${process.arch})`';
    assert.ok(src.includes(UA), 'the app\'s user agent goes to the core');
    assert.ok(!/process\.platform/.test(src.replace(UA, '')), 'the same on macOS and Windows: no platform branch');
    assert.doesNotMatch(src, /telemetryEnabled|usageStatistics/, 'not gated by Usage statistics');
  });

  const lm = path.join(ROOT, 'premium/electron/services/LicenseManager.ts');
  test('LicenseManager reports an activation, and only an activation', { skip: !fs.existsSync(lm) && 'the private premium folder is not in this checkout' }, () => {
    // premium is a submodule outside this repo's .gitattributes (eol=lf), so a
    // Windows runner checks it out with CRLF: '.' stops at '\r' and the
    // patterns below would never match there.
    const src = fs.readFileSync(lm, 'utf8').replace(/\r\n/g, '\n');
    assert.equal(src.match(/licenceActivated\(/g)?.length, 1, 'one call');
    // Only the person's own activation (review 2026-12-21): the app's
    // re-checks, the pack switch and restores rewrite the licence too.
    assert.match(src, /storedLicenceChanged\(payload\);\s*(?:\/\/.*\n\s*)*if \(options\?\.origin === 'user'\) licenceActivated\(payload\);/, 'right after the stored licence changed, for the person\'s activation only');
    assert.match(src, /origin: ActivationOrigin = 'app',/, 'activateWithApiKey: the app unless the caller says the person');
    const rewrite = src.slice(src.indexOf('private rewriteStoredLicense('));
    assert.doesNotMatch(rewrite.slice(0, rewrite.indexOf('\n    }\n')), /licenceActivated/);
    assert.match(src, /import \{[^}]*\blicenceActivated\b[^}]*\} from '\.\.\/\.\.\/\.\.\/electron\/services\/nativelyIdentity';/);
  });

  // The app's callers of activateWithApiKey (review 2026-12-21): only a key the
  // person pasted under AI Providers is theirs. The held pack key put in place
  // of a removed key, the pack switch, the restore after a failed pack save,
  // Pro moved after a pack key is removed and the entitlement reconciler leave
  // the origin at the 'app' default.
  test('the app reports an activation only for the key the person pasted', () => {
    const ipc = fs.readFileSync(path.join(ROOT, 'electron/ipcHandlers.ts'), 'utf8');
    const handler = ipc.slice(ipc.indexOf("safeHandle('set-natively-api-key'"));
    const body = handler.slice(0, handler.indexOf('\n  });\n'));
    const pasted = body.indexOf("const pastedKey = typeof apiKey === 'string' ? apiKey.trim() : '';");
    assert.ok(pasted > 0, 'the pasted key is kept');
    assert.ok(pasted < body.indexOf('routePastedNativelyKey(cm, apiKey)'), 'captured before routing swaps in the held key');
    assert.match(body, /activateWithApiKey\(\s*apiKey,\s*'entry',\s*pastedKey && apiKey\.trim\(\) === pastedKey \? 'user' : 'app',\s*\)/);
    // The arguments of every call (up to its closing line), wherever it is.
    const calls = ipc.split('activateWithApiKey(').slice(1).map((rest) => rest.slice(0, rest.search(/\)(?:\)|\.catch|;|\n\s*\);)/) + 1));
    assert.ok(calls.length >= 5, `found ${calls.length} calls`);
    assert.equal(calls.filter((c) => /'user'/.test(c)).length, 1, 'only set-natively-api-key can say the person');
    for (const rel of ['electron/services/proEntitlementWiring.ts']) {
      assert.doesNotMatch(fs.readFileSync(path.join(ROOT, rel), 'utf8'), /activateWithApiKey\([^)]*'user'/, rel);
    }
  });
});
