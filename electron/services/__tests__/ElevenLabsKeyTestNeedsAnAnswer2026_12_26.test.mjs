// Settings > Audio > ElevenLabs > "Test": any key passed when nothing came back from ElevenLabs (no
// network, a timeout, their service down), so a mistyped key was saved as working (2026-12-26).
// A key that ElevenLabs knows but that may not list voices still passes, as before.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { loadHandlers } from './ipcHandlersHarness.mjs';

const connect = net.Socket.prototype.connect;
const h = loadHandlers(); // refuses every connection from here on
const refuse = net.Socket.prototype.connect;
h.start();
const w = h.windowOf(1);

// ElevenLabs, on this machine: axios is inside the bundle, so its request is sent here instead.
let next; let asked = [];
const server = http.createServer((req, res) => { asked.push([req.headers.host, req.url, req.headers['xi-api-key']]); res.writeHead(next.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(next.body)); });
net.Socket.prototype.connect = connect;
await new Promise((r) => server.listen(0, '127.0.0.1', r));
after(() => { server.close(); h.remove(); setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref(); });
const realRequest = https.request;
const ask = async (status, detail) => {
  next = { status, body: status === 200 ? { voices: [] } : { detail: { status: detail, message: detail } } }; asked = [];
  net.Socket.prototype.connect = status ? connect : refuse;
  if (status) https.request = (options, cb) => http.request({ method: options.method, path: options.path, headers: { ...options.headers, host: options.hostname ?? options.host }, host: '127.0.0.1', port: server.address().port, agent: false }, cb);
  try { return await w.invoke('test-stt-connection', 'elevenlabs', 'xi-test-key'); } finally { https.request = realRequest; if (status) assert.deepEqual(asked, [['api.elevenlabs.io', '/v1/voices', 'xi-test-key']]); }
};

for (const [what, ...answer] of [['no network', 0], ['their service is down', 503], ['a wrong key', 401, 'invalid_api_key']]) {
  test(`${what}: not reported as working`, async () => {
    const r = await ask(...answer);
    assert.equal(r.success, false);
    assert.ok(r.error, 'and it says why');
  });
}
for (const [what, ...answer] of [['voices listed', 200], ['a key that may not list voices', 401, 'missing_permissions'], ['too many requests', 429, 'too_many_concurrent_requests']]) {
  test(`${what}: works`, async () => { assert.equal((await ask(...answer)).success, true); });
}
