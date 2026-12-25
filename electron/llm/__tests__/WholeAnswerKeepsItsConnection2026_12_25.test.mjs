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

let connections = 0; let gone = 0; let end = (res) => res.end(); // gone: when the last response was over or let go
const server = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    res.on('close', () => { gone = Date.now(); });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
    res.write('data: {"delta":"Hello","model":"m"}\n\n');
    setTimeout(() => { res.write('data: [DONE]\n\n'); end(res); }, 20);
  });
});
server.keepAliveTimeout = 0;
server.on('connection', (socket) => { connections += 1; socket.on('error', () => {}); });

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
// The wait: fetch in Electron 43 (undici 7) opens one connection more when the old one closes just as a question goes out.
beforeEach(async () => { server.closeAllConnections(); await sleep(50); end = (res) => res.end(); });

const helper = () => { const h = new LLMHelper(undefined, false); h.nativelyKey = 'natively_sk_test'; return h; };
const answer = async (h, signal) => { let said = ''; for await (const word of h.streamWithNatively('Hi', undefined, undefined, signal)) said += word; return said; };

for (const gap of [0, 1, 30, 300]) {
  test(`the response ends ${gap} ms after its last word: four questions, one connection`, async () => {
    end = (res) => (gap ? setTimeout(() => res.end(), gap) : res.end());
    const h = helper();
    await answer(h); await sleep(gap + 60);
    connections = 0;
    for (let i = 0; i < 4; i++) { const t = Date.now(); assert.equal(await answer(h), 'Hello'); assert.ok(Date.now() - t < 200 + 100, 'the answer does not wait for the end'); await sleep(gap + 60); }
    assert.equal(connections, 0, 'no new connection after the first question');
  });
}

test('a response that never ends is let go after two seconds', async () => {
  end = () => {};
  const asked = Date.now();
  assert.equal(await answer(helper()), 'Hello');
  const said = Date.now();
  assert.ok(said - asked < 1_000, 'the answer itself is there at once');
  gone = 0;
  await sleep(1_000); assert.equal(gone, 0);
  await sleep(1_400); assert.ok(gone, 'its connection is closed');
});

test('an answer that is stopped closes its connection at once, as before', async () => {
  const stop = new AbortController();
  end = () => {};
  const said = [];
  const reading = (async () => { for await (const word of helper().streamWithNatively('Hi', undefined, undefined, stop.signal)) { said.push(word); gone = 0; stop.abort(); } })().catch(() => {});
  await reading; await sleep(60);
  assert.deepEqual(said, ['Hello']);
  assert.ok(gone, 'and not only after two seconds');
});
