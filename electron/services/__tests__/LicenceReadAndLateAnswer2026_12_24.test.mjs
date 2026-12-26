// electron/services/__tests__/LicenceReadAndLateAnswer2026_12_24.test.mjs
//
// Review 2026-12-24, two ways a paying user lost Pro:
//   1. ONE failed read of the licence file (locked by a virus scanner, keychain
//      not ready yet) was remembered as "no licence" until the app restarted,
//      and the server check then answered false without asking the server.
//   2. The seller's answer about an OLD licence was applied to whatever was on
//      disk when it came. A slow "inactive" for an ended plan deleted the
//      lifetime key the user had entered while it was out; a slow "valid" wrote
//      back a licence the user had just removed.
// Electron's storage, the native module, fetch and the clock are stand-ins, so
// nothing here depends on the operating system.

import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PREMIUM = path.resolve(HERE, '../../../dist-electron/premium/electron/services/LicenseManager.js');
const skip = !fs.existsSync(PREMIUM) && 'premium module not built';
const USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-licence-late-'));
const FILE = path.join(USER_DATA, 'license.enc');
const nativeStub = path.join(HERE, '__native_module_stub.cjs');

let LicenseManager, HWID, native, app;
/** 'ok' | 'locked' (reading throws) | 'keychain' (encryption not available yet) */
let storage = 'ok';
let reads = 0;
let answer;
let asked = 0;
const originalLoad = Module._load;
const originalFetch = globalThis.fetch;
const originalError = console.error;

before(async () => {
  if (skip) return;
  process.env.NATIVELY_TEST_USERDATA = USER_DATA;
  ({ HWID, control: native } = require(nativeStub));
  ({ app } = await import(pathToFileURL(path.join(HERE, '__electron_license_stub.mjs')).href));
  const safeStorage = {
    isEncryptionAvailable: () => storage !== 'keychain',
    encryptString: (s) => Buffer.from(`ENC:${s}`),
    decryptString: (b) => { reads++; if (storage === 'locked') throw new Error('EBUSY: resource busy or locked'); return b.toString().slice(4); },
  };
  Module._load = function (request, ...rest) {
    if (request === 'electron') return { app, safeStorage };
    if (String(request).endsWith('.node')) return require(nativeStub);
    return originalLoad.call(this, request, ...rest);
  };
  globalThis.fetch = async (url) => { asked++; const a = await answer(String(url)); return { status: a.status, ok: a.status < 300, json: async () => a.json }; };
  ({ LicenseManager } = require(PREMIUM));
});
after(() => {
  Module._load = originalLoad;
  globalThis.fetch = originalFetch;
  fs.rmSync(USER_DATA, { recursive: true, force: true });
});
beforeEach(() => {
  if (skip) return;
  storage = 'ok'; reads = 0; asked = 0;
  native.reset();
  fs.rmSync(FILE, { force: true });
  answer = async () => ACTIVE;
});

const ACTIVE = { status: 200, json: { ok: true, has_pro: true, plan: 'ultra', success: true, purchase: {} } };
const ENDED = { status: 403, json: { ok: false, error: 'subscription_inactive' } };
const HELD = { status: 403, json: { ok: false, error: 'account_suspended' } };
const write = (o) => fs.writeFileSync(FILE, `ENC:${JSON.stringify({ hwid: HWID, activatedAt: '2026-12-01T00:00:00.000Z', verifiedAt: new Date().toISOString(), ...o })}`);
const stored = () => (fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8').slice(4)) : null);
const fresh = () => { delete globalThis.__nativelyLicenseManagerV1__; LicenseManager.instance = undefined; return LicenseManager.getInstance(); };
const plan = { provider: 'natively_api', key: 'natively_sk_old', hwid: '', plan: 'ultra' };
const lifetime = { provider: 'gumroad', key: 'GUM-KEY' };
/** The seller answers only when told to. */
const slow = () => { let go; const gate = new Promise((r) => { go = r; }); let reached; const out = new Promise((r) => { reached = r; }); answer = async () => { reached(); return gate; }; return { out, reply: go }; };

for (const failure of ['locked', 'keychain']) {
  for (const licence of [plan, lifetime]) {
    test(`a licence file that cannot be read for a moment (${failure}, ${licence.provider}) locks Pro only for that moment`, { skip }, async () => {
      write(licence);
      storage = failure;
      const m = fresh();
      assert.equal(m.isPremium(), false);
      assert.equal(m.storedLicenceState(), 'unreadable');
      storage = 'ok';
      assert.equal(await m.isPremiumAsync('startup'), true, 'the check after launch asks the seller again');
      assert.equal(asked, 1);
      assert.equal(m.isPremium(), true);
    });
  }
}

test('nobody has to ask the server: the next look, half a minute later, finds the licence', { skip }, () => {
  write(lifetime);
  storage = 'locked';
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  console.error = () => {};
  try {
    const m = fresh();
    assert.equal(m.isPremium(), false);
    for (let i = 0; i < 50; i++) m.isPremium();
    assert.equal(reads, 1, 'not read again on every use');
    mock.timers.tick(30_000);
    assert.equal(m.isPremium(), false, 'still locked');
    storage = 'ok';
    assert.equal(m.isPremium(), false);
    mock.timers.tick(30_000);
    assert.equal(m.isPremium(), true);
    const n = reads;
    mock.timers.tick(3_600_000);
    m.isPremium();
    assert.equal(reads, n, 'a good answer is kept, as before');
  } finally { mock.timers.reset(); console.error = originalError; }
});

test('a check that cannot read the file does not take away what this session already knows', { skip }, async () => {
  write(lifetime);
  const m = fresh();
  assert.equal(m.isPremium(), true);
  storage = 'locked';
  assert.equal(await m.isPremiumAsync(), true);
  storage = 'ok';
  assert.equal(await m.isPremiumAsync(), true);
  fs.rmSync(FILE);
  assert.equal(await m.isPremiumAsync(), false, 'a file that is gone is still no licence');
});

test('a licence the seller has withdrawn stays locked, also when its file cannot be changed or removed', { skip }, async () => {
  write(plan);
  const m = fresh();
  assert.equal(m.isPremium(), true);
  answer = async () => ENDED;
  const unlink = fs.unlinkSync;
  fs.unlinkSync = () => { throw new Error('EPERM'); };
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  console.error = () => {};
  try {
    assert.equal(await m.isPremiumAsync(), false);
    mock.timers.tick(3_600_000);
    assert.equal(m.isPremium(), false, 'the answer is not worked out again from the file');
    assert.equal(m.getLicenseDetails().isPremium, false);
  } finally { fs.unlinkSync = unlink; mock.timers.reset(); console.error = originalError; }
});

for (const [name, late] of [['the plan has ended', ENDED], ['the plan is on a payment hold', HELD]]) {
  test(`a lifetime key entered while the old plan is being checked survives the answer that ${name}`, { skip }, async () => {
    write(plan);
    const m = fresh();
    m.isPremium();
    const seller = slow();
    const check = m.isPremiumAsync();
    await seller.out;
    assert.equal((await m.storeLicense('NEW-LIFETIME-KEY', 'dodo', 'lki_new', undefined, { replacePerpetual: true, origin: 'user' })).success, true);
    seller.reply(late);
    assert.equal(await check, true);
    assert.equal(m.isPremium(), true);
    assert.equal(stored().key, 'NEW-LIFETIME-KEY');
    assert.equal(stored().revokedAt, undefined);
    assert.equal(fresh().isPremium(), true, 'also after a restart');
  });
}

test('a licence removed while it is being checked does not come back', { skip }, async () => {
  write({ ...lifetime, verifiedAt: '2026-12-20T00:00:00.000Z' });
  const m = fresh();
  m.isPremium();
  const seller = slow();
  const check = m.isPremiumAsync();
  await seller.out;
  await m.deactivate();
  seller.reply(ACTIVE);
  assert.equal(await check, false);
  assert.equal(stored(), null);
  assert.equal(m.isPremium(), false);
});

test('nothing changed meanwhile: the answers do what they always did', { skip }, async () => {
  write(plan);
  answer = async () => HELD;
  let m = fresh();
  assert.equal(await m.isPremiumAsync(), false);
  assert.ok(stored().revokedAt);
  answer = async () => ACTIVE;
  assert.equal(await m.isPremiumAsync(), true);
  assert.equal(stored().revokedAt, undefined);
  answer = async () => ENDED;
  assert.equal(await m.isPremiumAsync(), false);
  assert.equal(stored(), null);
});

for (const [name, late] of [['the plan has ended', ENDED], ['the plan is on a payment hold', HELD]]) {
  test(`a late answer (${name}) leaves the new licence alone, also while its file cannot be read (2026-12-27)`, { skip }, async () => {
    write(plan);
    const m = fresh();
    const { out, reply } = slow();
    const check = m.isPremiumAsync();
    await out;
    assert.equal((await m.storeLicense('GUM-KEY', 'gumroad', undefined, undefined, { replacePerpetual: true, origin: 'user' })).success, true);
    storage = 'locked';   // a virus scanner holds the new file
    console.error = () => {};
    try { reply(late); assert.equal(await check, true); } finally { console.error = originalError; storage = 'ok'; }
    assert.equal(stored()?.key, 'GUM-KEY');
    assert.equal(stored()?.revokedAt, undefined);
    assert.equal(fresh().isPremium(), true, 'after a restart too');
  });
}
