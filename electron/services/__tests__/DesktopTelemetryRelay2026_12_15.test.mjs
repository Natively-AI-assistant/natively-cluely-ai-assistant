// The desktop telemetry relay (2026-12-15): installed copies send their
// TelemetryService records to our own server, which forwards them to Axiom /
// Sentry / PostHog with its keys. The app holds no telemetry key.
//
// The queue (desktopRelayCore.mjs) runs here with fakes, then end to end
// against the real server validator and forwarder (natively-api
// lib/desktopTelemetry.js) when that checkout is present.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDesktopRelay, mainErrorProps } from '../telemetry/desktopRelayCore.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const INSTALL = '3f1c2a9e-1111-4222-8333-444455556666';

function harness({ statuses = [], token = 'fit1.tok.sig', installId = INSTALL, enabled = () => true, config = {}, throwFetch = false } = {}) {
  const posts = [];
  const invalidated = [];
  const timers = [];
  let t = Date.parse('2026-12-15T03:00:00Z');
  const relay = createDesktopRelay({
    endpoint: 'https://api.example/v1/telemetry/desktop',
    appVersion: '3.3.2', platform: 'win32',
    isEnabled: enabled,
    getInstallId: () => installId,
    getToken: async () => token,
    invalidateToken: (id) => { invalidated.push(id); },
    now: () => t,
    setTimer: (fn, ms) => { const h = { fn, ms }; timers.push(h); return h; },
    clearTimer: (h) => { const i = timers.indexOf(h); if (i >= 0) timers.splice(i, 1); },
    fetchImpl: async (url, init) => {
      if (throwFetch) throw new Error('offline');
      posts.push({ url, init, body: JSON.parse(init.body) });
      const status = statuses.length ? statuses.shift() : 200;
      return { status, headers: { get: (h) => (h === 'retry-after' ? '120' : null) } };
    },
    config,
  });
  return { relay, posts, timers, invalidated, advance: (ms) => { t += ms; } };
}
const rec = (name = 'stt_error', extra = {}) => ({ name, timestamp: new Date('2026-12-15T02:59:00Z').toISOString(), status: 'error', properties: { kind: 'auth' }, ...extra });

describe('desktopRelayCore', () => {
  test('a batch goes to our server with the install token and nothing else that authenticates', async () => {
    const h = harness();
    h.relay.enqueue(rec()); h.relay.enqueue(rec('app_start'));
    assert.equal(h.timers.length, 1, 'one flush scheduled');
    assert.equal(await h.relay.flush(), 'sent');
    assert.equal(h.posts.length, 1);
    const p = h.posts[0];
    assert.equal(p.url, 'https://api.example/v1/telemetry/desktop');
    assert.deepEqual(Object.keys(p.init.headers).sort(), ['Content-Type', 'X-Install-Token']);
    assert.equal(p.init.headers['X-Install-Token'], 'fit1.tok.sig');
    assert.equal(p.body.install_id, INSTALL);
    assert.equal(p.body.platform, 'win32');
    assert.equal(p.body.events.length, 2);
    assert.equal(h.relay.size(), 0);
  });

  test('a full batch is sent at once; later records wait for the timer', () => {
    const h = harness({ config: { batchSize: 3 } });
    h.relay.enqueue(rec()); h.relay.enqueue(rec());
    assert.equal(h.timers.at(-1).ms, 30_000);
    h.relay.enqueue(rec());
    assert.equal(h.timers.at(-1).ms, 0, 'a full batch flushes now');
  });

  test('stop() is final: no flush, no timer, and the queue is still there to save', async () => {
    const h = harness();
    h.relay.enqueue(rec());
    h.relay.stop();
    assert.equal(h.timers.length, 0);
    assert.equal(await h.relay.flush(), 'stopped');
    h.relay.enqueue(rec('app_start'));
    assert.equal(h.timers.length, 0, 'enqueue after stop schedules nothing');
    assert.equal(h.posts.length, 0);
    assert.equal(h.relay.snapshot().length, 2);
  });

  test('a 401 forgets the install token, so the next try registers again; a 5xx does not', async () => {
    const h = harness({ statuses: [401, 200] });
    h.relay.enqueue(rec());
    assert.equal(await h.relay.flush(), 'kept');
    assert.deepEqual(h.invalidated, [INSTALL]);
    assert.equal(await h.relay.flush(), 'sent');
    const h2 = harness({ statuses: [503] });
    h2.relay.enqueue(rec());
    await h2.relay.flush();
    assert.deepEqual(h2.invalidated, []);
  });

  test('401, 5xx and network errors keep the batch and try again, at most 3 times', async () => {
    const h = harness({ statuses: [401, 503, 500] });
    h.relay.enqueue(rec());
    assert.equal(await h.relay.flush(), 'kept');
    assert.equal(await h.relay.flush(), 'kept');
    assert.equal(h.relay.size(), 1);
    assert.equal(await h.relay.flush(), 'gave_up');
    assert.equal(h.relay.size(), 0);
    const off = harness({ throwFetch: true });
    off.relay.enqueue(rec());
    assert.equal(await off.relay.flush(), 'kept', 'offline never throws');
  });

  test('a batch the server can never take (400/413) is dropped; 429 pauses for Retry-After', async () => {
    const h = harness({ statuses: [400] });
    h.relay.enqueue(rec());
    assert.equal(await h.relay.flush(), 'refused');
    assert.equal(h.relay.size(), 0);
    const p = harness({ statuses: [429, 200] });
    p.relay.enqueue(rec());
    assert.equal(await p.relay.flush(), 'paused');
    assert.equal(await p.relay.flush(), 'paused', 'still inside Retry-After');
    p.advance(121_000);
    assert.equal(await p.relay.flush(), 'sent');
  });

  test('no install id or no token yet: the records wait; Usage statistics off: nothing is kept or sent', async () => {
    const h = harness({ token: null });
    h.relay.enqueue(rec());
    assert.equal(await h.relay.flush(), 'no_token');
    assert.equal(h.relay.size(), 1);
    assert.equal(h.posts.length, 0);
    let on = true;
    const d = harness({ enabled: () => on });
    d.relay.enqueue(rec());
    on = false;
    d.relay.enqueue(rec());
    assert.equal(await d.relay.flush(), 'disabled');
    assert.equal(d.relay.size(), 0);
    assert.equal(d.posts.length, 0);
  });

  test('a full queue drops its oldest records, never grows without bound', () => {
    const h = harness({ config: { maxQueue: 5, batchSize: 100 } });
    for (let i = 0; i < 12; i++) h.relay.enqueue(rec('app_start', { properties: { i } }));
    assert.equal(h.relay.size(), 5);
    assert.equal(h.relay.stats().dropped, 7);
  });

  test('mainErrorProps: type, code and bundle frames, no message, on macOS and Windows paths', () => {
    const mac = Object.assign(new Error('ENOENT: open /Users/jo/Library/x.json'), { code: 'ENOENT' });
    mac.stack = 'Error: x\n    at f (/Applications/Natively.app/Contents/Resources/app.asar/dist-electron/main.js:1234:56)\n    at g (node:internal/fs:1:1)';
    assert.deepEqual(mainErrorProps('unhandled_rejection', mac), { kind: 'unhandled_rejection', error_type: 'Error', code: 'ENOENT', frames: 'main.js:1234' });
    const win = new TypeError('Cannot read properties of undefined (reading "text")');
    win.stack = 'TypeError: x\n    at a (C:\\Program Files\\Natively\\resources\\app.asar\\dist-electron\\main.js:99:1)\n    at b (C:\\Program Files\\Natively\\resources\\app.asar\\dist-electron\\preload.js:7:2)';
    assert.deepEqual(mainErrorProps('uncaught_exception', win), { kind: 'uncaught_exception', error_type: 'TypeError', code: '', frames: 'main.js:99 < preload.js:7' });
    assert.deepEqual(mainErrorProps('unhandled_rejection', { not: 'an error' }), { kind: 'unhandled_rejection', error_type: 'object', code: '', frames: '' });
    assert.ok(!JSON.stringify(mainErrorProps('x', mac)).includes('Library'), 'never the message');
  });

  test('nothing leaves while a meeting runs; it goes after', async () => {
    let meeting = true;
    const posts = [];
    const relay = createDesktopRelay({
      endpoint: 'https://api.example/x', getInstallId: () => INSTALL, getToken: async () => 't',
      shouldPause: () => meeting, setTimer: () => ({}), clearTimer: () => {},
      fetchImpl: async (u, init) => { posts.push(init); return { status: 200 }; },
    });
    relay.enqueue(rec());
    assert.equal(await relay.flush(), 'held');
    assert.equal(posts.length, 0);
    meeting = false;
    assert.equal(await relay.flush(), 'sent');
    assert.equal(posts.length, 1);
  });

  test('snapshot and restore: what a quit or crash saved goes first at the next launch', () => {
    const h = harness({ config: { maxQueue: 4 } });
    h.relay.enqueue(rec('app_start'));
    const saved = [rec('main_error'), rec('stt_error'), { bad: true }];
    assert.equal(h.relay.restore(saved), 2);
    assert.deepEqual(h.relay.snapshot().map((r) => r.name), ['main_error', 'stt_error', 'app_start']);
    const off = harness({ enabled: () => false });
    assert.equal(off.relay.restore(saved), 0, 'Usage statistics off: a saved file is not sent');
  });

  test('every event name the app can emit passes the server\'s name rule (a refused name would vanish)', () => {
    const NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
    const svc = fs.readFileSync(path.join(ROOT, 'electron/services/telemetry/TelemetryService.ts'), 'utf8');
    const union = svc.slice(svc.indexOf('export type TelemetryEventName'), svc.indexOf('export type TelemetrySinkName'));
    const declared = [...union.matchAll(/\|\s*'([^']+)'/g)].map((m) => m[1]);
    assert.ok(declared.length > 50);
    const emitted = [];
    const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== '__tests__' && e.name !== 'node_modules') walk(p); }
      else if (/\.(ts|mjs)$/.test(e.name)) { const src = fs.readFileSync(p, 'utf8'); for (const m of src.matchAll(/telemetryService\.(?:track\(\{\s*name|record\(|startSpan\()\s*:?\s*'([^']+)'/g)) emitted.push(m[1]); }
    } };
    walk(path.join(ROOT, 'electron'));
    assert.ok(emitted.includes('stt_error') && emitted.includes('main_error') && emitted.includes('update_error'));
    for (const n of new Set([...declared, ...emitted])) assert.match(n, NAME_RE, n);
  });
});

// ── End to end against the real server code ──────────────────────────────────
function findServerLib() {
  // NATIVELY_API_DIR points at a natively-api checkout (default: ROOT/natively-api), for a worktree whose
  // natively-api submodule folder is empty.
  const apiDir = process.env.NATIVELY_API_DIR ? path.resolve(process.env.NATIVELY_API_DIR) : path.join(ROOT, 'natively-api');
  const fromEnv = path.join(apiDir, 'lib', 'desktopTelemetry.js');
  if (fs.existsSync(fromEnv)) return fromEnv;
  const rel = path.join('natively-api', 'lib', 'desktopTelemetry.js');
  if (fs.existsSync(path.join(ROOT, rel))) return path.join(ROOT, rel);
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const main = path.join(path.dirname(common), rel);
    if (fs.existsSync(main)) return main;
  } catch { /* not a checkout */ }
  return null;
}
const SERVER_LIB = findServerLib();

describe('relay → server validator → forwarder', { skip: SERVER_LIB ? false : 'natively-api lib/desktopTelemetry.js not present' }, () => {
  test('what the app sends is accepted, and each event lands in Axiom; errors in Sentry; product events in PostHog', async () => {
    const server = await import(pathToFileURL(SERVER_LIB).href);
    const calls = { axiom: [], sentry: [], posthog: [] };
    const forward = server.createDesktopForwarder({ telemetry: {
      axiomBatch: (rows) => calls.axiom.push(...rows),
      captureMessage: (m, o) => calls.sentry.push({ m, ...o }),
      posthogCapture: (n, p, d) => calls.posthog.push({ n, p, d }),
    } });
    const h = harness();
    // Records shaped exactly as TelemetryService builds them (already sanitized there).
    h.relay.enqueue({ name: 'stt_error', timestamp: new Date().toISOString(), provider: 'natively', status: 'error', properties: { kind: 'auth', channel: 'system' } });
    h.relay.enqueue({ name: 'llm_first_token_latency', timestamp: new Date().toISOString(), provider: 'gemini', durationMs: 412, properties: { model: 'gemini-3.8-flash' } });
    h.relay.enqueue({ name: 'main_error', timestamp: new Date().toISOString(), status: 'error', properties: mainErrorProps('unhandled_rejection', new Error('boom')) });
    await h.relay.flush();
    const parsed = server.validateDesktopBatch(h.posts[0].body, Date.now());
    assert.equal(parsed.ok, true);
    assert.equal(parsed.rejected, 0);
    forward(parsed, {});
    assert.deepEqual(calls.axiom.map((r) => r.kind), ['stt_error', 'llm_first_token_latency', 'main_error']);
    assert.ok(calls.axiom.every((r) => r.source === 'desktop' && r.install_id === INSTALL && r.platform === 'win32' && r.app_version === '3.3.2'));
    assert.deepEqual(calls.sentry.map((s) => s.tags.event), ['stt_error', 'main_error']);
    assert.deepEqual(calls.posthog.map((p) => p.n), ['stt_error', 'main_error']);
  });
});

// ── The sink and the wiring ──────────────────────────────────────────────────
const SINKS = path.join(ROOT, 'dist-electron/electron/services/telemetry/telemetrySinks.js');
const SERVICE = path.join(ROOT, 'dist-electron/electron/services/telemetry/TelemetryService.js');
const HAVE_BUILD = fs.existsSync(SINKS) && fs.existsSync(SERVICE);

describe('the natively sink', { skip: HAVE_BUILD ? false : 'run `npm run build:electron` first' }, () => {
  test('a packaged build with no telemetry env gets local + natively only: no third-party key needed', () => {
    const { buildTelemetrySinks } = require(SINKS);
    assert.deepEqual(buildTelemetrySinks(false, { env: {}, relay: true }).map((s) => s.name), ['local-jsonl', 'natively']);
    assert.deepEqual(buildTelemetrySinks(true, { env: { SENTRY_DSN: 'https://k@o1.ingest.sentry.io/1' }, relay: true }).map((s) => s.name), ['local-jsonl', 'natively'], 'undetectable: our own host only');
    assert.deepEqual(buildTelemetrySinks(false, { env: {} }).map((s) => s.name), ['local-jsonl'], 'no relay flag: as before');
  });

  test('TelemetryService hands the relay the sanitized record', async () => {
    const { TelemetryService } = await import(pathToFileURL(SERVICE).href);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-sink-'));
    const svc = new TelemetryService({ userDataPath: dir, sinks: [{ name: 'natively', enabled: true }] });
    const got = [];
    svc.setRelay((r) => got.push(r));
    svc.track({ name: 'provider_error', provider: 'openai', status: 'error', properties: { apiKey: 'sk-abcdefghijklmnopqrstuvwxyz', rawTranscript: 'hello there', stage: 'race_exhausted' } });
    assert.equal(got.length, 1);
    assert.equal(got[0].name, 'provider_error');
    // stage: a field provider_error lists in eventCatalogue.json (an unlisted one is dropped).
    assert.equal(got[0].properties.stage, 'race_exhausted');
    assert.ok(!JSON.stringify(got[0]).includes('sk-abcdefghij'));
    assert.ok(!JSON.stringify(got[0]).includes('hello there'));
    svc.setRelay(null);
    svc.track({ name: 'app_start' });
    assert.equal(got.length, 1, 'no relay: a no-op');
  });
});

const relaySrcT0 = () => fs.readFileSync(path.join(ROOT, 'electron/services/telemetry/desktopRelay.ts'), 'utf8');
describe('main.ts wiring', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8');
  test('the relay starts with telemetry, both crash handlers report, quit flushes, the sink flag rides on every sink build', () => {
    assert.match(src, /buildTelemetrySinks\(isUndetectable, telemetrySinkDeps\(\)\);\s+require\('\.\/services\/telemetry\/desktopRelay'\)\.startDesktopRelay\(\);\s+mainTelemetryConfigured = true;/);
    assert.match(src, /process\.on\('uncaughtException', \(err\) => \{[\s\S]{0,600}emergencyCloseDatabase\('uncaughtException'\);[\s\S]{0,300}reportMainError\('uncaught_exception', err\)/, 'after the database is closed');
    assert.match(src, /saveDesktopRelaySync\(\); \} catch \{[^}]*\} \}\n\s+terminateAfterFatalError\('unhandledRejection-loop-giveup'/);
    assert.match(src, /process\.on\('unhandledRejection', \(reason, promise\) => \{\s+if \(mainTelemetryConfigured\) \{ try \{ require\('\.\/services\/telemetry\/desktopRelay'\)\.reportMainError\('unhandled_rejection', reason\)/);
    assert.match(src, /checkpointDatabase\('before-quit'\);\s+\/\/ Diagnostics still queued[^\n]*\n(?:\s+\/\/[^\n]*\n)+\s+try \{ require\('\.\/services\/telemetry\/desktopRelay'\)\.stopAndSaveDesktopRelaySync\(\); \}/);
    assert.match(relaySrcT0(), /if \(!events\.length\) \{ fs\.rmSync\(outboxFile\(\), \{ force: true \}\); return; \}/);
    // No send at quit: one that got out after the save would go again from
    // the saved copy at the next launch (review 2026-12-15).
    assert.doesNotMatch(src, /flushDesktopRelay/);
    const relaySrcT = fs.readFileSync(path.join(ROOT, 'electron/services/telemetry/desktopRelay.ts'), 'utf8');
    assert.match(relaySrcT, /invalidateToken: \(installId: string\) => require\('\.\.\/FunnelTelemetry'\)\.funnelTelemetry\.invalidateInstallToken\(installId\)/);
    assert.match(src, /name: 'stt_error', provider: effectiveSttId, status: 'error',\s+properties: \{ kind: verdict\.kind,/);
    assert.ok(!/name: 'stt_error'[\s\S]{0,400}errorMessage/.test(src.slice(src.indexOf("name: 'stt_error'"), src.indexOf("name: 'stt_error'") + 500)), 'never the message');
    assert.match(src, /relay: require\('\.\/services\/telemetry\/desktopRelay'\)\.desktopRelayEnabled\(\),/);
  });
  test('the relay is on only in packaged builds (or a dev build pointed at its own server)', () => {
    const relaySrc = fs.readFileSync(path.join(ROOT, 'electron/services/telemetry/desktopRelay.ts'), 'utf8');
    assert.match(relaySrc, /return !!env\.NATIVELY_TELEMETRY_ENDPOINT \|\| \(app\?\.isPackaged === true\);/);
    assert.match(relaySrc, /isEnabled: usageStatisticsOn/);
    assert.match(relaySrc, /shouldPause: \(\) => \{ try \{ return require\('\.\.\/FunnelTelemetry'\)\.funnelTelemetry\.meetingRunning\(\);/);
    assert.match(relaySrc, /path\.join\(app\.getPath\('userData'\), 'telemetry_outbox\.json'\)/);
    assert.ok(!/AXIOM|SENTRY_DSN|POSTHOG/.test(relaySrc), 'no telemetry key in the app');
  });
});
