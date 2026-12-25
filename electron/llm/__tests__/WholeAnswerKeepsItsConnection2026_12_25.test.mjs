// electron/llm/__tests__/WholeAnswerKeepsItsConnection2026_12_25.test.mjs
//
// Review 2026-12-25: the connection to the Natively server is kept for the next
// question (services/keptApiConnection.ts), but the answer's stream was cancelled
// at "[DONE]". When the end of the response came a millisecond later, that closed
// the connection, and every question paid for a new one after all.
// The real LLMHelper against a server on this computer. No platform differences.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const dist = (p) => path.join(repoRoot, 'dist-electron/electron', p);
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'natively-end-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const originalLoad = Module._load;
const realFetch = globalThis.fetch;

let connections = 0; let closed = 0; let end = (res) => res.end();
const server = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
    res.write('data: {"delta":"Hello","model":"m"}\n\n');
    setTimeout(() => { res.write('data: [DONE]\n\n'); end(res); }, 20);
  });
});
server.keepAliveTimeout = 0;
server.on('connection', (socket) => { connections += 1; socket.on('error', () => {}); socket.on('close', () => { closed += 1; }); });

let LLMHelper;
before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.NATIVELY_API_URL = `http://127.0.0.1:${server.address().port}`;
  Module._load = function (request, ...rest) {
    if (request === 'electron') {
      return {
        app: { isReady: () => true, isPackaged: false, getPath: () => userData, getAppPath: () => repoRoot, getName: () => 'natively-test', getVersion: () => '0.0.0-test', on() {}, whenReady: () => Promise.resolve() },
        BrowserWindow: { getAllWindows: () => [] },
        safeStorage: { isEncryptionAvailable: () => false },
      };
    }
    return originalLoad.call(this, request, ...rest);
  };
  ({ LLMHelper } = require(dist('LLMHelper.js')));
  const { keepApiConnection } = require(dist('services/keptApiConnection.js'));
  globalThis.fetch = keepApiConnection(realFetch, { apiOrigin: process.env.NATIVELY_API_URL });
});
after(() => {
  Module._load = originalLoad;
  globalThis.fetch = realFetch;
  server.closeAllConnections(); server.close();
  fs.rmSync(userData, { recursive: true, force: true });
});
beforeEach(() => { server.closeAllConnections(); connections = 0; closed = 0; end = (res) => res.end(); });

const helper = () => { const h = new LLMHelper(undefined, false); h.nativelyKey = 'natively_sk_test'; return h; };
const answer = async (h, signal) => { let said = ''; for await (const word of h.streamWithNatively('Hi', undefined, undefined, signal)) said += word; return said; };

for (const gap of [0, 1, 30, 300]) {
  test(`the response ends ${gap} ms after its last word: four questions, one connection`, async () => {
    end = (res) => (gap ? setTimeout(() => res.end(), gap) : res.end());
    const h = helper();
    await answer(h); await sleep(gap + 60); // the connection the test before left behind may be gone only now
    connections = 0;
    for (let i = 0; i < 4; i++) { const t = Date.now(); assert.equal(await answer(h), 'Hello'); assert.ok(Date.now() - t < 200 + 100, 'the answer does not wait for the end'); await sleep(gap + 60); }
    assert.equal(connections, 0, 'no new connection after the first question');
  });
}

test('a response that never ends is let go after two seconds', async () => {
  end = () => {};
  const t = Date.now();
  assert.equal(await answer(helper()), 'Hello');
  assert.ok(Date.now() - t < 1_000, 'the answer itself is there at once');
  const before = closed;
  await sleep(1_000); assert.equal(closed, before);
  await sleep(1_400); assert.equal(closed, before + 1);
});

test('an answer that is stopped closes its connection at once, as before', async () => {
  const stop = new AbortController();
  const reading = answer(helper(), stop.signal).catch(() => 'stopped');
  await sleep(10); stop.abort(); await reading; await sleep(60);
  assert.ok(closed >= 1);
});
