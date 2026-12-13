// Issue #845: the refusal text must not blame another app on macOS, where a
// shortcut another app also registered still reaches Natively.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clickThroughRefusedCopy } from '../clickThroughRefusedCopy.mjs';

test('darwin: no claim that another app holds the shortcut', () => {
  const c = clickThroughRefusedCopy('darwin');
  assert.doesNotMatch(c.bannerTail + c.settings, /another app/);
  assert.match(c.bannerTail, /^couldn't be set up, so there would be no way back\. Rebind it in Settings\.$/);
  assert.match(c.settings, /^Its shortcut couldn't be set up/);
  assert.match(c.settings, /Rebind Toggle Mouse Passthrough under Keybinds first\.$/);
});

test('win32: another app holding the shortcut is the likely cause and is named', () => {
  const c = clickThroughRefusedCopy('win32');
  assert.equal(c.bannerTail, 'is in use by another app, so there would be no way back. Rebind it in Settings.');
  assert.match(c.settings, /^Its shortcut is in use by another app/);
});

test('other or missing platform: the neutral wording, no cause claimed', () => {
  for (const p of ['linux', undefined]) {
    const c = clickThroughRefusedCopy(p);
    assert.deepEqual(c, clickThroughRefusedCopy('darwin'));
  }
});

test('both platforms share the lead and run every string through t()', () => {
  const seen = [];
  const t = (s) => { seen.push(s); return `[${s}]`; };
  for (const p of ['darwin', 'win32']) {
    const c = clickThroughRefusedCopy(p, t);
    assert.equal(c.bannerLead, '[Click-through stays off: its shortcut]');
    for (const v of Object.values(c)) assert.match(v, /^\[.*\]$/);
  }
  assert.equal(seen.length, 6);
});
