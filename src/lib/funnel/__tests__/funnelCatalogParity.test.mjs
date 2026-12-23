// The funnel catalogue exists twice: here, and in natively-api
// (lib/funnelCatalog.js). The server refuses an event it does not know and the
// app then drops it for good, so the two must say the same thing. These tests
// are what notices when they stop.
//
// Also pins the catalogue to the app's own lists (the cards, the checkout
// products) so adding a card or a product without telling the funnel fails
// here rather than silently reporting nothing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as client from '../funnelCatalog.mjs';
import { CARDS, OUTCOMES } from '../../cards/cardPolicy.mjs';
import { CHECKOUT_PRODUCT_BY_DODO_ID } from '../checkoutLinks.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');

/**
 * natively-api is a submodule. It is present in a normal checkout; in a git
 * worktree the directory is empty, so fall back to the main checkout's copy
 * (found through the shared git directory).
 */
function findServerCatalog() {
  const rel = path.join('natively-api', 'lib', 'funnelCatalog.js');
  const local = path.join(ROOT, rel);
  if (fs.existsSync(local)) return local;
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const main = path.join(path.dirname(common), rel);
    if (fs.existsSync(main)) return main;
  } catch { /* not a git checkout */ }
  return null;
}

const SERVER_PATH = findServerCatalog();

// The text with LF endings: natively-api has no .gitattributes, so with
// core.autocrlf=true (the Windows default) it checks out CRLF while the app's
// copy stays LF, and identical files compared unequal (2026-12-03).
const readLf = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const skip = SERVER_PATH ? false : 'natively-api/lib/funnelCatalog.js not found (submodule not checked out)';

test('the app and the server export the same catalogue', { skip }, async () => {
  const server = await import(pathToFileURL(SERVER_PATH).href);
  for (const name of ['FUNNEL_CATALOG', 'ENTITLEMENTS', 'CHECKOUT_PRODUCTS', 'SURFACES', 'CARD_IDS', 'CARD_OUTCOMES', 'FUNNEL_EVENT_NAMES', 'FUNNEL_INT_MAX']) {
    assert.deepEqual(client[name], server[name], `${name} differs between src/lib/funnel/funnelCatalog.mjs and natively-api/lib/funnelCatalog.js`);
  }
});

test('below the header the two files are the same text', { skip }, () => {
  const marker = '/** What the install can do right now';
  const body = (file) => { const t = readLf(file); const i = t.indexOf(marker); assert.ok(i > 0, `${file} lost its marker`); return t.slice(i); };
  assert.equal(body(path.join(HERE, '..', 'funnelCatalog.mjs')), body(SERVER_PATH));
});

test('both validators give the same verdict on the same input', { skip }, async () => {
  const server = await import(pathToFileURL(SERVER_PATH).href);
  const cases = [
    ['checkout_opened', { product: 'api_pro', surface: 'trial_card', opened: true }],
    ['checkout_opened', { product: 'nope' }],
    ['card', { id: 'trial_promo', outcome: 'acted' }],
    ['card', { id: 'trial_promo', outcome: 'clicked' }],
    ['key_entered', { kind: 'api_key', result: 'ok', mins_since_byok_exit: 3 }],
    ['meeting_ended', { minutes: -1 }],
    ['unknown', {}],
    ['app_first_run', undefined],
  ];
  for (const [name, props] of cases) {
    assert.deepEqual(client.checkFunnelProps(name, props), server.checkFunnelProps(name, props), `${name} ${JSON.stringify(props)}`);
  }
});

test('every card the app can raise is in the catalogue, with every outcome', () => {
  assert.deepEqual([...client.CARD_IDS].sort(), Object.keys(CARDS).sort(),
    'a card was added to or removed from cardPolicy.mjs: update CARD_IDS in BOTH catalogue files, server first');
  assert.deepEqual([...client.CARD_OUTCOMES], [...OUTCOMES]);
});

test('every product a checkout link can name is in the catalogue', () => {
  assert.deepEqual([...new Set(Object.values(CHECKOUT_PRODUCT_BY_DODO_ID))].sort(), [...client.CHECKOUT_PRODUCTS].sort());
});

test('every property rule is an enum, int or bool: no field can hold free text', () => {
  for (const [name, spec] of Object.entries(client.FUNNEL_CATALOG)) {
    for (const [key, rule] of Object.entries(spec)) {
      const ok = rule === 'int' || rule === 'bool' || (Array.isArray(rule) && rule.every((v) => /^[a-z0-9_]{1,40}$/.test(v)));
      assert.ok(ok, `${name}.${key}`);
    }
  }
});

// ── The envelope ─────────────────────────────────────────────────────────────
//
// The catalogue agreeing is not the whole contract: the server also checks the
// envelope (ids, timestamps, version, platform). So every event type is built
// by the REAL client and handed to the REAL server validator.

test('every event the client can build is accepted by the server validator, on both platforms', { skip }, async () => {
  const { createFunnelClient } = await import('../funnelClient.mjs');
  const server = await import(pathToFileURL(path.join(path.dirname(SERVER_PATH), 'funnel.js')).href);
  const sample = (rule) => (rule === 'int' ? 7 : rule === 'bool' ? true : rule[0]);
  for (const platform of ['darwin', 'win32']) {
    let file = null;
    let n = 0;
    let now = Date.parse('2026-10-01T12:00:00Z');
    const c = createFunnelClient({
      load: () => file, save: (t) => { file = t; return true; },
      fetchImpl: async () => ({}), endpoint: 'x', now: () => now,
      newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
      installId: () => '3F2B8C1E-9A4D-4E6F-8B2A-1C3D5E7F9A0B',
      appVersion: () => '2.9.2-beta.1+build.7', platform,
      appSessionId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
      isEnabled: () => true, getEntitlement: () => 'trial_expired',
    });
    for (const [name, spec] of Object.entries(client.FUNNEL_CATALOG)) {
      now += 5000;
      const props = Object.fromEntries(Object.entries(spec).map(([k, rule]) => [k, sample(rule)]));
      assert.equal(c.track(name, props), 'queued', name);
    }
    const events = JSON.parse(file).events;
    assert.equal(events.length, client.FUNNEL_EVENT_NAMES.length);
    // Judged at the moment the client built them: the server refuses an event
    // that claims a time outside its window, and "now" must not be the wall clock.
    const verdict = server.validateFunnelBatch({ events }, now);
    assert.equal(verdict.ok, true);
    assert.deepEqual(verdict.rejected, [], `the server refused events a ${platform} client built`);
    assert.equal(verdict.rows.length, events.length);
    for (const row of verdict.rows) {
      assert.equal(row.source, 'client');
      assert.equal(row.platform, platform);
      assert.equal(row.install_id, '3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b');
    }
  }
});

test('the app drops an event before the server would refuse it for age', { skip }, async () => {
  const { FUNNEL_MAX_AGE_MS, FUNNEL_BATCH } = await import('../funnelClient.mjs');
  const server = await import(pathToFileURL(path.join(path.dirname(SERVER_PATH), 'funnel.js')).href);
  // Otherwise an event the app still believes is worth sending would be
  // rejected, and dropped, for being exactly as old as the app allows.
  assert.ok(FUNNEL_MAX_AGE_MS < server.MAX_FUNNEL_EVENT_AGE_MS);
  assert.ok(FUNNEL_BATCH <= server.MAX_FUNNEL_EVENTS_PER_REQUEST, 'one client batch must fit one server request');
});

test('one client batch fits inside an install\'s daily allowance on the server', { skip }, async () => {
  const { FUNNEL_BATCH } = await import('../funnelClient.mjs');
  const guard = await import(pathToFileURL(path.join(path.dirname(SERVER_PATH), 'funnelGuard.js')).href);
  assert.ok(FUNNEL_BATCH <= guard.FUNNEL_LIMIT_DEFAULTS.eventsPerInstallPerDay);
});

test('every request the client builds passes the server\'s one-install rule, even from a mixed queue', { skip }, async () => {
  const { createFunnelClient } = await import('../funnelClient.mjs');
  const server = await import(pathToFileURL(path.join(path.dirname(SERVER_PATH), 'funnel.js')).href);
  const ids = ['3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'];
  let file = null; let n = 0; let turn = 0;
  let now = Date.parse('2026-10-01T12:00:00Z');
  const verdicts = [];
  const c = createFunnelClient({
    load: () => file, save: (t) => { file = t; return true; },
    fetchImpl: async (_url, init) => { verdicts.push(server.validateFunnelBatch(JSON.parse(init.body), now)); return { ok: true, status: 200, json: async () => ({ ok: true }) }; },
    endpoint: 'x', now: () => now, newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    installId: () => ids[turn++ % ids.length], appVersion: () => '2.9.2', platform: 'win32', isEnabled: () => true,
  });
  for (let i = 0; i < 9; i++) { now += 3000; assert.equal(c.track('trial_expired'), 'queued'); }
  for (let i = 0; i < 5 && c.pending(); i++) await c.dispatchOnce();
  assert.equal(c.pending(), 0);
  assert.equal(verdicts.length, 3, 'one request per install id');
  for (const v of verdicts) assert.deepEqual([v.ok, v.rows.length, v.rejected.length], [true, 3, 0]);
});

test('the checkout parameters the app adds are the ones the server reads', { skip }, async () => {
  const { tagCheckoutUrl } = await import('../checkoutLinks.mjs');
  const server = await import(pathToFileURL(path.join(path.dirname(SERVER_PATH), 'funnel.js')).href);
  const install = '3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b';
  const url = new URL(tagCheckoutUrl('https://checkout.dodopayments.com/buy/pdt_0NcM7JElX4Af6LNVFS1Yf', { installId: install, surface: 'modes_settings' }).url);
  // Dodo's documentation does not say whether `metadata_` is kept on the way
  // back, so the server must read the same three values either way.
  const kept = Object.fromEntries(url.searchParams);
  const stripped = Object.fromEntries([...url.searchParams].map(([k, v]) => [k.replace(/^metadata_/, ''), v]));
  for (const metadata of [kept, stripped]) {
    assert.deepEqual(server.readCheckoutAttribution(metadata), { install_id: install, surface: 'modes_settings', product: 'api_max' });
  }
});

// ── Identity ─────────────────────────────────────────────────────────────────

test('the device ids the app sends are the ones the server keeps', { skip }, async () => {
  const { createFunnelClient } = await import('../funnelClient.mjs');
  const server = await import(pathToFileURL(path.join(path.dirname(SERVER_PATH), 'funnel.js')).href);
  const now = Date.parse('2026-10-01T12:00:00Z');
  const samples = [
    'a3f1c2d4e5b60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90', // what the native module returns
    'ABCDEF12-3456-7890-ABCD-EF1234567890', 'unavailable', 'short', '', undefined,
  ];
  for (const device of samples) {
    let file = null; let n = 0;
    const c = createFunnelClient({
      load: () => file, save: (t) => { file = t; return true; }, fetchImpl: async () => ({}), endpoint: 'x', now: () => now,
      newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
      installId: () => '3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b', appVersion: () => '2.9.2', platform: 'win32',
      isEnabled: () => true, deviceId: () => device,
    });
    c.track('app_first_run');
    const [event] = JSON.parse(file).events;
    const row = server.validateFunnelEvent(event, now).row;
    assert.equal(row.device_id, event.device_id ?? null, `client and server disagree about ${String(device)}`);
    assert.equal(server.isDeviceId(device), 'device_id' in event, `client sent/omitted ${String(device)} but the server rule differs`);
  }
});

test('the identity headers the app sends are the ones the server reads', { skip }, async () => {
  const { funnelIdentityHeaders } = await import('../funnelClient.mjs');
  const { identityHeaders, licenceHash } = await import('../../../../electron/services/nativelyIdentityCore.mjs');
  const { createFunnelIdentity } = await import(pathToFileURL(path.join(path.dirname(SERVER_PATH), 'funnelIdentity.js')).href);
  const key = 'natively_sk_' + 'k'.repeat(40);
  const token = 'natively_trial_eyJpZCI6IngifQ.c2ln';
  const TRIAL = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  const LICENSE = '9b2f6c1e-3d4a-4b5c-8d6e-7f8091a2b3c4';
  const PRO = '4d7a1b2c-5e6f-4a8b-9c0d-1e2f3a4b5c6d';
  const asked = [];
  const identity = createFunnelIdentity({
    supabase: { from: () => ({ select: () => ({ eq: (_k, v) => ({ limit: async () => { asked.push(v); return { data: v === key ? [{ id: LICENSE }] : [], error: null }; } }) }) }) },
    parseTrialToken: (t) => (t === token ? { id: TRIAL } : null),
    fingerprint: (k) => `fp${k.length}`,
    licenceIdentity: { resolve: async (hash) => (hash === licenceHash('PRO-KEY') ? PRO : null) },
  });
  assert.deepEqual(await identity.resolve(funnelIdentityHeaders({ trialToken: token, apiKey: key })), { trialId: TRIAL, licenseId: LICENSE, proLicenceId: null, verified: true });
  // A Pro licence goes beside them, hashed (nativelyIdentityCore.mjs, server 2026-12-17).
  assert.deepEqual(await identity.resolve(identityHeaders({ licenceKey: 'PRO-KEY', provider: 'dodo' })), { trialId: null, licenseId: null, proLicenceId: PRO, verified: true });
  // The sentinel: the app sends no key header, so the server looks nothing up.
  asked.length = 0;
  assert.deepEqual(await identity.resolve(funnelIdentityHeaders({ apiKey: '__trial__' })), { trialId: null, licenseId: null, proLicenceId: null, verified: false });
  assert.deepEqual(asked, []);
});

test('every feature the analytics service can report is a feature the catalogue allows', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/lib/analytics/analytics.service.ts'), 'utf8');
  const allowed = client.FUNNEL_CATALOG.feature_used.feature;
  const union = src.match(/type FunnelFeature =([\s\S]*?);/)[1].match(/'([a-z_]+)'/g).map((q) => q.slice(1, -1));
  assert.deepEqual([...union].sort(), [...allowed].sort(), 'FunnelFeature in analytics.service.ts and feature_used.feature in the catalogue must list the same features');
  for (const f of src.matchAll(/reportFeatureUsed\('([a-z_]+)'\)/g)) assert.ok(allowed.includes(f[1]), `${f[1]} is reported but not in the catalogue`);
});

// ── Registration: the puzzle, the challenge, the token ───────────────────────

const serverFile = (name) => path.join(path.dirname(SERVER_PATH), name);

test('the puzzle is defined by the same text in the app and on the server', { skip }, () => {
  const marker = '/** What gets hashed. */';
  const body = (file) => { const t = readLf(file); const i = t.indexOf(marker); assert.ok(i > 0, `${file} lost its marker`); return t.slice(i); };
  assert.equal(body(path.join(HERE, '..', 'funnelPow.mjs')), body(serverFile('funnelPow.js')));
});

test('the app will take on every difficulty the server asks a first install for, and the server never asks beyond its ceiling', { skip }, async () => {
  const { INSTALL_MAX_BITS } = await import('../funnelInstall.mjs');
  const server = await import(pathToFileURL(serverFile('funnelInstall.js')).href);
  const pow = await import(pathToFileURL(serverFile('funnelPow.js')).href);
  assert.ok(server.challengeBits(0) <= INSTALL_MAX_BITS, 'a first install must always be able to register');
  assert.ok(server.challengeBits(3) <= INSTALL_MAX_BITS, 'so must a handful behind one address');
  assert.ok(server.challengeBits(1000) <= pow.POW_MAX_BITS);
  assert.ok(INSTALL_MAX_BITS <= pow.POW_MAX_BITS);
});

test('a real install registers with the real server and its events are accepted, on both platforms', { skip }, async () => {
  const { createHash } = await import('node:crypto');
  const { createFunnelClient } = await import('../funnelClient.mjs');
  const { createInstallRegistrar } = await import('../funnelInstall.mjs');
  const install = await import(pathToFileURL(serverFile('funnelInstall.js')).href);
  const guardLib = await import(pathToFileURL(serverFile('funnelGuard.js')).href);
  const funnel = await import(pathToFileURL(serverFile('funnel.js')).href);
  const INSTALL_ID = '3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b';

  for (const platform of ['darwin', 'win32']) {
    let now = Date.parse('2026-10-01T12:00:00Z');
    // The server, as server.js wires it, with a low base so the test is quick.
    const limits = { ...install.INSTALL_DEFAULTS, baseBits: 10 };
    const srv = install.createFunnelInstall({ secret: 'parity-test-secret-0123456789abcdef', now: () => now, limits });
    const guard = guardLib.createFunnelGuard({ now: () => now, salt: 's' });
    const seen = [];
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body);
      const json = (status, obj) => ({ ok: status >= 200 && status < 300, status, json: async () => obj });
      if (url.endsWith('/challenge')) {
        const turn = guard.nextChallenge('203.0.113.7');
        const c = srv.issueChallenge(body.install_id, install.challengeBits(turn.asked, limits));
        return json(200, { ok: true, challenge: c.challenge, difficulty: c.difficulty, expires_at: c.expires_at });
      }
      if (url.endsWith('/register')) {
        const r = srv.register(body);
        return r.ok ? json(200, { ok: true, install_token: r.install_token }) : json(422, { ok: false, error: r.error });
      }
      const parsed = funnel.validateFunnelBatch(body, now);
      const reg = srv.verifyToken(init.headers['x-install-token'], parsed.rows[0]?.install_id);
      seen.push({ parsed, reg });
      return reg.ok ? json(200, { ok: true, rejected_ids: [] }) : json(401, { ok: false, error: reg.error });
    };

    const tokens = {};
    const registrar = createInstallRegistrar({
      fetchImpl, challengeEndpoint: 'https://x.test/v1/telemetry/challenge', registerEndpoint: 'https://x.test/v1/telemetry/register',
      sha256: (input) => createHash('sha256').update(input).digest(),
      now: () => now, yieldFn: async () => {}, sleep: async () => {}, isEnabled: () => true,
      loadToken: (id) => tokens[id], saveToken: (id, t) => { tokens[id] = t; }, clearToken: (id) => { delete tokens[id]; },
    });
    let file = null; let n = 0;
    const c = createFunnelClient({
      load: () => file, save: (t) => { file = t; return true; }, fetchImpl, endpoint: 'https://x.test/v1/telemetry/funnel', now: () => now,
      newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
      installId: () => INSTALL_ID, appVersion: () => '2.9.2', platform, isEnabled: () => true,
      ensureInstallToken: (id) => registrar.ensureToken(id), invalidateInstallToken: (id) => registrar.invalidate(id),
    });

    c.track('app_first_run');
    now += 3000; c.track('trial_expired');
    const sent = await c.dispatchOnce();
    assert.equal(sent.delivered, 2, platform);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].reg.ok, true, 'the server accepted the token the app obtained');
    assert.equal(seen[0].parsed.rows.length, 2);
    assert.equal(seen[0].parsed.rows[0].platform, platform);

    // A token the server no longer accepts (its key changed): the app keeps its
    // events, registers again, and delivers.
    tokens[INSTALL_ID] = 'fit1.e30.forged';
    now += 3000; c.track('trial_expired');
    const refused = await c.dispatchOnce();
    assert.equal(refused.failed, 'http_401');
    assert.equal(c.pending(), 1);
    now = JSON.parse(file).nextAttemptAt;
    assert.equal((await c.dispatchOnce()).delivered, 1);
    assert.equal(c.pending(), 0);
    assert.equal(guard.stats().refused.challenges, 0);
  }
});

test('a token for one install is refused for another by the real server', { skip }, async () => {
  const { createHash } = await import('node:crypto');
  const { solvePow } = await import('../funnelInstall.mjs');
  const install = await import(pathToFileURL(serverFile('funnelInstall.js')).href);
  const srv = install.createFunnelInstall({ secret: 'parity-test-secret-0123456789abcdef', now: () => 1_800_000_000_000 });
  const ch = srv.issueChallenge('3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b', 10);
  const solved = await solvePow({ challenge: ch.challenge, bits: ch.difficulty, sha256: (i) => createHash('sha256').update(i).digest(), now: () => 0, yieldFn: async () => {}, sleep: async () => {} });
  const token = srv.register({ challenge: ch.challenge, solution: solved.solution }).install_token;
  assert.equal(srv.verifyToken(token, '3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b').ok, true);
  assert.equal(srv.verifyToken(token, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb').error, 'install_token_mismatch');
});

test('every notepad recipe is in the catalogue (ids with "-" as "_")', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron/llm/noteRecipes.ts'), 'utf8');
  const start = src.indexOf('export const NOTE_RECIPES');
  const ids = [...src.slice(start).matchAll(/\bid: '([a-z0-9-]+)'/g)].map((m) => m[1].replace(/-/g, '_'));
  assert.deepEqual([...client.NOTE_RECIPE_IDS].sort(), ids.sort(),
    'a recipe was added to or removed from noteRecipes.ts: update NOTE_RECIPE_IDS in BOTH catalogue files, server first');
});
