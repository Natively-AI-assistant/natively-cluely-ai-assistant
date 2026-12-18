import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/utils');
const { portalRequestPath, portalScreenshotOptions, capturePortalScreenshot } = require(path.join(dist, 'linuxPortalScreenshot.js'));
const { captureLinuxScreenshot } = require(path.join(dist, 'linuxScreenshot.js'));

test('request path follows the portal rule for the caller name and token', () => {
  assert.equal(portalRequestPath(':1.576', 'natively_ab'), '/org/freedesktop/portal/desktop/request/1_576/natively_ab');
});

test('Screenshot options carry the token and the interactive flag', () => {
  assert.deepEqual(portalScreenshotOptions('t1', true), {
    handle_token: { sig: 's', value: 't1' }, interactive: { sig: 'b', value: true }, modal: { sig: 'b', value: false },
  });
});

// A fake connection that answers the Screenshot call with a Response signal.
function fakeConn(code, results) {
  const calls = [];
  let listener = null;
  let closed = false;
  const conn = {
    uniqueName: ':1.42',
    onSignal(fn) { listener = fn; return () => { listener = null; }; },
    async call(opts) {
      calls.push(opts.member);
      if (opts.member === 'Screenshot') {
        const token = opts.body[1].handle_token.value;
        setImmediate(() => {
          // Someone else's answer first: must be ignored.
          listener?.({ type: 4, interface: 'org.freedesktop.portal.Request', member: 'Response', path: '/org/freedesktop/portal/desktop/request/1_42/other', body: [0, { uri: 'file:///wrong.png' }] });
          listener?.({ type: 4, interface: 'org.freedesktop.portal.Request', member: 'Response', path: `/org/freedesktop/portal/desktop/request/1_42/${token}`, body: [code, results] });
        });
        return ['/org/freedesktop/portal/desktop/request/1_42/' + token];
      }
      return [];
    },
    close() { closed = true; },
  };
  return { conn, calls, isClosed: () => closed };
}

test('capture: AddMatch before Screenshot, our Response only, file moved, connection closed', async () => {
  const f = fakeConn(0, { uri: 'file:///home/u/Pictures/Screenshot%201.png' });
  const moved = [];
  await capturePortalScreenshot('/out.png', true, { connect: async () => f.conn, move: (a, b) => moved.push([a, b]) });
  assert.deepEqual(f.calls, ['AddMatch', 'Screenshot']);
  assert.deepEqual(moved, [['/home/u/Pictures/Screenshot 1.png', '/out.png']]);
  assert.equal(f.isClosed(), true);
});

test('capture: a user cancel rejects with PortalCancelledError and closes', async () => {
  const f = fakeConn(1, {});
  await assert.rejects(capturePortalScreenshot('/out.png', true, { connect: async () => f.conn, move: () => {} }), { name: 'PortalCancelledError' });
  assert.equal(f.isClosed(), true);
});

test('capture: no answer times out', async () => {
  const conn = { uniqueName: ':1.1', onSignal: () => () => {}, call: async () => [], close() {} };
  await assert.rejects(capturePortalScreenshot('/o.png', false, { connect: async () => conn, timeoutMs: 20 }), /timed out/);
});

test('captureLinuxScreenshot: Wayland tries the portal before any tool', async () => {
  const ran = [];
  await captureLinuxScreenshot('/o.png', true, {
    wayland: true,
    portal: async () => { ran.push('portal'); },
    run: async (c) => { ran.push(c[0]); },
    exists: () => ran.includes('portal'),
  });
  assert.deepEqual(ran, ['portal']);
});

test('captureLinuxScreenshot: portal cancel stops; portal failure falls back to tools', async () => {
  const cancelled = Object.assign(new Error('Screenshot cancelled'), { name: 'PortalCancelledError' });
  const ran = [];
  await assert.rejects(captureLinuxScreenshot('/o.png', true, {
    wayland: true, portal: async () => { throw cancelled; }, run: async (c) => { ran.push(c[0]); }, exists: () => false,
  }), { name: 'PortalCancelledError' });
  assert.deepEqual(ran, [], 'no tool after a cancel');

  await captureLinuxScreenshot('/o.png', false, {
    wayland: true,
    portal: async () => { throw new Error('no portal'); },
    run: async (c) => { ran.push(c[0]); },
    exists: () => ran.length > 0,
  });
  assert.equal(ran[0], 'grim');
});

test('captureLinuxScreenshot: X11 never calls the portal', async () => {
  let portal = false;
  await captureLinuxScreenshot('/o.png', false, {
    wayland: false, portal: async () => { portal = true; }, run: async () => {}, exists: () => true,
  });
  assert.equal(portal, false);
});
