/**
 * What a card is drawn with is built by the graphics process the first time, and
 * nothing moves meanwhile. macOS keeps it: once per computer (until the app, its
 * Chromium or macOS changes). On Windows it is built at every start, in much
 * smaller pieces. src/lib/drawnBefore.ts says when a card is drawn unseen first.
 *
 * Run: node --test src/lib/__tests__/DrawnBefore2026_12_28.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawnBefore, drawUnseenFirst, systemStamp } from '../drawnBefore.ts';

const shelf = (items = {}) => ({ items, getItem: (k) => items[k] ?? null, setItem(k, v) { items[k] = v; } });
const settled = () => new Promise((r) => setTimeout(r, 0));
const store = async (over = {}) => { const s = drawnBefore({ keeps: true, storage: shelf(), stamp: Promise.resolve('app 1, macOS 27.0'), ...over }); await settled(); return s; };

test('macOS: what was drawn once is known at the next start', async () => {
  const storage = shelf();
  (await store({ storage })).add('Settings own', true);
  const next = await store({ storage });
  assert.equal(next.has('Settings own'), true);
  assert.equal(next.has('Settings kept'), false, 'another way of drawing it');
});

test('macOS: a new version of the app or of macOS starts from nothing', async () => {
  const storage = shelf();
  (await store({ storage })).add('Settings own', true);
  assert.equal((await store({ storage, stamp: Promise.resolve('app 1, macOS 27.1') })).has('Settings own'), false);
});

test('a card the wait gave up on is not asked again in this run, but is at the next start', async () => {
  const storage = shelf();
  const now = await store({ storage });
  now.add('Settings own', false);
  assert.equal(now.has('Settings own'), true);
  assert.equal((await store({ storage })).has('Settings own'), false);
});

test('Windows: nothing is kept, every start builds anew', async () => {
  const storage = shelf();
  const now = await store({ storage, keeps: false });
  now.add('Settings', true);
  assert.equal(now.has('Settings'), true);
  assert.deepEqual(storage.items, {});
  assert.equal((await store({ storage, keeps: false })).has('Settings'), false);
});

test('a full, broken or missing store only means the card is drawn unseen again', async () => {
  const broken = { getItem: () => '{not json', setItem() { throw new Error('quota'); } };
  const s = await store({ storage: broken });
  s.add('Settings own', true);
  assert.equal(s.has('Settings own'), true);
  const odd = await store({ storage: shelf({ natively_drawn_before: '{"stamp":"app 1, macOS 27.0","drawn":"Settings own"}' }) });
  assert.equal(odd.has('Settings own'), false);
  assert.equal((await store({ storage: null })).has('x'), false);
  assert.equal((await store({ stamp: Promise.reject(new Error('no hints')) })).has('x'), false);
});

test('before the version of macOS is known, nothing is taken for drawn, and nothing is lost', async () => {
  const storage = shelf();
  (await store({ storage })).add('Settings own', true);
  let tell; const early = drawnBefore({ keeps: true, storage, stamp: new Promise((r) => { tell = r; }) });
  assert.equal(early.has('Settings own'), false);
  early.add('Modes own', true);
  tell('app 1, macOS 27.0'); await settled();
  assert.equal(early.has('Settings own'), true);
  const next = await store({ storage });
  assert.deepEqual([next.has('Settings own'), next.has('Modes own')], [true, true]);
});

test('the stamp names the app, its Chromium and the real version of macOS', async () => {
  const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Natively/3.3.4 Chrome/150.0.1 Electron/43.7.7';
  assert.equal(await systemStamp({ userAgent: ua, userAgentData: { getHighEntropyValues: async () => ({ platformVersion: '27.0.0' }) } }), `${ua} 27.0.0`);
  assert.equal(await systemStamp({ userAgent: ua }), ua);
});

const none = { has: () => false };
test('macOS: each way of drawing a card is drawn unseen once, a click or not', () => {
  for (const way of ['own', 'kept', 'outline']) for (const answersClick of [true, false]) {
    assert.deepEqual(drawUnseenFirst({ mac: true, label: 'Settings', way, answersClick }, none), { first: true, key: `Settings ${way}` });
  }
  assert.equal(drawUnseenFirst({ mac: true, label: 'Settings', way: 'own', answersClick: true }, { has: (k) => k === 'Settings own' }).first, false);
});

test('Windows: a clicked card with a kept picture starts at once; otherwise once per start, whichever way', () => {
  assert.equal(drawUnseenFirst({ mac: false, label: 'Settings', way: 'kept', answersClick: true }, none).first, false);
  assert.equal(drawUnseenFirst({ mac: false, label: 'Settings', way: 'own', answersClick: true }, none).first, true);
  assert.deepEqual(drawUnseenFirst({ mac: false, label: 'Update', way: 'kept', answersClick: false }, none), { first: true, key: 'Update' });
  assert.equal(drawUnseenFirst({ mac: false, label: 'Update', way: 'kept', answersClick: false }, { has: (k) => k === 'Update' }).first, false);
});
