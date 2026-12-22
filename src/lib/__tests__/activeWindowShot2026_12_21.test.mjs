// The overlay's Active Window Screenshot (#849), review 2026-12-21:
//  - it was not tracked like ⌘/Ctrl+H, so a send pressed while it captured went
//    without it, and nothing stopped a double attach (claimed());
//  - a failure set the capture banner but never expanded a collapsed overlay,
//    so the notice was invisible and expired unseen.
// src/lib/activeWindowShot.mjs runs it; NativelyInterface passes the overlay's
// own pending-capture tracker, tray add and banner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPendingScreenshots } from '../pendingScreenshots.mjs';
import { runActiveWindowShot } from '../activeWindowShot.mjs';

const later = (value, ms) => new Promise((r) => setTimeout(() => r(value), ms));
const shot = { path: '/w.png', preview: 'p' };

function harness(answer, ms = 20) {
  const pending = createPendingScreenshots();
  const attached = [];
  const failures = [];
  const run = runActiveWindowShot({
    capture: () => (answer instanceof Error ? later(null, ms).then(() => { throw answer; }) : later(answer, ms)),
    pending,
    attach: (s) => attached.push(s),
    failed: (e) => failures.push(e),
  });
  return { pending, attached, failures, run };
}

test('a capture goes to the tray', async () => {
  const h = harness(shot);
  assert.equal(await h.run, 'attached');
  assert.deepEqual(h.attached, [shot]);
  assert.deepEqual(h.failures, []);
});

test('it is tracked while it captures: a send waits for it and takes it, and the tray does not get it again', async () => {
  const h = harness(shot, 40);
  assert.equal(h.pending.inFlight(), true, 'a send sees a capture in flight');
  const taken = await h.pending.settle(1000);
  assert.deepEqual(taken, [shot]);
  assert.equal(await h.run, 'claimed');
  assert.deepEqual(h.attached, [], 'no second attach');
});

test('a window that cannot be captured reports its error (the overlay expands to show it)', async () => {
  const h = harness({ error: 'No window to capture. Click the window you want, then press the shortcut again.' });
  assert.equal(await h.run, 'failed');
  assert.deepEqual(h.failures, ['No window to capture. Click the window you want, then press the shortcut again.']);
  assert.deepEqual(h.attached, []);
  assert.equal(h.pending.inFlight(), false);
});

test('a failed capture is nothing for a waiting send', async () => {
  const h = harness({ error: 'x' }, 30);
  assert.deepEqual(await h.pending.settle(1000), []);
  assert.equal(await h.run, 'failed');
});

test('no answer at all: nothing attached, nothing reported', async () => {
  for (const answer of [null, undefined, { path: '' }]) {
    const h = harness(answer);
    assert.equal(await h.run, 'none');
    assert.deepEqual(h.attached, []);
    assert.deepEqual(h.failures, []);
  }
});

test('the capture call itself rejecting rejects (the overlay logs it), and leaves nothing in flight', async () => {
  const h = harness(new Error('preload gone'));
  await assert.rejects(h.run, /preload gone/);
  assert.equal(h.pending.inFlight(), false);
});
