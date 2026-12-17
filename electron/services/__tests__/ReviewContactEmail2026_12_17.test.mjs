// An optional contact email on the review (Task 4, proper logging, 2026-12-17).
//
// People who review the app with no Natively API key and no Pro licence can
// leave an email so Evin can reply. The address travels in the review request
// body as `contact_email` and nowhere else: not as the account `email`, not in a
// log line, a telemetry event or a local file.
//
// Runs the real ReviewService and the real identity-kind reader, bundled with
// esbuild against fakes for Electron, the credential store and the licence
// manager. No platform branch: the same code serves macOS and Windows; the
// licence manager's own platform work (hardware id) is behind its interface.
//
// Run: node --test electron/services/__tests__/ReviewContactEmail2026_12_17.test.mjs
import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import {
  normalizeContactEmail,
  contactEmailLooksWrong,
  contactEmailForSubmit,
} from '../../../src/lib/reviewContactEmail.mjs';
import { resolveReviewIdentityKind } from '../ReviewPromptLogic.ts';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const EMAIL = 'ada.lovelace@example.test';
const KEY = 'natively_sk_0123456789abcdef0123';
const PAYLOAD = { rating: 4, review_text: 'Good, but slow to start', app_version: '3.4.0', platform: 'windows', build_channel: 'stable' };

// ── The address itself ───────────────────────────────────────────────────────
describe('normalizeContactEmail', () => {
  test('trims, keeps a plausible address, drops the rest', () => {
    assert.equal(normalizeContactEmail(`  ${EMAIL}\n`), EMAIL);
    for (const v of ['', '   ', null, undefined, 42, {}, 'ada', 'ada@', '@example.test', 'ada@example', 'a b@example.test', 'a@@b.test', `${'x'.repeat(250)}@e.test`]) {
      assert.equal(normalizeContactEmail(v), null, String(v));
    }
  });
  test('the same line as the server: the longest it takes is 254 characters', () => {
    const local = 'x'.repeat(254 - '@e.test'.length);
    assert.equal(normalizeContactEmail(`${local}@e.test`), `${local}@e.test`);
    assert.equal(normalizeContactEmail(`${local}x@e.test`), null);
  });
  test('"looks wrong" is only for something typed that is not an address', () => {
    assert.equal(contactEmailLooksWrong(''), false);
    assert.equal(contactEmailLooksWrong('   '), false);
    assert.equal(contactEmailLooksWrong(EMAIL), false);
    assert.equal(contactEmailLooksWrong('ada'), true);
    assert.equal(contactEmailLooksWrong('ada@x'), true);
  });
  test('only a person with neither a key nor a licence sends one', () => {
    assert.equal(contactEmailForSubmit(EMAIL, 'none'), EMAIL);
    assert.equal(contactEmailForSubmit(`  ${EMAIL} `, 'none'), EMAIL);
    for (const kind of ['key', 'licence', null, undefined, 'other']) assert.equal(contactEmailForSubmit(EMAIL, kind), undefined, String(kind));
    assert.equal(contactEmailForSubmit('not an email', 'none'), undefined, 'a wrong address is left out, the review still goes');
    assert.equal(contactEmailForSubmit('', 'none'), undefined);
  });
});

// ── Key, licence or none ─────────────────────────────────────────────────────
describe('resolveReviewIdentityKind', () => {
  test('a Natively API key', () => {
    assert.equal(resolveReviewIdentityKind({ readApiKey: () => KEY, hasLicence: () => false }), 'key');
  });
  test('the key wins when there is a licence as well', () => {
    assert.equal(resolveReviewIdentityKind({ readApiKey: () => KEY, hasLicence: () => true }), 'key');
  });
  test('a stored Pro licence and no key', () => {
    assert.equal(resolveReviewIdentityKind({ readApiKey: () => null, hasLicence: () => true }), 'licence');
  });
  test('neither', () => {
    assert.equal(resolveReviewIdentityKind({ readApiKey: () => null, hasLicence: () => false }), 'none');
  });
  test('a key is not looked for twice, and the licence is not read when there is a key', () => {
    let reads = 0;
    resolveReviewIdentityKind({ readApiKey: () => KEY, hasLicence: () => { reads += 1; return false; } });
    assert.equal(reads, 0);
  });
  test('a read that fails is not "none": it throws, so the card stays without the field', () => {
    assert.throws(() => resolveReviewIdentityKind({ readApiKey: () => { throw new Error('store locked'); }, hasLicence: () => false }), /store locked/);
    assert.throws(() => resolveReviewIdentityKind({ readApiKey: () => null, hasLicence: () => { throw new Error('licence file'); } }), /licence file/);
  });
});

// ── The real service ─────────────────────────────────────────────────────────
const stub = (filter, contents) => ({ name: `stub ${filter}`, setup(b) {
  b.onResolve({ filter }, (a) => ({ path: a.path, namespace: `stub${filter}` }));
  b.onLoad({ filter: /.*/, namespace: `stub${filter}` }, () => ({ contents, loader: 'js' }));
} });
const T = 'globalThis.__reviewEmailTest';
const electronStub = stub(/^electron$/, `
  exports.app = { isPackaged: true, getPath: () => ${T}.userData, getVersion: () => '3.4.0', getAppPath: () => '.', isReady: () => true, on() {} };
  exports.BrowserWindow = { getAllWindows: () => [] };
  exports.ipcMain = { handle() {}, on() {} };
  exports.safeStorage = { isEncryptionAvailable: () => false };`);
const nativeStub = stub(/nativeModuleLoader$/, 'exports.loadNativeModule = () => null;');
const credentialsStub = stub(/\/CredentialsManager$/, `
  exports.CredentialsManager = { getInstance: () => ({
    getNativelyApiKey: () => { const s = ${T}.credentials; if (s instanceof Error) throw s; return s.key; },
    getTrialToken: () => null,
  }) };`);
const licenceStub = stub(/premium\/electron\/services\/LicenseManager$/, `
  if (${T}.licenceModuleMissing) { const e = new Error("Cannot find module 'LicenseManager'"); e.code = 'MODULE_NOT_FOUND'; throw e; }
  exports.LicenseManager = { getInstance: () => ({
    getLicenceForIdentity: () => ${T}.licence.identity ?? null,
    isPremium: () => { if (${T}.licence.throws) throw new Error('licence file unreadable'); return !!${T}.licence.premium; },
  }) };`);

let mod;
let cacheDir;
const calls = [];
const spies = [];
before(async () => {
  globalThis.__reviewEmailTest = { userData: fs.mkdtempSync(path.join(os.tmpdir(), 'review-email-')), credentials: { key: null }, licence: {} };
  const out = await build({
    stdin: { contents: `export { ReviewService, getReviewIdentityKind } from './electron/services/ReviewService';`, resolveDir: ROOT, loader: 'ts' },
    bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent',
    external: ['better-sqlite3', 'keytar', 'sqlite-vec', 'onnxruntime-node', 'sharp'],
    plugins: [electronStub, nativeStub, credentialsStub, licenceStub],
  });
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-email-bundle-'));
  const file = path.join(cacheDir, 'bundle.cjs');
  fs.writeFileSync(file, out.outputFiles[0].text);
  mod = require(file);
});
after(() => {
  fs.rmSync(cacheDir, { recursive: true, force: true });
  fs.rmSync(globalThis.__reviewEmailTest.userData, { recursive: true, force: true });
  delete globalThis.__reviewEmailTest;
});
beforeEach(() => {
  calls.length = 0;
  const state = globalThis.__reviewEmailTest;
  state.credentials = { key: null };
  state.licence = {};
  state.licenceModuleMissing = false;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null });
    return { ok: true, status: 200, json: async () => ({ ok: true, id: 'rev_1' }) };
  };
});

const submit = (over = {}) => mod.ReviewService.getInstance().submitReview(null, 'hw-0123456789', { ...PAYLOAD, ...over });
const posted = () => calls.find((c) => /\/api\/reviews$/.test(c.url))?.body;

describe('ReviewService.submitReview', () => {
  test('a set email goes as contact_email, trimmed, and never as email', async () => {
    const res = await submit({ contact_email: `  ${EMAIL} ` });
    assert.equal(res.ok, true);
    const body = posted();
    assert.equal(body.contact_email, EMAIL);
    assert.equal('email' in body, false);
    assert.equal(body.hardware_id, 'hw-0123456789');
    assert.equal(body.rating, 4);
  });
  test('an empty or whitespace email is left out of the request', async () => {
    for (const v of ['', '   ', '\n\t', null, undefined]) {
      calls.length = 0;
      await submit({ contact_email: v });
      const body = posted();
      assert.equal('contact_email' in body, false, JSON.stringify(v));
      assert.equal('email' in body, false);
    }
  });
  test('something that is not an address is left out, and the review still goes', async () => {
    const res = await submit({ contact_email: 'not an email' });
    assert.equal(res.ok, true);
    assert.equal(calls.length, 1);
    assert.equal('contact_email' in posted(), false);
  });
  test('an old caller that still passes email: null does not put an email key on the request', async () => {
    await submit({ email: null });
    assert.equal('email' in posted(), false);
  });
  test('an email handed in as `email` is not sent as the account email either', async () => {
    await submit({ email: EMAIL });
    const body = posted();
    assert.equal('email' in body, false);
    assert.equal('contact_email' in body, false);
  });
  test('without an email the request is what it was before, less the email key', async () => {
    await submit();
    assert.deepEqual(Object.keys(posted()).sort(), ['app_version', 'build_channel', 'hardware_id', 'platform', 'rating', 'review_text']);
  });
  test('the email is in no log line and no other request', async () => {
    const seen = [];
    const wrap = (name) => { const orig = console[name]; console[name] = (...a) => { seen.push(a.map(String).join(' ')); }; return () => { console[name] = orig; }; };
    const restore = ['log', 'info', 'warn', 'error', 'debug'].map(wrap);
    try {
      await submit({ contact_email: EMAIL });
      globalThis.fetch = async () => { throw new TypeError(`fetch failed for ${EMAIL}`); };
      mod.ReviewService.NETWORK_RETRY_MS = 0;
      const failed = await submit({ contact_email: EMAIL });
      assert.deepEqual(failed, { ok: false, error: 'network_error' });
    } finally { restore.forEach((r) => r()); }
    assert.deepEqual(seen.filter((l) => l.includes(EMAIL)), []);
    assert.equal(calls.filter((c) => c.body && JSON.stringify(c.body).includes(EMAIL)).length, 1, 'only the review request carries it');
  });
});

describe('getReviewIdentityKind: the stored key and licence the app already uses', () => {
  const state = () => globalThis.__reviewEmailTest;
  test('a stored Natively API key: key', () => {
    state().credentials = { key: KEY };
    assert.equal(mod.getReviewIdentityKind(), 'key');
  });
  test('a stored Dodo or Gumroad licence and no key: licence', () => {
    state().licence = { identity: { key: 'lk_test_0123456789ABCDEFabcdef', provider: 'dodo' } };
    assert.equal(mod.getReviewIdentityKind(), 'licence');
    state().licence = { identity: { key: 'A1B2C3D4-E5F6A7B8-C9D0E1F2-A3B4C5D6', provider: 'gumroad' } };
    assert.equal(mod.getReviewIdentityKind(), 'licence');
  });
  test('Pro by a licence the identity read does not name (an old licence file): licence', () => {
    state().licence = { premium: true };
    assert.equal(mod.getReviewIdentityKind(), 'licence');
  });
  test('neither: none', () => {
    assert.equal(mod.getReviewIdentityKind(), 'none');
  });
  test('a key that is not a Natively key does not count', () => {
    state().credentials = { key: 'sk-something-else' };
    assert.equal(mod.getReviewIdentityKind(), 'none');
  });
  test('a build without the premium folder has no licence: none, or key with a key', () => {
    state().licenceModuleMissing = true;
    assert.equal(mod.getReviewIdentityKind(), 'none');
    state().credentials = { key: KEY };
    assert.equal(mod.getReviewIdentityKind(), 'key');
  });
  test('a store that cannot be read throws, so the card does not guess "none"', () => {
    state().credentials = new Error('keychain locked');
    assert.throws(() => mod.getReviewIdentityKind(), /keychain locked/);
    state().credentials = { key: null };
    state().licence = { throws: true };
    assert.throws(() => mod.getReviewIdentityKind(), /licence file unreadable/);
  });
});

describe('the IPC and preload wiring (source)', () => {
  const ipc = read('electron/ipcHandlers.ts');
  const preload = read('electron/preload.ts');
  const types = read('src/types/electron.d.ts');
  const submitHandler = ipc.slice(ipc.indexOf("safeHandle('review:submit'"), ipc.indexOf("safeHandle('review:update-testimonial'"));
  test('review:get-identity-kind answers with the kind, and with null when it cannot tell', () => {
    const h = ipc.slice(ipc.indexOf("safeHandle('review:get-identity-kind'"), ipc.indexOf("safeHandle('review:get-identity-kind'") + 700);
    assert.match(h, /getReviewIdentityKind\(\)/);
    assert.match(h, /catch[\s\S]*return null/);
    assert.doesNotMatch(h, /console\.\w+\([^)]*(email|payload)/i);
  });
  test('review:submit sends contact_email, not email: null, and never logs the payload', () => {
    assert.match(submitHandler, /contact_email: normalizeContactEmail\(payload\?\.contactEmail\)/);
    assert.doesNotMatch(submitHandler, /email: null/);
    assert.doesNotMatch(submitHandler, /console\.\w+\([^)]*payload/);
    for (const line of submitHandler.split('\n').filter((l) => /console\./.test(l))) assert.doesNotMatch(line, /mail/i, line);
  });
  test('the bridge and its type carry both calls', () => {
    assert.match(preload, /reviewGetIdentityKind: \(\) => ipcRenderer\.invoke\('review:get-identity-kind'\)/);
    assert.match(preload, /reviewSubmit: \(payload: \{ rating: number; review_text: string \| null; contactEmail\?: string \}\)/);
    assert.match(types, /reviewGetIdentityKind: \(\) => Promise<'key' \| 'licence' \| 'none' \| null>/);
    assert.match(types, /reviewSubmit: \(payload: \{ rating: number; review_text: string \| null; contactEmail\?: string \}\)/);
  });
});
