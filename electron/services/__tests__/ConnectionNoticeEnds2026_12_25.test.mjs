// A finding of the connection check ends when Natively answers again.
//
// A laptop that wakes before its Wi-Fi is up fails one call; the check says
// "This computer does not seem to be online" and Settings > Natively API kept
// saying it for the rest of the run, over a connection that worked (2026-12-25).
//
// The real wiring (hook on fetch, watcher, stored notice) runs here on a
// stand-in network. No platform branch in it: macOS and Windows run the same.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import tls from 'node:tls';
import https from 'node:https';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';

const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../dist-electron/electron/services');
const API = 'https://api.natively.software';
const sent = [];
const electron = {
  app: { isPackaged: false, getPath: () => '/nowhere', getVersion: () => '0', whenReady: () => Promise.resolve(), on() {}, isReady: () => true },
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: (channel, payload) => sent.push([channel, payload]) } }] },
  session: { defaultSession: { resolveProxy: async () => 'DIRECT' } },
  safeStorage: { isEncryptionAvailable: () => false }, powerMonitor: { on() {} }, ipcMain: { handle() {}, on() {} },
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'electron' ? electron : load.call(this, request, ...rest); };

let online;
let status = 200;
const offline = () => Object.assign(new Error('getaddrinfo ENOTFOUND api.natively.software'), { code: 'ENOTFOUND' });
const refusing = () => { const e = Object.assign(new EventEmitter(), { destroy() {}, end() {}, setTimeout() {} }); setTimeout(() => e.emit('error', offline()), 1); return e; };
dns.promises.lookup = async () => { if (!online) throw offline(); return { address: '127.0.0.1', family: 4 }; };
tls.connect = refusing;
https.request = refusing;
globalThis.fetch = async () => {
  if (!online) throw Object.assign(new TypeError('fetch failed'), { cause: offline() });
  return new Response('{}', { status });
};

const require = createRequire(import.meta.url);
const { installApiFailureHook } = require(path.join(DIST, 'connectivityWiring.js'));
const { lastConnectionNotice } = require(path.join(DIST, 'diagnosticReportWiring.js'));
installApiFailureHook();
const until = async (what) => { for (let i = 0; i < 300 && !what(); i++) await new Promise((r) => setTimeout(r, 10)); };
const findings = () => sent.filter(([channel]) => channel === 'connect-diagnosis').map(([, payload]) => payload);

beforeEach(async () => {
  sent.length = 0;
  status = 200;
  globalThis.__nativelyConnectivityV1__ = { watcher: null }; // a new run: the 30-minute gap starts over
  online = false;
  await fetch(`${API}/v1/usage`).catch(() => {});
  await until(() => lastConnectionNotice());
});

// 'offline', or 'dns' with Usage statistics off (no other site is asked then).
const NOT_REACHED = /^(offline|dns)$/;

test('offline: the finding is there for a Settings page opened later', () => {
  assert.match(lastConnectionNotice().verdict, NOT_REACHED);
  assert.match(findings().at(-1).verdict, NOT_REACHED);
});

for (const answer of [200, 401, 503]) {
  test(`one answer of Natively (${answer}) ends it, and an open page is told`, async () => {
    online = true;
    status = answer;
    await fetch(`${API}/v1/usage`);
    assert.equal(lastConnectionNotice(), null);
    assert.deepEqual(findings().at(-1), { verdict: 'reachable', message: '', healed: false });
    const told = findings().length;
    await fetch(`${API}/v1/usage`);
    assert.equal(findings().length, told, 'said once');
  });
}

test('an answer of another site says nothing about Natively', async () => {
  online = true;
  await fetch('https://example.com/');
  assert.match(lastConnectionNotice().verdict, NOT_REACHED);
});

test('another failure leaves it standing', async () => {
  await fetch(`${API}/v1/usage`).catch(() => {});
  assert.match(lastConnectionNotice().verdict, NOT_REACHED);
});
