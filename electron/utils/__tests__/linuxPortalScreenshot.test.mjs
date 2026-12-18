import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/utils');
const { parsePortalResponse, portalScreenshotArgs, capturePortalScreenshot } = require(path.join(dist, 'linuxPortalScreenshot.js'));
const { captureLinuxScreenshot } = require(path.join(dist, 'linuxScreenshot.js'));

// Real dbus-monitor output (GNOME 50, Ubuntu 26.04), signals emitted with gdbus.
const MONITOR = `signal time=1797592591.181351 sender=org.freedesktop.DBus -> destination=:1.541 serial=2 path=/org/freedesktop/DBus; interface=org.freedesktop.DBus; member=NameAcquired
   string ":1.541"
signal time=1797592592.187928 sender=:1.542 -> destination=(null destination) serial=2 path=/org/freedesktop/portal/desktop/request/1_99/natively_abc; interface=org.freedesktop.portal.Request; member=Response
   uint32 0
   array [
      dict entry(
         string "uri"
         variant             string "file:///tmp/a%20b.png"
      )
   ]
signal time=1797592592.196071 sender=:1.543 -> destination=(null destination) serial=2 path=/org/freedesktop/portal/desktop/request/1_99/natively_def; interface=org.freedesktop.portal.Request; member=Response
   uint32 1
   array [
   ]
`;

test('parses the URI of a successful Response for our token only', () => {
  assert.deepEqual(parsePortalResponse(MONITOR, 'natively_abc'), { code: 0, uri: 'file:///tmp/a%20b.png' });
  assert.deepEqual(parsePortalResponse(MONITOR, 'natively_def'), { code: 1, uri: null });
  assert.equal(parsePortalResponse(MONITOR, 'natively_zzz'), null);
});

test('waits while a successful Response is only half printed', () => {
  const cut = MONITOR.slice(0, MONITOR.indexOf('dict entry('));
  assert.equal(parsePortalResponse(cut, 'natively_abc'), null);
});

test('gdbus args carry the token and the interactive flag', () => {
  const a = portalScreenshotArgs('natively_x', true);
  assert.equal(a[0], 'call');
  assert.ok(a.includes('org.freedesktop.portal.Screenshot.Screenshot'));
  assert.match(a.at(-1), /'handle_token': <'natively_x'>/);
  assert.match(a.at(-1), /'interactive': <true>/);
  assert.match(portalScreenshotArgs('t', false).at(-1), /'interactive': <false>/);
});

function fakeSpawn(responseFor) {
  const calls = [];
  const spawn = (cmd, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    calls.push({ cmd, args, child });
    if (cmd === 'dbus-monitor') {
      setImmediate(() => child.stdout.emit('data', 'signal time=1 sender=org.freedesktop.DBus -> destination=:1.5 serial=2 path=/org/freedesktop/DBus; interface=org.freedesktop.DBus; member=NameAcquired\n   string ":1.5"\n'));
    } else if (cmd === 'gdbus') {
      const token = /'handle_token': <'([^']+)'>/.exec(args.at(-1))[1];
      const monitor = calls.find((c) => c.cmd === 'dbus-monitor').child;
      setImmediate(() => {
        child.emit('close', 0);
        monitor.stdout.emit('data', responseFor(token));
      });
    }
    return child;
  };
  return { spawn, calls };
}

const response = (token, code, uri) =>
  `signal time=2 sender=:1.9 -> destination=:1.5 serial=9 path=/org/freedesktop/portal/desktop/request/1_5/${token}; interface=org.freedesktop.portal.Request; member=Response\n   uint32 ${code}\n   array [\n` +
  (uri ? `      dict entry(\n         string "uri"\n         variant             string "${uri}"\n      )\n` : '') +
  '   ]\n';

test('capture: monitor first, then gdbus, then moves the file to out', async () => {
  const { spawn, calls } = fakeSpawn((t) => response(t, 0, 'file:///home/u/Pictures/Screenshot%201.png'));
  const moved = [];
  await capturePortalScreenshot('/out.png', true, { spawn, move: (a, b) => moved.push([a, b]) });
  assert.deepEqual(calls.map((c) => c.cmd), ['dbus-monitor', 'gdbus']);
  assert.deepEqual(moved, [['/home/u/Pictures/Screenshot 1.png', '/out.png']]);
});

test('capture: a user cancel rejects with PortalCancelledError', async () => {
  const { spawn } = fakeSpawn((t) => response(t, 1));
  await assert.rejects(capturePortalScreenshot('/out.png', true, { spawn, move: () => {} }), { name: 'PortalCancelledError' });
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
