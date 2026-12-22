import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createNoticeClient, CHECK_MIN_S, CHECK_MAX_S, OUTBOX_MAX, EVENT_BATCH_MAX } from '../noticeClient.mjs';
import { NOTICE_IMAGE_BASE } from '../noticeKeys.mjs';
import { verifyEd25519, signEd25519 } from '../ed25519Node.mjs';
import { samplePayload } from './fixtures/samplePayload.mjs';
import { moduleSpecifiers } from './fixtures/moduleSpecifiers.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MIN = 60_000;
const T0 = Date.parse('2027-01-01T12:00:00Z');
const iso = (ms) => new Date(ms).toISOString();

// ---------- keys and envelopes (generated in-test, never committed) ----------

function makeKey(id, rank) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    entry: { id, rank, x: publicKey.export({ format: 'jwk' }).x },
    pem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}
const K1 = makeKey('k1', 1);
const K2 = makeKey('k2', 2);

function sign(key, payload) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return { v: 1, key_id: key.entry.id, payload: text, sig: signEd25519(key.pem, text) };
}

const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

// A picture per campaign: distinct bytes, real hash, url under the allowed base.
function picture(seed) {
  const bytes = new Uint8Array(64).map((_, i) => (i * 7 + seed * 31) & 0xff);
  const hash = sha(bytes);
  return { bytes, hash, url: `${NOTICE_IMAGE_BASE}${hash}.png` };
}

/** A valid payload; `id` must match /^[a-z0-9-]{8,64}$/. */
function campaign(id, over = {}, seed = id.length + id.charCodeAt(0)) {
  const p = samplePayload();
  const pic = picture(seed);
  p.campaign_id = id;
  p.starts_at = iso(T0 - HOUR);
  p.ends_at = iso(T0 + 10 * DAY);
  p.images = [{ id: 'hero', url: pic.url, sha256: pic.hash }];
  Object.assign(p, over);
  return { payload: p, pic };
}

// ---------- fake deps ----------

function makeDeps(over = {}) {
  const d = {
    clock: T0,
    requests: [],
    responses: [],
    posted: [],
    postResult: true,
    images: new Map(),
    fetched: [],
    saved: [],
    stored: null,
    changes: 0,
    install: 'install-1',
    telemetry: true,
  };
  d.deps = {
    now: () => d.clock,
    request: async (opts) => {
      d.requests.push(opts);
      const next = d.responses.length > 1 ? d.responses.shift() : d.responses[0];
      if (typeof next === 'function') return next(opts);
      if (next instanceof Error) throw next;
      return next ?? { status: 'error' };
    },
    postEvents: async (events) => {
      d.posted.push(events.map((e) => ({ ...e })));
      return typeof d.postResult === 'function' ? d.postResult(events) : d.postResult;
    },
    fetchImage: async (url) => {
      d.fetched.push(url);
      return d.images.has(url) ? d.images.get(url) : null;
    },
    sha256Hex: (bytes) => sha(bytes),
    verify: verifyEd25519,
    keys: [K1.entry, K2.entry],
    load: () => d.stored,
    save: (state) => {
      d.saved.push(state);
      d.stored = JSON.parse(JSON.stringify(state));
    },
    installId: () => d.install,
    telemetryOn: () => d.telemetry,
    onChange: () => {
      d.changes += 1;
    },
    ...over,
  };
  return d;
}

function ok(envelopes, extra = {}) {
  return { status: 200, etag: '"e1"', body: { v: 1, campaigns: envelopes, next_check_after_s: 86400, global_gap_hours: 24, ...extra } };
}

/** Builds a client whose first check returns `entries` (each { payload, pic, key? }). */
async function heldClient(entries, over = {}) {
  const d = makeDeps(over);
  for (const e of entries) d.images.set(e.pic.url, e.pic.bytes);
  d.responses = [ok(entries.map((e) => sign(e.key ?? K1, e.payload)))];
  const client = createNoticeClient(d.deps);
  await client.checkIfDue('launch');
  await client.flush();
  return { d, client };
}

const events = (d) => d.posted.flat().map((e) => `${e.event}:${e.campaign_id}${e.button_id ? `:${e.button_id}` : ''}`);
const heldIds = (d) => Object.keys(d.stored?.held ?? {}).sort();

// ---------- scheduling (Review Focus 4) ----------

test('not due → no request', async () => {
  const { d, client } = await heldClient([]);
  assert.equal(d.requests.length, 1);
  d.clock += 23 * HOUR;
  await client.checkIfDue('launcher_shown');
  await client.checkIfDue('launch');
  assert.equal(d.requests.length, 1);
  d.clock += HOUR;
  await client.checkIfDue('launcher_shown');
  assert.equal(d.requests.length, 2);
});

test('due → one request', async () => {
  const d = makeDeps();
  d.responses = [ok([])];
  const client = createNoticeClient(d.deps);
  await client.checkIfDue('launch');
  assert.equal(d.requests.length, 1);
  assert.deepEqual(d.requests[0], { etag: null });
  assert.equal(d.stored.etag, '"e1"');
  assert.equal(d.stored.nextCheckAt, T0 + DAY);
});

test('ten launcher_shown calls in a minute → one request', async () => {
  const d = makeDeps();
  let release;
  d.responses = [() => new Promise((r) => { release = () => r(ok([])); })];
  const client = createNoticeClient(d.deps);
  const calls = [];
  for (let i = 0; i < 5; i++) {
    calls.push(client.checkIfDue('launcher_shown'));
    d.clock += 5_000;
  }
  release();
  await Promise.all(calls);
  for (let i = 0; i < 5; i++) {
    await client.checkIfDue('launcher_shown');
    d.clock += 5_000;
  }
  assert.equal(d.requests.length, 1);
});

test('server_version forces at most once per 10 minutes', async () => {
  const { d, client } = await heldClient([]);
  d.responses = [{ status: 304 }];
  // past the window in which a first-ever value is only stored (item 8 below)
  d.clock += 11 * MIN;
  client.noteServerVersion('v1');
  await client.checkIfDue('launcher_shown'); // joins the in-flight forced check
  assert.equal(d.requests.length, 2);
  d.clock += 5 * MIN;
  client.noteServerVersion('v2');
  await client.checkIfDue('server_version', { force: true });
  assert.equal(d.requests.length, 2, 'inside 10 minutes: no forced check');
  d.clock += 6 * MIN;
  client.noteServerVersion('v2'); // v2 was not stored while refused, so it still counts as new
  await client.flush();
  await client.checkIfDue('launcher_shown');
  assert.equal(d.requests.length, 3);
  d.clock += 20 * MIN;
  client.noteServerVersion('v2'); // same version: nothing
  await client.checkIfDue('launcher_shown');
  assert.equal(d.requests.length, 3);
  assert.equal(d.stored.serverVersion, 'v2');
});

test('identity_changed always forces', async () => {
  const { d, client } = await heldClient([]);
  d.responses = [{ status: 304 }];
  for (let i = 0; i < 3; i++) {
    await client.checkIfDue('identity_changed', { force: true });
    d.clock += 1_000;
  }
  assert.equal(d.requests.length, 4);
});

test('identity_changed during an in-flight check runs one more check after it', async () => {
  const d = makeDeps();
  let release;
  d.responses = [() => new Promise((r) => { release = () => r(ok([])); }), { status: 304 }];
  const client = createNoticeClient(d.deps);
  const first = client.checkIfDue('launch');
  const second = client.checkIfDue('identity_changed', { force: true });
  const third = client.checkIfDue('identity_changed', { force: true });
  release();
  await Promise.all([first, second, third]);
  assert.equal(d.requests.length, 2);
});

// ---------- 200 handling (Review Focus 3) ----------

test('200 holds opened campaigns and drops absent ones', async () => {
  const a = campaign('campaign-a');
  const b = campaign('campaign-b');
  const { d, client } = await heldClient([a, b]);
  assert.deepEqual(heldIds(d), ['campaign-a', 'campaign-b']);
  assert.ok(d.changes >= 1);
  assert.deepEqual(events(d).sort(), ['received:campaign-a', 'received:campaign-b']);

  d.clock += DAY;
  d.responses = [{ ...ok([sign(K1, b.payload)]), etag: '"e2"' }];
  const changesBefore = d.changes;
  await client.checkIfDue('identity_changed', { force: true });
  assert.deepEqual(heldIds(d), ['campaign-b']);
  assert.equal(client.current().campaignId, 'campaign-b');
  assert.ok(d.changes > changesBefore, 'onChange after the held set changed');
  // the dropped campaign's picture is no longer stored
  assert.deepEqual(Object.keys(d.stored.images), [b.pic.hash]);
});

test('received is queued once per campaign id', async () => {
  const a = campaign('campaign-a');
  const { d, client } = await heldClient([a]);
  d.responses = [{ ...ok([sign(K1, a.payload)]), etag: '"e2"' }];
  d.clock += DAY;
  await client.checkIfDue('launch');
  await client.flush();
  assert.deepEqual(events(d), ['received:campaign-a']);
});

test('a bad envelope is dropped alone and queues signature_failed', async () => {
  const good = campaign('campaign-good');
  const tampered = sign(K1, campaign('campaign-tampered').payload);
  tampered.payload = tampered.payload.replace('Half price', 'Full price');
  const stranger = sign(makeKey('zz', 1), campaign('campaign-stranger').payload);
  const junkId = sign(K1, campaign('campaign-junk').payload);
  junkId.payload = junkId.payload.replace('campaign-junk', 'NOT A VALID ID!');
  const tooNew = sign(K1, campaign('campaign-too-new', { schema_version: 2 }).payload);

  const d = makeDeps();
  d.images.set(good.pic.url, good.pic.bytes);
  d.responses = [ok([tampered, sign(K1, good.payload), stranger, 'garbage', junkId, tooNew])];
  const client = createNoticeClient(d.deps);
  await client.checkIfDue('launch');
  await client.flush();
  assert.deepEqual(heldIds(d), ['campaign-good']);
  assert.deepEqual(events(d).sort(), [
    'received:campaign-good',
    'render_failed:campaign-too-new',
    'signature_failed:campaign-stranger',
    'signature_failed:campaign-tampered',
  ]);
});

// ---------- the device clock (Review Focus 1) ----------

test('a held campaign is not current before starts_at nor at ends_at', async () => {
  const a = campaign('campaign-a', { starts_at: iso(T0 + DAY), ends_at: iso(T0 + 3 * DAY) });
  const { d, client } = await heldClient([a]);
  assert.deepEqual(heldIds(d), ['campaign-a'], 'sent ahead: held before starts_at');
  assert.equal(client.current(), null);
  assert.equal(client.current(T0 + DAY - 1), null);
  assert.equal(client.current(T0 + DAY).campaignId, 'campaign-a');
  assert.equal(client.current(T0 + 3 * DAY - 1).campaignId, 'campaign-a');
  assert.equal(client.current(T0 + 3 * DAY), null);
  // ended: deleted, picture too, etag cleared so the next check is a full answer
  assert.deepEqual(heldIds(d), []);
  assert.deepEqual(d.stored.images, {});
  assert.equal(d.stored.etag, null);
});

test('a clock set backwards does not stall checks', async () => {
  const d = makeDeps();
  d.stored = { etag: '"e1"', nextCheckAt: T0 + 30 * DAY, held: {}, images: {}, history: {}, outbox: [] };
  d.responses = [{ status: 304, nextCheckAfterS: 999_999_999 }];
  const client = createNoticeClient(d.deps);
  await client.checkIfDue('launcher_shown');
  assert.equal(d.requests.length, 1, 'nextCheckAt beyond now + the interval counts as due');
  assert.equal(d.stored.nextCheckAt, T0 + CHECK_MAX_S * 1000, 'clamp applies from now');
  d.clock += HOUR;
  await client.checkIfDue('launcher_shown');
  assert.equal(d.requests.length, 1, 'within the interval: not due');

  // the bound is the current interval, not a fixed 7 days
  d.clock += CHECK_MAX_S * 1000;
  d.responses = [{ status: 304, nextCheckAfterS: 86400 }];
  await client.checkIfDue('launcher_shown');
  assert.equal(d.requests.length, 2);
  d.clock -= 2 * DAY; // nextCheckAt is now 3 days ahead with a 1 day interval
  await client.checkIfDue('launcher_shown');
  assert.equal(d.requests.length, 3);
  await client.checkIfDue('launcher_shown');
  assert.equal(d.requests.length, 3, 'and then back on schedule');

  // an error retry (now + 1 h) stays within the bound after a small step back
  d.clock += DAY;
  d.responses = [{ status: 'error' }];
  await client.checkIfDue('launcher_shown');
  assert.equal(d.requests.length, 4);
  d.clock -= 2 * HOUR;
  await client.checkIfDue('launcher_shown');
  assert.equal(d.requests.length, 4);
});

test('a clock ahead at fetch time does not lose a live campaign behind a 304', async () => {
  const a = campaign('campaign-a'); // ends T0 + 10 days
  const d = makeDeps();
  d.images.set(a.pic.url, a.pic.bytes);
  d.clock = T0 + 20 * DAY;
  d.responses = [ok([sign(K1, a.payload)])];
  const client = createNoticeClient(d.deps);
  await client.checkIfDue('launch');
  assert.deepEqual(heldIds(d), []);
  assert.equal(d.stored.etag, null);
  // clock corrected
  d.clock = T0 + HOUR;
  d.responses = [(opts) => (opts.etag === '"e1"' ? { status: 304 } : ok([sign(K1, a.payload)]))];
  await client.checkIfDue('launcher_shown');
  assert.equal(d.requests.length, 2);
  assert.deepEqual(d.requests.at(-1), { etag: null });
  assert.deepEqual(heldIds(d), ['campaign-a']);
  assert.equal(client.current().campaignId, 'campaign-a');
});

test('lastShownAt in the future counts as the gap having passed', async () => {
  const a = campaign('campaign-a', { max_shows: 3, gap_hours: 48 });
  const { d, client } = await heldClient([a]);
  client.record('campaign-a', 'shown');
  assert.equal(client.current(T0 + HOUR), null);
  // clock moved back a day: both lastShownAt and lastServerNoticeAt are now in the future
  assert.equal(client.current(T0 - HOUR / 2)?.campaignId, 'campaign-a');
  assert.equal(d.stored.history['campaign-a'].shows, 1);
});

// ---------- errors and 304 (Review Focus 2) ----------

test('error keeps held and retries in an hour', async () => {
  const a = campaign('campaign-a');
  const { d, client } = await heldClient([a]);
  for (const bad of [
    { status: 'error' },
    new Error('timeout'),
    { status: 200, etag: '"x"', body: 'not json at all' },
    { status: 200, etag: '"x"', body: { v: 1, campaigns: 'nope' } },
    { status: 500 },
  ]) {
    d.clock += 2 * HOUR;
    d.responses = [bad];
    const before = d.requests.length;
    await client.checkIfDue('identity_changed', { force: true });
    assert.equal(d.requests.length, before + 1);
    assert.deepEqual(heldIds(d), ['campaign-a']);
    assert.equal(d.stored.nextCheckAt, d.clock + HOUR);
    assert.equal(d.stored.etag, '"e1"');
  }
  assert.equal(client.current().campaignId, 'campaign-a');
  // the retry an hour later is an ordinary due check
  const n = d.requests.length;
  d.responses = [{ status: 304 }];
  d.clock += HOUR - 1;
  await client.checkIfDue('launcher_shown');
  assert.equal(d.requests.length, n);
  d.clock += 1;
  await client.checkIfDue('launcher_shown');
  assert.equal(d.requests.length, n + 1);
});

test('304 keeps held and applies x-next-check-after', async () => {
  const a = campaign('campaign-a');
  const { d, client } = await heldClient([a]);
  d.clock += DAY;
  d.responses = [{ status: 304, nextCheckAfterS: 3 * 86400, globalGapHours: 48 }];
  await client.checkIfDue('launch');
  assert.deepEqual(d.requests.at(-1), { etag: '"e1"' });
  assert.deepEqual(heldIds(d), ['campaign-a']);
  assert.equal(d.stored.nextCheckAt, d.clock + 3 * DAY);
  assert.equal(d.stored.globalGapMs, 48 * HOUR);
  // a 304 without the header keeps the previous interval
  d.clock += 3 * DAY;
  d.responses = [{ status: 304 }];
  await client.checkIfDue('launch');
  assert.equal(d.stored.nextCheckAt, d.clock + 3 * DAY);
});

test('interval clamps to 3600..604800', async () => {
  assert.equal(CHECK_MIN_S, 3600);
  assert.equal(CHECK_MAX_S, 604800);
  for (const [given, expectedS] of [[10, 3600], [0, 3600], [-5, 3600], [7200, 7200], [10 ** 9, 604800], [undefined, 86400], ['86400', 86400], [Number.NaN, 86400]]) {
    const d = makeDeps();
    d.responses = [ok([], { next_check_after_s: given })];
    const client = createNoticeClient(d.deps);
    await client.checkIfDue('launch');
    assert.equal(d.stored.nextCheckAt, T0 + expectedS * 1000, `next_check_after_s=${given}`);
  }
});

// ---------- pictures (Review Focus 5) ----------

test('image mismatch → campaign not held, others are', async () => {
  const good = campaign('campaign-good', {}, 1);
  const wrong = campaign('campaign-wrong', {}, 2);
  const missing = campaign('campaign-missing', {}, 3);
  const d = makeDeps();
  d.images.set(good.pic.url, good.pic.bytes);
  d.images.set(wrong.pic.url, new Uint8Array([1, 2, 3]));
  d.responses = [ok([sign(K1, good.payload), sign(K1, wrong.payload), sign(K1, missing.payload)])];
  const client = createNoticeClient(d.deps);
  await client.checkIfDue('launch');
  await client.flush();
  assert.deepEqual(heldIds(d), ['campaign-good']);
  assert.deepEqual(events(d), ['received:campaign-good']);
  assert.equal(d.stored.etag, null, 'no etag kept, so the next check is a full answer');
  assert.deepEqual(Object.keys(d.stored.images), [good.pic.hash]);

  // retried within an hour, not after the full interval
  assert.equal(d.stored.nextCheckAt, T0 + HOUR);
  d.images.set(wrong.pic.url, wrong.pic.bytes);
  d.images.set(missing.pic.url, missing.pic.bytes);
  d.clock += HOUR - 1;
  await client.checkIfDue('launch');
  assert.equal(d.requests.length, 1);
  d.clock += 1;
  await client.checkIfDue('launch');
  assert.equal(d.requests.length, 2);
  assert.deepEqual(d.requests.at(-1), { etag: null });
  assert.deepEqual(heldIds(d), ['campaign-good', 'campaign-missing', 'campaign-wrong']);
  assert.equal(d.stored.etag, '"e1"');
  // a picture already cached is not downloaded again
  assert.equal(d.fetched.filter((u) => u === good.pic.url).length, 1);
});

test('an oversized picture is treated as missing', async () => {
  const big = new Uint8Array(1024 * 1024 + 1);
  const hash = sha(big);
  const c = campaign('campaign-big', { images: [{ id: 'hero', url: `${NOTICE_IMAGE_BASE}${hash}.png`, sha256: hash }] });
  const d = makeDeps();
  d.images.set(`${NOTICE_IMAGE_BASE}${hash}.png`, big);
  d.responses = [ok([sign(K1, c.payload)])];
  const client = createNoticeClient(d.deps);
  await client.checkIfDue('launch');
  assert.deepEqual(heldIds(d), []);
});

// ---------- selection and limits ----------

test('current returns the payload and its pictures by image id', async () => {
  const a = campaign('campaign-a');
  const { client } = await heldClient([a]);
  const cur = client.current();
  assert.equal(cur.campaignId, 'campaign-a');
  assert.equal(cur.payload.campaign_id, 'campaign-a');
  assert.ok(cur.images.hero instanceof Uint8Array);
  assert.deepEqual([...cur.images.hero], [...a.pic.bytes]);
});

test('priority desc then ends_at asc picks the order', async () => {
  const low = campaign('campaign-low', { priority: 10 }, 1);
  const highLate = campaign('campaign-high-late', { priority: 90, ends_at: iso(T0 + 9 * DAY) }, 2);
  const highSoon = campaign('campaign-high-soon', { priority: 90, ends_at: iso(T0 + 5 * DAY) }, 3);
  const { client } = await heldClient([low, highLate, highSoon]);
  assert.equal(client.current().campaignId, 'campaign-high-soon');
  client.record('campaign-high-soon', 'render_failed');
  assert.equal(client.current(T0 + 2 * DAY).campaignId, 'campaign-high-late');
});

test('global gap blocks a second notice for 24 h', async () => {
  const a = campaign('campaign-a', { priority: 90 }, 1);
  const b = campaign('campaign-b', { priority: 10 }, 2);
  const { client } = await heldClient([a, b]);
  assert.equal(client.current().campaignId, 'campaign-a');
  client.record('campaign-a', 'shown');
  assert.equal(client.current(T0 + 1), null);
  assert.equal(client.current(T0 + DAY - 1), null);
  assert.equal(client.current(T0 + DAY).campaignId, 'campaign-b');
});

test('max_shows 3 / gap 48 h repeats', async () => {
  const a = campaign('campaign-a', { max_shows: 3, gap_hours: 48 });
  const { d, client } = await heldClient([a]);
  const shownAt = [];
  for (let t = T0; t < T0 + 9 * DAY; t += HOUR) {
    const cur = client.current(t);
    if (cur) {
      d.clock = t;
      client.record(cur.campaignId, 'shown');
      shownAt.push((t - T0) / HOUR);
    }
  }
  assert.deepEqual(shownAt, [0, 48, 96]);
  assert.equal(d.stored.history['campaign-a'].shows, 3);
  assert.equal(d.stored.lastServerNoticeAt, T0 + 96 * HOUR);
});

test('closed changes no counter', async () => {
  const a = campaign('campaign-a', { max_shows: 2 });
  const { d, client } = await heldClient([a]);
  client.record('campaign-a', 'closed');
  assert.equal(d.stored.history['campaign-a']?.shows ?? 0, 0);
  assert.equal(client.current().campaignId, 'campaign-a');
});

test('retiring button ends it', async () => {
  const p = campaign('campaign-a', { max_shows: 5, gap_hours: 1 });
  p.payload.message.blocks.at(-1).items[0].retires = true; // 'plans' retires, 'later' does not
  const { d, client } = await heldClient([p]);
  client.record('campaign-a', 'shown');
  client.record('campaign-a', 'clicked', { buttonId: 'later' });
  assert.equal(client.current(T0 + 2 * DAY).campaignId, 'campaign-a');
  d.clock = T0 + 2 * DAY;
  client.record('campaign-a', 'clicked', { buttonId: 'plans' });
  await client.flush();
  assert.equal(client.current(T0 + 4 * DAY), null);
  assert.equal(d.stored.history['campaign-a'].retired, true);
  assert.deepEqual(events(d), [
    'received:campaign-a',
    'shown:campaign-a',
    'clicked:campaign-a:later',
    'clicked:campaign-a:plans',
    'retired:campaign-a',
  ]);
  // a retired campaign sent again is not held and not received again
  d.clock = T0 + 5 * DAY;
  d.responses = [{ ...ok([sign(K1, p.payload)]), etag: '"e2"' }];
  await client.checkIfDue('launch');
  assert.deepEqual(heldIds(d), []);
});

test('2026-12-21: a dismiss button records closed, naming the button; it retires only when the button says so', async () => {
  const p = campaign('campaign-a', { max_shows: 5, gap_hours: 1 });
  const items = p.payload.message.blocks.at(-1).items;
  items[1] = { id: 'later', label: 'Not now', style: 'secondary', action: { type: 'dismiss' } };
  const { d, client } = await heldClient([p]);
  client.record('campaign-a', 'shown');
  client.record('campaign-a', 'closed', { buttonId: 'later' });
  await client.flush();
  assert.equal(d.stored.history['campaign-a'].retired ?? false, false);
  assert.equal(client.current(T0 + 2 * DAY).campaignId, 'campaign-a', 'like the X: the campaign may show again');
  // the X carries no button
  client.record('campaign-a', 'closed');
  await client.flush();
  assert.deepEqual(events(d), ['received:campaign-a', 'shown:campaign-a', 'closed:campaign-a:later', 'closed:campaign-a']);
});

test('2026-12-21: a retiring dismiss button ("Don\'t show again") ends the campaign', async () => {
  const p = campaign('campaign-a', { max_shows: 5, gap_hours: 1 });
  p.payload.message.blocks.at(-1).items[1] = { id: 'never', label: 'Don\'t show again', style: 'secondary', retires: true, action: { type: 'dismiss' } };
  p.payload.message.blocks.at(-1).items[0].retires = true;
  const { d, client } = await heldClient([p]);
  client.record('campaign-a', 'shown');
  client.record('campaign-a', 'closed', { buttonId: 'plans' }); // not a dismiss button: no retire
  assert.equal(d.stored.history['campaign-a'].retired ?? false, false);
  client.record('campaign-a', 'closed', { buttonId: 'never' });
  await client.flush();
  assert.equal(d.stored.history['campaign-a'].retired, true);
  assert.equal(client.current(T0 + 4 * DAY), null);
  assert.deepEqual(events(d), ['received:campaign-a', 'shown:campaign-a', 'closed:campaign-a:plans', 'closed:campaign-a:never', 'retired:campaign-a']);
});

test('render_failed retires the campaign', async () => {
  const a = campaign('campaign-a', { max_shows: 3 });
  const { d, client } = await heldClient([a]);
  client.record('campaign-a', 'render_failed');
  await client.flush();
  assert.equal(client.current(), null);
  assert.equal(d.stored.history['campaign-a'].retired, true);
  assert.deepEqual(events(d), ['received:campaign-a', 'render_failed:campaign-a']);
});

test('record ignores unknown events and malformed campaign ids', async () => {
  const a = campaign('campaign-a');
  const { d, client } = await heldClient([a]);
  const saves = d.saved.length;
  client.record('campaign-a', 'exploded');
  client.record('../../x', 'shown');
  client.record('campaign-a', 'clicked', { buttonId: 'NOT VALID' });
  await client.flush();
  assert.deepEqual(events(d), ['received:campaign-a', 'clicked:campaign-a']);
  assert.equal(d.saved.length, saves + 2, 'only the valid click changed state (queue, then flush removal)');
});

// ---------- test envelopes ----------

test('test envelope only for its install id', async () => {
  const t = campaign('campaign-test', { test_install_ids: ['install-1', 'install-9'] });
  for (const [install, expected] of [['install-1', ['campaign-test']], ['install-2', []], [null, []]]) {
    const d2 = makeDeps();
    d2.install = install;
    d2.images.set(t.pic.url, t.pic.bytes);
    d2.responses = [ok([sign(K1, t.payload)])];
    const client = createNoticeClient(d2.deps);
    await client.checkIfDue('launch');
    assert.deepEqual(heldIds(d2), expected, `install=${install}`);
  }
});

// ---------- key revocation ----------

test('rank 2 signature revokes rank 1 and drops campaigns signed by rank 1', async () => {
  const old = campaign('campaign-old', {}, 1);
  const { d, client } = await heldClient([old]);
  assert.deepEqual(heldIds(d), ['campaign-old']);

  const fresh = campaign('campaign-fresh', {}, 2);
  d.images.set(fresh.pic.url, fresh.pic.bytes);
  d.clock += DAY;
  // rank 1 campaign listed first, rank 2 second: the later revocation still drops it
  d.responses = [{ ...ok([sign(K1, old.payload), sign(K2, fresh.payload)]), etag: '"e2"' }];
  await client.checkIfDue('launch');
  await client.flush();
  assert.deepEqual(d.stored.revokedKeyIds, ['k1']);
  assert.deepEqual(heldIds(d), ['campaign-fresh']);
  assert.ok(events(d).includes('signature_failed:campaign-old'));

  // from now on rank 1 is refused outright
  d.clock += DAY;
  d.responses = [{ ...ok([sign(K1, old.payload)]), etag: '"e3"' }];
  await client.checkIfDue('launch');
  assert.deepEqual(heldIds(d), []);
});

test('revokes from a verified but unusable message are applied', async () => {
  const old = campaign('campaign-old', {}, 1);
  const { d, client } = await heldClient([old]);
  const tooNew = campaign('campaign-too-new', { schema_version: 2 }, 2);
  d.clock += DAY;
  d.responses = [{ ...ok([sign(K1, old.payload), sign(K2, tooNew.payload)]), etag: '"e2"' }];
  await client.checkIfDue('launch');
  assert.deepEqual(d.stored.revokedKeyIds, ['k1']);
  assert.deepEqual(heldIds(d), []);
});

// ---------- telemetry and the outbox ----------

test('telemetry off → no events posted, still shows', async () => {
  const a = campaign('campaign-a');
  const { d, client } = await heldClient([a], {});
  d.telemetry = false;
  d.posted.length = 0;
  assert.equal(client.current().campaignId, 'campaign-a');
  client.record('campaign-a', 'shown');
  client.record('campaign-a', 'clicked', { buttonId: 'plans' });
  await client.flush();
  assert.deepEqual(d.posted, []);
  assert.deepEqual(d.stored.outbox, []);
  assert.equal(d.stored.history['campaign-a'].shows, 1);

  const d2 = makeDeps();
  d2.telemetry = false;
  d2.images.set(a.pic.url, a.pic.bytes);
  d2.responses = [ok([sign(K1, a.payload)])];
  const c2 = createNoticeClient(d2.deps);
  await c2.checkIfDue('launch');
  await c2.flush();
  assert.deepEqual(d2.posted, []);
  assert.equal(c2.current().campaignId, 'campaign-a');
});

test('events posted while telemetry was on, then switched off, are dropped unsent', async () => {
  const a = campaign('campaign-a');
  const { d, client } = await heldClient([a], {});
  d.postResult = false;
  client.record('campaign-a', 'shown');
  await client.flush();
  assert.equal(d.stored.outbox.length, 1);
  d.telemetry = false;
  d.postResult = true;
  const before = d.posted.length;
  await client.flush();
  assert.equal(d.posted.length, before);
  assert.deepEqual(d.stored.outbox, []);
});

test('flush posts batches of at most 50, stops on the first failure, one flush at a time', async () => {
  const d = makeDeps();
  d.stored = {
    outbox: Array.from({ length: 120 }, (_, i) => ({ campaign_id: 'campaign-a', event: 'closed', occurred_at: iso(T0 + i) })),
  };
  let inFlight = 0;
  let maxInFlight = 0;
  let calls = 0;
  d.postResult = async (batch) => {
    calls += 1;
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight -= 1;
    assert.ok(batch.length <= EVENT_BATCH_MAX);
    return calls !== 2;
  };
  const client = createNoticeClient(d.deps);
  const f1 = client.flush();
  const f2 = client.flush();
  await Promise.all([f1, f2]);
  assert.equal(EVENT_BATCH_MAX, 50);
  assert.deepEqual(d.posted.map((b) => b.length), [50, 50]);
  assert.equal(maxInFlight, 1);
  assert.equal(d.stored.outbox.length, 70);
  assert.equal(d.stored.outbox[0].occurred_at, iso(T0 + 50), 'the first batch was removed, the failed one kept');
  await client.flush();
  assert.equal(d.stored.outbox.length, 0);
});

test('outbox is capped at 500, oldest dropped', async () => {
  const a = campaign('campaign-a', { max_shows: 10 });
  const { d, client } = await heldClient([a]);
  d.postResult = false;
  for (let i = 0; i < 600; i++) {
    d.clock = T0 + i;
    client.record('campaign-a', 'closed');
  }
  await client.flush();
  assert.equal(OUTBOX_MAX, 500);
  assert.equal(d.stored.outbox.length, 500);
  assert.equal(d.stored.outbox.at(-1).occurred_at, iso(T0 + 599));
  assert.equal(d.stored.outbox[0].occurred_at, iso(T0 + 100));
});

test('a postEvents that throws keeps the events', async () => {
  const a = campaign('campaign-a');
  const { d, client } = await heldClient([a], {});
  d.postResult = () => { throw new Error('offline'); };
  client.record('campaign-a', 'shown');
  await client.flush();
  assert.equal(d.stored.outbox.length, 1);
  assert.equal(d.stored.outbox[0].event, 'shown');
});

// ---------- persistence ----------

test('load returning null or malformed gives a fresh state, never throws', async () => {
  for (const bad of [null, undefined, 42, 'x', [], { held: 'x', images: 7, history: [], outbox: {} }, { held: { 'campaign-a': { envelope: 'nope' } } }]) {
    const d = makeDeps({ load: () => bad });
    d.responses = [ok([])];
    const client = createNoticeClient(d.deps);
    assert.equal(client.current(), null);
    await client.checkIfDue('launch');
    assert.equal(d.requests.length, 1);
  }
  const throwing = makeDeps({ load: () => { throw new Error('disk'); } });
  assert.equal(createNoticeClient(throwing.deps).current(), null);
});

test('state survives a restart: held campaign, pictures and history', async () => {
  const a = campaign('campaign-a', { max_shows: 2 });
  const { d, client } = await heldClient([a]);
  client.record('campaign-a', 'shown');
  const d2 = makeDeps();
  d2.stored = JSON.parse(JSON.stringify(d.stored));
  d2.clock = T0 + 2 * DAY;
  const again = createNoticeClient(d2.deps);
  const cur = again.current();
  assert.equal(cur.campaignId, 'campaign-a');
  assert.deepEqual([...cur.images.hero], [...a.pic.bytes]);
  again.record('campaign-a', 'shown');
  assert.equal(again.current(T0 + 5 * DAY), null, 'max_shows reached across restarts');
  assert.equal(typeof d.stored.images[a.pic.hash], 'string', 'pictures stored as base64');
});

test('stored state that no longer verifies is dropped on load', async () => {
  const a = campaign('campaign-a', {}, 1);
  const b = campaign('campaign-b', {}, 2);
  const { d } = await heldClient([a, b]);
  const stored = JSON.parse(JSON.stringify(d.stored));
  stored.held['campaign-a'].envelope.payload = stored.held['campaign-a'].envelope.payload.replace('Half', 'Full');
  stored.images[b.pic.hash] = btoa('tampered bytes');
  const d2 = makeDeps();
  d2.stored = stored;
  const again = createNoticeClient(d2.deps);
  assert.equal(again.current(), null, 'a fails its signature, b lost its picture');
});

test('save is called after every state change', async () => {
  const a = campaign('campaign-a');
  const { d, client } = await heldClient([a]);
  let n = d.saved.length;
  client.record('campaign-a', 'shown');
  assert.ok(d.saved.length > n);
  n = d.saved.length;
  await client.flush();
  assert.ok(d.saved.length > n, 'outbox removal saved');
  n = d.saved.length;
  d.clock += DAY;
  d.responses = [{ status: 304 }];
  await client.checkIfDue('launch');
  assert.ok(d.saved.length > n, 'nextCheckAt saved');
});

test('a throwing save or onChange does not break the client', async () => {
  const a = campaign('campaign-a');
  const d = makeDeps({ save: () => { throw new Error('disk full'); }, onChange: () => { throw new Error('x'); } });
  d.images.set(a.pic.url, a.pic.bytes);
  d.responses = [ok([sign(K1, a.payload)])];
  const client = createNoticeClient(d.deps);
  await client.checkIfDue('launch');
  assert.equal(client.current().campaignId, 'campaign-a');
  client.record('campaign-a', 'shown');
});

// ---------- purity ----------

test('the client imports no node:* module', () => {
  const src = readFileSync(new URL('../noticeClient.mjs', import.meta.url), 'utf8');
  const specs = moduleSpecifiers(src);
  assert.ok(specs.includes('./noticeEnvelope.mjs'), `sees the real imports: ${specs.join(', ')}`);
  for (const s of specs) assert.ok(s.startsWith('./') && !/crypto|ed25519Node/.test(s), s);
  assert.doesNotMatch(src, /process\.platform/);
});

test('pictures no held campaign refers to are dropped on load', () => {
  const pic = picture(9);
  const d = makeDeps();
  d.stored = { images: { [pic.hash]: Buffer.from(pic.bytes).toString('base64') } };
  createNoticeClient(d.deps);
  assert.deepEqual(d.stored.images, {});
});

test('telemetry switched off between batches clears the rest of the outbox', async () => {
  const d = makeDeps();
  d.stored = {
    outbox: Array.from({ length: 120 }, (_, i) => ({ campaign_id: 'campaign-a', event: 'closed', occurred_at: iso(T0 + i) })),
  };
  d.postResult = () => {
    d.telemetry = false;
    return true;
  };
  const client = createNoticeClient(d.deps);
  await client.flush();
  assert.equal(d.posted.length, 1);
  assert.deepEqual(d.stored.outbox, []);
});

test('record ignores campaigns this device does not hold', async () => {
  const a = campaign('campaign-a');
  const { d, client } = await heldClient([a]);
  const saves = d.saved.length;
  client.record('campaign-zzz', 'shown');
  client.record('campaign-zzz', 'render_failed');
  await client.flush();
  assert.equal(d.saved.length, saves);
  assert.equal(d.stored.history['campaign-zzz'], undefined);
  assert.equal(d.stored.lastServerNoticeAt, null);
  assert.deepEqual(events(d), ['received:campaign-a']);
  assert.equal(client.current().campaignId, 'campaign-a');
});

test('history survives a campaign leaving the answer, so max_shows still holds when it returns', async () => {
  const a = campaign('campaign-a'); // max_shows 1
  const { d, client } = await heldClient([a]);
  client.record('campaign-a', 'shown');
  d.clock += DAY;
  d.responses = [{ ...ok([]), etag: '"e2"' }];
  await client.checkIfDue('identity_changed', { force: true });
  assert.deepEqual(heldIds(d), []);
  assert.equal(d.stored.history['campaign-a'].shows, 1);
  d.clock += DAY;
  d.responses = [{ ...ok([sign(K1, a.payload)]), etag: '"e3"' }];
  await client.checkIfDue('identity_changed', { force: true });
  assert.equal(client.current(), null);
  assert.equal(client.current(T0 + 5 * DAY), null);
});

test('history is pruned a day after the campaign ended (90 days after its last touch once shown); entries without endsAt are kept', async () => {
  const b = campaign('campaign-b', { ends_at: iso(T0 + 3 * DAY) });
  const d = makeDeps();
  d.images.set(b.pic.url, b.pic.bytes);
  d.stored = { history: { 'legacy-campaign': { shows: 1, lastShownAt: T0 - DAY, retired: true } } };
  d.responses = [ok([sign(K1, b.payload)])];
  const client = createNoticeClient(d.deps);
  await client.checkIfDue('launch');
  client.record('campaign-b', 'shown');
  assert.equal(d.stored.history['campaign-b'].endsAt, T0 + 3 * DAY);
  assert.equal(client.current(T0 + 3 * DAY), null); // ended: held pruned
  assert.deepEqual(heldIds(d), []);
  client.current(T0 + 4 * DAY - 1);
  assert.equal(d.stored.history['campaign-b'].shows, 1, 'kept inside the one-day margin');
  client.current(T0 + 4 * DAY);
  assert.equal(d.stored.history['campaign-b'].shows, 1, 'shown: kept 90 days after it was last touched');
  client.current(T0 + 90 * DAY - 1);
  assert.equal(d.stored.history['campaign-b'].shows, 1);
  client.current(T0 + 90 * DAY);
  assert.equal(d.stored.history['campaign-b'], undefined);
  client.current(T0 + 400 * DAY);
  assert.equal(d.stored.history['legacy-campaign'].retired, true);
});

test('record answers whether it was accepted (2026-12-20 follow-up)', async () => {
  const a = campaign('campaign-a', { max_shows: 3, gap_hours: 1 });
  const { client } = await heldClient([a]);
  assert.equal(client.record('campaign-a', 'shown'), true);
  assert.equal(client.record('campaign-a', 'closed'), true);
  assert.equal(client.record('campaign-not-held', 'shown'), false);
  assert.equal(client.record('campaign-a', 'retired'), false);
  assert.equal(client.record('BAD ID', 'shown'), false);
});

// ---------- review fixes 2026-12-21 ----------

test('finding 5: extending a finished campaign keeps its history, so it does not show again', async () => {
  // shown once (max_shows 1), ends in 2 days
  const a = campaign('campaign-ext', { ends_at: iso(T0 + 2 * DAY) });
  const { d, client } = await heldClient([a]);
  client.record('campaign-ext', 'shown');
  assert.equal(d.stored.history['campaign-ext'].shows, 1);
  // the operator extends the end date to 30 days (a new signed message, same id)
  const extended = { ...a.payload, ends_at: iso(T0 + 30 * DAY) };
  d.clock = T0 + DAY;
  d.responses = [{ ...ok([sign(K1, extended)]), etag: '"e2"' }];
  await client.checkIfDue('launch', { force: true });
  assert.equal(d.stored.history['campaign-ext'].endsAt, T0 + 30 * DAY, 'the dead campaign\'s end date follows the answer');
  // past the old end date plus the margin: the history must survive
  for (const t of [T0 + 4 * DAY, T0 + 10 * DAY]) {
    d.clock = t;
    d.responses = [{ ...ok([sign(K1, extended)]), etag: `"e-${t}"` }];
    await client.checkIfDue('launch', { force: true });
    assert.equal(d.stored.history['campaign-ext']?.shows, 1, `history kept at +${(t - T0) / DAY} d`);
    assert.equal(client.current(t), null, 'not shown again');
  }
  // shown: kept 90 days after the answer that last listed it (T0 + 10 d)
  d.clock = T0 + 31 * DAY + HOUR;
  d.responses = [{ ...ok([]), etag: '"e-late"' }];
  await client.checkIfDue('launch', { force: true });
  assert.equal(d.stored.history['campaign-ext']?.shows, 1);
  client.current(T0 + 100 * DAY);
  assert.equal(d.stored.history['campaign-ext'], undefined);
});

test('finding 4: current() carries a version that changes with each signed copy of a campaign', async () => {
  const a = campaign('campaign-ver');
  const { d, client } = await heldClient([a]);
  const v1 = client.current().version;
  assert.match(v1, /^[A-Za-z0-9_-]{16}$/);
  const edited = { ...a.payload, priority: 77 };
  d.clock += DAY;
  d.responses = [{ ...ok([sign(K1, edited)]), etag: '"e2"' }];
  await client.checkIfDue('launch', { force: true });
  const v2 = client.current().version;
  assert.equal(client.current().campaignId, 'campaign-ver');
  assert.notEqual(v2, v1);
  assert.equal(v2, sign(K1, edited).sig.slice(0, 16));
});

/** A test campaign for install-1, re-signed on every edit. */
const testPayload = (over = {}) => campaign('campaign-trial', { test_install_ids: ['install-1'], ...over }, 5);

test('finding 12: an edited test (same id, max_shows 1) shows again; each signed version once', async () => {
  const t1 = testPayload();
  const { d, client } = await heldClient([t1]);
  assert.equal(client.current().campaignId, 'campaign-trial');
  client.record('campaign-trial', 'shown');
  assert.equal(client.current(T0 + MIN), null, 'the same version shows once');
  const key1 = `campaign-trial#t:${sign(K1, t1.payload).sig.slice(0, 16)}`;
  assert.equal(d.stored.history[key1].shows, 1);
  assert.equal(d.stored.history['campaign-trial'], undefined, 'a test leaves the campaign id history alone');
  assert.equal(d.stored.lastServerNoticeAt, null, 'a test starts no global gap');

  // Evin asks for a fix: edited and re-signed, minutes later
  const t2 = { ...t1.payload, priority: 60 };
  d.clock = T0 + 10 * MIN;
  d.responses = [{ ...ok([sign(K1, t2)]), etag: '"e2"' }];
  await client.checkIfDue('server_version', { force: true });
  assert.equal(client.current(d.clock)?.campaignId, 'campaign-trial', 'the edited test shows at once');
  client.record('campaign-trial', 'shown');
  assert.equal(client.current(d.clock + MIN), null);

  // the state file round-trips the versioned history keys
  const reloaded = createNoticeClient({ ...d.deps });
  assert.equal(reloaded.current(d.clock + MIN), null, 'still shown out after a restart');
});

test('finding 12: a test showing does not hold a live notice back through the global gap', async () => {
  const t = testPayload({ priority: 90 });
  const live = campaign('campaign-live', { priority: 10 }, 6);
  const { client } = await heldClient([t, live]);
  assert.equal(client.current().campaignId, 'campaign-trial');
  client.record('campaign-trial', 'shown');
  assert.equal(client.current(T0 + MIN)?.campaignId, 'campaign-live', 'the live notice may show straight after a test');
  client.record('campaign-live', 'shown');
  assert.equal(client.current(T0 + 2 * MIN), null, 'a live showing still starts the global gap');
});

test('finding 12: a test skips the global gap left by a live notice', async () => {
  const live = campaign('campaign-live', { priority: 10 }, 6);
  const { d, client } = await heldClient([live]);
  client.record('campaign-live', 'shown');
  const t = testPayload();
  d.images.set(t.pic.url, t.pic.bytes);
  d.clock = T0 + HOUR;
  d.responses = [{ ...ok([sign(K1, live.payload), sign(K1, t.payload)]), etag: '"e2"' }];
  await client.checkIfDue('server_version', { force: true });
  assert.equal(client.current(d.clock)?.campaignId, 'campaign-trial');
});

test('finding 12: going live after the test shows the live card once on the tester\'s device too', async () => {
  const t = testPayload();
  const { d, client } = await heldClient([t]);
  client.record('campaign-trial', 'shown');
  // re-signed without test_install_ids: same campaign id, now live
  const livePayload = { ...t.payload };
  delete livePayload.test_install_ids;
  d.clock = T0 + 2 * HOUR;
  d.responses = [{ ...ok([sign(K1, livePayload)]), etag: '"e2"' }];
  await client.checkIfDue('server_version', { force: true });
  assert.equal(client.current(d.clock)?.campaignId, 'campaign-trial', 'the live card shows on the tester\'s device');
  client.record('campaign-trial', 'shown');
  assert.equal(d.stored.history['campaign-trial'].shows, 1);
  assert.equal(d.stored.lastServerNoticeAt, d.clock);
  assert.equal(client.current(d.clock + 30 * DAY), null, 'and only once (max_shows 1)');
});

// ---------- leftover fixes 2026-12-21 ----------

test('item 1: a held test is not shown once Usage statistics is off (no install id)', async () => {
  const t = testPayload();
  const { d, client } = await heldClient([t]);
  assert.equal(client.current()?.campaignId, 'campaign-trial');
  d.install = null; // NoticeService answers null while Usage statistics is off
  assert.equal(client.current(), null, 'still held, but not shown');
  d.install = 'install-2';
  assert.equal(client.current(), null, 'another install id');
  d.install = 'install-1';
  assert.equal(client.current()?.campaignId, 'campaign-trial', 'on again: shows');
});

test('item 3: received is queued once for all test versions of a campaign, and once for its live version', async () => {
  const t1 = testPayload();
  const { d, client } = await heldClient([t1]);
  const received = () => d.posted.flat().filter((e) => e.event === 'received' && e.campaign_id === 'campaign-trial').length;
  assert.equal(received(), 1);
  for (let i = 0; i < 3; i++) {
    d.clock += 10 * MIN;
    d.responses = [{ ...ok([sign(K1, { ...t1.payload, priority: 60 + i })]), etag: `"t${i}"` }];
    await client.checkIfDue('identity_changed', { force: true });
    await client.flush();
  }
  assert.equal(received(), 1, 'edited test versions do not queue received again');
  const live = { ...t1.payload };
  delete live.test_install_ids;
  d.clock += HOUR;
  d.responses = [{ ...ok([sign(K1, live)]), etag: '"live"' }];
  await client.checkIfDue('identity_changed', { force: true });
  await client.flush();
  assert.equal(received(), 2, 'the live version (the campaign\'s live phase) reports its own');
});

test('item 4: a showing is counted against the version that was drawn, not one that arrived meanwhile', async () => {
  const t1 = testPayload();
  const { d, client } = await heldClient([t1]);
  const drawn = client.current();
  const k1 = `campaign-trial#t:${drawn.version}`;
  // an edited test version arrives while v1 is on screen
  const t2 = { ...t1.payload, priority: 61 };
  d.clock += MIN;
  d.responses = [{ ...ok([sign(K1, t2)]), etag: '"e2"' }];
  await client.checkIfDue('identity_changed', { force: true });
  const v2 = sign(K1, t2).sig.slice(0, 16);
  assert.equal(client.record('campaign-trial', 'shown', { version: drawn.version }), true);
  assert.equal(d.stored.history[k1].shows, 1, 'counted for the drawn version');
  assert.equal(d.stored.history[`campaign-trial#t:${v2}`].shows, 0, 'the new version is not counted');
  assert.equal(client.current(d.clock)?.version, v2, 'so the edit still shows for review');
  // a version this run never handed out is ignored
  assert.equal(client.record('campaign-trial', 'shown', { version: 'AAAAAAAAAAAAAAAA' }), false);
  // without a version the held one is used (older renderer)
  assert.equal(client.record('campaign-trial', 'shown'), true);
  assert.equal(d.stored.history[`campaign-trial#t:${v2}`].shows, 1);
});

test('item 2 support: isTestShowing tells a test showing from a live one, by the drawn version', async () => {
  const t = testPayload();
  const live = campaign('campaign-live', {}, 6);
  const { d, client } = await heldClient([t, live]);
  const drawn = client.current();
  assert.equal(drawn.campaignId, 'campaign-trial');
  assert.equal(client.isTestShowing('campaign-trial', { version: drawn.version }), true);
  assert.equal(client.isTestShowing('campaign-live'), false);
  assert.equal(client.isTestShowing('campaign-not-held'), false);
  // the test went live while the test card was on screen: still a test showing
  const lp = { ...t.payload };
  delete lp.test_install_ids;
  d.clock += MIN;
  d.responses = [{ ...ok([sign(K1, lp), sign(K1, live.payload)]), etag: '"e2"' }];
  await client.checkIfDue('identity_changed', { force: true });
  assert.equal(client.isTestShowing('campaign-trial', { version: drawn.version }), true);
  assert.equal(client.isTestShowing('campaign-trial'), false, 'the held version is live now');
  client.record('campaign-trial', 'shown', { version: drawn.version });
  assert.equal(d.stored.lastServerNoticeAt, null, 'the test showing started no global gap');
});

test('item 7: a shown campaign extended only after its old end (+1 d) passed still does not show again', async () => {
  const a = campaign('campaign-late', { ends_at: iso(T0 + 2 * DAY) });
  const { d, client } = await heldClient([a]);
  client.record('campaign-late', 'shown');
  // the campaign leaves the answers when it ends
  d.clock = T0 + 3 * DAY;
  d.responses = [{ ...ok([]), etag: '"gone"' }];
  await client.checkIfDue('launch', { force: true });
  // weeks later the operator extends it (window still within 90 days of start)
  d.clock = T0 + 40 * DAY;
  const extended = { ...a.payload, ends_at: iso(T0 + 80 * DAY) };
  d.responses = [{ ...ok([sign(K1, extended)]), etag: '"back"' }];
  await client.checkIfDue('launch', { force: true });
  assert.equal(d.stored.history['campaign-late']?.shows, 1, 'history kept past the old end date');
  assert.equal(client.current(d.clock), null, 'not shown again');
});

test('item 7: history stays bounded', async () => {
  const d = makeDeps();
  const history = {};
  for (let i = 0; i < 1100; i++) history[`old-campaign-${String(i).padStart(4, '0')}`] = { shows: 1, lastShownAt: T0 - DAY + i, retired: false, received: true, endsAt: T0 + 50 * DAY, touchedAt: T0 - DAY + i };
  d.stored = { history };
  const client = createNoticeClient(d.deps);
  client.current();
  const kept = Object.keys(d.stored.history);
  assert.equal(kept.length, 1000);
  assert.ok(!kept.includes('old-campaign-0000'), 'the entries touched longest ago go first');
  assert.ok(kept.includes('old-campaign-1099'));
});

test('item 8: the first header value seen during or just after a check is only stored', async () => {
  const d = makeDeps();
  d.responses = [ok([])];
  const client = createNoticeClient(d.deps);
  const first = client.checkIfDue('launch');
  client.noteServerVersion('v-first'); // arrives while the launch check runs
  await first;
  assert.equal(d.requests.length, 1, 'no second request');
  assert.equal(d.stored.serverVersion, 'v-first');

  // a fresh install whose first header comes right after its first check
  const e = makeDeps();
  e.responses = [ok([])];
  const c2 = createNoticeClient(e.deps);
  await c2.checkIfDue('launch');
  e.clock += 2 * MIN;
  c2.noteServerVersion('v-first');
  await c2.checkIfDue('launcher_shown');
  assert.equal(e.requests.length, 1);
  // a later change does force
  e.clock += 20 * MIN;
  c2.noteServerVersion('v-second');
  await c2.checkIfDue('launcher_shown');
  assert.equal(e.requests.length, 2);
});

test('item 8: a first value long after the last answer still forces a check', async () => {
  const d = makeDeps();
  d.responses = [ok([])];
  const client = createNoticeClient(d.deps);
  await client.checkIfDue('launch');
  d.clock += 30 * MIN;
  client.noteServerVersion('v1');
  await client.checkIfDue('launcher_shown');
  assert.equal(d.requests.length, 2);
});

test('item 21 (client side): revokes of a verified but unusable message apply, reported as render_failed', async () => {
  // a rank-2 message with a payload that fails validation still revokes rank 1
  const bad = campaign('campaign-bad', { trigger: 'nope' });
  const d = makeDeps();
  d.responses = [ok([sign(K2, bad.payload)])];
  const client = createNoticeClient(d.deps);
  await client.checkIfDue('launch');
  await client.flush();
  assert.deepEqual(d.stored.revokedKeyIds, ['k1']);
  assert.deepEqual(d.posted.flat().map((e) => e.event), ['render_failed']);
});
