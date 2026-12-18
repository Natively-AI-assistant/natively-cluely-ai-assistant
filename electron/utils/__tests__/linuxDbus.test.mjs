import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { splitSignature, marshal, unmarshal, encodeMessage, decodeMessage, messageLength, sessionBusSocket, connectSessionBus } = require(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/utils/linuxDbus.js'));

test('splits signatures into complete types', () => {
  assert.deepEqual(splitSignature('sa{sv}'), ['s', 'a{sv}']);
  assert.deepEqual(splitSignature('ua{sv}'), ['u', 'a{sv}']);
  assert.deepEqual(splitSignature('a(yv)ob'), ['a(yv)', 'o', 'b']);
});

test('marshal: string then a{sv} matches the D-Bus spec byte layout', () => {
  const b = marshal('sa{sv}', ['', { interactive: { sig: 'b', value: true } }]);
  // "" = len 0 + NUL, pad to 4, array len, pad to 8, key "interactive", sig "b", uint32 1.
  assert.equal(b.readUInt32LE(0), 0);
  assert.equal(b[4], 0);
  const arrLen = b.readUInt32LE(8);
  assert.equal(b.length, 16 + arrLen);
  assert.deepEqual(unmarshal('sa{sv}', b), ['', { interactive: true }]);
});

test('round-trips the portal Response body', () => {
  const b = marshal('ua{sv}', [0, { uri: { sig: 's', value: 'file:///a%20b.png' } }]);
  assert.deepEqual(unmarshal('ua{sv}', b), [0, { uri: 'file:///a%20b.png' }]);
});

test('encodes and decodes a whole message, and frames it', () => {
  const m = encodeMessage({ type: 4, serial: 7, path: '/x/y', interface: 'a.b', member: 'Response', signature: 'ua{sv}', body: [1, {}] });
  assert.equal(messageLength(m), m.length);
  assert.equal(messageLength(m.subarray(0, m.length - 1)), null);
  const d = decodeMessage(m);
  assert.equal(d.serial, 7);
  assert.equal(d.path, '/x/y');
  assert.equal(d.member, 'Response');
  assert.deepEqual(d.body, [1, {}]);
});

test('session bus address parsing', () => {
  assert.equal(sessionBusSocket('unix:path=/run/user/1000/bus', 1000), '/run/user/1000/bus');
  assert.equal(sessionBusSocket('unix:abstract=/tmp/dbus-x,guid=1', 1000), '\0/tmp/dbus-x');
  assert.equal(sessionBusSocket(undefined, 1001), '/run/user/1001/bus');
});

// Real bus: runs only where a session bus exists (Linux desktops); skipped elsewhere.
const hasBus = process.platform === 'linux' && (() => {
  try { return fs.existsSync(sessionBusSocket(process.env.DBUS_SESSION_BUS_ADDRESS, process.getuid())); } catch { return false; }
})();
test('talks to the real session bus (Hello, ListNames)', { skip: !hasBus && 'no session bus' }, async () => {
  const conn = await connectSessionBus();
  try {
    assert.match(conn.uniqueName, /^:\d+\.\d+$/);
    const [names] = await conn.call({ destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'ListNames' });
    assert.ok(names.includes('org.freedesktop.DBus'));
  } finally {
    conn.close();
  }
});
