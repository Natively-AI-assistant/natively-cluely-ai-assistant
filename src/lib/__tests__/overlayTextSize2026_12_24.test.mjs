// Settings › Overlay › "Text size" (issue #673): the stored pick, how it
// reaches the other windows, and the one variable the overlay's text reads.
// How the overlay sizes itself at every size is checked against the real
// overlay in tests/overlay/text-size-resize.check.mjs.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.StorageEvent = class extends Event { constructor(type, init = {}) { super(type); this.key = init.key ?? null; } };
const target = new EventTarget();
const sent = [];
let broadcast = null;
globalThis.window = {
  addEventListener: target.addEventListener.bind(target),
  removeEventListener: target.removeEventListener.bind(target),
  dispatchEvent: target.dispatchEvent.bind(target),
  electronAPI: {
    setOverlayTextSize: (size) => sent.push(size),
    onOverlayTextSizeChanged: (cb) => { broadcast = cb; return () => { broadcast = null; }; },
  },
};

const {
  DEFAULT_OVERLAY_TEXT_SIZE, OVERLAY_TEXT_SIZE_KEY, OVERLAY_TEXT_SIZES, getOverlayTextSize, normalizeOverlayTextSize,
  overlayTextScale, overlayTextSizeStyle, setOverlayTextSize, subscribeOverlayTextSize,
} = await import('../overlayTextSize.ts');

beforeEach(() => {
  setOverlayTextSize(14);
  store.clear();
  sent.length = 0;
});

test('14 px by default, which leaves every size as it was drawn before', () => {
  assert.equal(DEFAULT_OVERLAY_TEXT_SIZE, 14);
  assert.equal(getOverlayTextSize(), 14);
  assert.equal(overlayTextScale(14), 1);
  assert.deepEqual(overlayTextSizeStyle(14), { '--ov-text': '1' });
});

test('only the offered sizes are taken; anything else reads as the default', () => {
  assert.deepEqual([...OVERLAY_TEXT_SIZES], [12, 14, 16, 18, 20]);
  for (const size of OVERLAY_TEXT_SIZES) {
    assert.equal(normalizeOverlayTextSize(size), size);
    assert.equal(normalizeOverlayTextSize(String(size)), size);
  }
  for (const bad of [null, undefined, '', ' ', 'big', 0, 13, 15, 200, -14, NaN, Infinity, {}, [], true]) {
    assert.equal(normalizeOverlayTextSize(bad), 14, String(bad));
  }
});

test('a pick is saved, announced once here, and sent to main for the other windows', () => {
  let calls = 0;
  const off = subscribeOverlayTextSize(() => { calls++; });
  setOverlayTextSize(18);
  setOverlayTextSize(18);
  off();
  assert.equal(getOverlayTextSize(), 18);
  assert.equal(store.get(OVERLAY_TEXT_SIZE_KEY), '18');
  assert.equal(calls, 1);
  assert.deepEqual(sent, [18, 18]);
});

test('the launcher\'s pick reaches the overlay over IPC, and is not sent back', () => {
  assert.equal(typeof broadcast, 'function', 'listening from load');
  broadcast(20);
  assert.equal(getOverlayTextSize(), 20);
  broadcast('12');
  assert.equal(getOverlayTextSize(), 20, 'numbers only');
  broadcast(500);
  assert.equal(getOverlayTextSize(), 14, 'a size nobody offers is the default, never a huge overlay');
  assert.deepEqual(sent, []);
});

test('and through the storage event', () => {
  store.set(OVERLAY_TEXT_SIZE_KEY, '16');
  window.dispatchEvent(new StorageEvent('storage', { key: 'other' }));
  assert.equal(getOverlayTextSize(), 14, 'other keys are ignored');
  window.dispatchEvent(new StorageEvent('storage', { key: OVERLAY_TEXT_SIZE_KEY }));
  assert.equal(getOverlayTextSize(), 16);
});

test('storage that throws keeps the default, and a pick still applies here', () => {
  const real = { ...globalThis.localStorage };
  globalThis.localStorage.getItem = () => { throw new Error('denied'); };
  globalThis.localStorage.setItem = () => { throw new Error('denied'); };
  try {
    window.dispatchEvent(new StorageEvent('storage', { key: OVERLAY_TEXT_SIZE_KEY }));
    assert.equal(getOverlayTextSize(), 14);
    setOverlayTextSize(12);
    assert.equal(getOverlayTextSize(), 12);
  } finally { Object.assign(globalThis.localStorage, real); }
});
