import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/utils');
const x11 = require(path.join(dist, 'linuxX11.js'));
const fx = require(path.join(dist, 'linuxFrameExtents.js'));
const st = require(path.join(dist, 'linuxSkipTaskbar.js'));

test('DISPLAY parsing: local displays only', () => {
  assert.deepEqual(x11.parseDisplay(':0'), { host: '', display: 0, screen: 0 });
  assert.deepEqual(x11.parseDisplay(':1.2'), { host: '', display: 1, screen: 2 });
  assert.deepEqual(x11.parseDisplay('unix:3'), { host: 'unix', display: 3, screen: 0 });
  assert.equal(x11.parseDisplay('remote:0'), null);
  assert.equal(x11.parseDisplay(''), null);
  assert.equal(x11.parseDisplay(undefined), null);
});

function xauthRecord(family, address, number, name, data) {
  const f = (b) => { const l = Buffer.alloc(2); l.writeUInt16BE(b.length); return Buffer.concat([l, b]); };
  const fam = Buffer.alloc(2); fam.writeUInt16BE(family);
  return Buffer.concat([fam, f(Buffer.from(address)), f(Buffer.from(number)), f(Buffer.from(name)), f(data)]);
}

test('Xauthority: parses records and picks the local cookie for the display', () => {
  const cookie = Buffer.alloc(16, 7);
  const file = Buffer.concat([
    xauthRecord(256, 'otherhost', '0', 'MIT-MAGIC-COOKIE-1', Buffer.alloc(16, 1)),
    xauthRecord(256, 'myhost', '1', 'MIT-MAGIC-COOKIE-1', Buffer.alloc(16, 2)),
    xauthRecord(256, 'myhost', '', 'MIT-MAGIC-COOKIE-1', cookie), // GNOME Xwayland style: any display
    Buffer.from([0, 1, 0]), // truncated tail is ignored
  ]);
  const entries = x11.parseXauthority(file);
  assert.equal(entries.length, 3);
  assert.deepEqual(x11.pickXauth(entries, 0, 'myhost').data, cookie);
  assert.deepEqual(x11.pickXauth(entries, 1, 'myhost').data, Buffer.alloc(16, 2));
  assert.equal(x11.pickXauth(entries, 0, 'nobody'), null);
  assert.ok(x11.pickXauth([{ family: 65535, address: '', number: '0', name: 'MIT-MAGIC-COOKIE-1', data: cookie }], 0, 'x'));
});

test('wire encoding: setup, InternAtom, ChangeProperty(32), GetInputFocus', () => {
  const setup = x11.encodeSetup('MIT-MAGIC-COOKIE-1', Buffer.alloc(16, 9));
  assert.equal(setup[0], 0x6c);
  assert.equal(setup.readUInt16LE(2), 11);
  assert.equal(setup.readUInt16LE(6), 18);
  assert.equal(setup.readUInt16LE(8), 16);
  assert.equal(setup.length, 12 + 20 + 16);
  assert.equal(setup.subarray(12, 30).toString(), 'MIT-MAGIC-COOKIE-1');

  const atom = x11.encodeInternAtom('_GTK_FRAME_EXTENTS');
  assert.equal(atom[0], 16);
  assert.equal(atom.readUInt16LE(2) * 4, atom.length);
  assert.equal(atom.readUInt16LE(4), 18);

  const cp = x11.encodeChangeProperty32(0x120000b, 400, x11.XA_CARDINAL, [64, 64, 6, 6]);
  assert.equal(cp[0], 18);
  assert.equal(cp[1], 0, 'Replace');
  assert.equal(cp.readUInt16LE(2) * 4, cp.length);
  assert.equal(cp.readUInt32LE(4), 0x120000b);
  assert.equal(cp.readUInt32LE(8), 400);
  assert.equal(cp.readUInt32LE(12), 6);
  assert.equal(cp[16], 32);
  assert.equal(cp.readUInt32LE(20), 4);
  assert.deepEqual([0, 1, 2, 3].map((i) => cp.readUInt32LE(24 + 4 * i)), [64, 64, 6, 6]);

  const gif = x11.encodeGetInputFocus();
  assert.equal(gif[0], 43);
  assert.equal(gif.readUInt16LE(2), 1);
});

const ROOT = 0x3a1;

// A minimal fake X server on a unix socket: accepts setup, answers InternAtom
// and GetInputFocus, records ChangeProperty, and can raise BadWindow.
function fakeXServer({ refuse = false, badWindow = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-x11-'));
  const sockPath = path.join(dir, 'X0');
  const props = [];
  const messages = [];
  const atoms = new Map();
  let seq = 0;
  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    let setup = false;
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!setup) {
        if (buf.length < 12) return;
        const n = buf.readUInt16LE(6), d = buf.readUInt16LE(8);
        const total = 12 + n + ((4 - (n % 4)) % 4) + d + ((4 - (d % 4)) % 4);
        if (buf.length < total) return;
        buf = buf.subarray(total);
        setup = true;
        if (refuse) {
          const reason = Buffer.from('No protocol specified\n');
          const r = Buffer.alloc(8 + Math.ceil(reason.length / 4) * 4);
          r[0] = 0; r[1] = reason.length; r.writeUInt16LE(11, 2); r.writeUInt16LE((r.length - 8) / 4, 6);
          reason.copy(r, 8); sock.write(r); return;
        }
        // Success: 40-byte fixed part, no vendor, no formats, then a screen whose root is ROOT.
        const r = Buffer.alloc(80); r[0] = 1; r.writeUInt16LE(11, 2); r.writeUInt16LE(18, 6); r.writeUInt32LE(ROOT, 40); sock.write(r);
      }
      while (buf.length >= 4) {
        const len = buf.readUInt16LE(2) * 4;
        if (buf.length < len) return;
        const req = buf.subarray(0, len); buf = buf.subarray(len);
        seq = (seq + 1) & 0xffff;
        const op = req[0];
        if (op === 16) {
          const name = req.subarray(8, 8 + req.readUInt16LE(4)).toString();
          if (!atoms.has(name)) atoms.set(name, 400 + atoms.size);
          const r = Buffer.alloc(32); r[0] = 1; r.writeUInt16LE(seq, 2); r.writeUInt32LE(atoms.get(name), 8); sock.write(r);
        }
        else if (op === 25) {
          const win = req.readUInt32LE(16);
          if (badWindow && win === badWindow) { const e = Buffer.alloc(32); e[0] = 0; e[1] = 3; e.writeUInt16LE(seq, 2); sock.write(e); }
          else messages.push({ dest: req.readUInt32LE(4), mask: req.readUInt32LE(8), code: req[12], format: req[13], win, type: req.readUInt32LE(20), data: [0, 1, 2, 3, 4].map((i) => req.readUInt32LE(24 + 4 * i)) });
        }
        else if (op === 18) {
          const win = req.readUInt32LE(4);
          if (badWindow && win === badWindow) { const e = Buffer.alloc(32); e[0] = 0; e[1] = 3; e.writeUInt16LE(seq, 2); e.writeUInt32LE(win, 4); sock.write(e); }
          else { const n = req.readUInt32LE(20); props.push({ win, prop: req.readUInt32LE(8), type: req.readUInt32LE(12), values: [...Array(n).keys()].map((i) => req.readUInt32LE(24 + 4 * i)) }); }
        } else if (op === 43) { const r = Buffer.alloc(32); r[0] = 1; r.writeUInt16LE(seq, 2); sock.write(r); }
      }
    });
  });
  return new Promise((resolve) => server.listen(sockPath, () => resolve({
    props,
    messages,
    atoms,
    connectOpts: { display: ':0', xauthority: path.join(dir, 'none'), connect: () => net.createConnection({ path: sockPath }) },
    close: () => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  })));
}

test('fake server: connect, intern the atom, set the extents', async () => {
  const srv = await fakeXServer();
  try {
    const conn = await x11.connectX11(srv.connectOpts);
    const atom = await conn.internAtom('_GTK_FRAME_EXTENTS');
    assert.equal(atom, 400);
    await conn.setCardinal32(0x120000b, atom, [64, 64, 6, 6]);
    assert.deepEqual(srv.props, [{ win: 0x120000b, prop: 400, type: 6, values: [64, 64, 6, 6] }]);
    conn.close();
  } finally { srv.close(); }
});

test('fake server: an X error on the ChangeProperty rejects; a refused setup rejects', async () => {
  const srv = await fakeXServer({ badWindow: 0xdead });
  try {
    const conn = await x11.connectX11(srv.connectOpts);
    await assert.rejects(conn.setCardinal32(0xdead, 400, [1, 2, 3, 4]), /X11 error 3/);
    conn.close();
  } finally { srv.close(); }
  const refused = await fakeXServer({ refuse: true });
  try {
    await assert.rejects(x11.connectX11(refused.connectOpts), /refused: No protocol specified/);
  } finally { refused.close(); }
});

test('setter: null on macOS/Windows/native Wayland; on Linux X11 it sends, dedupes and re-sends when forced', async () => {
  assert.equal(fx.createFrameExtentsSetter('darwin', 'x11'), null);
  assert.equal(fx.createFrameExtentsSetter('win32', null), null);
  assert.equal(fx.createFrameExtentsSetter('linux', 'wayland'), null);
  const srv = await fakeXServer();
  try {
    const setter = fx.createFrameExtentsSetter('linux', 'x11', { connect: () => x11.connectX11(srv.connectOpts), throttleMs: 0, log: () => {} });
    const settle = () => new Promise((r) => setTimeout(r, 60));
    setter.apply(0x120000b, [64, 64, 6, 6]); await settle();
    setter.apply(0x120000b, [64, 64, 6, 6]); await settle(); // unchanged: not re-sent
    setter.apply(0x120000b, [64, 64, 6, 6], true); await settle(); // after a show: re-sent
    setter.apply(0x120000b, [0, 0, 6, 6]); await settle(); // box widened
    assert.deepEqual(srv.props.map((p) => p.values), [[64, 64, 6, 6], [64, 64, 6, 6], [0, 0, 6, 6]]);
    setter.dispose();
  } finally { srv.close(); }
});

test('setter: a burst (width spring) is coalesced to the latest value', async () => {
  const srv = await fakeXServer();
  try {
    const setter = fx.createFrameExtentsSetter('linux', 'x11', { connect: () => x11.connectX11(srv.connectOpts), throttleMs: 40, log: () => {} });
    for (let i = 0; i <= 64; i += 4) setter.apply(0x120000b, [64 - i, 64 - i, 6, 6]);
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(srv.props.length <= 2, `sent ${srv.props.length} times`);
    assert.deepEqual(srv.props.at(-1).values, [0, 0, 6, 6]);
    setter.dispose();
  } finally { srv.close(); }
});

test('setter: on failure it logs once, stops trying and never throws', async () => {
  const logs = [];
  const setter = fx.createFrameExtentsSetter('linux', 'x11', {
    connect: () => Promise.reject(new Error('no X server')), throttleMs: 0, log: (m) => logs.push(m),
  });
  for (let i = 0; i < 5; i++) { setter.apply(0x120000b, [i, i, 6, 6]); await new Promise((r) => setTimeout(r, 20)); }
  assert.equal(logs.length, 1);
  assert.match(logs[0], /no X server/);
  setter.apply(0, [1, 1, 1, 1]); // invalid window id: ignored
  setter.dispose();
});

test('xidFromNativeHandle reads the XID from Electron\'s 8-byte handle', () => {
  const b = Buffer.alloc(8); b.writeBigUInt64LE(0x120000bn);
  assert.equal(fx.xidFromNativeHandle(b), 0x120000b);
  assert.equal(fx.xidFromNativeHandle(null), 0);
});

test('real X server (skipped without one): connect and intern the atom', { skip: !x11.parseDisplay(process.env.DISPLAY) }, async () => {
  const conn = await x11.connectX11();
  const atom = await conn.internAtom('_GTK_FRAME_EXTENTS');
  assert.ok(atom > 0);
  conn.close();
});

test('wire encoding: SendEvent ClientMessage to the root, and the root from the setup reply', () => {
  const b = x11.encodeSendClientMessage32(0x3a1, 0x120000b, 300, [1, 301, 302, 1, 0]);
  assert.equal(b.length, 44);
  assert.equal(b[0], 25);
  assert.equal(b.readUInt16LE(2), 11);
  assert.equal(b.readUInt32LE(4), 0x3a1);
  assert.equal(b.readUInt32LE(8), (1 << 20) | (1 << 19));
  assert.equal(b[12], 33);
  assert.equal(b[13], 32);
  assert.equal(b.readUInt32LE(16), 0x120000b);
  assert.equal(b.readUInt32LE(20), 300);
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => b.readUInt32LE(24 + 4 * i)), [1, 301, 302, 1, 0]);

  // vendor "Abc" (padded to 4) + 2 formats, then the screen.
  const r = Buffer.alloc(40 + 4 + 16 + 4); r.writeUInt16LE(3, 24); r[29] = 2; r.writeUInt32LE(0x777, 60);
  assert.equal(x11.rootFromSetupReply(r), 0x777);
  assert.equal(x11.rootFromSetupReply(Buffer.alloc(40)), 0);
});

test('skip-taskbar: null on macOS/Windows/native Wayland; on Linux X11 it sends _NET_WM_STATE add SKIP_TASKBAR+SKIP_PAGER to the root', async () => {
  assert.equal(st.createSkipTaskbarHinter('darwin', 'x11'), null);
  assert.equal(st.createSkipTaskbarHinter('win32', null), null);
  assert.equal(st.createSkipTaskbarHinter('linux', 'wayland'), null);
  assert.equal(st.createSkipTaskbarHinter('linux', null), null);
  const srv = await fakeXServer();
  try {
    const h = st.createSkipTaskbarHinter('linux', 'x11', { connect: () => x11.connectX11(srv.connectOpts), log: () => {} });
    h.apply(0x120000b); h.apply(0x1200012);
    await new Promise((r) => setTimeout(r, 100));
    const a = srv.atoms;
    assert.equal(srv.messages.length, 2);
    for (const [i, win] of [[0, 0x120000b], [1, 0x1200012]]) {
      const m = srv.messages[i];
      assert.equal(m.dest, ROOT);
      assert.equal(m.mask, (1 << 20) | (1 << 19));
      assert.equal(m.code, 33);
      assert.equal(m.format, 32);
      assert.equal(m.win, win);
      assert.equal(m.type, a.get('_NET_WM_STATE'));
      assert.deepEqual(m.data, [1, a.get('_NET_WM_STATE_SKIP_TASKBAR'), a.get('_NET_WM_STATE_SKIP_PAGER'), 1, 0]);
    }
    h.dispose();
  } finally { srv.close(); }
});

test('skip-taskbar: an X error or no server logs once, stops and never throws', async () => {
  const srv = await fakeXServer({ badWindow: 0xdead });
  try {
    const logs = [];
    const h = st.createSkipTaskbarHinter('linux', 'x11', { connect: () => x11.connectX11(srv.connectOpts), log: (m) => logs.push(m) });
    h.apply(0xdead);
    await new Promise((r) => setTimeout(r, 100));
    h.apply(0x120000b);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(logs.length, 1);
    assert.match(logs[0], /X11 error 3/);
    assert.equal(srv.messages.length, 0, 'stops after the first failure');
    h.dispose();
  } finally { srv.close(); }
  const logs = [];
  const h = st.createSkipTaskbarHinter('linux', 'x11', { connect: () => Promise.reject(new Error('no X server')), log: (m) => logs.push(m) });
  for (let i = 1; i <= 4; i++) { h.apply(0x100 + i); await new Promise((r) => setTimeout(r, 20)); }
  assert.equal(logs.length, 1);
  h.apply(-1);
  h.dispose();
});

test('real X server (skipped without one): the root window is known', { skip: !x11.parseDisplay(process.env.DISPLAY) }, async () => {
  const conn = await x11.connectX11();
  assert.ok(conn.root > 0);
  conn.close();
});
