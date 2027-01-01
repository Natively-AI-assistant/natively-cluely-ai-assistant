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
import { build } from 'esbuild';
import { minimatch } from 'minimatch';
import { createDesktopRelay, mainErrorProps, RELAY_DEFAULTS } from '../telemetry/desktopRelayCore.mjs';
import { createDailyBudget, createJsonFile } from '../telemetry/relayFiles.mjs';
import { writeBuildInfo } from '../../../scripts/write-build-info.mjs';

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

// Before the first test: a file that still waits here while its tests already run has no `tmp` yet (seen on a busy PC).
// ── TelemetryService, the meeting id and the build, bundled from source ──────
// The private premium folder may be absent (a fork's checkout): never followed, loaded only if something asks.
const noPremium = { name: 'no-premium', setup(b) { b.onResolve({ filter: /^(?:\.\.\/)+premium(?:\/|$)/ }, (a) => ({ path: a.path, external: true })); } };
async function bundle(contents, plugins = []) {
  const out = await build({ stdin: { contents, resolveDir: ROOT, loader: 'ts' }, bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent', external: ['better-sqlite3', 'keytar', 'sqlite-vec', 'onnxruntime-node', 'onnxruntime-node-decider', 'pdfjs-dist', 'pdf-parse', 'mammoth', 'sharp', '@vectorize-io/hindsight-client', '@huggingface/transformers', 'node-llama-cpp'], plugins: [...plugins, noPremium] });
  const dir = path.join(ROOT, 'node_modules', '.cache', 'natively-tests');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(fs.mkdtempSync(path.join(dir, 'relay-')), 'bundle.cjs');
  fs.writeFileSync(file, out.outputFiles[0].text);
  try { return require(file); } finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
}
const stub = (filter, contents) => ({ name: `stub ${filter}`, setup(b) {
  b.onResolve({ filter }, (a) => ({ path: a.path, namespace: `stub${filter}` }));
  b.onLoad({ filter: /.*/, namespace: `stub${filter}` }, () => ({ contents, loader: 'js' }));
} });
const fakeElectron = (userData) => stub(/^electron$/, `exports.app = { isPackaged: false, getPath: () => ${JSON.stringify(userData)}, getVersion: () => '0', getAppPath: () => '.', isReady: () => true, on() {} }; exports.BrowserWindow = { getAllWindows: () => [] }; exports.safeStorage = { isEncryptionAvailable: () => false }; exports.ipcMain = { handle() {}, on() {} };`);
const SVC_ENTRY = "export { TelemetryService, telemetryService } from './electron/services/telemetry/TelemetryService';";
const svcModule = await bundle(SVC_ENTRY);
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const CATALOGUE = [
  { name: 'rag_hit', tells: 'x', fields: { n: { type: 'number', meaning: 'n' } } },
  { name: 'overlay_visibility', tells: 'x', routine: true, fields: { n: { type: 'number', meaning: 'n' } } },
  { name: 'local_only', tells: 'x', relay: false, fields: {} },
  { name: 'diagnostics_dropped', tells: 'x', fields: { count: { type: 'number', meaning: 'n' }, reason: { type: 'string', meaning: 'r' } } },
];
function service(relay, over = {}) {
  const logFilePath = path.join(tmp('relay-svc-'), 'telemetry.jsonl');
  const svc = new svcModule.TelemetryService({ logFilePath, catalogue: CATALOGUE, sinks: [{ name: 'natively', enabled: true }], ...over });
  svc.setRelay(relay);
  return { svc, local: () => fs.readFileSync(logFilePath, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}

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

  test('a 5xx or a network error is never a reason to give a batch up, however often it happens', async () => {
    const h = harness({ statuses: [503, 500, 502, 503, 504, 500, 503, 500] });
    h.relay.enqueue(rec());
    for (let i = 0; i < 8; i++) assert.equal(await h.relay.flush(), 'kept');
    assert.equal(h.relay.size(), 1);
    assert.equal(await h.relay.flush(), 'sent');
    const off = harness({ throwFetch: true });
    off.relay.enqueue(rec());
    for (let i = 0; i < 8; i++) assert.equal(await off.relay.flush(), 'kept', 'offline never throws');
    assert.equal(off.relay.size(), 1);
  });

  test('only a 401 counts as a try: the third one gives the batch up, the failures between do not', async () => {
    const h = harness({ statuses: [401, 503, 401, 500, 503, 401] });
    h.relay.enqueue(rec());
    for (let i = 0; i < 5; i++) assert.equal(await h.relay.flush(), 'kept');
    assert.equal(h.relay.size(), 1);
    assert.equal(await h.relay.flush(), 'gave_up');
    assert.equal(h.relay.size(), 0);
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

// ── Launch, order, budget and a queue that survives (2026-12-17) ─────────────
const SESSION = '0b7e6a52-3c1d-4f7a-9a55-1d2c3b4a5f60';
const EARLIER_SESSION = '7a1f0c9e-2222-4333-8444-555566667777';
const MEETING = 'c2d5e8f1-aaaa-4bbb-8ccc-ddddeeeeffff';
const OUTBOX = path.join('userData', 'telemetry_outbox.json');
const BUDGET = path.join('userData', 'telemetry_budget.json');
const ROUTINE = new Set(['overlay_visibility', 'click_through']);
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); };

/** A file system in memory. `gate` holds an async write open until it is released. */
function memFs() {
  const files = new Map();
  const ops = [];
  const missing = (f) => Object.assign(new Error(`ENOENT ${f}`), { code: 'ENOENT' });
  const m = {
    files, ops, gate: null, failRename: false, writing: 0, mostWriting: 0,
    json: (f) => (files.has(f) ? JSON.parse(files.get(f)) : undefined),
    readFileSync(f) { if (!files.has(f)) throw missing(f); return files.get(f); },
    writeFileSync(f, d) { ops.push(`writeSync ${f}`); files.set(f, d); },
    renameSync(a, b) {
      if (m.failRename) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      if (!files.has(a)) throw missing(a);
      ops.push(`rename ${b}`); files.set(b, files.get(a)); files.delete(a);
    },
    rmSync(f) { files.delete(f); },
    promises: {
      async writeFile(f, d) {
        m.writing++; m.mostWriting = Math.max(m.mostWriting, m.writing);
        ops.push(`write ${f}`);
        try { if (m.gate) await m.gate.promise; files.set(f, d); } finally { m.writing--; }
      },
      async rm(f) { files.delete(f); },
    },
  };
  return m;
}
function gate() { let open; const promise = new Promise((r) => { open = r; }); return { promise, open }; }

/** The relay with its real files module, on a fake clock, fake timers and a fake disk. */
function rig({ disk = memFs(), start = new Date(2026, 11, 17, 10, 0, 0).getTime(), session = SESSION, config = {}, headers, withStore = true, statuses = [], token = async () => 'fit1.tok.sig', reportDropped } = {}) {
  let t = start;
  const state = { meeting: false, enabled: true, offline: false };
  const posts = [];
  const tries = []; // when each request was made, offline ones included
  const timers = new Set();
  const setTimer = (fn, ms) => { const h = { fn, at: t + ms }; timers.add(h); return h; };
  const clearTimer = (h) => { timers.delete(h); };
  const store = withStore ? createJsonFile({ file: OUTBOX, fs: disk }) : undefined;
  const budget = createDailyBudget({ file: BUDGET, fs: disk, now: () => t, setTimer, clearTimer });
  const relay = createDesktopRelay({
    endpoint: 'https://api.example/v1/telemetry/desktop', appVersion: '3.4.0', platform: 'win32',
    envelope: { app_session_id: session, os_version: '10.0.22631', arch: 'x64', build: 'release' },
    isEnabled: () => state.enabled, shouldPause: () => state.meeting,
    isRoutine: (name) => ROUTINE.has(name), store, budget,
    ...(headers ? { headers } : {}), ...(reportDropped ? { reportDropped } : {}),
    getInstallId: () => INSTALL, getToken: token, now: () => t, setTimer, clearTimer,
    fetchImpl: async (url, init) => {
      tries.push(t);
      if (state.offline) throw new TypeError('fetch failed');
      posts.push({ url, init, body: JSON.parse(init.body) });
      const status = statuses.length ? statuses.shift() : 200;
      if (typeof status === 'function') return status();
      return { status, headers: { get: () => null } };
    },
    config,
  });
  const advance = async (ms) => {
    const end = t + ms;
    for (;;) {
      const due = [...timers].filter((h) => h.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      t = Math.max(t, due.at); timers.delete(due); due.fn(); await settle();
    }
    t = end; await settle();
  };
  return { relay, state, posts, tries, disk, timers, advance, setNow: (ms) => { t = ms; }, sent: () => posts.flatMap((p) => p.body.events) };
}
const ev = (name, n, extra = {}) => ({ name, timestamp: '2026-12-17T04:30:00.000Z', properties: { n }, seq: n, ...extra });
const ns = (records) => records.map((r) => r.properties.n);

describe('the batch says which launch it is from', () => {
  test('the envelope is in the body: launch id, OS version, processor, build', async () => {
    const h = rig();
    h.relay.enqueue(ev('app_start', 1));
    assert.equal(await h.relay.flush(), 'sent');
    const { events, ...body } = h.posts[0].body;
    assert.deepEqual(body, { install_id: INSTALL, app_version: '3.4.0', platform: 'win32', app_session_id: SESSION, os_version: '10.0.22631', arch: 'x64', build: 'release' });
    assert.equal(events[0].seq, 1);
  });

  test('headers(): asked at send time, every string it returns reaches the request, ours win', async () => {
    let device = 'a'.repeat(64);
    const h = rig({ headers: () => ({ 'x-natively-device': device, 'x-empty': '', 'x-none': undefined, 'x-bad': 'a\nb', 'X-Install-Token': 'forged' }) });
    h.relay.enqueue(ev('app_start', 1));
    device = 'b'.repeat(64);
    assert.equal(await h.relay.flush(), 'sent');
    assert.deepEqual(h.posts[0].init.headers, { 'x-natively-device': 'b'.repeat(64), 'Content-Type': 'application/json', 'X-Install-Token': 'fit1.tok.sig' });
  });

  test('headers() that throws, or returns nothing, does not break the send', async () => {
    for (const headers of [() => { throw new Error('no hardware id'); }, () => null, () => 'x']) {
      const h = rig({ headers });
      h.relay.enqueue(ev('app_start', 1));
      assert.equal(await h.relay.flush(), 'sent');
      assert.deepEqual(Object.keys(h.posts[0].init.headers).sort(), ['Content-Type', 'X-Install-Token']);
    }
  });

  test('what an earlier launch left goes out under that launch, never under this one', async () => {
    const disk = memFs();
    const first = rig({ disk, session: EARLIER_SESSION });
    first.relay.enqueue(ev('meeting_start', 1)); first.relay.enqueue(ev('main_error', 2));
    first.relay.stop(); first.relay.saveSync();

    const second = rig({ disk });
    assert.equal(second.relay.restore(createJsonFile({ file: OUTBOX, fs: disk }).load()), 2);
    second.relay.enqueue(ev('app_start', 1));
    // Quit again before anything went out: both launches are on disk, each under its own id.
    second.relay.saveSync();
    const third = rig({ disk, session: '99999999-9999-4999-8999-999999999999' });
    third.relay.restore(createJsonFile({ file: OUTBOX, fs: disk }).load());
    third.relay.enqueue(ev('app_start', 1));
    await third.advance(120_000);
    assert.deepEqual(third.posts.map((p) => [p.body.app_session_id, p.body.events.map((e) => [e.name, e.seq])]), [
      [EARLIER_SESSION, [['meeting_start', 1], ['main_error', 2]]],
      [SESSION, [['app_start', 1]]],
      ['99999999-9999-4999-8999-999999999999', [['app_start', 1]]],
    ]);
  });

  test('a file from before the envelope (v1) is sent without a launch id rather than under this one', async () => {
    const h = rig();
    assert.equal(h.relay.restore({ v: 1, events: [ev('app_start', 1)] }), 1);
    assert.equal(await h.relay.flush(), 'sent');
    assert.equal('app_session_id' in h.posts[0].body, false);
    assert.equal(h.posts[0].body.install_id, INSTALL);
  });
});

describe('a full queue loses routine events first and failures last', () => {
  test('the bound is 3,000 and the order is routine, ordinary, failure; the rest keeps its order', () => {
    assert.equal(RELAY_DEFAULTS.maxQueue, 3000);
    const h = rig({ config: { maxQueue: 6 } });
    h.state.meeting = true;
    h.relay.enqueue(ev('stt_error', 1));                 // a failure by name, and the oldest
    h.relay.enqueue(ev('rag_hit', 2));
    h.relay.enqueue(ev('overlay_visibility', 3));
    h.relay.enqueue(ev('answer_finished', 4, { properties: { n: 4, error_type: 'timeout' } })); // a failure by error_type
    h.relay.enqueue(ev('overlay_visibility', 5));
    h.relay.enqueue(ev('rag_hit', 6));
    const after = (...e) => { h.relay.enqueue(ev(...e)); return ns(h.relay.snapshot()); };
    assert.deepEqual(after('rag_hit', 7), [1, 2, 4, 5, 6, 7], 'the oldest routine event');
    assert.deepEqual(after('rag_hit', 8), [1, 2, 4, 6, 7, 8], 'then the next routine event');
    assert.deepEqual(after('rag_hit', 9), [1, 4, 6, 7, 8, 9], 'then the oldest ordinary event');
    assert.deepEqual(after('overlay_visibility', 10), [1, 4, 6, 7, 8, 9], 'a new routine event does not push anything out');
    for (const n of [11, 12, 13, 14]) h.relay.enqueue(ev('provider_error', n));
    assert.deepEqual(ns(h.relay.snapshot()), [1, 4, 11, 12, 13, 14]);
    assert.deepEqual(after('rag_hit', 15), [1, 4, 11, 12, 13, 14], 'not a failure: it goes before any failure');
    assert.deepEqual(after('provider_error', 16), [4, 11, 12, 13, 14, 16], 'only failures left: the oldest');
  });

  test('at 3,000 a routine event is dropped before an error', () => {
    const h = rig();
    h.state.meeting = true;
    h.relay.enqueue(ev('stt_error', 1));
    h.relay.enqueue(ev('overlay_visibility', 2));
    for (let n = 3; n <= 3001; n++) h.relay.enqueue(ev('rag_hit', n));
    assert.equal(h.relay.size(), 3000);
    assert.deepEqual(ns(h.relay.snapshot()).slice(0, 3), [1, 3, 4]);
  });

  test('an event with status error is a failure too, as the server judges it', () => {
    const h = rig({ config: { maxQueue: 2 } });
    h.relay.enqueue(ev('overlay_visibility', 1, { status: 'error' }));
    h.relay.enqueue(ev('rag_hit', 2));
    h.relay.enqueue(ev('rag_hit', 3));
    assert.deepEqual(ns(h.relay.snapshot()), [1, 3]);
  });

  test('what was dropped is one diagnostics_dropped event at the next send, and only when something was', async () => {
    const h = rig({ config: { maxQueue: 4 } });
    h.relay.enqueue(ev('rag_hit', 1));
    await h.relay.flush();
    assert.deepEqual(h.sent().map((e) => e.name), ['rag_hit'], 'nothing dropped, nothing said');
    h.state.meeting = true;
    for (let n = 2; n <= 9; n++) h.relay.enqueue(ev('rag_hit', n));
    assert.equal(await h.relay.flush(), 'held');
    assert.ok(!h.relay.snapshot().some((e) => e.name === 'diagnostics_dropped'), 'not while held');
    h.state.meeting = false;
    assert.equal(await h.relay.flush(), 'sent');
    const said = h.sent().filter((e) => e.name === 'diagnostics_dropped');
    // Four did not fit, and one more made room for the report itself.
    assert.deepEqual(said.map((e) => e.properties), [{ count: 5, reason: 'queue_full' }]);
    assert.equal(h.relay.size(), 0);
    h.relay.enqueue(ev('rag_hit', 10));
    await h.relay.flush();
    assert.equal(h.sent().filter((e) => e.name === 'diagnostics_dropped').length, 1, 'said once');
  });

  test('a full batch with a dropped report is still at most 100 events (the server refuses 101)', async () => {
    const h = rig({ config: { maxQueue: 150 } });
    h.state.meeting = true;
    for (let n = 1; n <= 160; n++) h.relay.enqueue(ev('rag_hit', n));
    h.state.meeting = false;
    await h.relay.flush();
    assert.equal(h.posts[0].body.events.length, 100);
  });

  test('an event dropped while a batch is on its way does not take an unsent one with it', async () => {
    const answer = gate();
    const h = rig({ config: { maxQueue: 3, batchSize: 2 }, statuses: [() => answer.promise.then(() => ({ status: 200 }))] });
    for (let n = 1; n <= 3; n++) h.relay.enqueue(ev('rag_hit', n));
    const sending = h.relay.flush();
    await settle();
    h.relay.enqueue(ev('rag_hit', 4));
    assert.equal(h.relay.size(), 3);
    answer.open();
    assert.equal(await sending, 'sent');
    assert.deepEqual(ns(h.relay.snapshot()), [4], '3 was dropped for 4; 4 is still there');
  });
});

describe('a batch the server refuses is counted', () => {
  const reports = (h) => h.sent().filter((e) => e.name === 'diagnostics_dropped').map((e) => e.properties);

  test('401 three times: the batch is dropped once, from the file too, and the next batch says how many', async () => {
    const h = rig({ statuses: [401, 401, 401] });
    h.state.meeting = true;
    for (let n = 1; n <= 3; n++) h.relay.enqueue(ev('rag_hit', n));
    await h.advance(60_000);
    assert.equal(h.disk.files.has(OUTBOX), true);
    h.state.meeting = false;
    await h.advance(10 * 60_000);
    assert.equal(h.posts.length, 3, 'three tries, and the count alone does not cause a fourth');
    assert.equal(h.relay.size(), 0);
    assert.equal(h.disk.files.has(OUTBOX), false);
    h.relay.enqueue(ev('rag_hit', 4));
    await h.advance(10 * 60_000);
    assert.deepEqual(h.posts[3].body.events.map((e) => [e.name, e.properties]), [['rag_hit', { n: 4 }], ['diagnostics_dropped', { count: 3, reason: 'send_refused' }]]);
    assert.equal(h.posts.length, 4);
  });

  test('a 400, 403 or 413 is counted the same way; a refused report is not forgotten', async () => {
    for (const status of [400, 403, 413]) {
      const h = rig({ statuses: [status, status] });
      h.relay.enqueue(ev('rag_hit', 1));
      assert.equal(await h.relay.flush(), 'refused');
      h.relay.enqueue(ev('rag_hit', 2));
      assert.equal(await h.relay.flush(), 'refused'); // 2, and the report about 1
      assert.equal(h.relay.size(), 0);
      h.relay.enqueue(ev('rag_hit', 3));
      assert.equal(await h.relay.flush(), 'sent');
      assert.deepEqual(h.posts[2].body.events.at(-1).properties, { count: 3, reason: 'send_refused' });
    }
  });

  test('a count nobody has been told yet is saved at quit, and gone with the switch', async () => {
    const h = rig({ statuses: [400, 400] });
    h.relay.enqueue(ev('rag_hit', 1));
    await h.relay.flush();
    h.relay.saveSync();
    assert.deepEqual(h.disk.json(OUTBOX).launches[0].events.map((e) => e.properties), [{ count: 1, reason: 'send_refused' }]);
    h.relay.clear();
    h.relay.enqueue(ev('rag_hit', 2));
    await h.relay.flush();
    h.relay.clear();
    h.relay.enqueue(ev('rag_hit', 3));
    await h.relay.flush();
    assert.deepEqual(reports(h), []);
  });

  test('the catalogue lists every reason the relay gives', () => {
    const { events } = JSON.parse(fs.readFileSync(path.join(ROOT, 'electron/services/telemetry/eventCatalogue.json'), 'utf8'));
    const { reason } = events.find((e) => e.name === 'diagnostics_dropped').fields;
    assert.deepEqual(reason.values, ['queue_full', 'daily_budget', 'send_refused']);
    for (const v of reason.values) assert.ok(reason.meaning.includes(`'${v}'`), v);
  });
});

describe('the daily budget of routine events', () => {
  const routine = (n) => ev('overlay_visibility', n);
  test('the 151st routine event of the day is dropped and counted; failures and ordinary events are not limited', async () => {
    const h = rig();
    h.state.meeting = true;
    for (let n = 1; n <= 152; n++) h.relay.enqueue(routine(n));
    assert.equal(h.relay.size(), 150);
    for (let n = 1; n <= 200; n++) h.relay.enqueue(ev('stt_error', n));
    h.relay.enqueue(ev('click_through', 1, { status: 'error' }));
    h.relay.enqueue(ev('rag_hit', 1));
    assert.equal(h.relay.size(), 352);
    h.state.meeting = false;
    await h.advance(60_000);
    assert.equal(h.relay.size(), 0);
    assert.deepEqual(h.sent().filter((e) => e.name === 'diagnostics_dropped').map((e) => e.properties), [{ count: 2, reason: 'daily_budget' }]);
  });

  test('drops alone never cause a send: a chatty sender cannot beat the budget with its own reports', async () => {
    const h = rig();
    for (let n = 1; n <= 150; n++) h.relay.enqueue(routine(n));
    await h.advance(60_000);
    const before = h.posts.length;
    for (let n = 151; n <= 400; n++) { h.relay.enqueue(routine(n)); await h.advance(1_000); }
    assert.equal(h.posts.length, before);
    h.relay.enqueue(ev('rag_hit', 1));
    await h.advance(30_000);
    assert.deepEqual(h.posts.at(-1).body.events.map((e) => [e.name, e.properties.count]), [['rag_hit', undefined], ['diagnostics_dropped', 250]]);
  });

  test('it survives a restart on the same day and starts again on the next local day', async () => {
    const disk = memFs();
    const evening = new Date(2026, 11, 17, 23, 50, 0).getTime();
    const a = rig({ disk, start: evening });
    for (let n = 1; n <= 100; n++) a.relay.enqueue(routine(n));
    await a.advance(5_000);
    assert.deepEqual(disk.json(BUDGET), { v: 1, day: '2026-12-17', count: 100 });
    assert.ok(![...disk.files.keys()].some((f) => f.endsWith('.tmp')), 'written to a temp file, then renamed');

    const b = rig({ disk, start: evening + 60_000 });
    b.state.meeting = true;
    for (let n = 1; n <= 60; n++) b.relay.enqueue(routine(n));
    assert.equal(b.relay.size(), 50);
    b.setNow(new Date(2026, 11, 18, 0, 0, 1).getTime());
    for (let n = 1; n <= 151; n++) b.relay.enqueue(routine(n));
    assert.equal(b.relay.size(), 200);
    b.relay.saveSync();
    assert.deepEqual(disk.json(BUDGET), { v: 1, day: '2026-12-18', count: 150 }, 'quit writes it at once');
  });

  test('a damaged budget file is a budget of zero used', () => {
    for (const bad of ['{"v":1,"day":"2026-12', 'null', '[]', '{"v":1,"day":"2026-12-17","count":"150"}', '{"v":1,"day":"2026-12-17","count":-900}', '{"v":1,"day":5,"count":150}']) {
      const disk = memFs();
      disk.files.set(BUDGET, bad);
      const h = rig({ disk });
      for (let n = 1; n <= 151; n++) h.relay.enqueue(routine(n));
      assert.equal(h.relay.size(), 150, bad);
    }
  });

  test('events put back from disk are not counted a second time', () => {
    const h = rig();
    h.relay.restore({ v: 2, launches: [{ envelope: { app_session_id: EARLIER_SESSION }, events: Array.from({ length: 150 }, (_, i) => routine(i)) }] });
    for (let n = 1; n <= 150; n++) h.relay.enqueue(routine(n));
    assert.equal(h.relay.size(), 300);
  });
});

describe('the held queue is on disk within a minute', () => {
  test('written after 60 s of a hold, with the launch it belongs to; a force quit then loses at most a minute', async () => {
    const h = rig();
    h.state.meeting = true;
    h.relay.enqueue(ev('meeting_start', 1));
    await h.advance(59_000);
    assert.equal(h.disk.files.has(OUTBOX), false);
    h.relay.enqueue(ev('stt_error', 2));
    await h.advance(1_000);
    assert.deepEqual(h.disk.json(OUTBOX).launches.map((l) => [l.envelope.app_session_id, ns(l.events)]), [[SESSION, [1, 2]]]);
    h.relay.enqueue(ev('rag_hit', 3));
    await h.advance(60_000);
    assert.deepEqual(ns(h.disk.json(OUTBOX).launches[0].events), [1, 2, 3]);
    const writes = h.disk.ops.length;
    await h.advance(600_000);
    assert.equal(h.disk.ops.length, writes, 'nothing new, nothing written');
    assert.equal(h.posts.length, 0, 'and nothing sent');
  });

  test('no meeting: the queue is not written every minute', async () => {
    const h = rig({ token: async () => undefined });
    h.relay.enqueue(ev('app_start', 1));
    await h.advance(300_000);
    assert.equal(h.relay.size(), 1);
    assert.deepEqual(h.disk.ops, []);
  });

  test('atomic: a temp file, then a rename; a failed rename keeps the last good copy and is tried again', async () => {
    const h = rig();
    h.state.meeting = true;
    h.relay.enqueue(ev('rag_hit', 1));
    await h.advance(60_000);
    assert.deepEqual(h.disk.ops, [`write ${OUTBOX}.tmp`, `rename ${OUTBOX}`]);
    h.disk.failRename = true; // Windows: an antivirus holds the file open
    h.relay.enqueue(ev('rag_hit', 2));
    await h.advance(60_000);
    assert.deepEqual(ns(h.disk.json(OUTBOX).launches[0].events), [1]);
    h.disk.failRename = false;
    await h.advance(60_000);
    assert.deepEqual(ns(h.disk.json(OUTBOX).launches[0].events), [1, 2]);
    assert.deepEqual([...h.disk.files.keys()], [OUTBOX], 'no temp file left');
  });

  test('never two writes at once, and the newest state is the one that stays', async () => {
    const h = rig();
    h.state.meeting = true;
    h.disk.gate = gate();
    h.relay.enqueue(ev('rag_hit', 1));
    await h.advance(60_000);
    h.relay.enqueue(ev('rag_hit', 2));
    await h.advance(60_000);
    assert.equal(h.disk.writing, 1);
    const g = h.disk.gate; h.disk.gate = null; g.open(); await settle();
    assert.equal(h.disk.mostWriting, 1);
    assert.deepEqual(ns(h.disk.json(OUTBOX).launches[0].events), [1, 2]);
  });

  test('a slow write never lands over the copy saved at quit', async () => {
    const h = rig();
    h.state.meeting = true;
    h.disk.gate = gate();
    h.relay.enqueue(ev('rag_hit', 1));
    await h.advance(60_000);
    h.relay.enqueue(ev('main_error', 2));
    h.relay.stop(); h.relay.saveSync();
    h.disk.gate.open(); await settle();
    assert.deepEqual(ns(h.disk.json(OUTBOX).launches[0].events), [1, 2]);
    assert.deepEqual([...h.disk.files.keys()], [OUTBOX]);
  });

  test('after the meeting the file follows the sends, so a later crash does not send them again', async () => {
    const h = rig();
    h.state.meeting = true;
    for (let n = 1; n <= 150; n++) h.relay.enqueue(ev('rag_hit', n));
    await h.advance(60_000);
    assert.equal(h.disk.json(OUTBOX).launches[0].events.length, 150);
    h.state.meeting = false;
    assert.equal(await h.relay.flush(), 'sent');
    await settle();
    assert.equal(h.disk.json(OUTBOX).launches[0].events.length, 50);
    await h.advance(30_000);
    assert.equal(h.sent().length, 150);
    assert.equal(h.disk.files.has(OUTBOX), false);
  });

  test('a file from an earlier launch stays until its events are sent', async () => {
    const disk = memFs();
    const first = rig({ disk, session: EARLIER_SESSION });
    first.relay.enqueue(ev('main_error', 1));
    first.relay.saveSync();
    const second = rig({ disk });
    second.relay.restore(createJsonFile({ file: OUTBOX, fs: disk }).load());
    assert.equal(disk.files.has(OUTBOX), true, 'a crash before the first send loses nothing');
    await second.relay.flush();
    assert.equal(disk.files.has(OUTBOX), false);
  });

  test('a damaged outbox is removed, a leftover temp file too', () => {
    const disk = memFs();
    disk.files.set(OUTBOX, '{"v":2,"launches":[{'); disk.files.set(`${OUTBOX}.tmp`, 'x');
    assert.equal(createJsonFile({ file: OUTBOX, fs: disk }).load(), null);
    assert.deepEqual([...disk.files.keys()], []);
  });

  test('at 3,000 events one write keeps the main thread for single-digit milliseconds', async () => {
    const h = rig();
    h.state.meeting = true;
    for (let n = 1; n <= 3000; n++) h.relay.enqueue(ev('llm_first_token_latency', n, { provider: 'gemini', durationMs: 412, meeting_id: MEETING, modeId: MEETING, sessionId: `session_${MEETING}`, properties: { n, model: 'gemini-3.8-flash', interface_class: 'live', input_tokens: 5120, cached_tokens: 4096, region: 'bom', attempt: 1 } }));
    const times = [];
    for (let i = 0; i < 9; i++) { const t0 = performance.now(); h.relay.saveSync(); times.push(performance.now() - t0); }
    const median = times.sort((a, b) => a - b)[4];
    console.log(`[outbox] 3,000 events: ${(h.disk.files.get(OUTBOX).length / 1e6).toFixed(2)} MB, median ${median.toFixed(1)} ms on the main thread`);
    assert.ok(median < 50, `${median} ms`); // generous: a loaded CI machine; the report has the real figure
  });
});

describe('Usage statistics off', () => {
  test('clear(): the queue and the outbox file are gone at once; the day\'s budget stays (final fix wave M3)', async () => {
    const h = rig();
    h.state.meeting = true;
    for (let n = 1; n <= 150; n++) h.relay.enqueue(ev('overlay_visibility', n));
    h.relay.enqueue(ev('stt_error', 151));
    await h.advance(60_000);
    assert.deepEqual([...h.disk.files.keys()].sort(), [BUDGET, OUTBOX].sort());
    h.state.enabled = false;
    h.relay.clear();
    assert.equal(h.relay.size(), 0);
    assert.deepEqual([...h.disk.files.keys()], [BUDGET], 'only a day and a count are left');
    h.relay.enqueue(ev('rag_hit', 152));
    h.state.meeting = false;
    await h.advance(120_000);
    h.relay.saveSync();
    assert.equal(h.relay.size(), 0);
    assert.equal(h.posts.length, 0);
    assert.deepEqual([...h.disk.files.keys()], [BUDGET]);
    assert.deepEqual(h.disk.json(BUDGET), { v: 1, day: '2026-12-17', count: 150 });
    h.state.enabled = true;
    h.relay.enqueue(ev('overlay_visibility', 153));
    assert.equal(h.relay.size(), 0, 'back on: the same day, the same budget');
    h.relay.enqueue(ev('rag_hit', 154));
    assert.equal(h.relay.size(), 1, 'an ordinary event is not limited');
  });

  test('switched off while a write is on its way: that write never lands', async () => {
    const h = rig();
    h.state.meeting = true;
    h.disk.gate = gate();
    h.relay.enqueue(ev('rag_hit', 1));
    await h.advance(60_000);
    h.state.enabled = false; h.relay.clear();
    h.disk.gate.open(); await settle();
    assert.deepEqual([...h.disk.files.keys()], []);
  });

  test('switched off, or a meeting started, while the install token is fetched: nothing leaves', async () => {
    const tok = gate();
    const off = rig({ token: () => tok.promise.then(() => 't') });
    off.relay.enqueue(ev('rag_hit', 1));
    const p = off.relay.flush();
    await settle();
    off.state.enabled = false; off.relay.clear();
    const tok2 = gate();
    const met = rig({ token: () => tok2.promise.then(() => 't') });
    met.relay.enqueue(ev('rag_hit', 1));
    const q = met.relay.flush();
    await settle();
    met.state.meeting = true;
    tok.open(); tok2.open();
    assert.equal(await p, 'disabled');
    assert.equal(off.posts.length, 0);
    assert.equal(off.relay.size(), 0);
    assert.equal(await q, 'held');
    assert.equal(met.posts.length, 0);
    assert.equal(met.relay.size(), 1);
  });

  test('off at launch: a file an earlier launch left is removed, not sent', () => {
    const h = rig();
    h.disk.files.set(OUTBOX, JSON.stringify({ v: 2, launches: [{ envelope: {}, events: [ev('app_start', 1)] }] }));
    h.state.enabled = false;
    assert.equal(h.relay.restore(createJsonFile({ file: OUTBOX, fs: h.disk }).load()), 0);
    assert.deepEqual([...h.disk.files.keys()], []);
  });
});

describe('a long offline spell', () => {
  const MIN = 60_000;
  test('500 events held during a meeting are still there 8 minutes and 8 hours after Stop, and go out when the network is back', async () => {
    const h = rig();
    h.state.meeting = true;
    for (let n = 1; n <= 500; n++) h.relay.enqueue(ev(n % 50 ? 'rag_hit' : 'stt_error', n));
    await h.advance(MIN);
    h.state.offline = true;
    h.state.meeting = false;
    for (const wait of [8 * MIN, 8 * 60 * MIN]) {
      await h.advance(wait);
      assert.equal(h.relay.size(), 500);
      assert.equal(h.disk.json(OUTBOX).launches[0].events.length, 500, 'on disk too: a force quit now loses none of them');
    }
    h.state.offline = false;
    await h.advance(5 * MIN);
    assert.deepEqual(ns(h.sent()), Array.from({ length: 500 }, (_, i) => i + 1), 'each once, in order');
    assert.ok(!h.sent().some((e) => e.name === 'diagnostics_dropped'), 'nothing was dropped');
    assert.equal(h.disk.files.has(OUTBOX), false);
  });

  test('a crash record restored at an offline launch waits, on disk too, and goes out later under its own launch', async () => {
    const disk = memFs();
    const first = rig({ disk, session: EARLIER_SESSION });
    first.relay.enqueue(ev('main_error', 9));
    first.relay.saveSync();
    const h = rig({ disk });
    h.state.offline = true;
    h.relay.restore(createJsonFile({ file: OUTBOX, fs: disk }).load());
    await h.advance(60 * MIN);
    assert.ok(h.tries.length > 3);
    assert.equal(h.relay.size(), 1);
    assert.deepEqual(disk.json(OUTBOX).launches.map((l) => [l.envelope.app_session_id, ns(l.events)]), [[EARLIER_SESSION, [9]]]);
    h.state.offline = false;
    await h.advance(5 * MIN);
    assert.deepEqual(h.posts.map((p) => [p.body.app_session_id, ns(p.body.events)]), [[EARLIER_SESSION, [9]]]);
    assert.equal(disk.files.has(OUTBOX), false);
  });

  test('tries are further and further apart, up to five minutes, whatever is recorded meanwhile; a send starts again at 30 s', async () => {
    const h = rig();
    h.state.offline = true;
    h.relay.enqueue(ev('rag_hit', 0));
    for (let n = 1; n <= 250; n++) { await h.advance(5_000); h.relay.enqueue(ev('rag_hit', n)); }
    const gaps = h.tries.slice(1).map((at, i) => (at - h.tries[i]) / 1000);
    assert.deepEqual(gaps, [30, 60, 120, 240, 300, 300]);
    h.state.offline = false;
    await h.advance(5 * MIN);
    assert.equal(h.relay.size(), 0);
    h.state.offline = true;
    h.tries.length = 0;
    h.relay.enqueue(ev('rag_hit', 251));
    await h.advance(95_000);
    assert.deepEqual(h.tries.slice(1).map((at, i) => (at - h.tries[i]) / 1000), [30]);
  });

  test('a server that is down (503, or a redirect to nowhere) is asked no more often than a network that is', async () => {
    const h = rig({ statuses: Array.from({ length: 50 }, (_, i) => (i % 2 ? 302 : 503)) });
    h.relay.enqueue(ev('rag_hit', 1));
    await h.advance(60 * MIN);
    assert.equal(h.relay.size(), 1);
    assert.ok(h.posts.length <= 16, `${h.posts.length} tries in an hour`);
  });

  test('a day offline with a full queue: only the bound drops, and every missing number is accounted for', async () => {
    let svc;
    const h = rig({ config: { maxQueue: 40 }, reportDropped: (properties) => svc.track({ name: 'diagnostics_dropped', properties }) });
    ({ svc } = service((r) => h.relay.enqueue(r), { localEnabled: false }));
    h.state.offline = true;
    for (let n = 1; n <= 600; n++) { svc.track({ name: 'rag_hit', properties: { n } }); await h.advance(MIN); }
    assert.equal(h.relay.size(), 40);
    assert.ok(h.relay.snapshot().filter((e) => e.name === 'diagnostics_dropped').length <= 1, 'a report at every try would fill the queue it reports on');
    h.state.offline = false;
    await h.advance(6 * MIN);
    svc.track({ name: 'rag_hit', properties: { n: 601 } });
    await h.advance(MIN);
    const seqs = h.sent().map((e) => e.seq);
    const said = h.sent().filter((e) => e.name === 'diagnostics_dropped').map((e) => e.properties);
    assert.deepEqual(new Set(said.map((p) => p.reason)), new Set(['queue_full']));
    assert.equal(said.reduce((sum, p) => sum + p.count, 0), Math.max(...seqs) - seqs.length);
  });

  test('a queue of 100 or more does not retry on every new event (three quick events used to burn the three tries)', async () => {
    const h = rig({ statuses: [503, 503, 503, 503] });
    for (let n = 1; n <= 100; n++) h.relay.enqueue(ev('rag_hit', n));
    await h.advance(0);
    assert.equal(h.posts.length, 1);
    for (let n = 101; n <= 110; n++) { h.relay.enqueue(ev('rag_hit', n)); await h.advance(100); }
    assert.equal(h.posts.length, 1, 'the next try waits for its time');
    assert.equal(h.relay.size(), 110);
  });
});

describe('every event says its order and its meeting', () => {
  test('seq starts at 1 and rises by one for each event that goes to the relay, and for no other', () => {
    const got = [];
    const { svc, local } = service((r) => got.push(r));
    svc.track({ name: 'rag_hit', properties: { n: 1, seq: 99, meeting_id: 'forged' } });
    svc.track({ name: 'local_only' });
    svc.configure({ enabled: false });
    svc.track({ name: 'rag_hit' });
    svc.configure({ enabled: true });
    svc.track({ name: 'made_up' });
    svc.track({ name: 'rag_hit' });
    assert.deepEqual(got.map((r) => [r.name, r.seq]), [['rag_hit', 1], ['made_up', 2], ['rag_hit', 3]]);
    assert.deepEqual(got[0].properties, { n: 1 });
    assert.deepEqual(local().map((r) => r.seq), [1, undefined, 2, 3], 'the local log shows the same numbers');
    const none = service(null);
    none.svc.track({ name: 'rag_hit' });
    assert.equal('seq' in none.local()[0], false, 'no relay (a dev run): not numbered');
  });

  test('a routine event dropped by the budget uses its number, so the gap on the server is the loss', async () => {
    const h = rig();
    const { svc } = service((r) => h.relay.enqueue(r));
    for (let i = 0; i < 152; i++) svc.track({ name: 'overlay_visibility', properties: { n: i } });
    svc.track({ name: 'rag_hit' });
    assert.deepEqual(h.relay.snapshot().slice(-2).map((r) => r.seq), [150, 153]);
  });

  test('meeting_id is there from the start of a meeting to its end, and only a uuid', () => {
    const got = [];
    const { svc } = service((r) => got.push(r));
    svc.track({ name: 'rag_hit' });
    svc.setMeetingId(MEETING);
    svc.track({ name: 'rag_hit' });
    svc.track({ name: 'rag_hit', meetingId: EARLIER_SESSION }); // notes of an earlier meeting, written during this one
    svc.track({ name: 'rag_hit', meetingId: 'demo-meeting' });  // another meeting whose id says nothing: not this one's
    svc.setMeetingId(null);
    svc.track({ name: 'rag_hit' });
    svc.setMeetingId('not a uuid');
    svc.track({ name: 'rag_hit' });
    assert.deepEqual(got.map((r) => r.meeting_id), [undefined, MEETING, EARLIER_SESSION, undefined, undefined, undefined]);
  });

  test('track stays cheap: the launch, meeting and order add almost nothing', () => {
    const h = rig();
    h.state.meeting = true;
    const { svc } = service((r) => h.relay.enqueue(r), { localEnabled: false });
    svc.setMeetingId(MEETING);
    for (let i = 0; i < 3000; i++) svc.track({ name: 'rag_hit', properties: { n: i } });
    const t0 = performance.now();
    for (let i = 0; i < 2000; i++) svc.track({ name: 'rag_hit', properties: { n: i } }); // each one also pushes one out
    const each = (performance.now() - t0) / 2000;
    console.log(`[track] ${(each * 1000).toFixed(0)} µs per event with a full queue (local log off)`);
    assert.ok(each < 2, `${each} ms`);
  });
});

describe('the meeting id is the one the meeting is saved under', () => {
  test('a meeting, its stop events and its notes; nothing after it; a resumed meeting keeps its id', async () => {
    const saved = [];
    globalThis.__relayTestDb = new Proxy({ saveMeeting: (m) => { saved.push(m.id); }, getLiveUsageOverflow: () => [], getUnprocessedMeetings: () => [] }, { get: (t, k) => (k in t ? t[k] : () => undefined) });
    const { IntelligenceManager, telemetryService } = await bundle(
      `export { IntelligenceManager } from './electron/IntelligenceManager'; ${SVC_ENTRY}`,
      [fakeElectron(tmp('relay-meeting-')),
        stub(/\/DatabaseManager$/, 'exports.DatabaseManager = { getInstance: () => globalThis.__relayTestDb };')],
    );
    const got = [];
    telemetryService.configure({ logFilePath: path.join(tmp('relay-log-'), 't.jsonl'), sinks: [{ name: 'natively', enabled: true }] });
    telemetryService.setRelay((r) => got.push(r));
    const im = new IntelligenceManager(new Proxy({}, { get: () => () => undefined })); // an LLMHelper that answers nothing
    const run = async (resume, metadata) => {
      got.length = 0;
      const id = im.beginLiveMeeting(Date.now() - 60_000, resume ? { resume } : undefined);
      if (metadata) im.setMeetingMetadata(metadata);
      telemetryService.track({ name: 'meeting_start' });
      telemetryService.track({ name: 'meeting_stop' });
      await im.stopMeeting();
      await settle();
      telemetryService.track({ name: 'app_start' });
      return id;
    };
    const id = await run();
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(saved[0], id, 'saved under the id the events carry');
    assert.ok(got.some((r) => r.name === 'post_call_summary_started'), got.map((r) => r.name).join());
    for (const r of got) assert.equal(r.meeting_id, r.name === 'app_start' ? undefined : id, r.name);
    const unsaved = await run(undefined, { doNotPersist: true });
    assert.deepEqual(got.map((r) => [r.name, r.properties.persisted, r.meeting_id]), [
      ['meeting_start', undefined, unsaved], ['meeting_stop', undefined, unsaved], ['meeting_stop', false, unsaved], ['app_start', undefined, undefined],
    ], 'the stop of a meeting that is not saved still says which one it was');
    const resumed = await run({ meetingId: MEETING, transcript: [], usage: [], startTime: Date.now() - 600_000, durationMs: 60_000, userNotes: '' });
    assert.equal(resumed, MEETING);
    assert.equal(got.find((r) => r.name === 'meeting_start').meeting_id, MEETING);
    assert.equal(got.find((r) => r.name === 'app_start').meeting_id, undefined);
    delete globalThis.__relayTestDb;
  });

  test('every post_call_summary event names its own meeting: the notes can be written while the next one runs', () => {
    const src = fs.readFileSync(path.join(ROOT, 'electron/MeetingPersistence.ts'), 'utf8');
    const sites = [...src.matchAll(/name: 'post_call_summary_[a-z]+',\n\s+(\w+)/g)];
    assert.equal(sites.length, 4);
    assert.deepEqual(new Set(sites.map((m) => m[1])), new Set(['meetingId']));
  });

  test('main clears it even when the teardown fails before the save', () => {
    const src = fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8');
    assert.match(src, /Background meeting teardown failed:', err\);\s+\} finally \{[\s\S]{0,300}telemetryService\.setMeetingId\(null\)/);
  });
});

describe('a build says whether it is a release', () => {
  const infoModule = () => bundle("export { readBuildKind } from './electron/services/telemetry/buildInfo';", [fakeElectron(os.tmpdir())]);
  const appPath = (over) => ({ isPackaged: true, appPath: path.join('Natively', 'resources', 'app.asar'), readFile: () => { throw new Error('ENOENT'); }, ...over });

  test('release unless the package was built with NATIVELY_DEV_BUILD=1; missing or damaged means release; unpackaged means dev', async () => {
    const { readBuildKind } = await infoModule();
    assert.equal(readBuildKind(appPath()), 'release', 'no file');
    for (const bad of ['', '{', 'null', '[]', '{"dev":1}', '{"dev":"true"}']) assert.equal(readBuildKind(appPath({ readFile: () => bad })), 'release', bad);
    assert.equal(readBuildKind(appPath({ isPackaged: false, readFile: () => '{"dev":false}' })), 'dev');

    // What the build script writes is what the app reads, from the place the package holds it.
    const root = tmp('build info ü-');
    const read = () => readBuildKind({ isPackaged: true, appPath: root, readFile: (f) => fs.readFileSync(f, 'utf8') });
    const outDir = path.join(root, 'dist-electron');
    writeBuildInfo({ outDir, env: { NATIVELY_DEV_BUILD: '1' } });
    assert.equal(read(), 'dev');
    for (const env of [{}, { NATIVELY_DEV_BUILD: '' }, { NATIVELY_DEV_BUILD: '0' }, { NATIVELY_DEV_BUILD: 'true' }]) {
      writeBuildInfo({ outDir, env });
      assert.equal(read(), 'release', 'an earlier dev build leaves nothing behind');
    }
  });

  test('every build writes it, and both packages carry it inside app.asar', () => {
    const src = fs.readFileSync(path.join(ROOT, 'scripts/build-electron.js'), 'utf8');
    assert.equal([...src.matchAll(/await recordBuildInfo\(\)/g)].length, 2, 'the build and the watch path');
    const { build: cfg } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const file = 'dist-electron/build-info.json';
    assert.ok(cfg.files.includes(file));
    for (const p of cfg.files.filter((f) => f.startsWith('!'))) assert.equal(minimatch(file, p.slice(1), { dot: true }), false, p);
    for (const p of cfg.asarUnpack) assert.equal(minimatch(file, p, { dot: true }), false, p);
    for (const os of ['mac', 'win']) assert.equal(cfg[os].files, undefined, `${os}: no file list of its own`);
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

  test('the envelope, meeting_id and seq pass the validator unchanged, for this launch and an earlier one', async () => {
    const server = await import(pathToFileURL(SERVER_LIB).href);
    const h = rig();
    h.relay.restore({ v: 2, launches: [{ envelope: { app_session_id: EARLIER_SESSION, app_version: '3.3.2', platform: 'win32', os_version: '10.0.19045', arch: 'x64', build: 'release' }, events: [ev('main_error', 41, { timestamp: new Date().toISOString(), status: 'error', meeting_id: MEETING })] }] });
    const { svc } = service((r) => h.relay.enqueue(r), { catalogue: undefined });
    svc.track({ name: 'app_start', properties: { platform: 'win32', release: '3.4.0' } });
    svc.setMeetingId(MEETING);
    svc.track({ name: 'stt_error', provider: 'natively', status: 'error', properties: { kind: 'auth', channel: 'system' } });
    svc.setMeetingId(null);
    svc.track({ name: 'diagnostics_dropped', properties: { count: 3, reason: 'queue_full' } });
    await h.advance(60_000);
    assert.equal(h.posts.length, 2);
    const props = h.posts.map((p) => { const v = server.validateDesktopBatch(p.body, Date.now()); assert.equal(v.ok, true); assert.equal(v.rejected, 0); return v; });
    const env = (v) => v.events.map((e) => [e.name, e.properties.app_session_id, e.properties.os_version, e.properties.arch, e.properties.build, e.properties.meeting_id, e.properties.seq]);
    assert.deepEqual(env(props[0]), [['main_error', EARLIER_SESSION, '10.0.19045', 'x64', 'release', MEETING, 41]]);
    assert.equal(props[0].appVersion, '3.3.2');
    assert.deepEqual(env(props[1]), [
      ['app_start', SESSION, '10.0.22631', 'x64', 'release', undefined, 1],
      ['stt_error', SESSION, '10.0.22631', 'x64', 'release', MEETING, 2],
      ['diagnostics_dropped', SESSION, '10.0.22631', 'x64', 'release', undefined, 3],
    ]);
    assert.deepEqual([props[1].events[2].properties.count, props[1].events[2].properties.reason], [3, 'queue_full']);
    // The real values of this machine pass too (Darwin or Windows release strings).
    const v = server.validateDesktopBatch({ ...h.posts[1].body, os_version: os.release(), arch: process.arch, build: 'dev' }, Date.now());
    assert.deepEqual([v.events[0].properties.os_version, v.events[0].properties.arch, v.events[0].properties.build], [os.release(), process.arch, 'dev']);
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

describe('desktopRelay.ts, run against a real folder', () => {
  test('a launch keeps what an earlier one left, saves both at quit, and the switch removes the outbox (the budget stays)', async () => {
    const userData = tmp('relay user data ü-');
    const outbox = path.join(userData, 'telemetry_outbox.json');
    const budget = path.join(userData, 'telemetry_budget.json');
    const earlier = { envelope: { app_session_id: EARLIER_SESSION, app_version: '3.3.2', platform: 'darwin', os_version: '25.0.0', arch: 'arm64', build: 'release' }, events: [ev('main_error', 7)] };
    fs.writeFileSync(outbox, JSON.stringify({ v: 2, launches: [earlier] }));
    const before = process.env.NATIVELY_TELEMETRY_ENDPOINT;
    process.env.NATIVELY_TELEMETRY_ENDPOINT = 'http://127.0.0.1:9/never-reached';
    try {
      const m = await bundle(`export * from './electron/services/telemetry/desktopRelay'; ${SVC_ENTRY}`, [fakeElectron(userData)]);
      assert.ok(m.startDesktopRelay(), 'started');
      m.telemetryService.configure({ userDataPath: userData, sinks: [{ name: 'natively', enabled: true }] });
      m.telemetryService.track({ name: 'app_start', properties: { platform: process.platform, release: '0' } });
      m.reportMainError('uncaught_exception', new Error('boom'));
      const saved = JSON.parse(fs.readFileSync(outbox, 'utf8'));
      assert.deepEqual(saved.launches[0], earlier, 'the earlier launch is untouched');
      const { app_session_id: launchId, ...env } = saved.launches[1].envelope;
      assert.match(launchId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.deepEqual(env, { app_version: '0', platform: process.platform, os_version: os.release(), arch: process.arch, build: 'dev' });
      assert.deepEqual(saved.launches[1].events.map((e) => [e.name, e.seq]), [['app_start', 1], ['main_error', 2]]);
      m.stopAndSaveDesktopRelaySync();
      assert.equal(JSON.parse(fs.readFileSync(outbox, 'utf8')).launches.length, 2);
      fs.writeFileSync(budget, '{"v":1,"day":"2026-12-17","count":3}');
      m.clearDesktopRelay();
      assert.deepEqual(fs.readdirSync(userData).filter((f) => f.startsWith('telemetry_')), ['telemetry_budget.json']);
      assert.deepEqual(JSON.parse(fs.readFileSync(budget, 'utf8')), { v: 1, day: '2026-12-17', count: 3 });
    } finally {
      if (before === undefined) delete process.env.NATIVELY_TELEMETRY_ENDPOINT; else process.env.NATIVELY_TELEMETRY_ENDPOINT = before;
    }
  });
});

describe('desktopRelay.ts beside the funnel, both for real', () => {
  const FUNNEL = 'http://127.0.0.1:9/v1/telemetry/funnel';
  const RELAY = 'http://127.0.0.1:9/v1/telemetry/desktop';
  /** Both senders from source in one bundle, as in main.js, on a registered install and a fetch that answers 200. */
  async function launch(run) {
    const userData = tmp('relay funnel ü-');
    fs.writeFileSync(path.join(userData, 'install_id.txt'), INSTALL);
    fs.writeFileSync(path.join(userData, 'funnel_state.json'), JSON.stringify({ tokens: { [INSTALL]: 'fit1.tok.sig' } }));
    const env = { NATIVELY_TELEMETRY_ENDPOINT: RELAY, NATIVELY_FUNNEL_ENDPOINT: FUNNEL, NATIVELY_FUNNEL_ENABLED: undefined };
    const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    const setEnv = (vars) => { for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
    const realFetch = globalThis.fetch;
    const posts = [];
    setEnv(env);
    globalThis.fetch = async (url, init) => {
      posts.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    let relay;
    try {
      const m = await bundle(`export { startDesktopRelay } from './electron/services/telemetry/desktopRelay'; export { funnelTelemetry } from './electron/services/FunnelTelemetry'; export { SettingsManager } from './electron/services/SettingsManager'; ${SVC_ENTRY}`, [fakeElectron(userData)]);
      relay = m.startDesktopRelay();
      m.telemetryService.configure({ userDataPath: userData, sinks: [{ name: 'natively', enabled: true }] });
      // As the set-usage-statistics handler does.
      const usageStatistics = (on) => { assert.equal(m.SettingsManager.getInstance().set('telemetryEnabled', on), true); m.telemetryService.configure({ enabled: on }); };
      await run({ ...m, relay, usageStatistics, to: (url) => posts.filter((p) => p.url === url).map((p) => p.body) });
    } finally {
      relay?.stop();
      globalThis.fetch = realFetch;
      setEnv(before);
    }
  }

  test('a funnel post and a relay post of one launch carry the same app_session_id', () => launch(async ({ relay, telemetryService, funnelTelemetry, to }) => {
    funnelTelemetry.meetingStarted(0, 'overlay');
    funnelTelemetry.meetingEnded(0);
    await funnelTelemetry.tick();
    telemetryService.track({ name: 'app_start', properties: { platform: process.platform, release: '0' } });
    assert.equal(await relay.flush(), 'sent');
    const funnelIds = new Set(to(FUNNEL).flatMap((b) => b.events.map((e) => e.app_session_id)));
    const relayIds = new Set(to(RELAY).map((b) => b.app_session_id));
    assert.equal(funnelIds.size, 1);
    assert.deepEqual(relayIds, funnelIds);
    // The server drops an id that is not a strict uuid.
    assert.match([...relayIds][0], /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  }));

  test('Usage statistics switched on during a meeting: nothing is sent until the meeting ends', () => launch(async ({ relay, telemetryService, funnelTelemetry, usageStatistics, to }) => {
    usageStatistics(false);
    telemetryService.setMeetingId(MEETING); // what IntelligenceManager.beginLiveMeeting does, whatever the switch says
    funnelTelemetry.meetingStarted(0, 'overlay');
    assert.equal(funnelTelemetry.meetingRunning(), false, 'the funnel ignored a meeting that began with the switch off');
    usageStatistics(true);
    telemetryService.track({ name: 'stt_error', provider: 'natively', status: 'error', properties: { kind: 'auth', channel: 'system' } });
    assert.equal(await relay.flush(), 'held');
    assert.equal(to(RELAY).length, 0);
    telemetryService.setMeetingId(null);
    assert.equal(await relay.flush(), 'sent');
    assert.deepEqual(to(RELAY).flatMap((b) => b.events.map((e) => [e.name, e.meeting_id])), [['stt_error', MEETING]]);
  }));

  test('the funnel saying a meeting runs still holds it, with or without an id', () => launch(async ({ relay, telemetryService, funnelTelemetry, to }) => {
    funnelTelemetry.meetingStarted(0, 'overlay');
    telemetryService.track({ name: 'app_start', properties: { platform: process.platform, release: '0' } });
    assert.equal(await relay.flush(), 'held');
    funnelTelemetry.meetingEnded(0);
    assert.equal(await relay.flush(), 'sent');
    assert.equal(to(RELAY).length, 1);
  }));
});

describe('main.ts wiring', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron/main.ts'), 'utf8');
  test('the relay starts with telemetry, both crash handlers report, quit flushes, the sink flag rides on every sink build', () => {
    assert.match(src, /buildTelemetrySinks\(isUndetectable, telemetrySinkDeps\(\)\);\s+require\('\.\/services\/telemetry\/desktopRelay'\)\.startDesktopRelay\(\);\s+mainTelemetryConfigured = true;/);
    assert.match(src, /process\.on\('uncaughtException', \(err\) => \{[\s\S]{0,600}emergencyCloseDatabase\('uncaughtException'\);[\s\S]{0,300}reportMainError\('uncaught_exception', err\)/, 'after the database is closed');
    assert.match(src, /saveDesktopRelaySync\(\); \} catch \{[^}]*\} \}\n\s+terminateAfterFatalError\('unhandledRejection-loop-giveup'/);
    assert.match(src, /process\.on\('unhandledRejection', \(reason, promise\) => \{\s+if \(mainTelemetryConfigured\) \{ try \{ require\('\.\/services\/telemetry\/desktopRelay'\)\.reportMainError\('unhandled_rejection', reason\)/);
    assert.match(src, /checkpointDatabase\('before-quit'\);\s+\/\/ Diagnostics still queued[^\n]*\n(?:\s+\/\/[^\n]*\n)+\s+try \{ require\('\.\/services\/telemetry\/desktopRelay'\)\.stopAndSaveDesktopRelaySync\(\); \}/);
    // No send at quit: one that got out after the save would go again from
    // the saved copy at the next launch (review 2026-12-15).
    assert.doesNotMatch(src, /flushDesktopRelay/);
    const relaySrcT = fs.readFileSync(path.join(ROOT, 'electron/services/telemetry/desktopRelay.ts'), 'utf8');
    assert.match(relaySrcT, /invalidateToken: \(installId: string\) => require\('\.\.\/FunnelTelemetry'\)\.funnelTelemetry\.invalidateInstallToken\(installId\)/);
    assert.match(src, /name: 'stt_error', provider, status: 'error',\s+properties: \{ kind: verdict\.kind,/);
    const sttErrorAt = src.indexOf("name: 'stt_error'");
    assert.doesNotMatch(src.slice(sttErrorAt, src.indexOf('});', sttErrorAt)), /message/i, 'never the message');
    assert.match(src, /relay: require\('\.\/services\/telemetry\/desktopRelay'\)\.desktopRelayEnabled\(\),/);
  });
  test('the relay is on only in packaged builds (or a dev build pointed at its own server)', () => {
    const relaySrc = fs.readFileSync(path.join(ROOT, 'electron/services/telemetry/desktopRelay.ts'), 'utf8');
    assert.match(relaySrc, /return !!env\.NATIVELY_TELEMETRY_ENDPOINT \|\| \(app\?\.isPackaged === true\);/);
    assert.match(relaySrc, /isEnabled: usageStatisticsOn/);
    assert.match(relaySrc, /path\.join\(app\.getPath\('userData'\), 'telemetry_outbox\.json'\)/);
    assert.match(relaySrc, /path\.join\(app\.getPath\('userData'\), 'telemetry_budget\.json'\)/);
    assert.match(relaySrc, /app_session_id: getAppSessionId\(\), os_version: os\.release\(\), arch: process\.arch, build: buildKind\(\)/);
    assert.ok(!/AXIOM|SENTRY_DSN|POSTHOG/.test(relaySrc), 'no telemetry key in the app');
  });
});
