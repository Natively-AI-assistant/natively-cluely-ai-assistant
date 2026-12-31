// Which device and which Pro licence a Natively request comes from
// (x-natively-device, x-natively-licence), and the one-time identify of a
// Gumroad licence. The licence leaves this machine as a sha256, except that one
// identify request.
//
// What must never happen: a raw key, or either header, at a host that is not
// ours; a placeholder id; a request or the app start waiting for the reads.
//
// No platform branches: one shared implementation, run here with fakes for
// Electron and the native module.
import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import ts from 'typescript';
import { createGumroadIdentifier, createNativelyIdentity, identityHeaders, isSameServer, licenceHash } from '../nativelyIdentityCore.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const API = 'https://api.natively.software';
const HWID = 'a'.repeat(64);
const INSTALL = '3f1c2a9e-1111-4222-8333-444455556666';
const GUMROAD = 'A1B2C3D4-E5F6A7B8-C9D0E1F2-A3B4C5D6';
const GUMROAD_HASH = 'c09f98461483ad561d738bc93f41e2a44131265420c89dcb3507c5c9bbebc388';
const DODO = 'lk_test_0123456789ABCDEFabcdef';
const DODO_HASH = '69b1fa7d587edb6c3d35eeae3b6ef0cb58f6a82bf40a1c080c511c921c2544eb';
const API_KEY = 'natively_sk_0123456789abcdef0123';
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const hasPremium = fs.existsSync(path.join(ROOT, 'premium/electron/services/LicenseManager.ts'));
const NO_PREMIUM = !hasPremium && 'the private premium folder is not in this checkout';

// ── The licence hash ─────────────────────────────────────────────────────────
describe('licenceHash', () => {
  test('pinned values: trimmed, letter case kept', () => {
    assert.equal(licenceHash(GUMROAD), GUMROAD_HASH);
    assert.equal(licenceHash(`  ${GUMROAD}\n`), GUMROAD_HASH);
    assert.equal(licenceHash(GUMROAD.toLowerCase()), '89134c1d7379b0cd34343cb50104fce7009db570d9bcbd215f33b543f1c075cf');
    assert.equal(licenceHash(DODO), DODO_HASH);
  });
  test('null for what is not a key', () => {
    for (const v of ['', '   ', null, undefined, 42, {}, 'x'.repeat(201)]) assert.equal(licenceHash(v), null);
    assert.match(licenceHash('x'.repeat(200)), /^[0-9a-f]{64}$/);
  });

  const serverDir = process.env.NATIVELY_API_DIR || path.join(ROOT, 'natively-api');
  const server = (rel) => path.join(serverDir, rel);
  const noServer = !fs.existsSync(server('lib/licenceIdentity.js')) && `no natively-api at ${serverDir}: set NATIVELY_API_DIR to a checkout with lib/licenceIdentity.js`;
  test('the same as the server for the same key', { skip: noServer }, async () => {
    const { hashLicenceKey, parseLicenceHeader } = await import(pathToFileURL(server('lib/licenceIdentity.js')).href);
    for (const key of [GUMROAD, GUMROAD.toLowerCase(), `  ${GUMROAD}`, `${GUMROAD}\t\n`, DODO, DODO.toUpperCase(), ` ${DODO} `, '\u00a0clé-ü-鍵\u00a0', 'x'.repeat(200), 'x'.repeat(201), ` ${'x'.repeat(200)} `, '', '  ', null, 7]) {
      assert.equal(licenceHash(key), hashLicenceKey(key), JSON.stringify(key));
    }
    assert.equal(parseLicenceHeader(identityHeaders({ licenceKey: DODO, provider: 'dodo' })['x-natively-licence']), DODO_HASH);
  });
  test('the server keeps exactly the device ids the app sends', { skip: noServer }, async () => {
    const { parseDeviceHeader } = await import(pathToFileURL(server('lib/accessLog.js')).href);
    for (const id of [HWID, 'abc', 'abcdefgh', 'a'.repeat(128), 'a'.repeat(129), 'unavailable', 'UNAVAILABLE', '', 'has space in it', 'a,b,c,d,e,f', 'id.with:all_of-them', 'ünïcödé-id', null, 9]) {
      assert.equal(identityHeaders({ hardwareId: id })['x-natively-device'] ?? null, parseDeviceHeader(id), JSON.stringify(id));
    }
  });
});

// ── The headers ──────────────────────────────────────────────────────────────
describe('identityHeaders', () => {
  test('both, for a real id and a licence bought from Dodo or Gumroad', () => {
    assert.deepEqual(identityHeaders({ hardwareId: HWID, licenceKey: DODO, provider: 'dodo' }), { 'x-natively-device': HWID, 'x-natively-licence': DODO_HASH });
    assert.deepEqual(identityHeaders({ hardwareId: HWID, licenceKey: GUMROAD, provider: 'gumroad' }), { 'x-natively-device': HWID, 'x-natively-licence': GUMROAD_HASH });
  });
  test('no header rather than a placeholder', () => {
    for (const hardwareId of ['unavailable', 'Unavailable', '', undefined, null, 'short', 'a b c d e f g h', `${HWID}\r\nx: y`]) {
      assert.deepEqual(identityHeaders({ hardwareId }), {}, JSON.stringify(hardwareId));
    }
    assert.deepEqual(identityHeaders({ hardwareId: HWID }), { 'x-natively-device': HWID }, 'no licence');
    assert.deepEqual(identityHeaders({ hardwareId: HWID, licenceKey: '  ', provider: 'dodo' }), { 'x-natively-device': HWID });
    assert.deepEqual(identityHeaders(), {});
  });
  test('natively_api (the licence key IS the API key), and a licence that does not name its seller: no licence header', () => {
    for (const provider of ['natively_api', undefined, null, 'legacy', 'Dodo', 'toString']) {
      assert.deepEqual(identityHeaders({ hardwareId: HWID, licenceKey: API_KEY, provider }), { 'x-natively-device': HWID }, String(provider));
    }
  });
});

describe('isSameServer', () => {
  test('compares the server, not the text', () => {
    const ours = [API, 'http://localhost:3000'];
    for (const u of [`${API}/v1/chat`, 'wss://api.natively.software/v1/transcribe', 'https://API.natively.software:443/x', 'http://localhost:3000/v1/embed']) assert.equal(isSameServer(u, ours), true, u);
    for (const u of ['https://api.openai.com/v1', 'https://api.natively.software.evil.test/v1', 'https://evil.test/api.natively.software', 'https://api.natively.software@evil.test/', 'http://api.natively.software/v1', 'ws://api.natively.software/x', 'https://us.relay.natively.software/v1', 'http://localhost:3001', '', 'nonsense', null, undefined]) assert.equal(isSameServer(u, ours), false, String(u));
  });
});

// ── Read once, off the request path ──────────────────────────────────────────
describe('createNativelyIdentity', () => {
  function rig({ hardwareId = () => HWID, licence = () => ({ key: DODO, provider: 'dodo' }) } = {}) {
    const reads = { hardwareId: 0, licence: 0 };
    const identity = createNativelyIdentity({
      readHardwareId: () => { reads.hardwareId++; return hardwareId(); },
      readLicence: () => { reads.licence++; return licence(); },
    });
    return { identity, reads };
  }
  test('a request before the read has no header and reads nothing; after it, both are read once for the run', () => {
    const { identity, reads } = rig();
    assert.deepEqual(identity.headers(), {});
    assert.deepEqual(reads, { hardwareId: 0, licence: 0 });
    identity.load();
    for (let i = 0; i < 5; i++) assert.deepEqual(identity.headers(), { 'x-natively-device': HWID, 'x-natively-licence': DODO_HASH });
    assert.deepEqual(reads, { hardwareId: 1, licence: 1 });
  });
  test('a caller that changes its headers changes no one else\'s', () => {
    const { identity } = rig();
    identity.load();
    delete identity.headers()['x-natively-device'];
    assert.equal(identity.headers()['x-natively-device'], HWID);
  });
  test('one read failing leaves the other', () => {
    const boom = () => { throw new Error('keychain locked'); };
    const a = rig({ hardwareId: boom }).identity; a.load();
    assert.deepEqual(a.headers(), { 'x-natively-licence': DODO_HASH });
    const b = rig({ licence: boom }).identity; b.load();
    assert.deepEqual(b.headers(), { 'x-natively-device': HWID });
  });
  test('a licence stored or removed during the run changes the header at once', () => {
    const { identity, reads } = rig({ licence: () => null });
    identity.load();
    assert.deepEqual(identity.headers(), { 'x-natively-device': HWID });
    identity.setLicence({ key: GUMROAD, provider: 'gumroad' });
    assert.equal(identity.headers()['x-natively-licence'], GUMROAD_HASH);
    identity.setLicence({ key: API_KEY, provider: 'natively_api' });
    assert.deepEqual(identity.headers(), { 'x-natively-device': HWID });
    identity.setLicence({ key: DODO, provider: 'dodo' });
    identity.setLicence(null);
    assert.deepEqual(identity.headers(), { 'x-natively-device': HWID });
    assert.equal(reads.hardwareId, 1);
  });
});

// ── Gumroad identify ─────────────────────────────────────────────────────────
describe('createGumroadIdentifier', () => {
  const ENDPOINT = `${API}/v1/licence/identify`;
  /** One launch; `disk` is shared between launches. */
  function launch({ disk = { saved: null }, answer = { status: 200, body: { ok: true, known: true } }, meeting = () => false, token = async () => 'fit1.tok.sig', installId = () => INSTALL, enabled = () => true } = {}) {
    const posts = []; const logs = []; const invalidated = [];
    const identify = createGumroadIdentifier({
      endpoint: ENDPOINT,
      fetchImpl: async (url, init) => {
        posts.push({ url, init });
        if (answer instanceof Error) throw answer;
        return new Response(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body), { status: answer.status });
      },
      isEnabled: enabled, meetingRunning: meeting, getInstallId: installId, getToken: token,
      invalidateToken: (id) => invalidated.push(id),
      store: { load: () => disk.saved, save: async (f) => { disk.saved = JSON.parse(JSON.stringify(f())); return true; } },
      log: (...a) => logs.push(a.join(' ')),
    });
    return { identify, posts, logs, disk, invalidated };
  }

  test('sends the key once, with the install token; the next launch sends nothing', async () => {
    const a = launch();
    assert.equal(await a.identify(` ${GUMROAD} `), 'identified');
    assert.equal(a.posts.length, 1);
    assert.equal(a.posts[0].url, ENDPOINT);
    assert.equal(a.posts[0].init.method, 'POST');
    assert.equal(a.posts[0].init.headers['x-install-token'], 'fit1.tok.sig');
    assert.deepEqual(JSON.parse(a.posts[0].init.body), { install_id: INSTALL, provider: 'gumroad', key: GUMROAD });
    assert.deepEqual(a.disk.saved, { hash: GUMROAD_HASH, known: true });
    assert.equal(a.posts[0].init.redirect, 'error', 'the key never follows a redirect to another host');
    assert.ok(!JSON.stringify(a.disk.saved).includes(GUMROAD), 'the key is not written');
    const b = launch({ disk: a.disk });
    assert.equal(await b.identify(GUMROAD), 'already');
    assert.equal(b.posts.length, 0);
  });
  test('a key the server does not know (known: false) is not sent at every launch either', async () => {
    const a = launch({ answer: { status: 200, body: { ok: true, known: false } } });
    assert.equal(await a.identify(GUMROAD), 'identified');
    assert.deepEqual(a.disk.saved, { hash: GUMROAD_HASH, known: false });
    assert.equal(await launch({ disk: a.disk }).identify(GUMROAD), 'already');
  });
  test('another licence on the same machine is identified too', async () => {
    const h = launch({ disk: { saved: { hash: DODO_HASH } } });
    assert.equal(await h.identify(GUMROAD), 'identified');
    assert.equal(h.disk.saved.hash, GUMROAD_HASH);
  });
  for (const [name, answer] of [
    ['429', { status: 429, body: { ok: false, error: 'rate_limited' } }],
    ['400', { status: 400, body: { ok: false, error: 'key' } }],
    ['401', { status: 401, body: { ok: false, error: 'install_token' } }],
    ['500', { status: 500, body: 'oops' }],
    ['404 from an older server', { status: 404, body: { error: 'not_found' } }],
    ['200 from something that is not the route', { status: 200, body: '<html>captive portal</html>' }],
    ['200 that is not ok', { status: 200, body: { ok: false, error: 'x' } }],
    ['no answer', new TypeError('fetch failed')],
  ]) {
    test(`${name}: writes nothing, one try in this launch, tried again in the next`, async () => {
      const a = launch({ answer });
      assert.equal(await a.identify(GUMROAD), 'failed');
      assert.equal(a.disk.saved, null);
      assert.equal(await a.identify(GUMROAD), 'tried');
      assert.equal(a.posts.length, 1);
      assert.deepEqual(a.invalidated, name === '401' ? [INSTALL] : [], 'a refused token is forgotten, so the next launch registers again');
      const b = launch({ disk: a.disk });
      assert.equal(await b.identify(GUMROAD), 'identified');
    });
  }
  test('two checks at once send one request', async () => {
    const h = launch();
    const r = await Promise.all([h.identify(GUMROAD), h.identify(GUMROAD)]);
    assert.deepEqual(r.sort(), ['identified', 'tried']);
    assert.equal(h.posts.length, 1);
  });
  test('never during a meeting; the launch keeps its try for the next check', async () => {
    let running = true;
    let tokens = 0;
    const h = launch({ meeting: () => running, token: async () => { tokens++; return 'fit1.tok.sig'; } });
    assert.equal(await h.identify(GUMROAD), 'meeting');
    assert.equal(tokens, 0, 'not even a registration');
    running = false;
    assert.equal(await h.identify(GUMROAD), 'identified');
  });
  test('a meeting that starts while the install registers: nothing is sent, and the try is kept', async () => {
    let running = false;
    let starts = true;
    const h = launch({ meeting: () => running, token: async () => { running = starts; return 'fit1.tok.sig'; } });
    assert.equal(await h.identify(GUMROAD), 'meeting');
    assert.equal(h.posts.length, 0);
    running = false;
    starts = false;
    assert.equal(await h.identify(GUMROAD), 'identified');
  });
  test('switched off, no install id, no token, not a key: nothing is sent', async () => {
    for (const over of [{ enabled: () => false }, { installId: () => undefined }, { token: async () => undefined }, { token: async () => { throw new Error('x'); } }, { installId: () => { throw new Error('x'); } }]) {
      const h = launch(over);
      await h.identify(GUMROAD);
      assert.equal(h.posts.length, 0);
      assert.equal(h.disk.saved, null);
    }
    const h = launch();
    for (const k of ['', null, undefined, 'x'.repeat(201)]) assert.equal(await h.identify(k), 'no_key');
    assert.equal(h.posts.length, 0);
  });
  test('no log line holds the key, its hash, the token or the install id', async () => {
    for (const answer of [{ status: 200, body: { ok: true, known: true } }, { status: 400, body: { ok: false, error: `bad ${GUMROAD}` } }, new Error(`cannot post ${GUMROAD} fit1.tok.sig`)]) {
      const h = launch({ answer });
      await h.identify(GUMROAD);
      assert.equal(h.logs.length, 1);
      for (const secret of [GUMROAD, GUMROAD_HASH, 'fit1', INSTALL]) assert.ok(!h.logs[0].includes(secret), h.logs[0]);
      if (!(answer instanceof Error)) assert.match(h.logs[0], new RegExp(`\\b${answer.status}\\b`));
    }
  });
});

// ── Bundled from source, as in main.js ───────────────────────────────────────
const stub = (filter, contents) => ({ name: `stub ${filter}`, setup(b) {
  b.onResolve({ filter }, (a) => ({ path: a.path, namespace: `stub${filter}` }));
  b.onLoad({ filter: /.*/, namespace: `stub${filter}` }, () => ({ contents, loader: 'js' }));
} });
const CACHE = path.join(ROOT, 'node_modules', '.cache', 'natively-tests');
const bundles = [];
/** Builds once; `load()` evaluates it afresh, as a new launch does. */
async function bundle(contents, plugins = [], premium = hasPremium) {
  const noPremium = { name: 'no-premium', setup(b) { b.onResolve({ filter: /^(?:\.\.\/)+premium(?:\/|$)/ }, (a) => ({ path: a.path, external: true })); } };
  const out = await build({ stdin: { contents, resolveDir: ROOT, loader: 'ts' }, bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent', external: ['better-sqlite3', 'keytar', 'sqlite-vec', 'onnxruntime-node', 'onnxruntime-node-decider', 'pdfjs-dist', 'pdf-parse', 'mammoth', 'sharp', '@vectorize-io/hindsight-client', '@huggingface/transformers', 'node-llama-cpp', '@napi-rs/canvas'], plugins: [...plugins, ...(premium ? [] : [noPremium])] });
  fs.mkdirSync(CACHE, { recursive: true });
  // The real path: require.cache is keyed by it, and node_modules is a link in a worktree.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(CACHE, 'identity-')));
  bundles.push(dir);
  const file = path.join(dir, 'bundle.cjs');
  fs.writeFileSync(file, out.outputFiles[0].text);
  return { load: () => { delete require.cache[file]; return require(file); } };
}
after(() => { for (const d of bundles) fs.rmSync(d, { recursive: true, force: true }); });

// Everything a test changes is read from globalThis.__identityTest at call time.
const electronStub = stub(/^electron$/, `
  const T = () => globalThis.__identityTest;
  exports.app = { get isPackaged() { return T().isPackaged; }, getPath: () => T().userData, getVersion: () => '3.4.0', getAppPath: () => '.', isReady: () => true, on() {} };
  exports.BrowserWindow = { getAllWindows: () => [] };
  exports.ipcMain = { handle() {}, on() {} };
  exports.safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from('ENC:' + s, 'utf8'),
    decryptString: (b) => { const s = Buffer.from(b).toString('utf8'); if (!s.startsWith('ENC:')) throw new Error('cannot decrypt'); return s.slice(4); },
  };`);
const nativeStub = stub(/nativeModuleLoader$/, 'exports.loadNativeModule = () => globalThis.__identityTest.native;');

const ENV = ['NATIVELY_API_URL', 'NATIVELY_TELEMETRY_ENDPOINT', 'NATIVELY_FUNNEL_ENDPOINT', 'NATIVELY_FUNNEL_ENABLED', 'NATIVELY_E2E', 'NATIVELY_E2E_LOCAL_TEST_TOKEN'];
const savedEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const realFetch = globalThis.fetch;
const SLOT = Symbol.for('natively.identity');
beforeEach(() => { for (const k of ENV) delete process.env[k]; delete globalThis[SLOT]; globalThis.fetch = async (url) => { throw new Error(`unexpected request to ${url}`); }; });
after(() => {
  for (const [k, v] of Object.entries(savedEnv)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  globalThis.fetch = realFetch;
  delete globalThis[SLOT];
  delete globalThis.__identityTest;
});

const isOurs = (url) => isSameServer(url, [API]);
const identityNames = (headers) => Object.keys(headers ?? {}).filter((k) => /^x-natively-(device|licence)$/i.test(k)).sort();

describe('the app: LicenseManager, the wiring, the relay and the funnel', { skip: NO_PREMIUM }, () => {
  let app;
  before(async () => {
    app = await bundle(`
      export { startNativelyIdentity } from './electron/services/nativelyIdentityWiring';
      export { nativelyIdentityHeaders } from './electron/services/nativelyIdentity';
      export { LicenseManager } from './premium/electron/services/LicenseManager';
      export { telemetryService } from './electron/services/telemetry/TelemetryService';
      export { startDesktopRelay } from './electron/services/telemetry/desktopRelay';
      export { funnelTelemetry } from './electron/services/FunnelTelemetry';
      export { SettingsManager } from './electron/services/SettingsManager';
    `, [electronStub, nativeStub]);
  });

  const dirs = [];
  after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
  function profile(licence) {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively identity ü-'));
    dirs.push(userData);
    fs.writeFileSync(path.join(userData, 'install_id.txt'), INSTALL);
    fs.writeFileSync(path.join(userData, 'funnel_state.json'), JSON.stringify({ tokens: { [INSTALL]: 'fit1.tok.sig' } }));
    if (licence) fs.writeFileSync(path.join(userData, 'license.enc'), Buffer.from(`ENC:${JSON.stringify({ hwid: HWID, activatedAt: new Date().toISOString(), verifiedAt: new Date().toISOString(), ...licence })}`));
    return userData;
  }
  /** A launch on `userData`. `identify` answers POST /v1/licence/identify. */
  async function launch(userData, { hwid = HWID, native = {}, identify = { status: 200, body: { ok: true, known: true } }, start = true, isPackaged = true, gumroad = { success: true, purchase: {} } } = {}) {
    delete globalThis[SLOT];
    delete globalThis.__nativelyLicenseManagerV1__;
    delete globalThis.__nativelySettingsManagerV1__;
    const nativeReads = { hwid: 0 };
    globalThis.__identityTest = {
      userData, isPackaged,
      native: hwid === null ? null : { getHardwareId: () => { nativeReads.hwid++; return hwid; }, verifyGumroadKey: async () => 'OK', verifyDodoKey: async () => 'ERR:dodo:invalid', validateDodoKey: async () => 'OK', deactivateDodoKey: async () => 'OK', ...native },
    };
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
      url = String(url);
      calls.push({ url, headers: init.headers ?? {}, body: init.body });
      const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      if (url === 'https://api.gumroad.com/v2/licenses/verify') return json(200, gumroad);
      if (url === `${API}/v1/licence/identify`) return typeof identify === 'function' ? identify() : json(identify.status, identify.body);
      if (url === `${API}/v1/pro/verify`) return json(200, { ok: true, has_pro: true, plan: 'pro' });
      return json(200, { ok: true });
    };
    const m = app.load();
    if (start) { m.startNativelyIdentity(0); await new Promise((r) => setTimeout(r, 5)); }
    const lm = m.LicenseManager.getInstance();
    const to = (p) => calls.filter((c) => c.url === `${API}${p}`);
    return { ...m, lm, calls, to, nativeReads, headers: () => m.nativelyIdentityHeaders(), identified: () => { try { return JSON.parse(fs.readFileSync(path.join(userData, 'licence-identified.json'), 'utf8')); } catch { return null; } } };
  }

  test('a stored Dodo or Gumroad licence: both headers; natively_api, another computer\'s licence, no licence: the device only', async () => {
    assert.deepEqual((await launch(profile({ key: DODO, provider: 'dodo' }))).headers(), { 'x-natively-device': HWID, 'x-natively-licence': DODO_HASH });
    assert.deepEqual((await launch(profile({ key: GUMROAD, provider: 'gumroad' }))).headers(), { 'x-natively-device': HWID, 'x-natively-licence': GUMROAD_HASH });
    for (const licence of [{ key: API_KEY, provider: 'natively_api', hwid: '' }, { key: DODO, provider: 'dodo', hwid: 'f'.repeat(64) }, null]) {
      assert.deepEqual((await launch(profile(licence))).headers(), { 'x-natively-device': HWID }, licence?.provider);
    }
  });
  test('a licence the seller put on hold still says whose it is', async () => {
    assert.equal((await launch(profile({ key: DODO, provider: 'dodo', revokedAt: new Date().toISOString() }))).headers()['x-natively-licence'], DODO_HASH);
  });
  test('the native module did not load: no header at all', async () => {
    const h = await launch(profile({ key: DODO, provider: 'dodo' }), { hwid: null });
    assert.equal(h.lm.getHardwareId(), 'unavailable');
    assert.deepEqual(h.headers(), {});
  });
  test('starting reads nothing yet, and a request before the read goes without', async () => {
    const h = await launch(profile({ key: DODO, provider: 'dodo' }), { start: false });
    const before = h.nativeReads.hwid;
    assert.deepEqual(h.headers(), {});
    h.startNativelyIdentity(0);
    assert.equal(h.nativeReads.hwid, before);
    assert.deepEqual(h.headers(), {});
    await new Promise((r) => setTimeout(r, 5));
    const read = h.nativeReads.hwid;
    assert.ok(read > before);
    for (let i = 0; i < 20; i++) h.headers();
    assert.equal(h.nativeReads.hwid, read, 'cached for the run');
  });
  test('activating, replacing and removing a licence change the header at once', async () => {
    const h = await launch(profile(null));
    assert.deepEqual(h.headers(), { 'x-natively-device': HWID });
    assert.deepEqual(await h.lm.activateLicense(GUMROAD), { success: true });
    assert.equal(h.headers()['x-natively-licence'], GUMROAD_HASH);
    globalThis.__identityTest.native.verifyDodoKey = async () => 'OK:lki_1';
    await h.lm.deactivate();
    assert.deepEqual(h.headers(), { 'x-natively-device': HWID });
    assert.equal((await h.lm.activateWithApiKey(API_KEY)).success, true);
    assert.deepEqual(h.headers(), { 'x-natively-device': HWID }, 'the API key is never hashed into the licence header');
  });
  test('activating a licence reports it to /v1/evidence/presence; the seller check that rewrites the file does not', async () => {
    const h = await launch(profile(null));
    const reported = () => h.to('/v1/evidence/presence').filter((c) => JSON.parse(c.body).kind === 'licence_activated');
    assert.deepEqual(await h.lm.activateLicense(GUMROAD), { success: true });
    await settle();
    assert.equal(reported().length, 1);
    assert.deepEqual(JSON.parse(reported()[0].body), { kind: 'licence_activated', install_id: INSTALL });
    assert.equal(reported()[0].headers['x-natively-licence'], GUMROAD_HASH);
    assert.equal(reported()[0].headers['x-natively-device'], HWID);
    assert.ok(!JSON.stringify(reported()[0]).includes(GUMROAD), 'never the key');
    await h.lm.isPremiumAsync();
    await settle();
    assert.equal(reported().length, 1, 'a re-check is not an activation');
    globalThis.__identityTest.native.verifyDodoKey = async () => 'OK:lki_1';
    await h.lm.deactivate();
    // The app activating by itself (re-checks, the pack switch, a restore:
    // the 'app' default) is not the person's activation (review 2026-12-21).
    assert.equal((await h.lm.activateWithApiKey(API_KEY)).success, true);
    await settle();
    assert.equal(reported().length, 1, 'an activation the app ran is not reported');
    await h.lm.deactivate();
    // A key the person saved under AI Providers is (set-natively-api-key).
    assert.equal((await h.lm.activateWithApiKey(API_KEY, 'entry', 'user')).success, true);
    await settle();
    assert.equal(reported().length, 2);
    assert.equal(reported()[1].headers['x-natively-key'], API_KEY);
    assert.equal(reported()[1].headers['x-natively-licence'], undefined);
  });
  test('a licence file that names no seller: no licence header until the seller check names it', async () => {
    const h = await launch(profile({ key: GUMROAD }));
    assert.deepEqual(h.headers(), { 'x-natively-device': HWID });
    assert.equal(await h.lm.isPremiumAsync(), true);
    assert.equal(h.headers()['x-natively-licence'], GUMROAD_HASH);
  });
  test('the licence check itself carries them to our server, and never to Gumroad', async () => {
    const a = await launch(profile({ key: API_KEY, provider: 'natively_api', hwid: '' }));
    await a.lm.isPremiumAsync();
    assert.deepEqual(a.to('/v1/pro/verify').map((c) => [c.headers['x-natively-key'], c.headers['x-natively-device']]), [[API_KEY, HWID]]);
    const b = await launch(profile({ key: GUMROAD, provider: 'gumroad' }));
    await b.lm.isPremiumAsync();
    await settle();
    const seller = b.calls.filter((c) => c.url.includes('gumroad.com'));
    assert.equal(seller.length, 1);
    for (const c of b.calls) if (!isOurs(c.url)) assert.deepEqual(identityNames(c.headers), [], c.url);
  });

  test('Gumroad: identified after the check, once, and not at the next launch', async () => {
    const dir = profile({ key: GUMROAD, provider: 'gumroad' });
    const a = await launch(dir);
    assert.equal(a.to('/v1/licence/identify').length, 0, 'not before a check passed');
    assert.equal(await a.lm.isPremiumAsync(), true);
    await settle(); await settle();
    const sent = a.to('/v1/licence/identify');
    assert.equal(sent.length, 1);
    assert.deepEqual(JSON.parse(sent[0].body), { install_id: INSTALL, provider: 'gumroad', key: GUMROAD });
    assert.equal(sent[0].headers['x-install-token'], 'fit1.tok.sig');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(a.identified().hash, GUMROAD_HASH);
    const b = await launch(dir);
    await b.lm.isPremiumAsync();
    await settle(); await settle();
    assert.equal(b.to('/v1/licence/identify').length, 0);
  });
  test('Gumroad 429: nothing is written, no second try in the launch, tried at the next', async () => {
    const dir = profile({ key: GUMROAD, provider: 'gumroad' });
    const a = await launch(dir, { identify: { status: 429, body: { ok: false, error: 'rate_limited' } } });
    for (let i = 0; i < 3; i++) { await a.lm.isPremiumAsync(); await settle(); }
    assert.equal(a.to('/v1/licence/identify').length, 1);
    assert.equal(a.identified(), null);
    const b = await launch(dir);
    await b.lm.isPremiumAsync();
    await settle();
    assert.equal(b.to('/v1/licence/identify').length, 1);
  });
  test('the licence check does not wait for identify, and an identify that breaks does not reach it', async () => {
    const a = await launch(profile({ key: GUMROAD, provider: 'gumroad' }), { identify: () => new Promise(() => {}) });
    assert.equal(await a.lm.isPremiumAsync(), true);
    const b = await launch(profile({ key: GUMROAD, provider: 'gumroad' }), { identify: () => { throw new Error('reset'); } });
    assert.equal(await b.lm.isPremiumAsync(), true);
    await settle();
  });
  test('a refunded Gumroad licence, a Dodo licence and a Natively key are never identified', async () => {
    for (const [licence, over] of [[{ key: GUMROAD, provider: 'gumroad' }, { gumroad: { success: true, purchase: { refunded: true } } }], [{ key: DODO, provider: 'dodo' }, {}], [{ key: API_KEY, provider: 'natively_api', hwid: '' }, {}]]) {
      const h = await launch(profile(licence), over);
      await h.lm.isPremiumAsync();
      await settle(); await settle();
      assert.equal(h.to('/v1/licence/identify').length, 0, licence.provider);
      for (const c of h.calls) assert.ok(licence.provider !== 'dodo' || !JSON.stringify(c).includes(DODO), 'a Dodo key is never sent');
    }
  });
  test('a check during a meeting sends nothing, also when Usage statistics is off', async () => {
    const h = await launch(profile({ key: GUMROAD, provider: 'gumroad' }));
    h.SettingsManager.getInstance().set('telemetryEnabled', false);
    h.telemetryService.setMeetingId('c2d5e8f1-aaaa-4bbb-8ccc-ddddeeeeffff');
    await h.lm.isPremiumAsync();
    await settle();
    assert.equal(h.to('/v1/licence/identify').length, 0);
    h.telemetryService.setMeetingId(null);
    await h.lm.isPremiumAsync();
    await settle(); await settle();
    assert.equal(h.to('/v1/licence/identify').length, 1);
  });
  test('a dev build does not report to production; one pointed at its own server does, there', async () => {
    const h = await launch(profile({ key: GUMROAD, provider: 'gumroad' }), { isPackaged: false });
    await h.lm.isPremiumAsync();
    await settle(); await settle();
    assert.equal(h.calls.filter((c) => c.url.includes('/v1/licence/identify')).length, 0);
    process.env.NATIVELY_API_URL = 'http://localhost:3999/';
    const d = await launch(profile({ key: GUMROAD, provider: 'gumroad' }), { isPackaged: false });
    await d.lm.isPremiumAsync();
    await settle(); await settle();
    assert.deepEqual(d.calls.filter((c) => c.url.includes('/v1/licence/identify')).map((c) => c.url), ['http://localhost:3999/v1/licence/identify']);
  });

  test('the relay sends both headers; with Usage statistics off it sends nothing, and the headers stay on API requests', async () => {
    const h = await launch(profile({ key: DODO, provider: 'dodo' }));
    const relay = h.startDesktopRelay();
    try {
      h.telemetryService.configure({ userDataPath: globalThis.__identityTest.userData, sinks: [{ name: 'natively', enabled: true }] });
      h.telemetryService.track({ name: 'app_start', properties: { platform: 'win32', release: '3.4.0' } });
      assert.equal(await relay.flush(), 'sent');
      const [post] = h.to('/v1/telemetry/desktop');
      assert.equal(post.headers['x-natively-device'], HWID);
      assert.equal(post.headers['x-natively-licence'], DODO_HASH);
      assert.ok(!post.body.includes(HWID) && !post.body.includes(DODO_HASH), 'headers only, never in an event');

      h.SettingsManager.getInstance().set('telemetryEnabled', false);
      h.telemetryService.configure({ enabled: false });
      h.telemetryService.track({ name: 'app_start', properties: { platform: 'win32', release: '3.4.0' } });
      await relay.flush();
      assert.equal(h.to('/v1/telemetry/desktop').length, 1);
      assert.deepEqual(h.headers(), { 'x-natively-device': HWID, 'x-natively-licence': DODO_HASH });
    } finally { relay.stop(); }
    const off = await launch(profile({ key: API_KEY, provider: 'natively_api', hwid: '' }));
    off.SettingsManager.getInstance().set('telemetryEnabled', false);
    await off.lm.isPremiumAsync();
    assert.deepEqual(off.to('/v1/pro/verify').map((c) => c.headers['x-natively-device']), [HWID]);
  });
  test('telemetry pointed at another server by hand: neither the relay nor the funnel tells it who this is', async () => {
    process.env.NATIVELY_TELEMETRY_ENDPOINT = 'https://telemetry.example.test/desktop';
    process.env.NATIVELY_FUNNEL_ENDPOINT = 'https://telemetry.example.test/funnel';
    const h = await launch(profile({ key: DODO, provider: 'dodo' }));
    const relay = h.startDesktopRelay();
    try {
      h.telemetryService.configure({ userDataPath: globalThis.__identityTest.userData, sinks: [{ name: 'natively', enabled: true }] });
      h.telemetryService.track({ name: 'app_start', properties: { platform: 'win32', release: '3.4.0' } });
      assert.equal(await relay.flush(), 'sent');
      h.funnelTelemetry.meetingStarted(0, 'overlay');
      h.funnelTelemetry.meetingEnded(0);
      await h.funnelTelemetry.tick();
    } finally { relay.stop(); }
    const sent = h.calls.filter((c) => c.url.startsWith('https://telemetry.example.test/'));
    assert.deepEqual([...new Set(sent.map((c) => c.url))].sort(), ['https://telemetry.example.test/desktop', 'https://telemetry.example.test/funnel']);
    for (const c of sent) assert.deepEqual(identityNames(c.headers), [], c.url);
  });
  test('a funnel batch sends both', async () => {
    process.env.NATIVELY_FUNNEL_ENDPOINT = `${API}/v1/telemetry/funnel`;
    const h = await launch(profile({ key: DODO, provider: 'dodo' }));
    h.funnelTelemetry.meetingStarted(0, 'overlay');
    h.funnelTelemetry.meetingEnded(0);
    await h.funnelTelemetry.tick();
    const posts = h.to('/v1/telemetry/funnel');
    assert.ok(posts.length >= 1);
    for (const p of posts) assert.deepEqual([p.headers['x-natively-device'], p.headers['x-natively-licence'], p.headers['x-install-token']], [HWID, DODO_HASH, 'fit1.tok.sig']);
  });
});

test('a build without the premium folder: the device id from the native module, and no licence', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-identity-oss-'));
  try {
    globalThis.__identityTest = { userData, isPackaged: true, native: { getHardwareId: () => HWID } };
    const m = (await bundle(`
      export { startNativelyIdentity } from './electron/services/nativelyIdentityWiring';
      export { nativelyIdentityHeaders } from './electron/services/nativelyIdentity';`, [electronStub, nativeStub], false)).load();
    m.startNativelyIdentity(0);
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(m.nativelyIdentityHeaders(), { 'x-natively-device': HWID });
  } finally { fs.rmSync(userData, { recursive: true, force: true }); }
});

// ── Every call site that can run on its own ──────────────────────────────────
describe('call sites', () => {
  let m;
  let calls;
  const wsStub = stub(/^ws$/, `
    const { EventEmitter } = require('node:events');
    class WS extends EventEmitter { constructor(url, opts) { super(); this.readyState = 0; globalThis.__identityTest.ws.push({ url: String(url), headers: (opts && opts.headers) || {} }); } send() {} close() {} terminate() {} ping() {} }
    WS.CONNECTING = 0; WS.OPEN = 1; WS.CLOSING = 2; WS.CLOSED = 3;
    module.exports = WS; module.exports.default = WS; module.exports.WebSocket = WS;`);
  before(async () => {
    globalThis.__identityTest = { userData: fs.mkdtempSync(path.join(os.tmpdir(), 'natively-identity-sites-')), isPackaged: true, native: null, ws: [] };
    m = (await bundle(`
      export { setNativelyIdentitySource, nativelyIdentityHeaders } from './electron/services/nativelyIdentity';
      export { NativelyEmbeddingProvider } from './electron/rag/providers/NativelyEmbeddingProvider';
      export { OpenRouterReranker } from './electron/services/reranking/OpenRouterReranker';
      export { resolveRelaySession } from './electron/audio/relaySession';
      export { NativelyProSTT } from './electron/audio/NativelyProSTT';
      export { createRepoBriefClient } from './electron/services/repoBrief/repoBriefClient';
      export { createShareLink } from './electron/services/outputs/shareLink';
      export { ReviewService } from './electron/services/ReviewService';
      export { LLMHelper } from './electron/LLMHelper';
      ${hasPremium ? `export { NativelySearchProvider } from './premium/electron/knowledge/NativelySearchProvider';
      export { DeciderModelInstaller } from './premium/electron/autoAnswer/decider/deciderModelInstaller';` : ''}
    `, [electronStub, nativeStub, wsStub])).load();
  });
  after(() => fs.rmSync(globalThis.__identityTest.userData, { recursive: true, force: true }));
  const BOTH = ['x-natively-device', 'x-natively-licence'];
  const source = (hardwareId, licence) => {
    const identity = createNativelyIdentity({ readHardwareId: () => hardwareId, readLicence: () => licence });
    identity.load();
    m.setNativelyIdentitySource({ headers: identity.headers, setLicence: identity.setLicence, gumroadConfirmed() {} });
  };
  beforeEach(() => {
    calls = [];
    globalThis.__identityTest.ws = [];
    globalThis.fetch = async (url, init = {}) => { calls.push({ url: String(url), headers: init.headers ?? {} }); return new Response('{"ok":true}', { status: 200 }); };
  });

  const rerank = (over) => new m.OpenRouterReranker({ getModel: () => 'm', getApiKey: () => 'k', ...over }).rerank('q', ['a', 'b']);
  const nativeHelper = () => Object.assign(Object.create(m.LLMHelper.prototype), { nativelyKey: API_KEY, isLocalOnlyMode: false, groqFastTextMode: false, aiResponseLanguage: null, currentModelId: 'natively', getDisabledProviderFamilies: () => [], assertOutboundScopes() {}, rateLimiters: {} });
  const review = () => m.ReviewService.getInstance();
  const REVIEW = { rating: 5, review_text: null, app_version: '3.4.0', platform: 'windows', build_channel: 'stable', email: null };
  const SITES = {
    'embeddings': () => new m.NativelyEmbeddingProvider(API_KEY).embed('x'),
    'embeddings, trial': () => new m.NativelyEmbeddingProvider('__trial__', { trialToken: 'natively_trial_x' }).embed('x'),
    'rerank': () => rerank({ providerId: 'natively', baseUrl: `${API}/v1` }),
    'speech session': () => m.resolveRelaySession({ apiKey: API_KEY, channel: 'mic', language: 'en-US', languageAlternates: [], sampleRate: 16000, audioChannels: 1, appVersion: '3.4.0', platform: 'win32', controlPlaneBaseUrl: API }),
    'repository brief': () => m.createRepoBriefClient({ baseUrl: API, getKey: () => API_KEY, fetchImpl: (...a) => fetch(...a) }).request('github.com/a/b'),
    'share link': () => m.createShareLink({ v: 1 }, { apiBase: API, apiKey: API_KEY }),
    'review state (launch)': () => review().syncWithBackend(API_KEY, HWID),
    'review usage': () => review().reportUsage(API_KEY, HWID, 1),
    'review event': () => review().reportEvent(null, HWID, { type: 'shown' }),
    'review': () => review().submitReview(API_KEY, HWID, REVIEW),
    'review testimonial': () => review().updateTestimonial(API_KEY, HWID, 'r1', { name: null, role: null, company: null, can_use_publicly: false, display_name_publicly: false }),
    'review state': () => review().getPromptState(API_KEY, HWID),
    'chat': () => nativeHelper().generateWithNatively('hello'),
    'chat, streamed': async () => { for await (const _ of nativeHelper().streamWithNatively('hello')) { /* drain */ } },
    ...(hasPremium ? {
      'search': () => new m.NativelySearchProvider(API_KEY).search('q'),
      'Auto Answer model links': () => m.DeciderModelInstaller.prototype.requestLinks.call({ deps: { apiBase: API } }, { kind: 'pro', key: DODO, provider: 'dodo' }, '1', 'q4'),
    } : {}),
  };

  for (const [name, run] of Object.entries(SITES)) {
    test(`${name}: to our server, with both headers; with no real id, without a device`, async () => {
      source(HWID, { key: DODO, provider: 'dodo' });
      await Promise.resolve(run()).catch(() => {});
      assert.ok(calls.length >= 1, 'a request was made');
      for (const c of calls) {
        assert.ok(isOurs(c.url), c.url);
        assert.deepEqual(identityNames(c.headers), BOTH);
        assert.equal(c.headers['x-natively-device'], HWID);
        assert.equal(c.headers['x-natively-licence'], DODO_HASH);
      }
      calls = [];
      source('unavailable', null);
      await Promise.resolve(run()).catch(() => {});
      assert.ok(calls.length >= 1);
      for (const c of calls) assert.deepEqual(identityNames(c.headers), []);
    });
  }

  test('speech: the connection to our server carries them, a regional relay\'s does not', async () => {
    source(HWID, { key: DODO, provider: 'dodo' });
    const flags = (on) => ({ isRelayEnabled: () => on, getForceRegion: () => null, isRailwayFallbackEnabled: () => true, getMaxSampleRate: () => 48000, getMaxChannels: () => 1, getAllowDualStream: () => true });
    const relay = 'wss://us.relay.example.test/v1/transcribe';
    const direct = new m.NativelyProSTT(API_KEY, 'mic', { flags: flags(false), telemetry: { event() {} } });
    const regional = new m.NativelyProSTT(API_KEY, 'system', { flags: flags(true), telemetry: { event() {} }, resolveSession: async () => ({ sessionId: 's', sessionToken: 't', relayWsUrl: relay, fallbackRelayWsUrl: null, railwayFallbackWsUrl: 'wss://api.natively.software/v1/transcribe', selectedRegion: 'us', sttConfig: {}, limits: {}, quotaRemaining: 1, expiresAt: Date.now() + 60_000 }) });
    try {
      direct.start();
      regional.start();
      await settle();
      const { ws } = globalThis.__identityTest;
      assert.deepEqual(ws.map((w) => [w.url, identityNames(w.headers)]).sort(), [['wss://api.natively.software/v1/transcribe', BOTH], [relay, []]]);
    } finally { direct.stop(); regional.stop(); }
  });
  test('the shared rerank client: OpenRouter, Jina, Voyage and a custom server get neither', async () => {
    source(HWID, { key: DODO, provider: 'dodo' });
    const bases = [['openrouter', undefined], ['openrouter', 'https://openrouter.ai/api/v1'], ['jina', 'https://api.jina.ai/v1'], ['voyage', 'https://api.voyageai.com/v1'], ['custom', 'http://192.168.1.4:8000/v1'], ['natively', 'https://api.natively.software.evil.test/v1']];
    for (const [providerId, baseUrl] of bases) await rerank({ providerId, baseUrl }).catch(() => {});
    assert.equal(calls.length, bases.length);
    for (const c of calls) assert.deepEqual(identityNames(c.headers), [], c.url);
  });
  test('embeddings pointed somewhere else get neither', async () => {
    source(HWID, { key: DODO, provider: 'dodo' });
    await new m.NativelyEmbeddingProvider(API_KEY, { baseUrl: 'https://example.test' }).embed('x').catch(() => {});
    assert.deepEqual(calls.map((c) => identityNames(c.headers)), [[]]);
  });
  test('the model\'s files come from storage, without them', { skip: NO_PREMIUM }, async () => {
    source(HWID, { key: DODO, provider: 'dodo' });
    const dest = path.join(globalThis.__identityTest.userData, 'graph');
    await m.DeciderModelInstaller.prototype.downloadGraph.call({ deps: {} }, [{ sha256: 'x', bytes: 1, url: 'https://storage.example.test/part0' }], dest, 'x', undefined, () => {}).catch(() => {});
    assert.deepEqual(calls.map((c) => [c.url, identityNames(c.headers)]), [['https://storage.example.test/part0', []]]);
  });
  test('NATIVELY_API_URL moves what counts as our server', () => {
    source(HWID, null);
    assert.deepEqual(m.nativelyIdentityHeaders('http://localhost:3000/v1/embed'), {});
    process.env.NATIVELY_API_URL = 'http://localhost:3000';
    assert.deepEqual(m.nativelyIdentityHeaders('http://localhost:3000/v1/embed'), { 'x-natively-device': HWID });
    assert.deepEqual(m.nativelyIdentityHeaders(`${API}/v1/search`), { 'x-natively-device': HWID }, 'search and speech always go to production');
  });
  test('nothing wired (a worker, a test), or a source that throws: no header, no throw', () => {
    delete globalThis[SLOT];
    assert.deepEqual(m.nativelyIdentityHeaders(), {});
    m.setNativelyIdentitySource({ headers() { throw new Error('x'); }, setLicence() {}, gumroadConfirmed() {} });
    assert.deepEqual(m.nativelyIdentityHeaders(), {});
  });
});

// ── The contract, over every source file ─────────────────────────────────────
// Forward: whoever names the account (x-natively-key, x-trial-token) also names
// the device. Backward: whoever names the device talks to our server.
const AUTH = new Set(['x-natively-key', 'x-trial-token']);
const IDENTITY_CALL = /\b(?:nativelyIdentityHeaders|identityHeaders)\(/;
const SENDERS = new Set(['fetch', 'fetchImpl', 'doFetch', 'f', 'httpRequest', 'fetchWithRetry', 'WebSocket']);
const OUR_BASE = /nativelyApiBase\(\)|https:\/\/api\.natively\.software\b|process\.env\.NATIVELY_API_URL/;
/**
 * Places that hand the headers to something else that sends them, with the line
 * that says where that goes. A new one has to be added here, and looked at.
 */
const HANDED_ON = {
  'electron/main.ts': [/createTrainingUploader\(\{[^}]*?apiBase: \(\) => nativelyApiBase\(\),/],
  'electron/services/FunnelTelemetry.ts': [/endpoint: this\.endpoint\('funnel'\)/, /nativelyIdentityHeaders\(this\.endpoint\('funnel'\)\)/, /if \(!dev\) return `\$\{NATIVELY_API_URL\}\/v1\/telemetry\/\$\{name\}`/, /const NATIVELY_API_URL = nativelyApiBase\(\)/],
  'electron/services/telemetry/desktopRelay.ts': [/process\.env\.NATIVELY_TELEMETRY_ENDPOINT \|\| `\$\{nativelyApiBase\(\)\}\/v1\/telemetry\/desktop`/],
  'electron/services/diagnosticReportWiring.ts': [/endpoint: `\$\{nativelyApiBase\(\)\}\/v1\/diagnostics\/report`/],
  'electron/services/nativelyIdentityWiring.ts': [/endpoint: `\$\{nativelyApiBase\(\)\}\/v1\/licence\/identify`/, /endpoint: `\$\{nativelyApiBase\(\)\}\/v1\/evidence\/presence`/],
  // The pure presence core posts to the endpoint the wiring gives it (above).
  'electron/services/evidencePresenceCore.mjs': [/fetchImpl\(endpoint, \{/],
  'electron/rag/providers/NativelyEmbeddingProvider.ts': [/nativelyIdentityHeaders\(this\.baseUrl\)/, /fetch\(`\$\{this\.baseUrl\}\/v1\/embed`/],
  'src/lib/funnel/funnelClient.mjs': [/fetchImpl\(deps\.endpoint, \{/],
  // Server notices (2026-12-21): the daily check takes only the licence hash
  // out of the identity headers (NOTICE_IDENTITY_HEADERS), never the device id,
  // because the server's caller profile reads nothing else and the check goes
  // with Usage statistics off too. It asks nativelyIdentityHeaders(url) with
  // the check's own URL, so a development server that is not ours gets nothing,
  // and production is nativelyApiBase()/v1/notices.
  'electron/services/notices/NoticeService.ts': [/return `\$\{nativelyApiBase\(this\.env\)\}\/v1\/notices`/, /\(this\.opts\.identityHeaders \?\? nativelyIdentityHeaders\)\(url\)/, /for \(const name of NOTICE_IDENTITY_HEADERS\)/],
};
/**
 * Files that name an identity header by hand, and which names: each one only
 * picks that header out of nativelyIdentityHeaders(), never writes a value.
 */
const NAMED_BY_HAND = {
  // the one header the notice check keeps (see HANDED_ON above); never x-natively-device
  'electron/services/notices/NoticeService.ts': ['x-natively-licence'],
};
const DEFINED_IN = ['electron/services/nativelyIdentityCore.mjs', 'electron/services/nativelyIdentity.ts'];

function inspect(rel, text) {
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, /\.tsx$/.test(rel) ? ts.ScriptKind.TSX : /\.mjs$/.test(rel) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const problems = [];
  const line = (n) => `${rel}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`;
  const fnOf = (n) => { let p = n.parent; while (p && !ts.isFunctionLike(p)) p = p.parent; return p ?? sf; };
  const lastName = (e) => (ts.isPropertyAccessExpression(e) ? e.name.text : ts.isIdentifier(e) ? e.text : '');
  const all = (root, pick) => { const out = []; const walk = (n) => { if (pick(n)) out.push(n); ts.forEachChild(n, walk); }; walk(root); return out; };
  const isSend = (n) => (ts.isCallExpression(n) || ts.isNewExpression(n)) && SENDERS.has(lastName(n.expression)) && (n.arguments?.length ?? 0) > 0;
  const isIdentity = (n) => ts.isCallExpression(n) && /^(?:nativelyIdentityHeaders|identityHeaders)$/.test(lastName(n.expression));
  /** The text of a URL, with the constants it is made of written out. */
  const spell = (text, scope, depth = 0) => {
    if (depth > 4) return text;
    const names = [...new Set(text.match(/\b(?:this\.)?[A-Za-z_]\w*\b/g) ?? [])];
    const init = names.flatMap((name) => {
      const bare = name.replace(/^this\./, '');
      const decl = [scope, sf].flatMap((root) => all(root, (n) => (ts.isVariableDeclaration(n) || ts.isPropertyDeclaration(n)) && n.name.getText(sf) === bare && n.initializer))[0];
      return decl ? [decl.initializer.getText(sf)] : [];
    });
    return init.length ? `${text} ${init.map((i) => (i === text ? '' : spell(i, scope, depth + 1))).join(' ')}` : text;
  };

  // Forward.
  for (const n of all(sf, (x) => (ts.isPropertyAssignment(x) && ts.isStringLiteralLike(x.name) && AUTH.has(x.name.text))
    || (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isElementAccessExpression(x.left) && ts.isStringLiteralLike(x.left.argumentExpression) && AUTH.has(x.left.argumentExpression.text)))) {
    const fn = fnOf(n);
    if (IDENTITY_CALL.test(fn.getText(sf))) continue;
    // A helper that only builds the headers: then each function that uses it.
    const name = fn.name?.getText(sf);
    const users = name ? all(sf, (x) => ts.isCallExpression(x) && lastName(x.expression) === name) : [];
    if (users.length && users.every((u) => IDENTITY_CALL.test(fnOf(u).getText(sf)))) continue;
    problems.push(`${line(n)} names the account but not the device`);
  }
  // Backward.
  if (!DEFINED_IN.includes(rel)) {
    for (const n of all(sf, isIdentity)) {
      let p = n.parent;
      while (p && !isSend(p) && !ts.isFunctionLike(p)) p = p.parent;
      const sends = p && isSend(p) ? [p] : all(fnOf(n), isSend).filter((s) => fnOf(s) === fnOf(n));
      if (!sends.length) { if (!HANDED_ON[rel]) problems.push(`${line(n)} hands the device header to something unknown`); continue; }
      const given = n.arguments[0]?.getText(sf);
      for (const s of sends) {
        const url = s.arguments[0].getText(sf);
        if (given ? url.includes(given) : OUR_BASE.test(spell(url, fnOf(s)))) continue;
        // The pure funnel client posts to the endpoint it is given (FunnelTelemetry's, above).
        if (rel === 'src/lib/funnel/funnelClient.mjs' && url === 'deps.endpoint') continue;
        problems.push(`${line(s)} sends the device header to ${url}, which is not plainly our server`);
      }
    }
    for (const n of all(sf, (x) => ts.isStringLiteralLike(x) && /^x-natively-(device|licence)$/i.test(x.text))) {
      if (NAMED_BY_HAND[rel]?.includes(n.text.toLowerCase())) continue;
      problems.push(`${line(n)} writes an identity header by hand`);
    }
  }
  return problems;
}

describe('contract', () => {
  const files = (dir) => fs.existsSync(path.join(ROOT, dir)) ? fs.readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.(ts|tsx|mjs|js|cjs)$/.test(e.name) && !/\.d\.m?ts$/.test(e.name))
    .map((e) => path.relative(ROOT, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
    .filter((f) => !/(^|\/)(__tests__|node_modules)\//.test(f)) : [];
  const scan = (dir) => files(dir).flatMap((rel) => {
    const text = read(rel);
    return /x-natively-(key|device|licence)|x-trial-token|dentityHeaders\(/i.test(text) ? inspect(rel, text) : [];
  });

  test('electron/ and src/', () => assert.deepEqual([...scan('electron'), ...scan('src')], []));
  test('premium/', { skip: NO_PREMIUM }, () => assert.deepEqual(scan('premium/electron'), []));
  test('what is handed on goes to our server', () => {
    for (const [rel, lines] of Object.entries(HANDED_ON)) {
      const text = read(rel);
      assert.match(text, IDENTITY_CALL, rel);
      for (const re of lines) assert.match(text, re, rel);
    }
  });
  test('the notice check keeps the licence hash only, never the device id', () => {
    const text = read('electron/services/notices/NoticeService.ts');
    assert.match(text, /export const NOTICE_IDENTITY_HEADERS: readonly string\[\] = Object\.freeze\(\['x-natively-licence'\]\);/);
    assert.doesNotMatch(text, /x-natively-device'/, 'the device header is never named, so never picked');
    assert.doesNotMatch(text, /\.\.\.nativelyIdentityHeaders\(|Object\.assign\([^)]*nativelyIdentityHeaders/, 'the identity set is never copied whole');
    // the allowance does not cover the device header
    assert.equal(inspect('electron/services/notices/NoticeService.ts', "const h = { 'x-natively-device': id };").length, 1);
  });
  test('the scan sees what it is for', () => {
    const t = (text) => inspect('x.ts', text).length;
    assert.equal(t("async function a(k) { await fetch(`${nativelyApiBase()}/v1/x`, { headers: { 'x-natively-key': k } }); }"), 1, 'account without device');
    assert.equal(t("function a(h, k) { h['x-trial-token'] = k; }"), 1);
    assert.equal(t("const B = nativelyApiBase(); async function a(k) { await fetch(`${B}/v1/x`, { headers: { ...nativelyIdentityHeaders(), 'x-natively-key': k } }); }"), 0);
    assert.equal(t("async function a() { await fetch('https://api.openai.com/v1', { headers: { ...nativelyIdentityHeaders() } }); }"), 1, 'device to a third party');
    assert.equal(t("async function a() { const headers = { ...nativelyIdentityHeaders() }; await fetch(`${nativelyApiBase()}/a`, { headers }); await fetch('https://api.gumroad.com', { headers }); }"), 1, 'the same headers, two hosts');
    assert.equal(t("async function a(base) { await fetch(`${base}/v1`, { headers: { ...nativelyIdentityHeaders() } }); }"), 1, 'an unknown base must be passed in');
    assert.equal(t("async function a(base) { await fetch(`${base}/v1`, { headers: { ...nativelyIdentityHeaders(base) } }); }"), 0);
    assert.equal(t("async function a(base, other) { await fetch(`${base}/v1`, { headers: { ...nativelyIdentityHeaders(other) } }); }"), 1);
    assert.equal(t("const h = { 'x-natively-device': id };"), 1, 'by hand');
    for (const rel of Object.keys(HANDED_ON)) {
      assert.equal(inspect(rel, "async function a() { await fetch('https://api.openai.com/v1', { headers: { ...nativelyIdentityHeaders() } }); }").length, 1, `${rel}: handing the headers on does not excuse a third party in the same file`);
    }
  });
  test('started once at launch, whatever the Usage statistics switch says', () => {
    assert.match(read('electron/main.ts'), /try \{ require\('\.\/services\/nativelyIdentityWiring'\)\.startNativelyIdentity\(\); \}/);
    for (const f of ['nativelyIdentityWiring.ts', 'nativelyIdentity.ts', 'nativelyIdentityCore.mjs']) assert.doesNotMatch(read(`electron/services/${f}`), /telemetryEnabled|usageStatistics/);
  });
  test('the request capture of the E2E harness leaves them out, as it does the keys', () => {
    const omitted = /\/\^\((authorization\|[^)]*\([^)]*\)[^)]*)\)\$\/i/.exec(read('electron/llm/providerPayloadCapture.ts'))?.[1];
    for (const name of ['x-natively-key', 'x-trial-token', 'x-natively-device', 'x-natively-licence']) assert.match(name, new RegExp(`^(${omitted})$`, 'i'));
  });
  test('the relay gets them through its headers option', () => assert.match(read('electron/services/telemetry/desktopRelay.ts'), /headers: \(\) => nativelyIdentityHeaders\(endpoint\),/));
});
