// electron/services/__tests__/PhoneMirrorBadRequestAndStop2026_12_24.test.mjs
//
// Review 2026-12-24, all reproduced on the real service over real HTTP:
//   - `GET //` threw in the request handler before any token check, and an
//     uncaught exception ends the app: any device on the Wi-Fi could do it.
//   - stop() while the server was still starting left it running.
//   - a phone that is asleep held stop() (and the LAN switch) for 30 seconds.
//   - page text split over two network chunks got a broken character.
//   - on Windows a VMware or VirtualBox address could be the one in the QR code.
//   - the extension token was saved into a key store this session had not read.
//
// Loopback only, on a port no real Natively holds; the same code on macOS and Windows.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-pm-stop-'));
const sent = [];
const overlay = { isDestroyed: () => false, isVisible: () => true, webContents: { isDestroyed: () => false, send: (...a) => sent.push(a) } };
const originalLoad = Module._load;
const originalListen = http.Server.prototype.listen;
let PhoneMirrorService;
let getLanIPs;
let svc;

before(() => {
  Module._load = function (request, ...rest) {
    if (request === 'electron') {
      return {
        app: { isReady: () => true, getPath: () => userData, whenReady: () => Promise.resolve(), on() {} },
        BrowserWindow: class { static getFocusedWindow() { return null; } static getAllWindows() { return []; } },
        safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(`enc:${s}`), decryptString: (b) => String(b).slice(4) },
      };
    }
    return originalLoad.call(this, request, ...rest);
  };
  http.Server.prototype.listen = function (...args) {
    if (typeof args[0] === 'number' && args[0] >= 4123 && args[0] < 4135) {
      process.nextTick(() => this.emit('error', Object.assign(new Error('taken (test)'), { code: 'EADDRINUSE' })));
      return this;
    }
    return originalListen.apply(this, args);
  };
  ({ PhoneMirrorService, getLanIPs } = require(path.join(repoRoot, 'dist-electron/electron/services/PhoneMirrorService.js')));
  svc = PhoneMirrorService.getInstance();
  svc.setOverlayResolver(() => overlay);
});
after(async () => {
  if (svc.isRunning()) await svc.stop({ persist: false });
  Module._load = originalLoad;
  http.Server.prototype.listen = originalListen;
  fs.rmSync(userData, { recursive: true, force: true });
});

const start = () => svc.start({ exposeOnLan: false, persist: false });

/** One raw request, as fetch cannot send these; resolves to the status line. */
function raw(port, chunks) {
  return new Promise((resolve, reject) => {
    let out = '';
    const socket = net.connect(port, '127.0.0.1', async () => {
      for (const c of chunks) {
        socket.write(c);
        await new Promise((r) => setTimeout(r, 30));
      }
    });
    socket.setTimeout(5000, () => { socket.destroy(); reject(new Error('no answer')); });
    socket.on('data', (d) => { out += d; });
    socket.on('error', reject);
    socket.on('close', () => resolve(out));
  });
}

test('a request line that is no URL gets a 400 and the app goes on', async () => {
  const uncaught = [];
  const note = (e) => uncaught.push(e);
  process.on('uncaughtException', note);
  try {
    const { port } = await start();
    for (const target of ['//', '///', '//%zz']) {
      const answer = await raw(port, [`GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`]).catch((e) => String(e));
      assert.deepEqual(uncaught, [], `"GET ${target}" is uncaught (ended the app)`);
      assert.match(answer, /^HTTP\/1\.1 400 /, target);
    }
    assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200, 'the server still answers');
  } finally {
    process.off('uncaughtException', note);
  }
});

test('page text cut inside a character between two chunks arrives whole', async () => {
  const { port, extToken } = await start();
  const body = Buffer.from(JSON.stringify({ dom: 'Preis: 45 € für Zoë 日本語', meta: {} }), 'utf8');
  const cut = body.indexOf(Buffer.from('€')) + 1; // inside the three bytes of €
  const head = `POST /dom?t=${encodeURIComponent(extToken)} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`;
  sent.length = 0;
  const answer = await raw(port, [head, body.subarray(0, cut), body.subarray(cut)]);
  assert.match(answer, /^HTTP\/1\.1 200 /);
  const dom = sent.find(([channel]) => channel === 'dom-context-received');
  assert.equal(dom?.[1], 'Preis: 45 € für Zoë 日本語');
});

test('stop() during a start leaves nothing running', async () => {
  if (svc.isRunning()) await svc.stop({ persist: false });
  const starting = start();
  await svc.stop({ persist: false });
  await starting.catch(() => {});
  assert.equal(svc.isRunning(), false, 'the server came up after the stop');
});

test('a phone that never answers the close does not hold the stop', async () => {
  const { port, token } = await start();
  // Upgraded by hand and then silent, like a phone that has gone to sleep.
  const phone = net.connect(port, '127.0.0.1');
  phone.on('error', () => {});
  await new Promise((resolve) => {
    phone.once('data', () => { phone.pause(); resolve(); });
    phone.write(`GET /ws?t=${encodeURIComponent(token)} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  });
  const t0 = Date.now();
  const stopped = await Promise.race([
    svc.stop({ persist: false }).then(() => true),
    new Promise((r) => setTimeout(() => r(false), 6000)),
  ]);
  phone.destroy();
  assert.ok(stopped, 'stop() was still waiting after 6 s (it took 30)');
  assert.ok(Date.now() - t0 < 4000);
});

test('virtual adapters are not offered to the phone, by their macOS and their Windows names', () => {
  const v4 = (address) => [{ address, family: 'IPv4', internal: false }];
  assert.deepEqual(getLanIPs({
    'VMware Network Adapter VMnet8': v4('192.168.137.1'),
    'VirtualBox Host-Only Network': v4('192.168.56.1'),
    'vEthernet (WSL (Hyper-V firewall))': v4('172.27.16.1'),
    'Wi-Fi': v4('192.168.1.20'),
    'Ethernet 2': v4('10.0.0.7'),
  }), ['192.168.1.20', '10.0.0.7']);
  assert.deepEqual(getLanIPs({
    lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    utun4: v4('10.8.0.2'), bridge100: v4('192.168.2.1'), vmnet8: v4('192.168.137.1'),
    en1: v4('192.168.1.21'), en0: v4('192.168.1.20'),
  }), ['192.168.1.20', '192.168.1.21']);
});

test('the extension token is not saved into a key store this session could not read', async () => {
  if (svc.isRunning()) await svc.stop({ persist: false });
  const slot = '__nativelyCredentialsManagerV1__';
  const real = globalThis[slot];
  const saved = [];
  try {
    for (const unreadable of [true, false]) {
      saved.length = 0;
      globalThis[slot] = {
        getPhoneMirrorToken: () => undefined,
        setPhoneMirrorToken: (t) => saved.push(t),
        wasExistingStoreUnreadable: () => unreadable,
      };
      const info = await start();
      assert.match(info.extToken, /^[A-Za-z0-9_-]{16,}$/, 'this session has a token either way');
      assert.deepEqual(saved, unreadable ? [] : [info.extToken]);
      await svc.stop({ persist: false });
    }
  } finally {
    globalThis[slot] = real;
  }
});
