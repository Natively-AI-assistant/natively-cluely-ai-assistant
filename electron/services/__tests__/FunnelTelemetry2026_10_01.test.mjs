// electron/services/FunnelTelemetry.ts, EXECUTED out of the compiled bundle:
// when it is on and when it is off, what it reports for itself, and what it
// sends where.
//
// The switches are the part that matters most. A development or agent launch
// must never report to production, and a user who turned telemetry off must
// not have a single event recorded. The one exception: a checkout link always
// carries the install id and goes through heynatively.com/checkout (purchase
// evidence, 2026-12-20).
//
// Each case loads a FRESH copy of the bundle against its own user-data
// directory, so the singletons inside (settings, install id, queue) start
// clean. Nothing reaches a network: fetch is a stub.
//
// Run via: npm run build:electron && node --test electron/services/__tests__/FunnelTelemetry2026_10_01.test.mjs
import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const COMPILED = path.join(ROOT, 'dist-electron/electron/services/FunnelTelemetry.js');
const HAVE_BUILD = fs.existsSync(COMPILED);
const PRO_LINK = 'https://checkout.dodopayments.com/buy/pdt_0NcM6Aw0IWdspbsgUeCLA';
const ENV_KEYS = ['NATIVELY_FUNNEL_ENDPOINT', 'NATIVELY_FUNNEL_ENABLED', 'NATIVELY_API_URL'];

const origLoad = Module._load;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const origFetch = globalThis.fetch;

/** Load a fresh FunnelTelemetry against a fresh user-data directory. */
function load({ packaged = true, settings, env = {}, state } = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'funnel-telemetry-'));
  // A folder of that name: there, and not readable, on every system.
  if (settings === 'unreadable') fs.mkdirSync(path.join(userData, 'settings.json'));
  else if (settings) fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify(settings));
  if (state) fs.writeFileSync(path.join(userData, 'funnel_state.json'), JSON.stringify(state));
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, env);
  const noop = () => {};
  const fakeElectron = {
    app: {
      getPath: () => userData, getAppPath: () => ROOT, isPackaged: packaged,
      getVersion: () => '9.9.9-test', getName: () => 'natively',
      on: noop, once: noop, off: noop, removeAllListeners: noop,
      whenReady: () => Promise.resolve(), isReady: () => true,
    },
    safeStorage: { isEncryptionAvailable: () => false },
    BrowserWindow: { getAllWindows: () => [] }, ipcMain: { handle: noop, on: noop },
    shell: {}, dialog: {}, nativeTheme: { on: noop }, screen: { on: noop },
  };
  Module._load = function patched(request, ...rest) {
    if (request === 'electron') return fakeElectron;
    return origLoad.call(this, request, ...rest);
  };
  delete require.cache[COMPILED];
  // SettingsManager anchors its instance on globalThis so every bundle in a
  // process shares one. A fresh case needs a fresh one, read from ITS settings file.
  delete globalThis.__nativelySettingsManagerV1__;
  const { FunnelTelemetry } = require(COMPILED);
  const ft = FunnelTelemetry.getInstance();
  const posts = [];
  // The registration a real server would do: a challenge (easy here), then a
  // token for a solved one. `server` lets a case change how the server answers.
  const registrations = [];
  const server = { funnelStatus: 200, tokens: 0 };
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    const body = JSON.parse(init.body);
    if (u.endsWith('/challenge')) {
      registrations.push({ url: u, body, headers: init.headers });
      return { ok: true, status: 200, json: async () => ({ ok: true, challenge: `fic1.test${registrations.length}.sig`, difficulty: 6 }) };
    }
    if (u.endsWith('/register')) {
      registrations.push({ url: u, body, headers: init.headers });
      server.tokens++;
      return { ok: true, status: 200, json: async () => ({ ok: true, install_token: `fit1.token${server.tokens}.sig` }) };
    }
    posts.push({ url: u, headers: init.headers, events: body.events });
    if (server.funnelStatus !== 200) return { ok: false, status: server.funnelStatus, json: async () => ({ ok: false, error: 'install_token_invalid' }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, rejected_ids: [] }) };
  };
  const read = (name) => { try { return JSON.parse(fs.readFileSync(path.join(userData, name), 'utf8')); } catch { return null; } };
  return {
    ft, userData, posts, registrations, server,
    queue: () => read('funnel_queue.json')?.events ?? [],
    state: () => read('funnel_state.json'),
    installId: () => { try { return fs.readFileSync(path.join(userData, 'install_id.txt'), 'utf8').trim(); } catch { return null; } },
  };
}

// A tagged checkout link goes to Dodo by way of heynatively.com/checkout,
// which adds the affiliate referral (checkoutLinks.mjs viaWebsiteCheckout).
// Returns the Dodo link it carries.
const throughWebsite = (opened) => {
  const hop = new URL(opened);
  assert.equal(hop.origin + hop.pathname, 'https://heynatively.com/checkout');
  const to = new URL(hop.searchParams.get('to'));
  assert.equal(to.origin + to.pathname, PRO_LINK);
  return to;
};

const SNAPSHOT = { entitlement: 'byok', hasOwnAi: true, hasApiKey: false, hasPro: false, meetingAi: 'own' };

describe('FunnelTelemetry', { skip: HAVE_BUILD ? false : 'run `npm run build:electron` first' }, () => {
  afterEach(() => {
    Module._load = origLoad;
    globalThis.fetch = origFetch;
    for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
  });

  // ── The switches ───────────────────────────────────────────────────────────

  // Checkout links are the exception to the switches (2026-12-20, Evin): they
  // always go by way of heynatively.com/checkout with the install id on them,
  // so a purchase can be tied to this install if it is disputed. Recording a
  // checkout_opened event stays gated.
  test('an unpackaged build records nothing and sends nothing; its checkout link is still tagged and routed', async () => {
    const h = load({ packaged: false });
    assert.equal(h.ft.isEnabled(), false);
    assert.equal(h.ft.track('app_first_run'), 'disabled');
    const tagged = h.ft.tagOutgoingUrl(PRO_LINK, 'trial_card');
    assert.deepEqual([tagged.checkout, tagged.surface], [true, 'trial_card']);
    assert.equal(throughWebsite(tagged.url).searchParams.get('metadata_install_id'), h.installId());
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    h.ft.meetingStarted();
    h.ft.meetingEnded();
    await h.ft.tick();
    assert.equal(h.posts.length, 0);
    assert.deepEqual(h.queue(), []);
    assert.equal(h.state(), null, 'not even the local state file is written');
  });

  test('a packaged build is on, and reports to production', async () => {
    const h = load({ packaged: true });
    assert.equal(h.ft.isEnabled(), true);
    assert.equal(h.ft.track('trial_expired'), 'queued');
    await h.ft.tick();
    assert.equal(h.posts[0].url, 'https://api.natively.software/v1/telemetry/funnel');
    assert.deepEqual(h.registrations.map((r) => r.url), ['https://api.natively.software/v1/telemetry/challenge', 'https://api.natively.software/v1/telemetry/register']);
    assert.deepEqual(Object.keys(h.posts[0].headers), ['Content-Type', 'x-install-token'], 'no key and no trial token: this install has neither');
  });

  test('telemetry turned off in settings: off, in a packaged build too', async () => {
    const h = load({ packaged: true, settings: { telemetryEnabled: false } });
    assert.equal(h.ft.isEnabled(), false);
    assert.equal(h.ft.track('trial_expired'), 'disabled');
    const tagged = h.ft.tagOutgoingUrl(PRO_LINK, 'trial_card');
    assert.equal(tagged.checkout, true);
    assert.equal(throughWebsite(tagged.url).searchParams.get('metadata_install_id'), h.installId(), 'the checkout link carries the install id whatever Usage statistics says');
    await h.ft.tick();
    assert.equal(h.posts.length, 0);
  });

  test('settings that cannot be read may say "off": nothing is counted or sent (2026-12-25)', async () => {
    // Another program holds settings.json while the app starts: the app ran on its
    // defaults, and for this one switch that is "on".
    const h = load({ packaged: true, settings: 'unreadable' });
    assert.equal(h.ft.isEnabled(), false);
    assert.equal(h.ft.track('trial_expired'), 'disabled');
    await h.ft.tick();
    assert.equal(h.posts.length + h.registrations.length, 0);
    assert.equal(h.state(), null);
  });

  test('telemetry explicitly on in settings is on', () => {
    assert.equal(load({ packaged: true, settings: { telemetryEnabled: true } }).ft.isEnabled(), true);
  });

  test('NATIVELY_FUNNEL_ENABLED=0 turns it off; a dev endpoint turns it on in an unpackaged build, pointed at that endpoint', async () => {
    assert.equal(load({ packaged: true, env: { NATIVELY_FUNNEL_ENABLED: '0' } }).ft.isEnabled(), false);
    const h = load({ packaged: false, env: { NATIVELY_FUNNEL_ENDPOINT: 'http://127.0.0.1:4010/funnel' } });
    assert.equal(h.ft.isEnabled(), true);
    h.ft.track('trial_expired');
    await h.ft.tick();
    assert.equal(h.posts[0].url, 'http://127.0.0.1:4010/funnel', 'a dev launch never posts to production');
    assert.deepEqual(h.registrations.map((r) => r.url), ['http://127.0.0.1:4010/challenge', 'http://127.0.0.1:4010/register'], 'and registers with the same dev server');
    assert.equal(load({ packaged: false, env: { NATIVELY_FUNNEL_ENDPOINT: 'javascript:alert(1)' } }).ft.isEnabled(), false);
  });

  // ── What it reports for itself ─────────────────────────────────────────────

  test('a new install reports its first run once and one snapshot per day', async () => {
    const h = load({ packaged: true });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    await h.ft.tick();
    const sent = h.posts.flatMap((p) => p.events);
    assert.deepEqual(sent.map((e) => e.event_type), ['app_first_run', 'app_active_day']);
    assert.deepEqual(sent[1].props, { days_since_install: 0, has_own_ai: true, has_api_key: false, has_pro: false, meetings_total: 0, surface: 'overlay' });
    for (const e of sent) {
      assert.equal(e.install_id, h.installId());
      assert.equal(e.entitlement, 'byok');
      assert.equal(e.platform, process.platform);
      assert.equal(e.app_version, '9.9.9-test');
    }
    assert.equal(h.state().firstRunSent, true);
    assert.equal(h.state().newInstall, true);

    await h.ft.tick();
    await h.ft.tick();
    assert.equal(h.posts.flatMap((p) => p.events).length, 2, 'later ticks the same day add nothing');
  });

  test('an install that already reported is never a first run again', async () => {
    const h = load({ packaged: true, state: { firstRunSent: true, lastActiveDay: '2020-01-01', meetings: 7 } });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    await h.ft.tick();
    const sent = h.posts.flatMap((p) => p.events);
    assert.deepEqual(sent.map((e) => e.event_type), ['app_active_day']);
    assert.equal(sent[0].props.meetings_total, 7);
  });

  test('the daily snapshot waits for the resolver instead of reporting a guess', async () => {
    const h = load({ packaged: true, state: { firstRunSent: true } });
    await h.ft.tick();
    assert.equal(h.posts.length, 0);
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    await h.ft.tick();
    assert.deepEqual(h.posts.flatMap((p) => p.events).map((e) => e.event_type), ['app_active_day']);
  });

  test('a resolver that throws costs the entitlement, not the event', () => {
    const h = load({ packaged: true });
    h.ft.setSnapshotResolver(() => { throw new Error('credentials unreadable'); });
    assert.equal(h.ft.track('trial_expired'), 'queued');
    assert.equal(h.queue()[0].entitlement, 'none');
  });

  test('meetings: the first one on a new install is marked first, and its length is whole minutes', async () => {
    const h = load({ packaged: true });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    await h.ft.tick(); // decides this is a new install
    h.ft.meetingStarted();
    h.ft.meetingEnded();
    h.ft.meetingEnded(); // a second end with no start reports nothing
    await new Promise((r) => setTimeout(r, 2100));
    h.ft.meetingStarted();
    const events = h.queue().map((e) => [e.event_type, e.props]);
    assert.deepEqual(events, [
      ['meeting_started', { first: true, ai: 'own', surface: 'overlay' }],
      ['meeting_ended', { minutes: 0, first: true, surface: 'overlay', notepad_open: false, notes_typed: false, asks: 0, recipes: 0, transcripts: 0 }],
      ['meeting_started', { first: false, ai: 'own', surface: 'overlay' }],
    ]);
    assert.equal(h.state().meetings, 2);
  });

  test('a Resume (2026-11-02) is reported as one, never first, and not counted as another meeting', async () => {
    const h = load({ packaged: true });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    await h.ft.tick(); // a new install
    h.ft.meetingStarted(0, 'notepad', true, true); // the very first start is a resume
    h.ft.meetingEnded();
    h.ft.meetingStarted(0, 'notepad');               // then a new meeting
    h.ft.meetingEnded();
    const events = h.queue().map((e) => [e.event_type, e.props]);
    assert.deepEqual(events, [
      ['meeting_started', { first: false, ai: 'own', surface: 'notepad', resumed: true }],
      ['meeting_ended', { minutes: 0, first: false, resumed: true, surface: 'notepad', notepad_open: true, notes_typed: false, asks: 0, recipes: 0, transcripts: 0 }],
      ['meeting_started', { first: true, ai: 'own', surface: 'notepad' }],
      ['meeting_ended', { minutes: 0, first: true, surface: 'notepad', notepad_open: true, notes_typed: false, asks: 0, recipes: 0, transcripts: 0 }],
    ], 'resumed only on the resume, so other meetings send what they always did');
    assert.equal(h.state().meetings, 1, 'the resume continued a meeting; only the new one counts');
  });

  test('an install that upgraded into this code never has a "first" meeting', () => {
    const h = load({ packaged: true, state: { firstRunSent: true, lastActiveDay: '', meetings: 0 } });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    h.ft.meetingStarted();
    assert.deepEqual(h.queue()[0].props, { first: false, ai: 'own', surface: 'overlay' });
  });

  test('a key entry carries how long ago the trial started and the own-keys exit happened', () => {
    const h = load({ packaged: true });
    h.ft.keyEntered('api_key', 'invalid');
    assert.deepEqual(h.queue().at(-1).props, { kind: 'api_key', result: 'invalid' }, 'no ages when neither ever happened');
    h.ft.trialStarted();
    h.ft.byokExited();
    h.ft.keyEntered('api_key', 'ok');
    assert.deepEqual(h.queue().at(-1).props, { kind: 'api_key', result: 'ok', mins_since_trial_start: 0, mins_since_byok_exit: 0 });
    h.ft.keyEntered('pro_licence', 'ok');
    assert.equal(h.queue().at(-1).props.kind, 'pro_licence');
  });

  test('a checkout link is tagged with this install; other links and odd surfaces are handled', () => {
    const h = load({ packaged: true });
    const tagged = h.ft.tagOutgoingUrl(PRO_LINK, 'quota_banner');
    const url = throughWebsite(tagged.url);
    assert.equal(url.searchParams.get('metadata_install_id'), h.installId());
    assert.equal(url.searchParams.get('metadata_surface'), 'quota_banner');
    assert.deepEqual([tagged.checkout, tagged.product, tagged.surface], [true, 'api_pro', 'quota_banner']);
    assert.equal(h.ft.tagOutgoingUrl(PRO_LINK, 'Bad Surface!').surface, 'other');
    assert.deepEqual(h.ft.tagOutgoingUrl('https://natively.software/', 'other'), { url: 'https://natively.software/', checkout: false, product: null, surface: 'other' });
  });

  // ── Links that leave by window.open / target="_blank" ─────────────────────

  test('a checkout link opened outside the IPC still leaves tagged, and is counted', async () => {
    const h = load({ packaged: true, state: { firstRunSent: true } });
    const openedUrls = [];
    const ok = await h.ft.openOutgoing(PRO_LINK, 'other', async (u) => { openedUrls.push(u); });
    assert.equal(ok, true);
    const url = throughWebsite(openedUrls[0]);
    assert.equal(url.searchParams.get('metadata_install_id'), h.installId());
    assert.equal(url.searchParams.get('metadata_surface'), 'other');
    assert.equal(url.searchParams.get('metadata_product'), 'api_pro');
    const e = h.queue().at(-1);
    assert.equal(e.event_type, 'checkout_opened');
    assert.deepEqual(e.props, { product: 'api_pro', surface: 'other', opened: true });
  });

  test('any other link opens unchanged and is not an event', async () => {
    const h = load({ packaged: true, state: { firstRunSent: true } });
    const openedUrls = [];
    for (const link of ['https://natively.software/pricing?x=1', 'https://github.com/evinjohnn/natively']) {
      assert.equal(await h.ft.openOutgoing(link, 'other', async (u) => { openedUrls.push(u); }), true);
    }
    assert.deepEqual(openedUrls, ['https://natively.software/pricing?x=1', 'https://github.com/evinjohnn/natively']);
    assert.ok(!h.queue().some((e) => e.event_type === 'checkout_opened'));
  });

  test('a link that could not be opened is reported as not opened, and nothing throws', async () => {
    const h = load({ packaged: true, state: { firstRunSent: true } });
    const ok = await h.ft.openOutgoing(PRO_LINK, 'other', async () => { throw new Error('no browser'); });
    assert.equal(ok, false);
    assert.deepEqual(h.queue().at(-1).props, { product: 'api_pro', surface: 'other', opened: false });
    assert.equal(await h.ft.openOutgoing('https://natively.software/', 'other', async () => { throw new Error('no browser'); }), false);
  });

  test('with Usage statistics off the checkout link still leaves tagged and routed, and nothing is recorded', async () => {
    const h = load({ packaged: true, settings: { telemetryEnabled: false } });
    const openedUrls = [];
    assert.equal(await h.ft.openOutgoing(PRO_LINK, 'other', async (u) => { openedUrls.push(u); }), true);
    assert.equal(openedUrls.length, 1);
    assert.equal(throughWebsite(openedUrls[0]).searchParams.get('metadata_install_id'), h.installId());
    assert.deepEqual(h.queue(), [], 'no checkout_opened event');
  });

  test('the window-open handler sends https links through that opener, on every window', () => {
    const src = fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8');
    const a = src.indexOf("app.on('web-contents-created'");
    // The hook's whole body: since 2026-12-02 the window-open handler and the
    // will-navigate guard both hand links to one sendLinkOutside below them.
    const block = src.slice(a, src.indexOf("app.on('browser-window-created'", a));
    // Before it only the app's own small windows (2026-12-29): a one-time name, about:blank, never a link.
    assert.match(block, /setWindowOpenHandler\(\(details\) => \{[\s\S]{0,400}if \(small\) return small;\s*sendLinkOutside\(details\.url, 'window\.open'\);\s*return \{ action: 'deny' \};/);
    assert.match(block, /event\.preventDefault\(\);\s*sendLinkOutside\(url, 'navigation'\);/);
    assert.match(block, /if \(shouldOpenExternally\(url\)\) \{/);
    assert.match(block, /funnelTelemetry\.openOutgoing\(url, 'other', open\)/);
    assert.match(block, /const open = \(target: string\) => shell\.openExternal\(target\);/);
    assert.match(block, /handled \?\? open\(url\)/, 'if the service cannot be loaded the link still opens');
    assert.ok(!/process\.platform/.test(block), 'the same on macOS and Windows');
    assert.equal((block.match(/shell\.openExternal\(/g) || []).length, 1, 'no second, untagged way out');
  });

  // ── Who it says this is ────────────────────────────────────────────────────

  const HWID = 'a3f1c2d4e5b60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const KEY = 'natively_sk_' + 'k'.repeat(40);
  const TOKEN = 'natively_trial_eyJpZCI6IngifQ.c2lnbmF0dXJl';

  test('events carry the device id, and requests carry the trial token and key as headers', async () => {
    const h = load({ packaged: true });
    h.ft.setIdentityResolver(() => ({ deviceId: HWID, trialToken: TOKEN, apiKey: KEY }));
    h.ft.track('trial_expired');
    assert.equal(h.queue()[0].device_id, HWID);
    const onDisk = fs.readFileSync(path.join(h.userData, 'funnel_queue.json'), 'utf8');
    assert.ok(!onDisk.includes(KEY) && !onDisk.includes(TOKEN), 'credentials are never written to the queue file');
    await h.ft.tick();
    assert.deepEqual(h.posts[0].headers, { 'Content-Type': 'application/json', 'x-trial-token': TOKEN, 'x-natively-key': KEY, 'x-install-token': 'fit1.token1.sig' });
    for (const r of h.registrations) assert.deepEqual(r.headers, { 'Content-Type': 'application/json' }, 'registering sends no key, no trial token and no device id');
  });

  test('an install with no device id and no credentials still reports, as itself', async () => {
    const h = load({ packaged: true });
    h.ft.setIdentityResolver(() => ({}));
    h.ft.track('trial_expired');
    assert.equal('device_id' in h.queue()[0], false);
    await h.ft.tick();
    assert.deepEqual(Object.keys(h.posts[0].headers), ['Content-Type', 'x-install-token']);
  });

  test('an identity resolver that throws costs the identity, not the event', async () => {
    const h = load({ packaged: true });
    h.ft.setIdentityResolver(() => { throw new Error('credential store locked'); });
    assert.equal(h.ft.track('trial_expired'), 'queued');
    await h.ft.tick();
    assert.equal(h.posts.length, 1);
  });

  test('with Usage statistics off, neither the device id nor a credential is sent anywhere', async () => {
    const h = load({ packaged: true, settings: { telemetryEnabled: false } });
    h.ft.setIdentityResolver(() => ({ deviceId: HWID, trialToken: TOKEN, apiKey: KEY }));
    h.ft.track('trial_expired');
    assert.equal(h.ft.featureUsed('answer'), 'disabled');
    await h.ft.tick();
    assert.equal(h.posts.length, 0);
    assert.equal(h.registrations.length, 0, 'not even a registration challenge is asked for');
    assert.deepEqual(h.queue(), []);
  });

  test('a feature is reported once per local day, and again the next day', () => {
    const h = load({ packaged: true, state: { firstRunSent: true, featuresDay: '2020-01-01', featuresUsed: ['answer'] } });
    assert.equal(h.ft.featureUsed('answer'), 'queued', 'a list from another day does not count');
    assert.equal(h.ft.featureUsed('answer'), 'duplicate');
    assert.equal(h.ft.featureUsed('recap'), 'queued');
    assert.equal(h.ft.featureUsed('not_a_feature'), 'invalid');
    assert.deepEqual(h.queue().map((e) => e.props.feature), ['answer', 'recap']);
    assert.deepEqual(h.state().featuresUsed, ['answer', 'recap']);
  });

  test('a meeting reports how many answers it produced, as a count', () => {
    const h = load({ packaged: true });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    h.ft.meetingStarted(3);          // three answers already in the log from before
    h.ft.meetingEnded(7);
    assert.equal(h.queue().at(-1).props.answers, 4);
    return new Promise((r) => setTimeout(r, 2100)).then(() => {
      h.ft.meetingStarted(7);
      h.ft.meetingEnded(2);          // the log was cleared when the meeting started
      assert.equal(h.queue().at(-1).props.answers, 2);
      h.ft.meetingStarted(0);
      h.ft.meetingEnded();           // no count available: the field is left out, not guessed
      assert.equal('answers' in h.queue().at(-1).props, false);
    });
  });

  // ── The notepad (2026-11-01) ───────────────────────────────────────────────

  test('a notepad meeting says so, and its end carries what was done in the notepad, as counts', () => {
    const h = load({ packaged: true, state: { firstRunSent: true } });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    h.ft.meetingStarted(0, 'notepad');
    h.ft.notepadUsed('notes_typed');
    h.ft.notepadUsed('notes_typed');           // every keystroke: still one yes
    h.ft.notepadUsed('ask');
    h.ft.notepadUsed('ask');
    h.ft.notepadUsed('recipe', { recipe: 'what-did-i-miss' });
    h.ft.meetingEnded(0);
    const started = h.queue().find((e) => e.event_type === 'meeting_started');
    const ended = h.queue().find((e) => e.event_type === 'meeting_ended');
    assert.equal(started.props.surface, 'notepad');
    assert.deepEqual(ended.props, { minutes: 0, first: false, answers: 0, surface: 'notepad', notepad_open: true, notes_typed: true, asks: 2, recipes: 1, transcripts: 0 });
    // Once per action, recipe and phase a day; the recipe goes as its id with "_".
    const used = h.queue().filter((e) => e.event_type === 'notepad_used').map((e) => e.props);
    assert.deepEqual(used, [
      { action: 'notes_typed', phase: 'live' },
      { action: 'ask', phase: 'live' },
      { action: 'recipe', phase: 'live', recipe: 'what_did_i_miss' },
    ]);
  });

  test('an overlay meeting with the notepad opened partway counts it as open', () => {
    const h = load({ packaged: true, state: { firstRunSent: true } });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    h.ft.meetingStarted(0, 'overlay', false);
    h.ft.notepadUsed('opened');
    h.ft.meetingEnded(0);
    const ended = h.queue().find((e) => e.event_type === 'meeting_ended');
    assert.equal(ended.props.surface, 'overlay');
    assert.equal(ended.props.notepad_open, true);
    assert.equal(ended.props.asks, 0);
  });

  // ── Auto Answer (2026-12-09) ───────────────────────────────────────────────

  test('meeting_ended carries Auto Answer counts for every install, and none when Auto Answer judged nothing', () => {
    const h = load({ packaged: true, state: { firstRunSent: true } });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    h.ft.autoAnswerEvent({ name: 'auto_answer_candidate', questionId: 'before' }, { mode: 'general', model: 'int8' }); // no meeting: nothing counts
    h.ft.meetingStarted(0);
    h.ft.autoAnswerEvent({ name: 'auto_answer_candidate', questionId: 'q1' }, { mode: 'technical-interview', model: 'q4' });
    h.ft.autoAnswerDecided({ decisionMode: 'on', decisionBackend: 'local', decisionAction: 'answer', escalated: false });
    h.ft.autoAnswerEvent({ name: 'auto_answer_decision', questionId: 'q1', action: 'auto' });
    h.ft.autoAnswerShown();
    h.ft.autoAnswerEvent({ name: 'auto_answer_feedback', questionId: 'q1', feedback: 'kept' });
    h.ft.autoAnswerEvent({ name: 'auto_answer_candidate', questionId: 'q2' }, { mode: 'technical-interview', model: 'q4' });
    h.ft.autoAnswerDecided({ decisionMode: 'on', decisionBackend: 'local', decisionAction: 'escalate', escalated: true });
    h.ft.autoAnswerEvent({ name: 'auto_answer_judged', questionId: 'q2', judgeOutcome: 'timeout' });
    h.ft.autoAnswerManualPress(false); // Auto Answer turned off: not a miss
    h.ft.autoAnswerManualPress(true);  // more than 20 s after q1's answer? no: inside it, so not a miss either
    h.ft.meetingEnded(1);
    const ended = h.queue().filter((e) => e.event_type === 'meeting_ended').at(-1);
    assert.deepEqual(
      Object.fromEntries(Object.entries(ended.props).filter(([k]) => k.startsWith('aa_'))),
      { aa_mode: 'technical_interview', aa_model: 'q4', aa_candidates: 2, aa_answers: 1, aa_shown: 1, aa_kept: 1, aa_superseded: 0, aa_replaced: 0, aa_missed: 0, aa_judge_failed: 1, aa_on_device_answer: 1, aa_on_device_quiet: 0, aa_escalated: 1 },
    );
    // The next meeting starts from zero; without Auto Answer it sends no aa_ field at all.
    h.ft.meetingStarted(0);
    h.ft.meetingEnded(1);
    const next = h.queue().filter((e) => e.event_type === 'meeting_ended').at(-1);
    assert.equal(Object.keys(next.props).some((k) => k.startsWith('aa_')), false);
  });

  test('notepad_used: unknown actions and recipes are refused; after Stop it is the ended phase; a switch reports only a change', () => {
    const h = load({ packaged: true, state: { firstRunSent: true } });
    assert.equal(h.ft.notepadUsed('typed_a_secret'), 'invalid');
    assert.equal(h.ft.notepadUsed('recipe', { recipe: 'not-a-recipe' }), 'invalid');
    assert.equal(h.ft.notepadUsed('notes_copied', { phase: 'ended' }), 'queued');
    assert.equal(h.ft.notepadUsed('notes_copied', { phase: 'ended' }), 'duplicate');
    assert.equal(h.ft.notepadUsed('opened'), 'queued', 'no meeting running: the idle phase');
    assert.equal(h.ft.meetingSurfaceSet('overlay', 'overlay'), 'duplicate');
    assert.equal(h.ft.meetingSurfaceSet('overlay', 'notepad'), 'queued');
    const rows = h.queue().map((e) => [e.event_type, e.props]);
    assert.deepEqual(rows, [
      ['notepad_used', { action: 'notes_copied', phase: 'ended' }],
      ['notepad_used', { action: 'opened', phase: 'idle' }],
      ['meeting_surface_set', { to: 'notepad' }],
    ]);
  });

  test('notepad_used is off with Usage statistics off, and in an unpackaged build', () => {
    assert.equal(load({ packaged: true, settings: { telemetryEnabled: false } }).ft.notepadUsed('opened'), 'disabled');
    assert.equal(load({ packaged: false }).ft.notepadUsed('opened'), 'disabled');
  });

  test('the daily snapshot says what a meeting opens on this install', async () => {
    const h = load({ packaged: true, settings: { meetingSurface: 'notepad' } });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    await h.ft.tick();
    const day = h.posts.flatMap((p) => p.events).find((e) => e.event_type === 'app_active_day');
    assert.equal(day.props.surface, 'notepad');
  });

  // ── Registering the install ────────────────────────────────────────────────

  test('an install registers once, keeps its token on disk, and does not register again', async () => {
    const h = load({ packaged: true });
    h.ft.track('trial_expired');
    await h.ft.tick();
    assert.equal(h.registrations.length, 2, 'one challenge, one register');
    assert.deepEqual(h.registrations[0].body, { install_id: h.installId() });
    assert.match(String(h.registrations[1].body.solution), /^[0-9]+$/);
    assert.deepEqual(h.state().tokens, { [h.installId()]: 'fit1.token1.sig' });
    await new Promise((r) => setTimeout(r, 2100));
    h.ft.track('trial_expired');
    await h.ft.tick();
    assert.equal(h.registrations.length, 2, 'the second delivery reused the token');
    assert.equal(h.posts.length, 2);
    assert.equal(h.posts[1].headers['x-install-token'], 'fit1.token1.sig');
  });

  test('a token stored by an earlier launch is used without registering', async () => {
    const first = load({ packaged: true });
    first.ft.track('trial_expired');
    await first.ft.tick();
    const id = first.installId();
    // A new process, the same user-data: only the files carry over.
    const state = first.state();
    const h = load({ packaged: true, state });
    fs.writeFileSync(path.join(h.userData, 'install_id.txt'), id);
    h.ft.track('trial_expired');
    await h.ft.tick();
    assert.equal(h.registrations.length, 0);
    assert.equal(h.posts[0].headers['x-install-token'], 'fit1.token1.sig');
  });

  test('during a meeting the install does not register and nothing is sent; afterwards it does both', async () => {
    const h = load({ packaged: true, state: { firstRunSent: true, lastActiveDay: '2099-01-01' } });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    h.ft.meetingStarted(0);
    await h.ft.tick();
    assert.equal(h.registrations.length, 0, 'the puzzle never runs during a meeting');
    assert.equal(h.posts.length, 0);
    assert.ok(h.queue().length >= 1, 'the events wait');
    h.ft.meetingEnded(0);
    await h.ft.tick();
    assert.equal(h.registrations.length, 2);
    assert.equal(h.posts.length, 1);
    assert.deepEqual(h.queue(), []);
  });

  test('a token the server refuses is forgotten; the events are kept and go out with a new one', async () => {
    const h = load({ packaged: true, state: { firstRunSent: true } });
    h.ft.track('trial_expired');
    h.server.funnelStatus = 401;
    await h.ft.tick();
    assert.equal(h.posts.length, 1);
    assert.equal(h.queue().length, 1, 'a 401 never costs an event');
    assert.deepEqual(h.state().tokens, {}, 'the refused token is gone');
    h.server.funnelStatus = 200;
    // Step past the delivery backoff by rewriting the stored retry time.
    const q = JSON.parse(fs.readFileSync(path.join(h.userData, 'funnel_queue.json'), 'utf8'));
    assert.ok(q.nextAttemptAt > Date.now());
    return new Promise((resolve) => setTimeout(resolve, 10)).then(async () => {
      // A fresh process is the simplest way to be past the backoff with the same files.
      const again = load({ packaged: true, state: h.state() });
      fs.writeFileSync(path.join(again.userData, 'install_id.txt'), h.installId());
      fs.writeFileSync(path.join(again.userData, 'funnel_queue.json'), JSON.stringify({ ...q, attempt: 0, nextAttemptAt: 0 }));
      await again.ft.tick();
      assert.equal(again.registrations.length, 2, 'it registered again');
      assert.equal(again.posts.length, 1);
      assert.equal(again.posts[0].headers['x-install-token'], 'fit1.token1.sig');
      assert.deepEqual(again.queue(), []);
    });
  });

  test('the first tick is held back from launch, and the solver never uses a worker thread', () => {
    const src = fs.readFileSync(path.join(ROOT, 'electron/services/FunnelTelemetry.ts'), 'utf8');
    assert.match(src, /const FIRST_TICK_MS = 30_000;/);
    assert.match(src, /const first = setTimeout\(\(\) => \{ void this\.tick\(\); \}, FIRST_TICK_MS\);/);
    assert.match(src, /yieldFn: \(\) => new Promise<void>\(\(resolve\) => \{ setImmediate\(resolve\); \}\),/);
    // A meeting holds the puzzle back, unless a crash report waits (2026-12-07): then it rests between slices.
    assert.match(src, /shouldPause: \(\) => this\.meetingStartedAt !== null && !this\.crashReportWaiting,/);
    assert.match(src, /restMs: \(\) => \(this\.meetingStartedAt !== null \? INSTALL_MEETING_REST_MS : 0\),/);
    assert.ok(!/worker_threads|new Worker\(/.test(src));
  });

  test('the queue and state files live in the user-data directory and nowhere else', () => {
    const h = load({ packaged: true });
    h.ft.trialStarted();
    h.ft.track('trial_expired');
    const files = fs.readdirSync(h.userData).filter((f) => f.startsWith('funnel_'));
    assert.deepEqual(files.sort(), ['funnel_queue.json', 'funnel_state.json']);
  });

  // ── What to answer presses (2026-11-19) ────────────────────────────────────
  // "No answer and no failure" in ~20% of meetings with a press: each press is
  // now counted by what it gave, and a press still running at the end says so.

  test('meeting_ended counts presses by what they gave, and a press still running as waiting', () => {
    const h = load({ packaged: true, state: { firstRunSent: true } });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    const t0 = Date.now();
    h.ft.meetingStarted(0, 'overlay');
    h.ft.answerPressStarted()('answered');
    h.ft.answerPressStarted()('empty');
    h.ft.answerPressStarted()('message');
    const fail = h.ft.answerPressStarted(); fail('failed'); fail('answered'); // a second call changes nothing
    h.ft.answerPressStarted(t0 - 42_000);          // never finishes before the end
    h.ft.meetingEnded(1);
    const ended = h.queue().find((e) => e.event_type === 'meeting_ended');
    assert.equal(ended.props.presses, 5);
    assert.equal(ended.props.presses_answered, 1);
    assert.equal(ended.props.presses_empty, 1);
    assert.equal(ended.props.presses_message, 1);
    assert.equal(ended.props.presses_failed, 1);
    assert.equal(ended.props.presses_waiting, 1);
    assert.ok(ended.props.wait_secs >= 42 && ended.props.wait_secs < 60, `wait_secs ${ended.props.wait_secs}`);
  });

  test('a meeting with no press keeps its old shape; a press outside a meeting or finishing after it counts nowhere', () => {
    const h = load({ packaged: true, state: { firstRunSent: true } });
    h.ft.setSnapshotResolver(() => SNAPSHOT);
    h.ft.answerPressStarted()('answered');           // no meeting
    h.ft.meetingStarted(0, 'overlay');
    const late = h.ft.answerPressStarted();
    h.ft.meetingEnded(0);
    h.ft.meetingStarted(0, 'overlay');
    late('answered');                                // finished in the next meeting
    h.ft.meetingEnded(0);
    const ended = h.queue().filter((e) => e.event_type === 'meeting_ended');
    assert.equal(ended[0].props.presses, 1);
    assert.equal(ended[0].props.presses_waiting, 1);
    assert.equal('presses' in ended[1].props, false, 'the second meeting had no press of its own');
  });
});
