// Server notices (2026-12-20), Task 11 follow-up: NoticeService behaviour,
// through its injectable constructor options, against a local node:http
// server. Runs the built bundle (npm run build:electron first) under
// ELECTRON_RUN_AS_NODE, so no window and no real profile. Paths come from
// os.tmpdir + path.join; nothing here depends on the platform.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const { NoticeService, mimeForImageUrl, devServerTrusted, noticeBuild, NOTICE_IDENTITY_HEADERS } = require(path.join(root, 'dist-electron/electron/services/notices/NoticeService.js'));
const { NOTICE_IMAGE_BASE, NOTICE_PUBLIC_KEYS } = await import(new URL('../../../src/lib/notices/noticeKeys.mjs', import.meta.url).href);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notice-service-'));
const freshDir = () => fs.mkdtempSync(path.join(tmpRoot, 'ud-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- one local server for every test ----------
const seen = [];
let checkHandler = (req, res) => {
  res.writeHead(200, { etag: '"e1"', 'content-type': 'application/json' });
  res.end(JSON.stringify({ v: 1, campaigns: [], next_check_after_s: 86400, global_gap_hours: 24 }));
};
const server = http.createServer((req, res) => {
  seen.push({ method: req.method, url: req.url, headers: req.headers });
  if (req.url === '/v1/notices') return checkHandler(req, res);
  if (req.url === '/v1/notices/events') { res.writeHead(202); return res.end(); }
  if (req.url === '/img/ok.png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(Buffer.from([1, 2, 3, 4])); }
  if (req.url === '/img/big.png') { res.writeHead(200); return res.end(Buffer.alloc(1024 * 1024 + 1)); }
  if (req.url === '/img/redirect.png') { res.writeHead(302, { location: '/img/ok.png' }); return res.end(); }
  // no content-length: the 1 MiB cap must hold while the body streams
  if (req.url === '/img/stream-big.png') { res.writeHead(200, { 'content-type': 'image/png' }); return streamBytes(res, 1024 * 1024 + 1); }
  res.writeHead(404); res.end();
});
/** Writes `total` bytes in 64 KiB chunks with no content-length (chunked), then ends. */
function streamBytes(res, total) {
  let left = total;
  const chunk = Buffer.alloc(64 * 1024, 32);
  const next = () => {
    while (left > 0) {
      const n = Math.min(left, chunk.length);
      left -= n;
      if (!res.write(chunk.subarray(0, n))) { res.once('drain', next); return; }
    }
    res.end();
  };
  res.on('error', () => {});
  next();
}
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const NOTICES_URL = `${origin}/v1/notices`;
after(() => {
  server.close();
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* Windows may hold a file briefly */ }
});

const lastCheck = () => [...seen].reverse().find((s) => s.url === '/v1/notices');
// A build with no public keys makes no checks (finding 10, 2026-12-21), so the
// services here trust the public test key (its private half is not needed:
// nothing in this file is signed).
const TEST_KEY = JSON.parse(fs.readFileSync(path.join(root, 'src/lib/notices/__tests__/fixtures/test-key.json'), 'utf8'));
const service = (over = {}) => new NoticeService({
  dev: true,
  env: { NATIVELY_NOTICES_URL: NOTICES_URL },
  dir: freshDir(),
  keys: [TEST_KEY],
  telemetryOn: () => true,
  installId: () => 'install-1',
  installToken: async () => 'token-1',
  credentials: () => ({ key: 'nk_test_key', trial: null, ownKeys: true }),
  ...over,
});

/** fetchImpl that serves NOTICE_IMAGE_BASE<name> from the local /img/<name>, keeping the caller's options. */
const imageFetch = (opts = {}) => async (url, init) => {
  const local = `${origin}/img/${String(url).slice(NOTICE_IMAGE_BASE.length)}`;
  const res = await fetch(local, init);
  const out = new Response(res.body, { status: res.status, headers: res.headers });
  if (opts.reportUrl) Object.defineProperty(out, 'url', { value: opts.reportUrl });
  return out;
};

// ---------- dev gate ----------

test('an unpackaged run without NATIVELY_NOTICES_URL is inert', async () => {
  const before = seen.length;
  const s = service({ env: {} });
  assert.equal(s.enabled(), false);
  s.start();
  await s.checkIfDue('launcher_shown', { force: true });
  assert.equal(s.current(), null);
  assert.equal(s.record('campaign-aaaa', 'shown'), false);
  assert.equal(seen.length, before, 'no request at all');
});

test('a packaged run uses the API base, never NATIVELY_NOTICES_URL, and ignores test keys', async () => {
  const keyFile = path.join(root, 'src/lib/notices/__tests__/fixtures/test-key.json');
  const compiled = [{ id: 'compiled1', rank: 1, x: TEST_KEY.x }];
  const s = service({
    dev: false,
    keys: compiled,
    env: { NATIVELY_API_URL: origin, NATIVELY_NOTICES_URL: 'http://127.0.0.1:1/v1/notices', NATIVELY_NOTICES_TEST_KEYS: keyFile },
  });
  assert.deepEqual(s.loadKeys(), compiled, 'the compiled keys, not the test key file');
  assert.deepEqual(service({ dev: false, keys: undefined }).loadKeys(), NOTICE_PUBLIC_KEYS, 'default: NOTICE_PUBLIC_KEYS');
  const before = seen.length;
  s.start();
  await s.checkIfDue('launcher_shown');
  assert.ok(seen.length > before);
  assert.equal(lastCheck().url, '/v1/notices');
  s.shutdown();

  const d = service({ keys: undefined, env: { NATIVELY_NOTICES_URL: NOTICES_URL, NATIVELY_NOTICES_TEST_KEYS: keyFile } });
  assert.deepEqual(d.loadKeys().map((k) => k.id), ['test1'], 'an unpackaged run reads the test key file');
});

test('a development server gets the key only over https or on this machine', () => {
  assert.equal(devServerTrusted('https://staging.example.com/v1/notices'), true);
  assert.equal(devServerTrusted('http://127.0.0.1:8787/v1/notices'), true);
  assert.equal(devServerTrusted('http://localhost:8787/v1/notices'), true);
  assert.equal(devServerTrusted('http://192.168.1.20:8787/v1/notices'), false);
  assert.equal(devServerTrusted('http://example.com/v1/notices'), false);
  assert.equal(devServerTrusted('not a url'), false);
});

// ---------- headers ----------

test('Usage statistics on: install id and token go with the check; key, schema, own keys, platform as data', async () => {
  const s = service();
  s.start();
  await s.checkIfDue('launcher_shown');
  const h = lastCheck().headers;
  assert.equal(h['x-install-id'], 'install-1');
  assert.equal(h['x-install-token'], 'token-1');
  assert.equal(h['x-natively-key'], 'nk_test_key');
  assert.equal(h['x-trial-token'], undefined);
  assert.equal(h['x-natively-own-keys'], '1');
  assert.equal(h['x-natively-notice-schema'], '1');
  assert.equal(h['x-natively-platform'], process.platform);
  s.shutdown();
});

test('Usage statistics off: no install id, no install token, no events sent', async () => {
  let idAsked = 0;
  let tokenAsked = 0;
  const s = service({
    telemetryOn: () => false,
    installId: () => { idAsked += 1; return 'install-1'; },
    installToken: async () => { tokenAsked += 1; return 'token-1'; },
    credentials: () => ({ key: null, trial: 'trial-tok', ownKeys: false }),
  });
  s.start();
  await s.checkIfDue('launcher_shown');
  const h = lastCheck().headers;
  assert.equal(h['x-install-id'], undefined);
  assert.equal(h['x-install-token'], undefined);
  assert.equal(h['x-trial-token'], 'trial-tok');
  assert.equal(h['x-natively-own-keys'], undefined);
  assert.equal(idAsked + tokenAsked, 0);
  const before = seen.length;
  assert.equal(await s.postEvents([{ campaign_id: 'campaign-aaaa', event: 'shown', occurred_at: new Date().toISOString() }]), false);
  assert.equal(seen.length, before, 'nothing posted');
  s.shutdown();
});

// ---------- check answers ----------

test('check answers map to 200 / 304 / error, and an oversized answer is an error', async () => {
  const s = service();
  checkHandler = (req, res) => { res.writeHead(304, { etag: '"e1"', 'x-next-check-after': '7200', 'x-global-gap-hours': '12' }); res.end(); };
  assert.deepEqual(await s.request({ etag: '"e1"' }), { status: 304, nextCheckAfterS: 7200, globalGapHours: 12 });
  assert.equal(lastCheck().headers['if-none-match'], '"e1"');
  checkHandler = (req, res) => { res.writeHead(503, { 'retry-after': '60' }); res.end(); };
  assert.deepEqual(await s.request({ etag: null }), { status: 'error' });
  checkHandler = (req, res) => { res.writeHead(200, { etag: '"big"' }); res.end(Buffer.alloc(1024 * 1024 + 10, 32)); };
  assert.deepEqual(await s.request({ etag: null }), { status: 'error' });
  checkHandler = (req, res) => { res.writeHead(200, { etag: '"e2"' }); res.end('{"v":1,"campaigns":[]}'); };
  assert.deepEqual(await s.request({ etag: null }), { status: 200, etag: '"e2"', body: '{"v":1,"campaigns":[]}' });
  checkHandler = (req, res) => {
    res.writeHead(200, { etag: '"e1"', 'content-type': 'application/json' });
    res.end(JSON.stringify({ v: 1, campaigns: [], next_check_after_s: 86400, global_gap_hours: 24 }));
  };
});

// ---------- pictures ----------

test('pictures: only the allowed origin, no redirects, at most 1 MiB', async () => {
  const s = service({ fetchImpl: imageFetch() });
  assert.deepEqual([...(await s.fetchImage(`${NOTICE_IMAGE_BASE}ok.png`))], [1, 2, 3, 4]);
  assert.equal(await s.fetchImage('https://evil.example.com/ok.png'), null, 'other origin');
  assert.equal(await s.fetchImage(`${NOTICE_IMAGE_BASE}big.png`), null, 'over 1 MiB');
  assert.equal(await s.fetchImage(`${NOTICE_IMAGE_BASE}redirect.png`), null, 'redirect refused');
  const moved = service({ fetchImpl: imageFetch({ reportUrl: 'https://evil.example.com/ok.png' }) });
  assert.equal(await moved.fetchImage(`${NOTICE_IMAGE_BASE}ok.png`), null, 'answer from another URL');
});

test('2026-12-21: NATIVELY_NOTICES_IMAGE_BASE: a development run fetches pictures from it, a packaged run ignores it', async () => {
  const localBase = `${origin}/img/`;
  const dev = service({ env: { NATIVELY_NOTICES_URL: NOTICES_URL, NATIVELY_NOTICES_IMAGE_BASE: localBase } });
  assert.equal(dev.imageBase(), localBase);
  assert.deepEqual([...(await dev.fetchImage(`${localBase}ok.png`))], [1, 2, 3, 4], 'the local folder, straight from the server');
  assert.equal(await dev.fetchImage(`${NOTICE_IMAGE_BASE}ok.png`), null, 'only the one folder this run trusts');

  const packaged = service({
    dev: false,
    fetchImpl: imageFetch(),
    env: { NATIVELY_API_URL: origin, NATIVELY_NOTICES_IMAGE_BASE: localBase },
  });
  assert.equal(packaged.imageBase(), NOTICE_IMAGE_BASE);
  assert.equal(await packaged.fetchImage(`${localBase}ok.png`), null, 'the override is refused');
  assert.deepEqual([...(await packaged.fetchImage(`${NOTICE_IMAGE_BASE}ok.png`))], [1, 2, 3, 4]);

  const unset = service({ fetchImpl: imageFetch() });
  assert.equal(unset.imageBase(), NOTICE_IMAGE_BASE, 'a development run without it uses the bucket');
});

test('picture types come from the extension: png, jpg, jpeg, webp only', () => {
  assert.equal(mimeForImageUrl(`${NOTICE_IMAGE_BASE}a.png`), 'image/png');
  assert.equal(mimeForImageUrl(`${NOTICE_IMAGE_BASE}a.JPG`), 'image/jpeg');
  assert.equal(mimeForImageUrl(`${NOTICE_IMAGE_BASE}a.jpeg`), 'image/jpeg');
  assert.equal(mimeForImageUrl(`${NOTICE_IMAGE_BASE}a.webp`), 'image/webp');
  assert.equal(mimeForImageUrl(`${NOTICE_IMAGE_BASE}a.gif`), null);
  assert.equal(mimeForImageUrl(`${NOTICE_IMAGE_BASE}a.svg`), null);
  assert.equal(mimeForImageUrl('not a url'), null);
});

// ---------- storage ----------

test('a failed save is retried and nothing is lost', async () => {
  const dir = freshDir();
  const file = path.join(dir, 'server-notices.json');
  // a folder where the temp file goes: every write fails until it is gone
  const blocker = `${file}.tmp`;
  fs.mkdirSync(blocker);
  const s = service({ dir, saveRetryMs: 100 });
  s.start();
  await s.checkIfDue('launcher_shown');
  await sleep(800); // debounce (500 ms) + the failed write
  assert.equal(fs.existsSync(file), false);
  fs.rmSync(blocker, { recursive: true });
  await sleep(1500); // retries at 100, 200, 400 ms ...
  assert.equal(fs.existsSync(file), true, 'written once the write can succeed');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).etag, '"e1"');
  s.shutdown();
});

test('shutdown writes the pending state at once', async () => {
  const dir = freshDir();
  const s = service({ dir });
  s.start();
  await s.checkIfDue('launcher_shown');
  s.shutdown(); // before the 500 ms debounce
  const file = path.join(dir, 'server-notices.json');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).etag, '"e1"');
  assert.equal(fs.existsSync(`${file}.quit.tmp`), false);
});

// ---------- final review fixes (2026-12-20) ----------

test('a redirect on the check or the events post is a failure, never followed', async () => {
  const inits = [];
  const spy = async (url, init) => { inits.push({ url: String(url), redirect: init?.redirect }); return fetch(url, init); };
  const s = service({ fetchImpl: spy });
  await s.request({ etag: null });
  await s.postEvents([{ campaign_id: 'campaign-aaaa', event: 'shown', occurred_at: new Date().toISOString() }]);
  assert.deepEqual(inits.map((i) => i.redirect), ['error', 'error']);
  // and against a real 3xx: the check is an error (the client retries later), not the target's answer
  checkHandler = (req, res) => { res.writeHead(302, { location: '/img/ok.png' }); res.end(); };
  assert.deepEqual(await s.request({ etag: null }), { status: 'error' });
  checkHandler = (req, res) => {
    res.writeHead(200, { etag: '"e1"', 'content-type': 'application/json' });
    res.end(JSON.stringify({ v: 1, campaigns: [], next_check_after_s: 86400, global_gap_hours: 24 }));
  };
});

test('an unreadable state file: nothing is shown this session, checks go on', async () => {
  const fakeNotice = { campaignId: 'campaign-aaaa', payload: { images: [] }, images: {} };
  // readable (missing) file: the held notice is handed on
  const ok = service();
  ok.start();
  await ok.checkIfDue('launcher_shown');
  ok.client.current = () => fakeNotice;
  assert.equal(ok.current()?.campaignId, 'campaign-aaaa');
  ok.shutdown();

  // a folder where the file should be: the read fails with something other than ENOENT
  const dir = freshDir();
  fs.mkdirSync(path.join(dir, 'server-notices.json'));
  const s = service({ dir });
  const before = seen.length;
  s.start();
  await s.checkIfDue('launcher_shown');
  assert.ok(seen.length > before, 'the check still ran');
  s.client.current = () => fakeNotice;
  assert.equal(s.current(), null, 'with the shows history unknown, a max_shows:1 notice must not show again');
  s.shutdown();
  assert.equal(fs.statSync(path.join(dir, 'server-notices.json')).isDirectory(), true, 'the file is left as it was');
});

test('quit during an async write with nothing pending writes the latest state at once', async () => {
  const dir = freshDir();
  const file = path.join(dir, 'server-notices.json');
  const s = service({ dir });
  s.start();
  // hold the write queue so the debounced write is queued but not finished
  let release;
  s.writing = new Promise((r) => { release = r; });
  await s.checkIfDue('launcher_shown');
  await sleep(700); // the 500 ms debounce fired: pending is null, the write is in flight
  assert.equal(s.pending, null);
  assert.equal(s.writeInFlight, true);
  assert.equal(fs.existsSync(file), false);
  s.shutdown();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).etag, '"e1"', 'written synchronously on quit');
  release();
  await sleep(100);
  assert.equal(s.writeInFlight, false);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).etag, '"e1"');
  assert.equal(fs.existsSync(`${file}.tmp`), false, 'the older async write stood down');
});

// ---------- review fixes 2026-12-21 ----------

test('finding 10: no public keys (and no test keys) → no checks, no events, nothing sent', async () => {
  for (const over of [
    { dev: false, keys: [], env: { NATIVELY_API_URL: origin } },
    { keys: [] }, // an unpackaged run with a server but no NATIVELY_NOTICES_TEST_KEYS
  ]) {
    const before = seen.length;
    const s = service(over);
    let changes = 0;
    s.setOnChange(() => { changes += 1; });
    s.start();
    await s.checkIfDue('launcher_shown', { force: true });
    s.noteServerVersion('v-new');
    s.noteCredentialsChanged();
    await sleep(20);
    assert.equal(s.current(), null);
    assert.equal(s.record('campaign-aaaa', 'shown'), false);
    s.shutdown();
    assert.equal(seen.length, before, 'no request at all');
    assert.equal(changes, 0);
  }
  // the shipped list holds the real keys now (rank 1 signs, rank 2 is the next key)
  assert.deepEqual(NOTICE_PUBLIC_KEYS.map((k) => k.rank), [1, 2]);
});

test('finding 1: start() tells the launcher to read again, at once and after the launch check', async () => {
  let changes = 0;
  const s = service();
  s.setOnChange(() => { changes += 1; });
  // a 304: the held set does not change, so the client itself reports nothing
  checkHandler = (req, res) => { res.writeHead(304, { etag: '"e1"' }); res.end(); };
  try {
    s.start();
    assert.equal(changes, 1, 'once the stored state is loaded');
    await sleep(50);
    assert.equal(changes, 2, 'again once the launch check is through');
  } finally {
    checkHandler = (req, res) => {
      res.writeHead(200, { etag: '"e1"', 'content-type': 'application/json' });
      res.end(JSON.stringify({ v: 1, campaigns: [], next_check_after_s: 86400, global_gap_hours: 24 }));
    };
    s.shutdown();
  }
});

test('finding 7: of the identity headers only the licence hash goes; never x-natively-device', async () => {
  assert.deepEqual([...NOTICE_IDENTITY_HEADERS], ['x-natively-licence']);
  for (const telemetry of [true, false]) {
    const s = service({
      telemetryOn: () => telemetry,
      identityHeaders: () => ({ 'x-natively-device': 'HW-1234567890', 'x-natively-licence': 'a'.repeat(64), 'x-other': '1' }),
    });
    s.start();
    await s.checkIfDue('launcher_shown', { force: true });
    const h = lastCheck().headers;
    assert.equal(h['x-natively-device'], undefined, `no device id (Usage statistics ${telemetry ? 'on' : 'off'})`);
    assert.equal(h['x-other'], undefined);
    assert.equal(h['x-natively-licence'], 'a'.repeat(64));
    s.shutdown();
  }
});

test('finding 8: the trial placeholder key is no key, so the trial token goes', async () => {
  const s = service({ credentials: () => ({ key: '__trial__', trial: 'trial-tok', ownKeys: false }) });
  s.start();
  await s.checkIfDue('launcher_shown', { force: true });
  const h = lastCheck().headers;
  assert.equal(h['x-natively-key'], undefined);
  assert.equal(h['x-trial-token'], 'trial-tok');
  s.shutdown();
});

test('finding 9: x-natively-build is dev, unofficial (packaged without premium) or release', async () => {
  assert.equal(noticeBuild('dev', false), 'dev');
  assert.equal(noticeBuild('dev', true), 'dev');
  assert.equal(noticeBuild('release', true), 'unofficial');
  assert.equal(noticeBuild('release', false), 'release');
  const s = service({ build: () => 'unofficial' });
  s.start();
  await s.checkIfDue('launcher_shown', { force: true });
  assert.equal(lastCheck().headers['x-natively-build'], 'unofficial');
  s.shutdown();
});

test('finding 3 + 6: the hooks reach the one service through globalThis', async () => {
  const hooks = require(path.join(root, 'dist-electron/electron/services/notices/noticeHooks.js'));
  const slot = Symbol.for('natively.notices.service');
  const prev = globalThis[slot];
  const calls = [];
  globalThis[slot] = {
    noteServerVersion: (v) => calls.push(['version', v]),
    noteCredentialsChanged: () => calls.push(['credentials']),
  };
  try {
    hooks.noteNoticesVersion(new Response('', { headers: { 'x-natively-notices': 'abc123' } }));
    hooks.noteNoticesVersion(new Response('')); // no header: nothing
    hooks.noteNoticesVersion(null);
    hooks.noticeCredentialsChanged();
    assert.deepEqual(calls, [['version', 'abc123'], ['credentials']]);
    delete globalThis[slot];
    hooks.noteNoticesVersion(new Response('', { headers: { 'x-natively-notices': 'abc123' } })); // no service yet: harmless
    hooks.noticeCredentialsChanged();
  } finally {
    if (prev) globalThis[slot] = prev; else delete globalThis[slot];
  }
});

// ---------- leftover fixes 2026-12-21 ----------

test('item 23: the 1 MiB cap holds mid-stream (no content-length) for the check body and for a picture', async () => {
  const s = service({ fetchImpl: undefined });
  checkHandler = (req, res) => { res.writeHead(200, { etag: '"stream"', 'content-type': 'application/json' }); streamBytes(res, 1024 * 1024 + 1); };
  try {
    assert.deepEqual(await s.request({ etag: null }), { status: 'error' });
  } finally {
    checkHandler = (req, res) => {
      res.writeHead(200, { etag: '"e1"', 'content-type': 'application/json' });
      res.end(JSON.stringify({ v: 1, campaigns: [], next_check_after_s: 86400, global_gap_hours: 24 }));
    };
  }
  const p = service({ fetchImpl: imageFetch() });
  assert.equal(await p.fetchImage(`${NOTICE_IMAGE_BASE}stream-big.png`), null, 'a streamed picture over 1 MiB');
  assert.deepEqual([...(await p.fetchImage(`${NOTICE_IMAGE_BASE}ok.png`))], [1, 2, 3, 4], 'a small one still loads');
});

test('item 23: a plain-http development server that is not this machine gets no key and no trial token', async () => {
  const sent = [];
  const capture = async (url, init) => {
    sent.push({ url: String(url), headers: { ...(init?.headers ?? {}) } });
    return new Response(JSON.stringify({ v: 1, campaigns: [], next_check_after_s: 86400, global_gap_hours: 24 }), { status: 200, headers: { etag: '"x"' } });
  };
  for (const creds of [{ key: 'nk_test_key', trial: null, ownKeys: false }, { key: null, trial: 'trial-tok', ownKeys: false }]) {
    for (const url of ['http://192.168.1.20:8787/v1/notices', 'http://example.com/v1/notices']) {
      sent.length = 0;
      const s = service({ env: { NATIVELY_NOTICES_URL: url }, fetchImpl: capture, credentials: () => creds });
      await s.request({ etag: null });
      assert.equal(sent.length, 1);
      assert.equal(sent[0].url, url);
      assert.equal(sent[0].headers['x-natively-key'], undefined, `${url}: no key`);
      assert.equal(sent[0].headers['x-trial-token'], undefined, `${url}: no trial token`);
    }
  }
  // https and this machine do get them
  for (const url of ['https://staging.example.com/v1/notices', 'http://127.0.0.1:9/v1/notices']) {
    sent.length = 0;
    const s = service({ env: { NATIVELY_NOTICES_URL: url }, fetchImpl: capture });
    await s.request({ etag: null });
    assert.equal(sent[0].headers['x-natively-key'], 'nk_test_key', url);
  }
});

test('item 9: withNoticesVersion passes the header on and returns the answer untouched', async () => {
  const hooks = require(path.join(root, 'dist-electron/electron/services/notices/noticeHooks.js'));
  const slot = Symbol.for('natively.notices.service');
  const prev = globalThis[slot];
  const calls = [];
  globalThis[slot] = { noteServerVersion: (v) => calls.push(v), noteCredentialsChanged: () => {} };
  try {
    const answer = new Response('body', { headers: { 'x-natively-notices': 'v-share' } });
    const wrapped = hooks.withNoticesVersion(async (url, init) => { assert.equal(url, 'u'); assert.deepEqual(init, { method: 'POST' }); return answer; });
    assert.equal(await wrapped('u', { method: 'POST' }), answer);
    assert.deepEqual(calls, ['v-share']);
    const failing = hooks.withNoticesVersion(async () => { throw new Error('offline'); });
    await assert.rejects(failing(), /offline/);
    assert.deepEqual(calls, ['v-share']);
  } finally {
    if (prev) globalThis[slot] = prev; else delete globalThis[slot];
  }
});

test('items 2 + 4: the service tells a test showing apart and records against the drawn version', async () => {
  const s = service();
  s.start();
  await s.checkIfDue('launcher_shown');
  // nothing held: neither a test nor recordable
  assert.equal(s.isTestShowing('campaign-aaaa', { version: 'x' }), false);
  assert.equal(s.record('campaign-aaaa', 'shown', { version: 'x' }), false);
  s.shutdown();
});
